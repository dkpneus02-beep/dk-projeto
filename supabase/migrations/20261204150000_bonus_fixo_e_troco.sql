-- Extensões aditivas para bônus fixo e informação de troco.
-- Não alterar valores históricos de pagamentos nem lançamentos de Caixa.

ALTER TABLE public.regras_metas_mecanicos_mensais
  ADD COLUMN IF NOT EXISTS tipo_bonus text NOT NULL DEFAULT 'percentual_excedente',
  ADD COLUMN IF NOT EXISTS valor_bonus_fixo numeric(12,2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.regras_metas_mecanicos_mensais'::regclass
      AND conname = 'regras_metas_mecanicos_tipo_bonus_check'
  ) THEN
    ALTER TABLE public.regras_metas_mecanicos_mensais
      ADD CONSTRAINT regras_metas_mecanicos_tipo_bonus_check
      CHECK (tipo_bonus IN ('percentual_excedente', 'valor_fixo'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.regras_metas_mecanicos_mensais'::regclass
      AND conname = 'regras_metas_mecanicos_valor_bonus_fixo_check'
  ) THEN
    ALTER TABLE public.regras_metas_mecanicos_mensais
      ADD CONSTRAINT regras_metas_mecanicos_valor_bonus_fixo_check
      CHECK (valor_bonus_fixo IS NULL OR valor_bonus_fixo >= 0);
  END IF;
END;
$$;

COMMENT ON COLUMN public.regras_metas_mecanicos_mensais.tipo_bonus IS
  'percentual_excedente calcula percentual somente sobre o que exceder a meta; valor_fixo paga uma vez ao atingir/superar a meta.';
COMMENT ON COLUMN public.regras_metas_mecanicos_mensais.valor_bonus_fixo IS
  'Valor em reais do bônus fixo mensal; não representa pagamento já realizado.';

ALTER TABLE public.pagamentos
  ADD COLUMN IF NOT EXISTS valor_recebido numeric(12,2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.pagamentos'::regclass
      AND conname = 'pagamentos_valor_recebido_nao_inferior_check'
  ) THEN
    ALTER TABLE public.pagamentos
      ADD CONSTRAINT pagamentos_valor_recebido_nao_inferior_check
      CHECK (valor_recebido IS NULL OR valor_recebido >= valor);
  END IF;
END;
$$;

COMMENT ON COLUMN public.pagamentos.valor_recebido IS
  'Valor físico informado para pagamento em dinheiro; o troco é valor_recebido menos valor e não altera o movimento de Caixa.';

CREATE OR REPLACE FUNCTION public.marcar_atendimento_pago_com_formas(
  _atendimento_id uuid,
  _formas jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_atendimento public.atendimentos%ROWTYPE;
  v_sessao_id uuid;
  v_item jsonb;
  v_pagamento public.pagamentos%ROWTYPE;
  v_pagamento_id uuid;
  v_forma text;
  v_valor_recebido numeric;
  v_pendentes integer := 0;
  v_itens integer := 0;
  v_ids_unicos integer := 0;
  v_count integer := 0;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'gerente') THEN
    RAISE EXCEPTION 'Apenas o gerente pode confirmar o recebimento.';
  END IF;
  IF _atendimento_id IS NULL THEN
    RAISE EXCEPTION 'Informe a OS para marcar o pagamento.';
  END IF;
  IF _formas IS NULL OR jsonb_typeof(_formas) <> 'array' THEN
    RAISE EXCEPTION 'Informe a forma de cada pagamento pendente.';
  END IF;

  SELECT * INTO v_atendimento
  FROM public.atendimentos
  WHERE id = _atendimento_id AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND OR v_atendimento.status <> 'finalizado' THEN
    RAISE EXCEPTION 'Somente uma OS finalizada pode ser marcada como paga.';
  END IF;

  SELECT id INTO v_sessao_id
  FROM public.caixa_sessoes
  WHERE aberto = true
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;
  IF v_sessao_id IS NULL THEN
    RAISE EXCEPTION 'Abra o caixa antes de registrar o recebimento da OS.';
  END IF;

  PERFORM id
  FROM public.pagamentos
  WHERE atendimento_id = _atendimento_id AND pago = false
  ORDER BY created_at, id
  FOR UPDATE;

  SELECT COUNT(*)::integer INTO v_pendentes
  FROM public.pagamentos
  WHERE atendimento_id = _atendimento_id AND pago = false;
  IF v_pendentes = 0 THEN
    RAISE EXCEPTION 'Esta OS não possui pagamentos pendentes.';
  END IF;

  SELECT
    COUNT(*) FILTER (WHERE jsonb_typeof(value) = 'object')::integer,
    COUNT(DISTINCT NULLIF(BTRIM(value->>'id'), ''))::integer
  INTO v_itens, v_ids_unicos
  FROM jsonb_array_elements(_formas);
  IF v_itens <> jsonb_array_length(_formas) OR v_ids_unicos <> v_itens THEN
    RAISE EXCEPTION 'A lista de pagamentos contém dados inválidos ou repetidos.';
  END IF;
  IF v_itens <> v_pendentes THEN
    RAISE EXCEPTION 'A lista de pagamentos pendentes mudou. Atualize a tela e tente novamente.';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(_formas) LOOP
    BEGIN
      v_pagamento_id := NULLIF(BTRIM(v_item->>'id'), '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Um dos pagamentos informados não é válido.';
    END;
    v_forma := NULLIF(BTRIM(v_item->>'forma'), '');
    IF v_pagamento_id IS NULL OR v_forma IS NULL OR v_forma NOT IN (
      'Dinheiro', 'PIX', 'Cartão de débito', 'Cartão de crédito', 'Outros'
    ) THEN
      RAISE EXCEPTION 'Selecione uma forma válida para cada pagamento pendente.';
    END IF;

    SELECT * INTO v_pagamento
    FROM public.pagamentos
    WHERE id = v_pagamento_id
      AND atendimento_id = _atendimento_id
      AND pago = false
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Um pagamento não pertence a esta OS ou já foi confirmado.';
    END IF;

    v_valor_recebido := NULL;
    IF v_forma = 'Dinheiro' THEN
      IF jsonb_typeof(v_item->'valor_recebido') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION 'Informe o valor recebido em dinheiro.';
      END IF;
      BEGIN
        v_valor_recebido := (v_item->>'valor_recebido')::numeric;
      EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
        RAISE EXCEPTION 'O valor recebido em dinheiro não é válido.';
      END;
      IF v_valor_recebido <> ROUND(v_valor_recebido, 2)
         OR v_valor_recebido > 9999999999.99 THEN
        RAISE EXCEPTION 'O valor recebido deve ter no máximo duas casas decimais e estar dentro do limite permitido.';
      END IF;
      IF v_valor_recebido < v_pagamento.valor THEN
        RAISE EXCEPTION 'O valor recebido em dinheiro não pode ser menor que o pagamento.';
      END IF;
    END IF;

    UPDATE public.pagamentos
    SET forma = v_forma, pago = true, valor_recebido = v_valor_recebido
    WHERE id = v_pagamento.id AND pago = false;

    -- Lança somente o valor devido; o excedente permanece como troco informativo.
    INSERT INTO public.caixa_movimentos
      (sessao_id, tipo, descricao, valor, forma, atendimento_id)
    VALUES
      (v_sessao_id, 'entrada',
       FORMAT('OS #%s — %s', v_atendimento.numero, v_atendimento.cliente_nome),
       ROUND(v_pagamento.valor, 2), v_forma, _atendimento_id);
    v_count := v_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'atendimento_id', _atendimento_id,
    'pagamentos_marcados', v_count,
    'pago', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.marcar_atendimento_pago_com_formas(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.marcar_atendimento_pago_com_formas(uuid, jsonb) TO authenticated;

-- Compatibilidade do caminho antigo de confirmação direta: registra o exato valor devido
-- como recebido, sem inventar troco e sem alterar o valor contabilizado no Caixa.
CREATE OR REPLACE FUNCTION public.marcar_atendimento_pago(_atendimento_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_atendimento public.atendimentos%ROWTYPE;
  v_sessao_id uuid;
  v_item record;
  v_count integer := 0;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'gerente') THEN
    RAISE EXCEPTION 'Apenas o gerente pode confirmar o recebimento.';
  END IF;
  IF _atendimento_id IS NULL THEN
    RAISE EXCEPTION 'Informe a OS para marcar o pagamento.';
  END IF;
  SELECT * INTO v_atendimento
  FROM public.atendimentos
  WHERE id = _atendimento_id AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND OR v_atendimento.status <> 'finalizado' THEN
    RAISE EXCEPTION 'Somente uma OS finalizada pode ser marcada como paga.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.pagamentos
    WHERE atendimento_id = _atendimento_id AND pago = false
  ) THEN
    RAISE EXCEPTION 'Esta OS não possui pagamentos pendentes.';
  END IF;
  SELECT id INTO v_sessao_id
  FROM public.caixa_sessoes
  WHERE aberto = true
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;
  IF v_sessao_id IS NULL THEN
    RAISE EXCEPTION 'Abra o caixa antes de registrar o recebimento da OS.';
  END IF;
  FOR v_item IN
    SELECT id, forma, valor
    FROM public.pagamentos
    WHERE atendimento_id = _atendimento_id AND pago = false
    ORDER BY created_at, id
    FOR UPDATE
  LOOP
    UPDATE public.pagamentos
    SET pago = true,
        valor_recebido = CASE WHEN v_item.forma = 'Dinheiro' THEN ROUND(v_item.valor, 2) ELSE NULL END
    WHERE id = v_item.id;
    INSERT INTO public.caixa_movimentos
      (sessao_id, tipo, descricao, valor, forma, atendimento_id)
    VALUES
      (v_sessao_id, 'entrada',
       FORMAT('OS #%s — %s', v_atendimento.numero, v_atendimento.cliente_nome),
       ROUND(v_item.valor, 2), v_item.forma, _atendimento_id);
    v_count := v_count + 1;
  END LOOP;
  RETURN jsonb_build_object(
    'atendimento_id', _atendimento_id,
    'pagamentos_marcados', v_count,
    'pago', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.marcar_atendimento_pago(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.marcar_atendimento_pago(uuid) TO authenticated;

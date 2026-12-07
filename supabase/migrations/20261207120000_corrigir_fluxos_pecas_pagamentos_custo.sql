-- Correções aditivas de fluxo: componentes em serviço concluído (OS ainda aberta),
-- alteração segura de forma pendente e correção auditável do custo médio vigente.

CREATE OR REPLACE FUNCTION public.validar_peca_componente_servico()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_pai public.atendimento_servicos%ROWTYPE;
  v_status text;
BEGIN
  IF TG_OP = 'UPDATE'
     AND (
       NEW.servico_pai_id IS DISTINCT FROM OLD.servico_pai_id
       OR NEW.operacao_id IS DISTINCT FROM OLD.operacao_id
     ) THEN
    RAISE EXCEPTION 'O vínculo e a chave de uma peça adicional não podem ser alterados.';
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.servico_pai_id IS NULL
     AND NEW.servico_pai_id IS NULL
     AND (
       NEW.mecanico_id IS DISTINCT FROM OLD.mecanico_id
       OR NEW.atendimento_id IS DISTINCT FROM OLD.atendimento_id
     )
     AND EXISTS (
       SELECT 1 FROM public.atendimento_servicos filho
       WHERE filho.servico_pai_id = OLD.id
     ) THEN
    RAISE EXCEPTION 'Remova as peças adicionais antes de alterar o responsável ou mover o serviço para outra OS.';
  END IF;

  IF NEW.servico_pai_id IS NULL THEN
    IF NEW.operacao_id IS NOT NULL THEN
      RAISE EXCEPTION 'A chave de operação só pode ser usada por uma peça vinculada a serviço.';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.tipo_item IS DISTINCT FROM 'peca'
     OR NEW.peca_id IS NULL
     OR NEW.preco_peca_unitario IS NULL
     OR NEW.preco_peca_unitario < 0
     OR COALESCE(NEW.mao_de_obra, 0) <> 0
     OR NEW.operacao_id IS NULL THEN
    RAISE EXCEPTION 'Uma peça adicional precisa de produto, serviço pai e chave de operação; não pode conter mão de obra.';
  END IF;

  SELECT a.status INTO v_status
  FROM public.atendimentos a
  WHERE a.id = NEW.atendimento_id
    AND a.deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND OR v_status = 'finalizado' THEN
    RAISE EXCEPTION 'Não é possível alterar peças adicionais de uma OS indisponível ou finalizada.';
  END IF;

  SELECT s.* INTO v_pai
  FROM public.atendimento_servicos s
  WHERE s.id = NEW.servico_pai_id
    AND s.servico_pai_id IS NULL
  FOR KEY SHARE;

  IF NOT FOUND OR v_pai.atendimento_id IS DISTINCT FROM NEW.atendimento_id THEN
    RAISE EXCEPTION 'O serviço vinculado não pertence à mesma OS ou não é um serviço principal.';
  END IF;

  IF v_pai.status = 'concluido'
     AND NOT public.has_role(auth.uid(), 'gerente') THEN
    RAISE EXCEPTION 'Somente o gerente pode alterar peças de um serviço concluído antes da finalização da OS.';
  END IF;

  IF NEW.mecanico_id IS DISTINCT FROM v_pai.mecanico_id THEN
    RAISE EXCEPTION 'A peça adicional deve permanecer vinculada ao mecânico do serviço.';
  END IF;

  IF auth.uid() IS NULL
     OR NOT public.has_role(auth.uid(), 'gerente')
        AND NOT public.mecanico_id_permitido(v_pai.mecanico_id) THEN
    RAISE EXCEPTION 'Somente o gerente ou o mecânico responsável pode alterar peças deste serviço.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.pecas p
    WHERE p.id = NEW.peca_id
      AND p.deleted_at IS NULL
      AND COALESCE(p.cadastro_pendente, false) = false
  ) THEN
    RAISE EXCEPTION 'A peça não está disponível no catálogo para vinculação.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.adicionar_peca_a_servico(
  _servico_id uuid,
  _peca_id uuid,
  _quantidade numeric,
  _preco_unitario numeric,
  _request_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_pai public.atendimento_servicos%ROWTYPE;
  v_atendimento_status text;
  v_nome_peca text;
  v_valor numeric(12,2);
  v_id uuid;
  v_existente public.atendimento_servicos%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'É necessário entrar no sistema para adicionar uma peça.';
  END IF;
  IF _request_id IS NULL OR _servico_id IS NULL OR _peca_id IS NULL THEN
    RAISE EXCEPTION 'Serviço, peça e chave da operação são obrigatórios.';
  END IF;
  IF _quantidade IS NULL OR _quantidade <= 0 OR _quantidade <> ROUND(_quantidade, 2) THEN
    RAISE EXCEPTION 'A quantidade deve ser positiva e ter no máximo duas casas decimais.';
  END IF;
  IF _preco_unitario IS NULL OR _preco_unitario < 0 OR _preco_unitario <> ROUND(_preco_unitario, 2) THEN
    RAISE EXCEPTION 'O preço unitário deve ser não negativo e ter no máximo duas casas decimais.';
  END IF;

  v_valor := ROUND(_quantidade * _preco_unitario, 2);

  SELECT * INTO v_pai
  FROM public.atendimento_servicos
  WHERE id = _servico_id
    AND servico_pai_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Serviço principal não encontrado.';
  END IF;

  SELECT a.status INTO v_atendimento_status
  FROM public.atendimentos a
  WHERE a.id = v_pai.atendimento_id
    AND a.deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND OR v_atendimento_status = 'finalizado' THEN
    RAISE EXCEPTION 'A OS não está disponível para edição.';
  END IF;

  SELECT * INTO v_pai
  FROM public.atendimento_servicos
  WHERE id = _servico_id
    AND atendimento_id = v_pai.atendimento_id
    AND servico_pai_id IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'O serviço principal mudou ou foi removido; atualize a OS e tente novamente.';
  END IF;
  IF v_pai.status = 'concluido'
     AND NOT public.has_role(auth.uid(), 'gerente') THEN
    RAISE EXCEPTION 'Somente o gerente pode adicionar peças a um serviço concluído antes da finalização da OS.';
  END IF;

  IF NOT public.can_view_atendimento(v_pai.atendimento_id)
     OR NOT (
       public.has_role(auth.uid(), 'gerente')
       OR public.mecanico_id_permitido(v_pai.mecanico_id)
     ) THEN
    RAISE EXCEPTION 'Sem permissão para adicionar peças a este serviço.';
  END IF;

  SELECT p.nome INTO v_nome_peca
  FROM public.pecas p
  WHERE p.id = _peca_id
    AND p.deleted_at IS NULL
    AND COALESCE(p.cadastro_pendente, false) = false;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A peça não está disponível no catálogo para vinculação.';
  END IF;

  SELECT * INTO v_existente
  FROM public.atendimento_servicos
  WHERE operacao_id = _request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existente.servico_pai_id IS DISTINCT FROM _servico_id
       OR v_existente.peca_id IS DISTINCT FROM _peca_id
       OR v_existente.quantidade IS DISTINCT FROM _quantidade
       OR v_existente.preco_peca IS DISTINCT FROM v_valor
       OR v_existente.preco_peca_unitario IS DISTINCT FROM _preco_unitario THEN
      RAISE EXCEPTION 'A chave desta tentativa já foi usada com outros dados.';
    END IF;
    RETURN v_existente.id;
  END IF;

  INSERT INTO public.atendimento_servicos (
    atendimento_id, nome, status, valor, mecanico_id, peca_id,
    quantidade, retorno_meses, garantia_km, preco_peca, preco_peca_unitario,
    mao_de_obra, tipo_item, nome_peca_snapshot, desconto_percentual,
    servico_pai_id, operacao_id
  ) VALUES (
    v_pai.atendimento_id, v_nome_peca, v_pai.status, v_valor,
    v_pai.mecanico_id, _peca_id, _quantidade, v_pai.retorno_meses,
    v_pai.garantia_km, v_valor, _preco_unitario, 0, 'peca', v_nome_peca, NULL,
    _servico_id, _request_id
  )
  ON CONFLICT (operacao_id) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT * INTO v_existente
    FROM public.atendimento_servicos
    WHERE operacao_id = _request_id
    FOR UPDATE;
    IF NOT FOUND
       OR v_existente.servico_pai_id IS DISTINCT FROM _servico_id
       OR v_existente.peca_id IS DISTINCT FROM _peca_id
       OR v_existente.quantidade IS DISTINCT FROM _quantidade
       OR v_existente.preco_peca IS DISTINCT FROM v_valor
       OR v_existente.preco_peca_unitario IS DISTINCT FROM _preco_unitario THEN
      RAISE EXCEPTION 'A tentativa concorrente não corresponde aos dados desta solicitação.';
    END IF;
    RETURN v_existente.id;
  END IF;

  RETURN v_id;
END;
$$;

CREATE TABLE IF NOT EXISTS public.pecas_custos_auditoria (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL UNIQUE,
  peca_id uuid NOT NULL REFERENCES public.pecas(id) ON DELETE RESTRICT,
  custo_medio_anterior numeric(12,2) NOT NULL,
  custo_medio_novo numeric(12,2) NOT NULL,
  estoque_atual numeric(12,2) NOT NULL,
  lotes_afetados jsonb NOT NULL DEFAULT '[]'::jsonb,
  motivo text NOT NULL,
  registrado_por uuid NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.pecas_custos_auditoria ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pecas_custos_auditoria_gerente_select ON public.pecas_custos_auditoria;
CREATE POLICY pecas_custos_auditoria_gerente_select
  ON public.pecas_custos_auditoria
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'gerente'));
REVOKE ALL ON public.pecas_custos_auditoria FROM PUBLIC, anon;
GRANT SELECT ON public.pecas_custos_auditoria TO authenticated;

CREATE OR REPLACE FUNCTION public.corrigir_custo_medio_peca(
  _peca_id uuid,
  _novo_custo numeric,
  _motivo text,
  _request_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_peca public.pecas%ROWTYPE;
  v_custo numeric(12,2);
  v_saldo_lotes numeric(12,2);
  v_lotes jsonb;
  v_auditoria public.pecas_custos_auditoria%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'gerente') THEN
    RAISE EXCEPTION 'Apenas o gerente pode corrigir o custo médio.';
  END IF;
  IF _peca_id IS NULL OR _request_id IS NULL THEN
    RAISE EXCEPTION 'Peça e chave da operação são obrigatórias.';
  END IF;
  IF _novo_custo IS NULL OR _novo_custo < 0 OR _novo_custo <> ROUND(_novo_custo, 2) THEN
    RAISE EXCEPTION 'Informe um custo não negativo com no máximo duas casas decimais.';
  END IF;
  IF NULLIF(BTRIM(_motivo), '') IS NULL THEN
    RAISE EXCEPTION 'Informe o motivo da correção do custo.';
  END IF;

  v_custo := ROUND(_novo_custo, 2);
  SELECT * INTO v_peca
  FROM public.pecas
  WHERE id = _peca_id AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Item ativo não encontrado. Itens arquivados devem ser revisados e restaurados primeiro.';
  END IF;

  SELECT * INTO v_auditoria
  FROM public.pecas_custos_auditoria
  WHERE request_id = _request_id;
  IF FOUND THEN
    IF v_auditoria.peca_id IS DISTINCT FROM _peca_id
       OR v_auditoria.custo_medio_novo IS DISTINCT FROM v_custo
       OR v_auditoria.motivo IS DISTINCT FROM BTRIM(_motivo) THEN
      RAISE EXCEPTION 'A chave desta tentativa já foi usada com outros dados.';
    END IF;
    RETURN _peca_id;
  END IF;

  SELECT
    ROUND(COALESCE(SUM(l.quantidade_saldo), 0), 2),
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'lote_id', l.id,
          'quantidade_saldo', l.quantidade_saldo,
          'custo_unitario_anterior', l.custo_unitario
        ) ORDER BY l.criado_em, l.id
      ) FILTER (WHERE l.id IS NOT NULL),
      '[]'::jsonb
    )
  INTO v_saldo_lotes, v_lotes
  FROM public.peca_lotes l
  WHERE l.peca_id = _peca_id
    AND l.quantidade_saldo > 0;

  IF ABS(v_saldo_lotes - ROUND(COALESCE(v_peca.estoque, 0), 2)) >= 0.01 THEN
    RAISE EXCEPTION 'O saldo dos lotes não confere com o estoque atual. Confira os lotes antes de corrigir o custo.';
  END IF;

  UPDATE public.peca_lotes
  SET custo_unitario = v_custo
  WHERE peca_id = _peca_id
    AND quantidade_saldo > 0;

  UPDATE public.pecas
  SET preco_custo = v_custo,
      updated_at = now()
  WHERE id = _peca_id;

  INSERT INTO public.pecas_custos_auditoria (
    request_id, peca_id, custo_medio_anterior, custo_medio_novo,
    estoque_atual, lotes_afetados, motivo, registrado_por
  ) VALUES (
    _request_id, _peca_id, ROUND(COALESCE(v_peca.preco_custo, 0), 2), v_custo,
    ROUND(COALESCE(v_peca.estoque, 0), 2), v_lotes, BTRIM(_motivo), auth.uid()
  );

  RETURN _peca_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.alterar_forma_pagamento_pendente(
  _pagamento_id uuid,
  _forma text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_pagamento public.pagamentos%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'gerente') THEN
    RAISE EXCEPTION 'Apenas o gerente pode alterar a forma de um pagamento pendente.';
  END IF;
  IF _pagamento_id IS NULL OR _forma IS NULL OR _forma NOT IN (
    'Dinheiro', 'PIX', 'Cartão de débito', 'Cartão de crédito', 'Outros'
  ) THEN
    RAISE EXCEPTION 'Informe um pagamento e uma forma válida.';
  END IF;

  SELECT * INTO v_pagamento
  FROM public.pagamentos
  WHERE id = _pagamento_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pagamento não encontrado.';
  END IF;
  IF v_pagamento.pago IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Só é possível alterar a forma de um pagamento ainda pendente.';
  END IF;

  IF v_pagamento.forma IS DISTINCT FROM _forma THEN
    UPDATE public.pagamentos SET forma = _forma WHERE id = _pagamento_id;
  END IF;

  -- Esta operação altera somente forma; não marca pago e não cria lançamento no Caixa.
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.listar_pecas_arquivadas_com_estoque()
RETURNS TABLE (
  id uuid,
  nome text,
  sku text,
  estoque numeric,
  preco_custo numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'gerente') THEN
    RAISE EXCEPTION 'Apenas o gerente pode consultar itens arquivados com saldo.';
  END IF;

  RETURN QUERY
  SELECT p.id, p.nome, p.sku, p.estoque, p.preco_custo
  FROM public.pecas p
  WHERE p.deleted_at IS NOT NULL
    AND COALESCE(p.estoque, 0) > 0
  ORDER BY p.nome;
END;
$$;

CREATE OR REPLACE FUNCTION public.restaurar_peca_arquivada_com_estoque(_peca_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_peca public.pecas%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'gerente') THEN
    RAISE EXCEPTION 'Apenas o gerente pode restaurar uma peça arquivada.';
  END IF;

  SELECT * INTO v_peca
  FROM public.pecas
  WHERE id = _peca_id
    AND deleted_at IS NOT NULL
    AND COALESCE(estoque, 0) > 0
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Item arquivado com saldo não encontrado.';
  END IF;
  IF v_peca.sku IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.pecas p
    WHERE p.sku = v_peca.sku
      AND p.deleted_at IS NULL
      AND p.id <> v_peca.id
  ) THEN
    RAISE EXCEPTION 'Já existe uma peça ativa com o mesmo SKU; não restaure até conferir o cadastro duplicado.';
  END IF;

  UPDATE public.pecas
  SET deleted_at = NULL,
      updated_at = now()
  WHERE id = _peca_id;

  RETURN _peca_id;
END;
$$;

REVOKE ALL ON FUNCTION public.corrigir_custo_medio_peca(uuid, numeric, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.corrigir_custo_medio_peca(uuid, numeric, text, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.alterar_forma_pagamento_pendente(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.alterar_forma_pagamento_pendente(uuid, text) TO authenticated;
REVOKE ALL ON FUNCTION public.listar_pecas_arquivadas_com_estoque() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.listar_pecas_arquivadas_com_estoque() TO authenticated;
REVOKE ALL ON FUNCTION public.restaurar_peca_arquivada_com_estoque(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restaurar_peca_arquivada_com_estoque(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.adicionar_peca_a_servico(uuid, uuid, numeric, numeric, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adicionar_peca_a_servico(uuid, uuid, numeric, numeric, uuid) TO authenticated;

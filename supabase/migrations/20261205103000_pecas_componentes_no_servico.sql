-- Peças adicionais vinculadas a um serviço existente.
-- Cada componente continua sendo uma linha de atendimento_servicos, com ID próprio.
-- Assim, as rotinas atuais de baixa, índice único de movimentos, CMV e estorno
-- continuam usando um identificador distinto por peça, sem backfill de OS antigas.

ALTER TABLE public.atendimento_servicos
  ADD COLUMN IF NOT EXISTS servico_pai_id uuid,
  ADD COLUMN IF NOT EXISTS operacao_id uuid,
  ADD COLUMN IF NOT EXISTS preco_peca_unitario numeric(12,2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.atendimento_servicos'::regclass
      AND conname = 'atendimento_servicos_servico_pai_id_fkey'
  ) THEN
    ALTER TABLE public.atendimento_servicos
      ADD CONSTRAINT atendimento_servicos_servico_pai_id_fkey
      FOREIGN KEY (servico_pai_id)
      REFERENCES public.atendimento_servicos(id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.atendimento_servicos'::regclass
      AND conname = 'atendimento_servicos_componente_check'
  ) THEN
    ALTER TABLE public.atendimento_servicos
      ADD CONSTRAINT atendimento_servicos_componente_check
      CHECK (
        servico_pai_id IS NULL
        OR (
          servico_pai_id <> id
          AND tipo_item = 'peca'
          AND peca_id IS NOT NULL
          AND preco_peca_unitario IS NOT NULL
          AND preco_peca_unitario >= 0
          AND COALESCE(mao_de_obra, 0) = 0
        )
      );
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS atendimento_servicos_servico_pai_id_idx
  ON public.atendimento_servicos(servico_pai_id)
  WHERE servico_pai_id IS NOT NULL;

-- O token é NULL nas linhas antigas e único por tentativa nos novos componentes.
CREATE UNIQUE INDEX IF NOT EXISTS atendimento_servicos_operacao_id_key
  ON public.atendimento_servicos(operacao_id);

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

  -- Serializa INSERT/UPDATE de componentes com a transição de status da OS.
  -- FOR KEY SHARE não conflita com o lock NO KEY UPDATE de um UPDATE apenas de status.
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

  IF v_pai.status = 'concluido' THEN
    RAISE EXCEPTION 'Não é possível adicionar ou alterar peças de um serviço já concluído.';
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

DROP TRIGGER IF EXISTS atendimento_servicos_validar_componente ON public.atendimento_servicos;
CREATE TRIGGER atendimento_servicos_validar_componente
  BEFORE INSERT OR UPDATE OF servico_pai_id, operacao_id, atendimento_id, tipo_item,
    peca_id, mao_de_obra, mecanico_id, preco_peca, preco_peca_unitario, quantidade
  ON public.atendimento_servicos
  FOR EACH ROW
  EXECUTE FUNCTION public.validar_peca_componente_servico();

-- O trigger legado recalcular_valor_servico define preço de catálogo em INSERT
-- e quando a quantidade muda. Este trigger alfabético posterior restaura o
-- preço unitário manual da linha componente e mantém o valor da linha coerente.
CREATE OR REPLACE FUNCTION public.sincronizar_preco_peca_componente()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.servico_pai_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.preco_peca_unitario IS NULL OR NEW.preco_peca_unitario < 0
     OR NEW.quantidade IS NULL OR NEW.quantidade <= 0 THEN
    RAISE EXCEPTION 'Preço unitário e quantidade da peça adicional devem ser válidos.';
  END IF;

  NEW.mao_de_obra := 0;
  NEW.preco_peca := ROUND(NEW.preco_peca_unitario * NEW.quantidade, 2);
  NEW.valor := NEW.preco_peca;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS zz_atendimento_servicos_componente_preco ON public.atendimento_servicos;
CREATE TRIGGER zz_atendimento_servicos_componente_preco
  BEFORE INSERT OR UPDATE OF servico_pai_id, quantidade, preco_peca, preco_peca_unitario
  ON public.atendimento_servicos
  FOR EACH ROW
  EXECUTE FUNCTION public.sincronizar_preco_peca_componente();

-- O totalizador legado não conhece a nova coluna unitária na lista UPDATE OF.
DROP TRIGGER IF EXISTS atendimento_servicos_total_preco_unitario_componente ON public.atendimento_servicos;
CREATE TRIGGER atendimento_servicos_total_preco_unitario_componente
  AFTER UPDATE OF preco_peca_unitario
  ON public.atendimento_servicos
  FOR EACH ROW
  WHEN (NEW.servico_pai_id IS NOT NULL)
  EXECUTE FUNCTION public.sincronizar_total_atendimento_servicos();

CREATE OR REPLACE FUNCTION public.sincronizar_status_pecas_componentes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.servico_pai_id IS NULL THEN
    UPDATE public.atendimento_servicos filho
    SET status = NEW.status,
        iniciado_at = NEW.iniciado_at,
        concluido_at = NEW.concluido_at
    WHERE filho.servico_pai_id = NEW.id
      AND (
        filho.status IS DISTINCT FROM NEW.status
        OR filho.iniciado_at IS DISTINCT FROM NEW.iniciado_at
        OR filho.concluido_at IS DISTINCT FROM NEW.concluido_at
      );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS atendimento_servicos_sync_status_componentes ON public.atendimento_servicos;
CREATE TRIGGER atendimento_servicos_sync_status_componentes
  AFTER UPDATE OF status, iniciado_at, concluido_at
  ON public.atendimento_servicos
  FOR EACH ROW
  WHEN (NEW.servico_pai_id IS NULL)
  EXECUTE FUNCTION public.sincronizar_status_pecas_componentes();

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
  IF v_pai.status = 'concluido' THEN
    RAISE EXCEPTION 'Não é possível adicionar peças a um serviço já concluído.';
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
    mao_de_obra,
    tipo_item, nome_peca_snapshot, desconto_percentual,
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

REVOKE ALL ON FUNCTION public.adicionar_peca_a_servico(uuid, uuid, numeric, numeric, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adicionar_peca_a_servico(uuid, uuid, numeric, numeric, uuid)
  TO authenticated;

COMMENT ON COLUMN public.atendimento_servicos.servico_pai_id IS
  'Quando preenchido, identifica uma peça adicional vinculada a um serviço principal; NULL preserva serviços/peças legados.';
COMMENT ON COLUMN public.atendimento_servicos.operacao_id IS
  'Chave idempotente de criação de peça adicional; permanece NULL em todas as linhas legadas.';
COMMENT ON COLUMN public.atendimento_servicos.preco_peca_unitario IS
  'Preço unitário manual para peças componentes; NULL preserva o cálculo histórico das linhas legadas.';

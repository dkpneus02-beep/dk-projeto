-- Planejamento de metas e desempenho de mecânicos.
-- Arquivo local: não aplicar sem aprovação explícita e validação em ambiente isolado.
-- Valores financeiros da apuração permanecem no código/RPC da funcionalidade; esta
-- migration apenas cria configurações e metas, sem alterar OS, pagamentos ou caixa.

ALTER TABLE public.mecanicos
  ADD COLUMN IF NOT EXISTS mostrar_desempenho boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.regras_metas_mecanicos_mensais (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mes date NOT NULL UNIQUE,
  incluir_pecas boolean NOT NULL DEFAULT false,
  percentual_bonus numeric,
  fechado boolean NOT NULL DEFAULT false,
  atualizado_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  motivo_ultima_alteracao text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT regras_metas_mecanicos_mes_inicio CHECK (mes = date_trunc('month', mes::timestamp)::date),
  CONSTRAINT regras_metas_mecanicos_percentual_check
    CHECK (percentual_bonus IS NULL OR (percentual_bonus >= 0 AND percentual_bonus <= 100)),
  CONSTRAINT regras_metas_mecanicos_percentual_precisao_check
    CHECK (percentual_bonus IS NULL OR percentual_bonus = trunc(percentual_bonus, 3))
);

CREATE TABLE IF NOT EXISTS public.metas_mecanicos_mensais (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mecanico_id uuid NOT NULL REFERENCES public.mecanicos(id) ON DELETE RESTRICT,
  mes date NOT NULL REFERENCES public.regras_metas_mecanicos_mensais(mes) ON DELETE RESTRICT,
  meta_valor numeric(12,2) NOT NULL,
  atualizado_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  motivo_ultima_alteracao text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT metas_mecanicos_meta_nao_negativa CHECK (meta_valor >= 0),
  CONSTRAINT metas_mecanicos_unica_por_mes UNIQUE (mecanico_id, mes)
);

CREATE INDEX IF NOT EXISTS metas_mecanicos_mensais_mes_idx
  ON public.metas_mecanicos_mensais (mes, mecanico_id);
CREATE INDEX IF NOT EXISTS regras_metas_mecanicos_mensais_updated_idx
  ON public.regras_metas_mecanicos_mensais (updated_at DESC);

COMMENT ON TABLE public.regras_metas_mecanicos_mensais IS
  'Regra única de apuração de metas para toda a equipe em cada mês. Percentual NULL significa bônus não configurado.';
COMMENT ON COLUMN public.regras_metas_mecanicos_mensais.incluir_pecas IS
  'Quando true, o preço de venda de peças entra na base da meta; nunca usar custo de estoque.';
COMMENT ON COLUMN public.regras_metas_mecanicos_mensais.fechado IS
  'Período fechado não pode ser editado pela UI normal; correções futuras devem exigir fluxo administrativo auditado.';
COMMENT ON COLUMN public.mecanicos.mostrar_desempenho IS
  'Autoriza mostrar ao próprio mecânico somente dados do seu desempenho, sujeitos a consulta protegida que não retorna outros mecânicos.';

CREATE OR REPLACE FUNCTION public.validar_alteracao_meta_mecanico()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  periodo_fechado boolean := false;
  mes_atual date := date_trunc('month', now() AT TIME ZONE 'America/Recife')::date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT r.fechado INTO periodo_fechado
    FROM public.regras_metas_mecanicos_mensais r
    WHERE r.mes = NEW.mes;
    IF (COALESCE(periodo_fechado, false) OR NEW.mes < mes_atual)
       AND NULLIF(BTRIM(NEW.motivo_ultima_alteracao), '') IS NULL THEN
      RAISE EXCEPTION 'O mês está encerrado. Informe o motivo para incluir ou corrigir uma meta retroativa.';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.mecanico_id IS DISTINCT FROM OLD.mecanico_id
       OR NEW.mes IS DISTINCT FROM OLD.mes THEN
      RAISE EXCEPTION 'Não é permitido alterar o mecânico ou o mês de uma meta existente.';
    END IF;
    SELECT r.fechado INTO periodo_fechado
    FROM public.regras_metas_mecanicos_mensais r
    WHERE r.mes = OLD.mes;
    IF (COALESCE(periodo_fechado, false) OR OLD.mes < mes_atual)
       AND (NULLIF(BTRIM(NEW.motivo_ultima_alteracao), '') IS NULL
         OR NEW.motivo_ultima_alteracao IS NOT DISTINCT FROM OLD.motivo_ultima_alteracao) THEN
      RAISE EXCEPTION 'O mês está encerrado. Informe um motivo novo para registrar a correção.';
    END IF;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT r.fechado INTO periodo_fechado
    FROM public.regras_metas_mecanicos_mensais r
    WHERE r.mes = OLD.mes;
    IF COALESCE(periodo_fechado, false) OR OLD.mes < mes_atual THEN
      RAISE EXCEPTION 'Não é permitido excluir metas de um mês encerrado.';
    END IF;
    RETURN OLD;
  END IF;

  NEW.atualizado_por := COALESCE(auth.uid(), NEW.atualizado_por);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.validar_alteracao_regra_meta_mecanico()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  mes_atual date := date_trunc('month', now() AT TIME ZONE 'America/Recife')::date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.mes < mes_atual
       AND NULLIF(BTRIM(NEW.motivo_ultima_alteracao), '') IS NULL THEN
      RAISE EXCEPTION 'O mês está encerrado. Informe o motivo para criar uma regra retroativa.';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.mes IS DISTINCT FROM OLD.mes THEN
      RAISE EXCEPTION 'Não é permitido alterar o mês de uma regra existente.';
    END IF;
    IF OLD.fechado AND NOT NEW.fechado THEN
      RAISE EXCEPTION 'Não é permitido reabrir um mês fechado por esta operação.';
    END IF;
    IF (OLD.fechado OR OLD.mes < mes_atual)
       AND (NULLIF(BTRIM(NEW.motivo_ultima_alteracao), '') IS NULL
         OR NEW.motivo_ultima_alteracao IS NOT DISTINCT FROM OLD.motivo_ultima_alteracao) THEN
      RAISE EXCEPTION 'O mês está encerrado. Informe um motivo novo para registrar a correção.';
    END IF;
  ELSIF TG_OP = 'DELETE' AND (OLD.fechado OR OLD.mes < mes_atual) THEN
    RAISE EXCEPTION 'Não é permitido excluir as regras de um mês encerrado.';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  NEW.atualizado_por := COALESCE(auth.uid(), NEW.atualizado_por);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS regras_metas_mecanicos_validar ON public.regras_metas_mecanicos_mensais;
CREATE TRIGGER regras_metas_mecanicos_validar
  BEFORE INSERT OR UPDATE OR DELETE ON public.regras_metas_mecanicos_mensais
  FOR EACH ROW EXECUTE FUNCTION public.validar_alteracao_regra_meta_mecanico();

DROP TRIGGER IF EXISTS metas_mecanicos_validar ON public.metas_mecanicos_mensais;
CREATE TRIGGER metas_mecanicos_validar
  BEFORE INSERT OR UPDATE OR DELETE ON public.metas_mecanicos_mensais
  FOR EACH ROW EXECUTE FUNCTION public.validar_alteracao_meta_mecanico();

ALTER TABLE public.regras_metas_mecanicos_mensais ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.metas_mecanicos_mensais ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.regras_metas_mecanicos_mensais TO authenticated;
GRANT ALL ON public.regras_metas_mecanicos_mensais TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.metas_mecanicos_mensais TO authenticated;
GRANT ALL ON public.metas_mecanicos_mensais TO service_role;

DROP POLICY IF EXISTS regras_metas_mecanicos_gerente_all ON public.regras_metas_mecanicos_mensais;
CREATE POLICY regras_metas_mecanicos_gerente_all
  ON public.regras_metas_mecanicos_mensais
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'gerente'))
  WITH CHECK (public.has_role(auth.uid(), 'gerente'));

DROP POLICY IF EXISTS metas_mecanicos_gerente_all ON public.metas_mecanicos_mensais;
CREATE POLICY metas_mecanicos_gerente_all
  ON public.metas_mecanicos_mensais
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'gerente'))
  WITH CHECK (public.has_role(auth.uid(), 'gerente'));

DROP TRIGGER IF EXISTS regras_metas_mecanicos_touch ON public.regras_metas_mecanicos_mensais;
CREATE TRIGGER regras_metas_mecanicos_touch
  BEFORE UPDATE ON public.regras_metas_mecanicos_mensais
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS metas_mecanicos_touch ON public.metas_mecanicos_mensais;
CREATE TRIGGER metas_mecanicos_touch
  BEFORE UPDATE ON public.metas_mecanicos_mensais
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- A função genérica existente só lê app.motivo; para estas duas tabelas o motivo
-- do formulário também fica na linha, então copiamos esse valor à coluna auditada.
CREATE OR REPLACE FUNCTION public.registrar_auditoria_meta_mecanico()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  registro uuid;
  anterior jsonb;
  novo jsonb;
  motivo text;
  ator uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    registro := OLD.id;
    anterior := to_jsonb(OLD);
    motivo := NULLIF(anterior ->> 'motivo_ultima_alteracao', '');
  ELSE
    registro := NEW.id;
    novo := to_jsonb(NEW);
    IF TG_OP = 'UPDATE' THEN
      anterior := to_jsonb(OLD);
    END IF;
    motivo := NULLIF(novo ->> 'motivo_ultima_alteracao', '');
  END IF;

  motivo := COALESCE(NULLIF(current_setting('app.motivo', true), ''), motivo);
  ator := COALESCE(
    auth.uid(),
    NULLIF(COALESCE(novo ->> 'atualizado_por', anterior ->> 'atualizado_por'), '')::uuid
  );
  INSERT INTO public.audit_eventos
    (tabela, registro_id, acao, usuario_id, dados_anteriores, dados_novos, motivo)
  VALUES
    (TG_TABLE_NAME, registro, TG_OP, ator, anterior, novo, motivo);

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS audit_regras_metas_mecanicos_mensais ON public.regras_metas_mecanicos_mensais;
CREATE TRIGGER audit_regras_metas_mecanicos_mensais
  AFTER INSERT OR UPDATE OR DELETE ON public.regras_metas_mecanicos_mensais
  FOR EACH ROW EXECUTE FUNCTION public.registrar_auditoria_meta_mecanico();

DROP TRIGGER IF EXISTS audit_metas_mecanicos_mensais ON public.metas_mecanicos_mensais;
CREATE TRIGGER audit_metas_mecanicos_mensais
  AFTER INSERT OR UPDATE OR DELETE ON public.metas_mecanicos_mensais
  FOR EACH ROW EXECUTE FUNCTION public.registrar_auditoria_meta_mecanico();

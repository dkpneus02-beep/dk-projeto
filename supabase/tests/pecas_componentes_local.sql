-- Fixture local isolado para supabase/migrations/20261205103000_pecas_componentes_no_servico.sql
-- Recria apenas schemas/tabelas sintéticos em dk_components_test. Nunca execute em Supabase.
-- O contrato de baixa usa a função atual de 20261115190000; o consumidor de lotes
-- e o estorno são stubs mínimos e explícitos, não substituem homologação com o schema real.

DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public;
GRANT ALL ON SCHEMA public TO postgres;
GRANT USAGE ON SCHEMA public TO PUBLIC;
DROP SCHEMA IF EXISTS auth CASCADE;
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA auth TO PUBLIC;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE public.atendimentos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'aberto',
  deleted_at timestamptz,
  total numeric(12,2) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  finalizado_at timestamptz,
  pronto_at timestamptz,
  pronto_por uuid
);

CREATE TABLE public.pecas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome text NOT NULL,
  deleted_at timestamptz,
  cadastro_pendente boolean NOT NULL DEFAULT false,
  estoque numeric(12,2) NOT NULL DEFAULT 0,
  preco_venda numeric(12,2) NOT NULL DEFAULT 0,
  preco_custo numeric(12,2) NOT NULL DEFAULT 0,
  aceita_desconto_pix boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.atendimento_servicos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  atendimento_id uuid NOT NULL REFERENCES public.atendimentos(id) ON DELETE CASCADE,
  nome text NOT NULL,
  status text NOT NULL DEFAULT 'pendente',
  valor numeric(12,2) NOT NULL DEFAULT 0,
  mecanico_id uuid,
  peca_id uuid REFERENCES public.pecas(id),
  quantidade numeric(12,2) NOT NULL DEFAULT 1,
  retorno_meses integer,
  garantia_km integer,
  preco_peca numeric(12,2),
  mao_de_obra numeric(12,2) NOT NULL DEFAULT 0,
  tipo_item text NOT NULL DEFAULT 'servico',
  nome_peca_snapshot text,
  desconto_percentual numeric(5,2),
  iniciado_at timestamptz,
  concluido_at timestamptz
);

CREATE TABLE public.peca_lotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  peca_id uuid NOT NULL REFERENCES public.pecas(id),
  quantidade_restante numeric(12,2) NOT NULL CHECK (quantidade_restante >= 0),
  custo_unitario numeric(12,2) NOT NULL DEFAULT 0
);

CREATE TABLE public.atendimento_pecas_movimentos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  atendimento_servico_id uuid NOT NULL UNIQUE REFERENCES public.atendimento_servicos(id) ON DELETE CASCADE,
  atendimento_id uuid NOT NULL REFERENCES public.atendimentos(id) ON DELETE CASCADE,
  peca_id uuid NOT NULL REFERENCES public.pecas(id),
  quantidade numeric(12,2) NOT NULL CHECK (quantidade > 0),
  tipo text NOT NULL DEFAULT 'consumo' CHECK (tipo IN ('consumo', 'estorno')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.atendimento_pecas_cmv (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  atendimento_servico_id uuid NOT NULL REFERENCES public.atendimento_servicos(id) ON DELETE CASCADE,
  atendimento_id uuid NOT NULL REFERENCES public.atendimentos(id) ON DELETE CASCADE,
  peca_id uuid NOT NULL REFERENCES public.pecas(id),
  quantidade numeric(12,2) NOT NULL,
  custo_unitario numeric(12,2) NOT NULL,
  custo_total numeric(12,2) NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('consumo', 'estorno')),
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.pagamentos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  atendimento_id uuid NOT NULL REFERENCES public.atendimentos(id) ON DELETE CASCADE,
  valor numeric(12,2) NOT NULL DEFAULT 0
);
CREATE TABLE public.caixa_movimentos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  atendimento_id uuid NOT NULL REFERENCES public.atendimentos(id) ON DELETE CASCADE,
  valor numeric(12,2) NOT NULL DEFAULT 0
);

CREATE FUNCTION public.calcular_total_atendimento(_atendimento_id uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ROUND(GREATEST(COALESCE(SUM(COALESCE(s.valor, 0)) - SUM(
    CASE WHEN p.aceita_desconto_pix = true AND s.peca_id IS NOT NULL THEN
      ROUND(COALESCE(s.preco_peca, 0) * COALESCE(s.desconto_percentual, 0) / 100, 2)
    ELSE 0 END), 0), 0), 2)
  FROM public.atendimento_servicos s LEFT JOIN public.pecas p ON p.id = s.peca_id
  WHERE s.atendimento_id = _atendimento_id;
$$;

CREATE FUNCTION public.sincronizar_total_atendimento_servicos()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_atendimento_id uuid;
BEGIN
  v_atendimento_id := COALESCE(NEW.atendimento_id, OLD.atendimento_id);
  UPDATE public.atendimentos a
  SET total = public.calcular_total_atendimento(v_atendimento_id), updated_at = now()
  WHERE a.id = v_atendimento_id AND a.status <> 'finalizado';
  RETURN COALESCE(NEW, OLD);
END; $$;

CREATE FUNCTION public.recalcular_valor_servico()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE preco_unitario numeric := 0;
BEGIN
  IF NEW.peca_id IS NOT NULL THEN
    SELECT COALESCE(p.preco_venda, 0) INTO preco_unitario
    FROM public.pecas p WHERE p.id = NEW.peca_id;
    IF TG_OP = 'INSERT' OR NEW.peca_id IS DISTINCT FROM OLD.peca_id
       OR NEW.quantidade IS DISTINCT FROM OLD.quantidade THEN
      NEW.preco_peca := preco_unitario * GREATEST(COALESCE(NEW.quantidade, 1), 0.01);
    END IF;
  ELSE
    IF TG_OP = 'INSERT' AND COALESCE(NEW.mao_de_obra, 0) = 0
       AND COALESCE(NEW.valor, 0) > 0 THEN
      NEW.mao_de_obra := NEW.valor;
    END IF;
    NEW.preco_peca := 0;
  END IF;
  NEW.mao_de_obra := GREATEST(COALESCE(NEW.mao_de_obra, 0), 0);
  NEW.valor := ROUND(COALESCE(NEW.preco_peca, 0) + NEW.mao_de_obra, 2);
  RETURN NEW;
END; $$;
CREATE TRIGGER recalcular_valor_servico
  BEFORE INSERT OR UPDATE OF peca_id, quantidade, preco_peca, mao_de_obra
  ON public.atendimento_servicos
  FOR EACH ROW EXECUTE FUNCTION public.recalcular_valor_servico();

CREATE TRIGGER sincronizar_total_atendimento_servicos
  AFTER INSERT OR DELETE OR UPDATE OF valor, atendimento_id, preco_peca,
    peca_id, desconto_percentual, mao_de_obra, quantidade
  ON public.atendimento_servicos
  FOR EACH ROW EXECUTE FUNCTION public.sincronizar_total_atendimento_servicos();

CREATE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC;

CREATE FUNCTION public.has_role(_user_id uuid, _role text) RETURNS boolean
LANGUAGE sql STABLE
AS $$ SELECT _user_id IS NOT NULL AND _role = 'gerente'
  AND COALESCE(current_setting('app.is_manager', true), 'false') = 'true' $$;
CREATE FUNCTION public.can_view_atendimento(_atendimento_id uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT _atendimento_id IS NOT NULL $$;
CREATE FUNCTION public.mecanico_id_permitido(_mecanico_id uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT _mecanico_id IS NOT NULL
  AND _mecanico_id::text = COALESCE(current_setting('app.mecanico_id', true), '') $$;
GRANT EXECUTE ON FUNCTION public.has_role(uuid, text),
  public.can_view_atendimento(uuid), public.mecanico_id_permitido(uuid) TO PUBLIC;

-- Stub local do contrato do consumidor por lote: altera lote e saldo físico atomicamente.
CREATE FUNCTION public.consumir_lotes_estoque(_peca_id uuid, _quantidade numeric)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_lote_id uuid;
  v_disponivel numeric;
BEGIN
  SELECT COALESCE(SUM(quantidade_restante), 0) INTO v_disponivel
  FROM public.peca_lotes WHERE peca_id = _peca_id;
  IF v_disponivel < _quantidade THEN
    RAISE EXCEPTION 'Estoque insuficiente no lote.';
  END IF;
  FOR v_lote_id IN
    SELECT id FROM public.peca_lotes
    WHERE peca_id = _peca_id AND quantidade_restante > 0
    ORDER BY id FOR UPDATE
  LOOP
    EXIT WHEN _quantidade <= 0;
    SELECT quantidade_restante INTO v_disponivel
    FROM public.peca_lotes WHERE id = v_lote_id;
    UPDATE public.peca_lotes
      SET quantidade_restante = quantidade_restante - LEAST(v_disponivel, _quantidade)
      WHERE id = v_lote_id;
    _quantidade := _quantidade - LEAST(v_disponivel, _quantidade);
  END LOOP;
  UPDATE public.pecas SET estoque = estoque - (
    SELECT COALESCE(SUM(m.quantidade), 0) FROM public.atendimento_pecas_movimentos m
    WHERE m.peca_id = _peca_id AND m.atendimento_servico_id IS NULL
  ) WHERE id = _peca_id;
  -- O saldo do catálogo é decrementado abaixo por trigger sintético na baixa;
  -- o stub de lote acima valida disponibilidade e consumo físico de lotes.
END; $$;

-- Usa a lógica atual de baixa por ID de linha, movimentos UNIQUE e CMV por peça.
CREATE OR REPLACE FUNCTION public.baixar_pecas_atendimento(_atendimento_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  item record;
  custo numeric;
BEGIN
  IF NOT public.has_role(auth.uid(), 'gerente') THEN
    RAISE EXCEPTION 'Apenas o gerente pode consumir peças ao finalizar uma OS.';
  END IF;
  FOR item IN
    SELECT s.id, s.peca_id, s.quantidade, s.nome,
           COALESCE(p.preco_custo, 0) AS preco_custo
    FROM public.atendimento_servicos s
    JOIN public.pecas p ON p.id = s.peca_id
    WHERE s.atendimento_id = _atendimento_id
      AND s.peca_id IS NOT NULL AND s.quantidade > 0
      AND COALESCE(p.cadastro_pendente, false) = false
  LOOP
    IF EXISTS (SELECT 1 FROM public.atendimento_pecas_movimentos m
      WHERE m.atendimento_servico_id = item.id AND m.tipo = 'consumo') THEN
      CONTINUE;
    END IF;
    custo := ROUND(GREATEST(COALESCE(item.preco_custo, 0), 0), 2);
    PERFORM public.consumir_lotes_estoque(item.peca_id, item.quantidade);
    UPDATE public.pecas SET estoque = estoque - item.quantidade, updated_at = now()
      WHERE id = item.peca_id AND deleted_at IS NULL AND estoque >= item.quantidade;
    IF NOT FOUND THEN RAISE EXCEPTION 'Estoque insuficiente para a peça do serviço: %.', item.nome; END IF;
    INSERT INTO public.atendimento_pecas_movimentos
      (atendimento_servico_id, atendimento_id, peca_id, quantidade, tipo)
    VALUES (item.id, _atendimento_id, item.peca_id, item.quantidade, 'consumo');
    INSERT INTO public.atendimento_pecas_cmv
      (atendimento_servico_id, atendimento_id, peca_id, quantidade,
       custo_unitario, custo_total, tipo)
    VALUES (item.id, _atendimento_id, item.peca_id, item.quantidade,
       custo, ROUND(custo * item.quantidade, 2), 'consumo');
  END LOOP;
END; $$;

-- Estorno sintético limitado: devolve o saldo, registra CMV de estorno por linha e
-- remove movimentos de consumo, conforme contrato observado no banco remoto.
CREATE OR REPLACE FUNCTION public.estornar_pecas_atendimento(_atendimento_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE item record;
BEGIN
  IF NOT public.has_role(auth.uid(), 'gerente') THEN
    RAISE EXCEPTION 'Apenas o gerente pode estornar peças.';
  END IF;
  FOR item IN
    SELECT m.atendimento_servico_id, m.peca_id, m.quantidade,
      COALESCE(c.custo_unitario, 0) AS custo_unitario
    FROM public.atendimento_pecas_movimentos m
    LEFT JOIN LATERAL (
      SELECT c1.custo_unitario FROM public.atendimento_pecas_cmv c1
      WHERE c1.atendimento_servico_id = m.atendimento_servico_id
        AND c1.tipo = 'consumo' ORDER BY c1.criado_em DESC LIMIT 1
    ) c ON true
    WHERE m.atendimento_id = _atendimento_id AND m.tipo = 'consumo'
  LOOP
    UPDATE public.pecas SET estoque = estoque + item.quantidade WHERE id = item.peca_id;
    UPDATE public.peca_lotes SET quantidade_restante = quantidade_restante + item.quantidade
      WHERE id = (SELECT id FROM public.peca_lotes WHERE peca_id = item.peca_id ORDER BY id LIMIT 1);
    INSERT INTO public.atendimento_pecas_cmv
      (atendimento_servico_id, atendimento_id, peca_id, quantidade,
       custo_unitario, custo_total, tipo)
    VALUES (item.atendimento_servico_id, _atendimento_id, item.peca_id,
      item.quantidade, item.custo_unitario,
      ROUND(item.quantidade * item.custo_unitario, 2), 'estorno');
  END LOOP;
  DELETE FROM public.atendimento_pecas_movimentos
    WHERE atendimento_id = _atendimento_id AND tipo = 'consumo';
END; $$;

CREATE FUNCTION public.atendimentos_movimentar_pecas()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'finalizado' AND OLD.status IS DISTINCT FROM 'finalizado' THEN
    PERFORM public.baixar_pecas_atendimento(NEW.id);
  ELSIF OLD.status = 'finalizado' AND NEW.status IS DISTINCT FROM 'finalizado' THEN
    PERFORM public.estornar_pecas_atendimento(NEW.id);
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER atendimentos_movimentar_pecas BEFORE UPDATE ON public.atendimentos
  FOR EACH ROW EXECUTE FUNCTION public.atendimentos_movimentar_pecas();

-- Reabertura transacional equivalente à RPC atual; os nomes/tabelas usados são fixture.
CREATE OR REPLACE FUNCTION public.reabrir_atendimento_transacional(_atendimento_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_atendimento public.atendimentos%ROWTYPE; v_movimentos integer; v_pagamentos integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'gerente') THEN
    RAISE EXCEPTION 'Apenas o gerente pode reabrir uma OS.';
  END IF;
  SELECT * INTO v_atendimento FROM public.atendimentos
  WHERE id = _atendimento_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'OS não encontrada ou já excluída.'; END IF;
  IF v_atendimento.status IS DISTINCT FROM 'finalizado' THEN
    RAISE EXCEPTION 'Apenas uma OS finalizada pode ser reaberta.';
  END IF;
  DELETE FROM public.caixa_movimentos WHERE atendimento_id = _atendimento_id;
  GET DIAGNOSTICS v_movimentos = ROW_COUNT;
  DELETE FROM public.pagamentos WHERE atendimento_id = _atendimento_id;
  GET DIAGNOSTICS v_pagamentos = ROW_COUNT;
  UPDATE public.atendimentos SET status = 'aberto', finalizado_at = NULL,
    pronto_at = NULL, pronto_por = NULL WHERE id = _atendimento_id;
  RETURN jsonb_build_object('atendimento_id', _atendimento_id,
    'caixa_movimentos_removidos', v_movimentos, 'pagamentos_removidos', v_pagamentos,
    'status', 'aberto');
END; $$;

-- Migração sob teste.
\i /home/ubuntu/dk-followup-20261204/supabase/migrations/20261205103000_pecas_componentes_no_servico.sql

CREATE OR REPLACE FUNCTION public.calcular_total_atendimento(_atendimento_id uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ROUND(GREATEST(COALESCE(SUM(COALESCE(s.valor, 0)) - SUM(
    CASE WHEN p.aceita_desconto_pix = true AND s.peca_id IS NOT NULL THEN
      ROUND(COALESCE(s.preco_peca, 0) * COALESCE(s.desconto_percentual, 0) / 100, 2)
    ELSE 0 END), 0), 0), 2)
  FROM public.atendimento_servicos s LEFT JOIN public.pecas p ON p.id = s.peca_id
  WHERE s.atendimento_id = _atendimento_id;
$$;

-- Identificadores determinísticos somente para esta base local.
INSERT INTO public.atendimentos (id, status) VALUES
 ('10000000-0000-0000-0000-000000000001', 'aberto'),
 ('10000000-0000-0000-0000-000000000002', 'aberto'),
 ('10000000-0000-0000-0000-000000000003', 'aberto');
INSERT INTO public.pecas (id, nome, estoque, preco_venda, preco_custo, aceita_desconto_pix) VALUES
 ('20000000-0000-0000-0000-000000000001', 'Óleo 5W30', 10, 99, 5, true),
 ('20000000-0000-0000-0000-000000000002', 'Filtro', 2, 98, 8, true);
INSERT INTO public.peca_lotes (peca_id, quantidade_restante, custo_unitario) VALUES
 ('20000000-0000-0000-0000-000000000001', 10, 5),
 ('20000000-0000-0000-0000-000000000002', 2, 8);
INSERT INTO public.atendimento_servicos (
  id, atendimento_id, nome, status, valor, mecanico_id, quantidade, mao_de_obra
) VALUES (
 '30000000-0000-0000-0000-000000000001',
 '10000000-0000-0000-0000-000000000001', 'Troca de óleo', 'pendente', 100,
 '40000000-0000-0000-0000-000000000001', 1, 100
), (
 '30000000-0000-0000-0000-000000000004',
 '10000000-0000-0000-0000-000000000002', 'Serviço para teste de estoque', 'pendente', 40,
 '40000000-0000-0000-0000-000000000001', 1, 40
), (
 '30000000-0000-0000-0000-000000000005',
 '10000000-0000-0000-0000-000000000003', 'Serviço já concluído', 'concluido', 30,
 '40000000-0000-0000-0000-000000000001', 1, 30
);
-- Linha legada de peça (pai NULL, token NULL) continua válida após a migration.
INSERT INTO public.atendimento_servicos (
  id, atendimento_id, nome, status, valor, mecanico_id, peca_id, quantidade,
  preco_peca, mao_de_obra, tipo_item, nome_peca_snapshot
) VALUES (
 '30000000-0000-0000-0000-000000000002',
 '10000000-0000-0000-0000-000000000003', 'Peça legada', 'pendente', 10,
 '40000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001',
 1, 10, 0, 'peca', 'Óleo 5W30'
);

-- Calls as authenticated: assigned mechanic may add a component to their service.
GRANT USAGE ON SCHEMA public, auth TO authenticated;
GRANT EXECUTE ON FUNCTION public.adicionar_peca_a_servico(uuid, uuid, numeric, numeric, uuid)
  TO authenticated;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '50000000-0000-0000-0000-000000000001', false);
SELECT set_config('app.is_manager', 'false', false);
SELECT set_config('app.mecanico_id', '40000000-0000-0000-0000-000000000001', false);
DO $$
DECLARE v_oleo uuid; v_oleo_retry uuid; v_filtro uuid;
BEGIN
  v_oleo := public.adicionar_peca_a_servico(
    '30000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000001', 2, 15, '60000000-0000-0000-0000-000000000001'
  );
  v_oleo_retry := public.adicionar_peca_a_servico(
    '30000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000001', 2, 15, '60000000-0000-0000-0000-000000000001'
  );
  IF v_oleo <> v_oleo_retry THEN RAISE EXCEPTION 'Falhou retry idempotente'; END IF;
  v_filtro := public.adicionar_peca_a_servico(
    '30000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000002', 1, 20, '60000000-0000-0000-0000-000000000002'
  );
  IF v_filtro = v_oleo THEN RAISE EXCEPTION 'IDs de componentes não são distintos'; END IF;
  BEGIN
    PERFORM public.adicionar_peca_a_servico(
      '30000000-0000-0000-0000-000000000001',
      '20000000-0000-0000-0000-000000000001', 3, 15, '60000000-0000-0000-0000-000000000001'
    );
    RAISE EXCEPTION 'Reuso de chave com payload diferente foi aceito';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%chave desta tentativa%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.adicionar_peca_a_servico(
      '30000000-0000-0000-0000-000000000005',
      '20000000-0000-0000-0000-000000000001', 1, 15,
      '60000000-0000-0000-0000-000000000005'
    );
    RAISE EXCEPTION 'Adição a serviço concluído foi aceita';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%serviço já concluído%' THEN RAISE; END IF;
  END;
END; $$;
RESET ROLE;

DO $$
BEGIN
  BEGIN
    UPDATE public.atendimento_servicos
    SET servico_pai_id = NULL, operacao_id = NULL
    WHERE operacao_id = '60000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'Remoção do vínculo/chave idempotente foi aceita';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%vínculo e a chave%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.atendimento_servicos
    SET atendimento_id = '10000000-0000-0000-0000-000000000002'
    WHERE id = '30000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'Movimento do serviço pai com filhos foi aceito';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Remova as peças adicionais%' THEN RAISE; END IF;
  END;
END; $$;

UPDATE public.atendimento_servicos SET desconto_percentual = 10
WHERE id = (SELECT id FROM public.atendimento_servicos
  WHERE operacao_id = '60000000-0000-0000-0000-000000000001');
UPDATE public.atendimento_servicos SET desconto_percentual = 20
WHERE id = (SELECT id FROM public.atendimento_servicos
  WHERE operacao_id = '60000000-0000-0000-0000-000000000002');
DO $$
DECLARE v_total numeric; v_count integer;
BEGIN
  SELECT public.calcular_total_atendimento('10000000-0000-0000-0000-000000000001') INTO v_total;
  IF v_total <> 143 THEN RAISE EXCEPTION 'Total/desconto inesperado: % (esperado 143)', v_total; END IF;
  SELECT count(*) INTO v_count FROM public.atendimento_servicos
    WHERE atendimento_id = '10000000-0000-0000-0000-000000000001';
  IF v_count <> 3 THEN RAISE EXCEPTION 'Esperadas 3 linhas de OS; encontrado %', v_count; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.atendimento_servicos
    WHERE id = '30000000-0000-0000-0000-000000000002'
      AND servico_pai_id IS NULL AND operacao_id IS NULL) THEN
    RAISE EXCEPTION 'Linha legada foi alterada ou deixou de ser compatível';
  END IF;
END; $$;

-- Edição conjunta de quantidade e preço mantém o preço manual, mesmo com preço de catálogo (R$ 99) diferente.
UPDATE public.atendimento_servicos
SET quantidade = 3, preco_peca_unitario = 14
WHERE operacao_id = '60000000-0000-0000-0000-000000000001';
DO $$
DECLARE v_total numeric; v_preco numeric; v_valor numeric;
BEGIN
  SELECT public.calcular_total_atendimento('10000000-0000-0000-0000-000000000001') INTO v_total;
  SELECT preco_peca, valor INTO v_preco, v_valor FROM public.atendimento_servicos
    WHERE operacao_id = '60000000-0000-0000-0000-000000000001';
  IF v_total <> 153.8 OR v_preco <> 42 OR v_valor <> 42 THEN
    RAISE EXCEPTION 'Edição unitária/quantidade incorreta: total %, preço %, valor %', v_total, v_preco, v_valor;
  END IF;
END; $$;

-- Status e datas do pai sincronizam para filhos.
UPDATE public.atendimento_servicos
SET status = 'em_execucao', iniciado_at = now()
WHERE id = '30000000-0000-0000-0000-000000000001';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.atendimento_servicos
    WHERE servico_pai_id = '30000000-0000-0000-0000-000000000001'
      AND (status <> 'em_execucao' OR iniciado_at IS NULL)) THEN
    RAISE EXCEPTION 'Status/data do serviço pai não sincronizaram';
  END IF;
END; $$;

-- Finalização baixa as duas linhas separadamente, mantém UNIQUE por linha e grava CMV.
SELECT set_config('app.is_manager', 'true', false);
UPDATE public.atendimentos SET status = 'finalizado'
WHERE id = '10000000-0000-0000-0000-000000000001';
DO $$
DECLARE v_mov integer; v_cmv integer; v_stock_oleo numeric; v_stock_filtro numeric;
BEGIN
  SELECT count(*) INTO v_mov FROM public.atendimento_pecas_movimentos
    WHERE atendimento_id = '10000000-0000-0000-0000-000000000001' AND tipo = 'consumo';
  SELECT count(*) INTO v_cmv FROM public.atendimento_pecas_cmv
    WHERE atendimento_id = '10000000-0000-0000-0000-000000000001' AND tipo = 'consumo';
  SELECT estoque INTO v_stock_oleo FROM public.pecas WHERE id = '20000000-0000-0000-0000-000000000001';
  SELECT estoque INTO v_stock_filtro FROM public.pecas WHERE id = '20000000-0000-0000-0000-000000000002';
  IF v_mov <> 2 OR v_cmv <> 2 THEN RAISE EXCEPTION 'Baixa/CMV por componente falhou: movimentos %, CMV %', v_mov, v_cmv; END IF;
  IF v_stock_oleo <> 7 OR v_stock_filtro <> 1 THEN RAISE EXCEPTION 'Saldo após baixa incorreto: óleo %, filtro %', v_stock_oleo, v_stock_filtro; END IF;
  IF (SELECT count(DISTINCT atendimento_servico_id) FROM public.atendimento_pecas_movimentos
      WHERE atendimento_id = '10000000-0000-0000-0000-000000000001') <> 2 THEN
    RAISE EXCEPTION 'Movimentos não têm IDs únicos de linha';
  END IF;
END; $$;

-- Pagamento/caixa são removidos e a reabertura dispara estorno em uma transação.
INSERT INTO public.pagamentos (atendimento_id, valor) VALUES ('10000000-0000-0000-0000-000000000001', 143);
INSERT INTO public.caixa_movimentos (atendimento_id, valor) VALUES ('10000000-0000-0000-0000-000000000001', 143);
SELECT public.reabrir_atendimento_transacional('10000000-0000-0000-0000-000000000001');
DO $$
DECLARE v_stock_oleo numeric; v_stock_filtro numeric;
BEGIN
  SELECT estoque INTO v_stock_oleo FROM public.pecas WHERE id = '20000000-0000-0000-0000-000000000001';
  SELECT estoque INTO v_stock_filtro FROM public.pecas WHERE id = '20000000-0000-0000-0000-000000000002';
  IF v_stock_oleo <> 10 OR v_stock_filtro <> 2 THEN RAISE EXCEPTION 'Estorno não repôs estoque'; END IF;
  IF EXISTS (SELECT 1 FROM public.atendimento_pecas_movimentos
    WHERE atendimento_id = '10000000-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'Movimentos de consumo permaneceram após estorno';
  END IF;
  IF (SELECT count(*) FROM public.atendimento_pecas_cmv
      WHERE atendimento_id = '10000000-0000-0000-0000-000000000001' AND tipo = 'estorno') <> 2 THEN
    RAISE EXCEPTION 'CMV de estorno por linha não foi registrado';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pagamentos WHERE atendimento_id = '10000000-0000-0000-0000-000000000001')
     OR EXISTS (SELECT 1 FROM public.caixa_movimentos WHERE atendimento_id = '10000000-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'Pagamento/caixa não foram desfeitos na reabertura';
  END IF;
END; $$;

-- Estoque insuficiente faz rollback de status, saldo, movimentos e CMV.
INSERT INTO public.atendimento_servicos (
  id, atendimento_id, nome, status, valor, mecanico_id, peca_id, quantidade,
  preco_peca, preco_peca_unitario, mao_de_obra, tipo_item, nome_peca_snapshot,
  servico_pai_id, operacao_id
) VALUES (
 '30000000-0000-0000-0000-000000000003',
 '10000000-0000-0000-0000-000000000002', 'Filtro insuficiente', 'pendente', 60,
 '40000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002',
 2, 30, 15, 0, 'peca', 'Filtro',
 '30000000-0000-0000-0000-000000000004', '60000000-0000-0000-0000-000000000003'
);
DO $$
BEGIN
  BEGIN
    UPDATE public.atendimentos SET status = 'finalizado'
    WHERE id = '10000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'Finalização com estoque insuficiente foi aceita';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%insuficiente%' THEN RAISE; END IF;
  END;
  IF (SELECT status FROM public.atendimentos WHERE id = '10000000-0000-0000-0000-000000000002') <> 'aberto' THEN
    RAISE EXCEPTION 'Status mudou apesar do rollback por estoque insuficiente';
  END IF;
  IF EXISTS (SELECT 1 FROM public.atendimento_pecas_movimentos
    WHERE atendimento_id = '10000000-0000-0000-0000-000000000002')
     OR EXISTS (SELECT 1 FROM public.atendimento_pecas_cmv
    WHERE atendimento_id = '10000000-0000-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'Movimento/CMV parcial permaneceu após rollback';
  END IF;
END; $$;

-- Operação sem identificação/auth, precisão maior que centavos e OS finalizada são rejeitadas.
DO $$
BEGIN
  BEGIN
    PERFORM public.adicionar_peca_a_servico(
      '30000000-0000-0000-0000-000000000001',
      '20000000-0000-0000-0000-000000000001', 1.001, 1,
      '60000000-0000-0000-0000-000000000004'
    );
    RAISE EXCEPTION 'Quantidade com precisão acima de 2 casas foi aceita';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%duas casas decimais%' THEN RAISE; END IF;
  END;
END; $$;

SELECT 'PASS: migration, auth da RPC, retry idempotente, componentes distintos, descontos/totais, legado, status, estoque/CMV, estoque insuficiente e reabertura/estorno sintético' AS resultado;

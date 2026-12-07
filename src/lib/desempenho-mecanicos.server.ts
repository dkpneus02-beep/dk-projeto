import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";
import {
  calcularDesempenhoMecanicos,
  type AtendimentoDesempenho,
  type ServicoDesempenho,
} from "@/lib/desempenho-mecanicos";

const mesSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mês inválido.");
const motivoSchema = z.string().trim().max(500).optional();
const percentualBonusSchema = z
  .number()
  .finite()
  .min(0)
  .max(100)
  .refine(
    (valor) => Math.abs(valor * 1000 - Math.round(valor * 1000)) < 1e-7,
    "A taxa aceita no máximo três casas decimais.",
  );
const valorMoedaSchema = z
  .number()
  .finite()
  .min(0)
  .max(9_999_999_999.99)
  .refine(
    (valor) => Math.abs(valor * 100 - Math.round(valor * 100)) < 1e-7,
    "O valor aceita no máximo duas casas decimais.",
  );

async function usuarioEhGerente(supabase: SupabaseClient<Database>, userId: string) {
  const { data, error } = await supabase.rpc("has_role", {
    _user_id: userId,
    _role: "gerente",
  });
  if (error) throw new Error("Não foi possível validar a permissão de gerente.");
  return data;
}

async function exigirGerente(supabase: SupabaseClient<Database>, userId: string) {
  if (!(await usuarioEhGerente(supabase, userId))) {
    throw new Error("Apenas o gerente pode acessar metas e desempenho da equipe.");
  }
}

const dataIsoSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, "Data inválida.");

function primeiroDiaDoMes(mes: string) {
  return `${mes}-01`;
}

function mesAtualOficina() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Recife",
    year: "numeric",
    month: "2-digit",
  }).format(new Date());
}

async function carregarPaginas<T>(
  consultar: (inicio: number, fim: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  limite: number,
  mensagemErro: string,
) {
  const registros: T[] = [];
  const tamanhoPagina = 500;
  for (let inicio = 0; ; inicio += tamanhoPagina) {
    const { data, error } = await consultar(inicio, inicio + tamanhoPagina - 1);
    if (error) throw new Error(mensagemErro);
    registros.push(...(data ?? []));
    if (registros.length > limite) {
      throw new Error("A consulta excedeu o limite seguro de registros; reduza o período.");
    }
    if (!data || data.length < tamanhoPagina) return registros;
  }
}

function proximoMes(mes: string) {
  const data = new Date(`${mes}-01T00:00:00.000Z`);
  data.setUTCMonth(data.getUTCMonth() + 1);
  return `${data.getUTCFullYear()}-${String(data.getUTCMonth() + 1).padStart(2, "0")}`;
}

function mesesNoIntervalo(inicio: string, fim: string) {
  const meses: string[] = [];
  let atual = inicio.slice(0, 7);
  const ultimo = fim.slice(0, 7);
  while (atual <= ultimo) {
    meses.push(atual);
    atual = proximoMes(atual);
  }
  return meses;
}

function meiaNoiteRecifeUtc(data: string) {
  return new Date(`${data}T00:00:00-03:00`).toISOString();
}

export const carregarConfiguracaoMetas = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ mes: mesSchema }).parse(input))
  .handler(async ({ data, context }) => {
    await exigirGerente(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const primeiroDia = `${data.mes}-01`;

    const [mecanicos, regraResult, metasRegistros] = await Promise.all([
      carregarPaginas(
        (inicio, fim) =>
          supabaseAdmin
            .from("mecanicos")
            .select("id,nome,ativo,deleted_at,mostrar_desempenho")
            .eq("ativo", true)
            .is("deleted_at", null)
            .order("nome")
            .order("id")
            .range(inicio, fim),
        10_000,
        "Não foi possível carregar a equipe.",
      ),
      supabaseAdmin
        .from("regras_metas_mecanicos_mensais")
        .select(
          "mes,incluir_pecas,percentual_bonus,tipo_bonus,valor_bonus_fixo,fechado,motivo_ultima_alteracao",
        )
        .eq("mes", primeiroDia)
        .maybeSingle(),
      carregarPaginas(
        (inicio, fim) =>
          supabaseAdmin
            .from("metas_mecanicos_mensais")
            .select("mecanico_id,meta_valor,motivo_ultima_alteracao")
            .eq("mes", primeiroDia)
            .order("mecanico_id")
            .range(inicio, fim),
        10_000,
        "Não foi possível carregar as metas deste mês.",
      ),
    ]);

    if (regraResult.error) throw new Error("Não foi possível carregar as metas deste mês.");

    const metas = Object.fromEntries(
      metasRegistros.map((linha) => [linha.mecanico_id, linha.meta_valor]),
    );

    return {
      mes: data.mes,
      regra: regraResult.data ?? {
        mes: primeiroDia,
        incluir_pecas: false,
        percentual_bonus: null,
        tipo_bonus: "percentual_excedente",
        valor_bonus_fixo: null,
        fechado: false,
        motivo_ultima_alteracao: null,
      },
      mecanicos,
      metas,
    };
  });

export const salvarRegraMensal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        mes: mesSchema,
        incluirPecas: z.boolean(),
        tipoBonus: z.enum(["percentual_excedente", "valor_fixo"]),
        percentualBonus: percentualBonusSchema.nullable(),
        valorBonusFixo: valorMoedaSchema.nullable(),
        motivo: motivoSchema,
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await exigirGerente(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: regra, error } = await supabaseAdmin
      .from("regras_metas_mecanicos_mensais")
      .upsert(
        {
          mes: `${data.mes}-01`,
          incluir_pecas: data.incluirPecas,
          tipo_bonus: data.tipoBonus,
          percentual_bonus: data.tipoBonus === "percentual_excedente" ? data.percentualBonus : null,
          valor_bonus_fixo:
            data.tipoBonus === "valor_fixo" && data.valorBonusFixo !== null
              ? Math.round(data.valorBonusFixo * 100) / 100
              : null,
          atualizado_por: context.userId,
          motivo_ultima_alteracao: data.motivo?.trim() || null,
        },
        { onConflict: "mes" },
      )
      .select(
        "mes,incluir_pecas,percentual_bonus,tipo_bonus,valor_bonus_fixo,fechado,motivo_ultima_alteracao",
      )
      .single();

    if (error) throw new Error(error.message);
    return regra;
  });

export const salvarMetaMensal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        mes: mesSchema,
        mecanicoId: z.string().uuid(),
        valor: valorMoedaSchema,
        motivo: motivoSchema,
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await exigirGerente(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const primeiroDia = `${data.mes}-01`;

    const { data: regraExistente, error: regraLeituraErro } = await supabaseAdmin
      .from("regras_metas_mecanicos_mensais")
      .select("mes")
      .eq("mes", primeiroDia)
      .maybeSingle();
    if (regraLeituraErro) throw new Error(regraLeituraErro.message);

    if (!regraExistente) {
      const { error: criarRegraErro } = await supabaseAdmin
        .from("regras_metas_mecanicos_mensais")
        .insert({
          mes: primeiroDia,
          incluir_pecas: false,
          percentual_bonus: null,
          atualizado_por: context.userId,
          motivo_ultima_alteracao: data.motivo?.trim() || null,
        });
      if (criarRegraErro) throw new Error(criarRegraErro.message);
    }

    const { data: meta, error } = await supabaseAdmin
      .from("metas_mecanicos_mensais")
      .upsert(
        {
          mecanico_id: data.mecanicoId,
          mes: primeiroDia,
          meta_valor: Math.round(data.valor * 100) / 100,
          atualizado_por: context.userId,
          motivo_ultima_alteracao: data.motivo?.trim() || null,
        },
        { onConflict: "mecanico_id,mes" },
      )
      .select("mecanico_id,mes,meta_valor,motivo_ultima_alteracao")
      .single();

    if (error) throw new Error(error.message);
    return meta;
  });

export const alterarVisibilidadeDesempenho = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({ mecanicoId: z.string().uuid(), mostrar: z.boolean() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await exigirGerente(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: mecanico, error } = await supabaseAdmin
      .from("mecanicos")
      .update({ mostrar_desempenho: data.mostrar })
      .eq("id", data.mecanicoId)
      .is("deleted_at", null)
      .select("id,mostrar_desempenho")
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!mecanico) throw new Error("Mecânico não encontrado ou removido.");
    return mecanico;
  });

export const carregarDesempenhoMecanicos = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        inicio: dataIsoSchema,
        fim: dataIsoSchema,
        mecanicoId: z.string().uuid().optional(),
      })
      .superRefine((value, ctx) => {
        const inicio = Date.parse(`${value.inicio}T00:00:00Z`);
        const fim = Date.parse(`${value.fim}T00:00:00Z`);
        if (fim < inicio) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["fim"],
            message: "O fim precisa ser posterior ao início.",
          });
        }
        if (fim - inicio > 366 * 24 * 60 * 60 * 1000) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["fim"],
            message: "Consulte no máximo 367 dias por vez.",
          });
        }
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const gerente = await usuarioEhGerente(context.supabase, context.userId);
    if (!gerente && data.mecanicoId) {
      throw new Error("A conta de mecânico só pode consultar o próprio desempenho.");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let mecanicoAlvoId = data.mecanicoId;
    let mecanicoProprio: { id: string; nome: string | null; ativo: boolean } | null = null;

    if (!gerente) {
      const { data: vinculo, error: vinculoError } = await supabaseAdmin
        .from("mecanicos")
        .select("id,nome,ativo,deleted_at,mostrar_desempenho")
        .eq("user_id", context.userId)
        .eq("ativo", true)
        .is("deleted_at", null)
        .maybeSingle();
      if (vinculoError) throw new Error("Não foi possível validar o vínculo do mecânico.");
      if (!vinculo || !vinculo.mostrar_desempenho) {
        throw new Error("O desempenho próprio não está habilitado para esta conta.");
      }
      mecanicoAlvoId = vinculo.id;
      mecanicoProprio = { id: vinculo.id, nome: vinculo.nome, ativo: vinculo.ativo };
    }

    const meses = mesesNoIntervalo(data.inicio, data.fim);
    const inicioCompleto = meiaNoiteRecifeUtc(primeiroDiaDoMes(meses[0]!));
    const fimCompleto = meiaNoiteRecifeUtc(primeiroDiaDoMes(proximoMes(meses[meses.length - 1]!)));
    const maxRegistros = 5000;
    const atendimentos = (await carregarPaginas(
      (inicio, fim) =>
        supabaseAdmin
          .from("atendimentos")
          .select("id,numero,status,finalizado_at,deleted_at,desconto,desconto_balcao")
          .eq("status", "finalizado")
          .is("deleted_at", null)
          .gte("finalizado_at", inicioCompleto)
          .lt("finalizado_at", fimCompleto)
          .order("finalizado_at")
          .order("id")
          .range(inicio, fim),
      maxRegistros,
      "O período contém muitos registros. Reduza o intervalo da consulta.",
    )) as AtendimentoDesempenho[];

    const servicos: ServicoDesempenho[] = [];
    const idsAtendimento = atendimentos.map((atendimento) => atendimento.id);
    for (let inicioIds = 0; inicioIds < idsAtendimento.length; inicioIds += 500) {
      const ids = idsAtendimento.slice(inicioIds, inicioIds + 500);
      const servicosPagina = await carregarPaginas(
        (inicio, fim) =>
          supabaseAdmin
            .from("atendimento_servicos")
            .select(
              "id,atendimento_id,mecanico_id,nome,status,tipo_item,servico_pai_id,peca_id,valor,preco_peca,mao_de_obra,desconto_percentual",
            )
            .in("atendimento_id", ids)
            .order("atendimento_id")
            .order("id")
            .range(inicio, fim),
        maxRegistros,
        "O período contém muitos serviços. Reduza o intervalo da consulta.",
      );
      servicos.push(...(servicosPagina as ServicoDesempenho[]));
      if (servicos.length > maxRegistros) {
        throw new Error("O período contém muitos serviços. Reduza o intervalo da consulta.");
      }
    }

    const primeiroDiaMeses = meses.map(primeiroDiaDoMes);
    const [regrasResult, metas] = await Promise.all([
      supabaseAdmin
        .from("regras_metas_mecanicos_mensais")
        .select("mes,incluir_pecas,percentual_bonus,tipo_bonus,valor_bonus_fixo")
        .in("mes", primeiroDiaMeses)
        .limit(24),
      carregarPaginas(
        (inicio, fim) =>
          supabaseAdmin
            .from("metas_mecanicos_mensais")
            .select("mecanico_id,mes,meta_valor")
            .in("mes", primeiroDiaMeses)
            .order("mes")
            .order("mecanico_id")
            .range(inicio, fim),
        50_000,
        "O período contém muitas metas para uma consulta segura.",
      ),
    ]);
    if (regrasResult.error) {
      throw new Error("Não foi possível carregar as configurações do desempenho.");
    }

    let mecanicos: { id: string; nome: string | null; ativo: boolean }[];
    if (gerente) {
      const listaMecanicos = await carregarPaginas(
        (inicio, fim) => {
          let query = supabaseAdmin
            .from("mecanicos")
            .select("id,nome,ativo,deleted_at")
            .eq("ativo", true)
            .is("deleted_at", null)
            .order("nome")
            .order("id");
          if (mecanicoAlvoId) query = query.eq("id", mecanicoAlvoId);
          return query.range(inicio, fim);
        },
        10_000,
        "Não foi possível carregar a equipe para o relatório.",
      );
      mecanicos = listaMecanicos.map((mecanico) => ({
        id: mecanico.id,
        nome: mecanico.nome,
        ativo: mecanico.ativo,
      }));
      if (mecanicoAlvoId && mecanicos.length === 0) throw new Error("Mecânico não encontrado.");
    } else {
      mecanicos = mecanicoProprio ? [mecanicoProprio] : [];
    }

    const mecanicoIds = new Set(mecanicos.map((mecanico) => mecanico.id));
    const metasCentavos = new Map<string, number>();
    for (const meta of metas) {
      if (mecanicoIds.has(meta.mecanico_id)) {
        metasCentavos.set(
          `${meta.mecanico_id}:${meta.mes.slice(0, 7)}`,
          Math.round(Number(meta.meta_valor) * 100),
        );
      }
    }
    const regrasPorMes = new Map(
      (regrasResult.data ?? []).map((regra) => [
        regra.mes.slice(0, 7),
        {
          incluirPecas: regra.incluir_pecas,
          percentualBonus: regra.percentual_bonus === null ? null : Number(regra.percentual_bonus),
          tipoBonus: regra.tipo_bonus,
          valorBonusFixoCentavos:
            regra.valor_bonus_fixo === null
              ? null
              : Math.round(Number(regra.valor_bonus_fixo) * 100),
        },
      ]),
    );
    const apuracao = calcularDesempenhoMecanicos({
      atendimentos,
      servicos,
      metasCentavos,
      regrasPorMes,
    });
    const inicioLocal = data.inicio;
    const fimLocal = data.fim;
    const resultados = mecanicos.map((mecanico) => {
      const linhasCompletas = apuracao.get(mecanico.id)?.linhas ?? [];
      const totalPorMes = new Map<string, number>();
      for (const linha of linhasCompletas) {
        totalPorMes.set(
          linha.mesLocal,
          (totalPorMes.get(linha.mesLocal) ?? 0) + linha.valorBaseCentavos,
        );
      }
      const mesesDetalhados = meses.map((mes) => {
        const totalCentavos = totalPorMes.get(mes) ?? 0;
        const metaCentavos = metasCentavos.get(`${mecanico.id}:${mes}`) ?? null;
        const percentualBonus = regrasPorMes.get(mes)?.percentualBonus ?? null;
        const regraMes = regrasPorMes.get(mes);
        const valorBonusFixoCentavos = regraMes?.valorBonusFixoCentavos ?? null;
        const tipoBonus = regraMes?.tipoBonus ?? "percentual_excedente";
        const bonusCentavos =
          metaCentavos === null
            ? null
            : tipoBonus === "valor_fixo"
              ? valorBonusFixoCentavos === null
                ? null
                : totalCentavos >= metaCentavos
                  ? valorBonusFixoCentavos
                  : 0
              : percentualBonus === null
                ? null
                : Math.round((Math.max(totalCentavos - metaCentavos, 0) * percentualBonus) / 100);
        return {
          mes,
          totalCentavos,
          metaCentavos,
          tipoBonus,
          percentualBonus,
          valorBonusFixoCentavos,
          bonusCentavos,
          incluirPecas: regrasPorMes.get(mes)?.incluirPecas ?? false,
        };
      });
      const linhas = linhasCompletas
        .filter((linha) => linha.diaLocal >= inicioLocal && linha.diaLocal <= fimLocal)
        .map((linha) => ({
          numeroOs: linha.numeroOs,
          servico: linha.servico,
          dia: linha.diaLocal,
          mes: linha.mesLocal,
          valorCentavos: linha.valorBaseCentavos,
        }));
      return {
        mecanicoId: mecanico.id,
        nome: mecanico.nome ?? "Mecânico sem nome",
        ativo: mecanico.ativo,
        totalPeriodoCentavos: linhas.reduce((total, linha) => total + linha.valorCentavos, 0),
        meses: mesesDetalhados,
        linhas,
      };
    });

    let servicosSemMecanico = 0;
    if (gerente && !mecanicoAlvoId) {
      const datasPorOs = new Map(
        atendimentos.map((atendimento) => [
          atendimento.id,
          atendimento.finalizado_at
            ? new Intl.DateTimeFormat("en-CA", {
                timeZone: "America/Recife",
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
              }).format(new Date(atendimento.finalizado_at))
            : "",
        ]),
      );
      servicosSemMecanico = servicos.filter((servico) => {
        const dia = datasPorOs.get(servico.atendimento_id) ?? "";
        return (
          servico.status === "concluido" &&
          !servico.mecanico_id &&
          dia >= inicioLocal &&
          dia <= fimLocal
        );
      }).length;
    }

    return {
      periodo: { inicio: data.inicio, fim: data.fim },
      resultados,
      servicosSemMecanico: gerente ? servicosSemMecanico : undefined,
      ordensNoIntervaloCompleto: gerente ? atendimentos.length : undefined,
    };
  });

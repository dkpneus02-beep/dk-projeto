export type RegraDesempenho = {
  incluirPecas: boolean;
  percentualBonus: number | null;
  tipoBonus?: "percentual_excedente" | "valor_fixo";
  valorBonusFixoCentavos?: number | null;
};

export type AtendimentoDesempenho = {
  id: string;
  numero: number;
  status: string;
  finalizado_at: string | null;
  deleted_at: string | null;
  desconto: number | string | null;
  desconto_balcao: number | string | null;
};

export type ServicoDesempenho = {
  id: string;
  atendimento_id: string;
  mecanico_id: string | null;
  nome: string;
  status: string;
  servico_pai_id?: string | null;
  tipo_item?: string | null;
  peca_id?: string | null;
  valor: number | string | null;
  preco_peca: number | string | null;
  mao_de_obra: number | string | null;
  desconto_percentual: number | string | null;
};

export type LinhaDesempenho = {
  atendimentoId: string;
  numeroOs: number;
  servicoId: string;
  servico: string;
  mecanicoId: string;
  finalizadoAt: string;
  diaLocal: string;
  mesLocal: string;
  valorBaseCentavos: number;
};

export type ResultadoMecanico = {
  mecanicoId: string;
  totalCentavos: number;
  bonusCentavos: number | null;
  bonusPorMes: Record<string, number | null>;
  linhas: LinhaDesempenho[];
};

const ZONA_OFICINA = "America/Recife";

function centavos(valor: number | string | null | undefined): number {
  const n = Number(valor ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Math.sign(n) * Number.EPSILON) * 100);
}

function limitar(valor: number, minimo: number, maximo: number): number {
  return Math.min(Math.max(valor, minimo), maximo);
}

function dataLocalIso(valor: string): string {
  const data = new Date(valor);
  if (Number.isNaN(data.getTime())) throw new Error(`Data inválida na apuração: ${valor}`);
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: ZONA_OFICINA,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(data);
  const p = Object.fromEntries(partes.map((item) => [item.type, item.value])) as Record<
    string,
    string
  >;
  return `${p["year"]}-${p["month"]}-${p["day"]}`;
}

/**
 * Calcula valores reconhecidos para meta. Não consulta nem altera o Caixa.
 * Só considera OS finalizadas, não excluídas, e linhas de serviço concluídas.
 * O desconto total da OS é rateado proporcionalmente entre todas as linhas,
 * não apenas as que estão atribuídas ao mecânico filtrado.
 */
export function calcularDesempenhoMecanicos(args: {
  atendimentos: AtendimentoDesempenho[];
  servicos: ServicoDesempenho[];
  /** Chave `${mecanicoId}:${YYYY-MM}` para cada meta mensal. */
  metasCentavos: ReadonlyMap<string, number>;
  regrasPorMes: ReadonlyMap<string, RegraDesempenho>;
}): Map<string, ResultadoMecanico> {
  const osElegiveis = new Map(
    args.atendimentos
      .filter((os) => os.status === "finalizado" && os.deleted_at === null && !!os.finalizado_at)
      .map((os) => [os.id, os]),
  );
  const servicosPorOs = new Map<string, ServicoDesempenho[]>();
  for (const servico of args.servicos) {
    if (!osElegiveis.has(servico.atendimento_id)) continue;
    const grupo = servicosPorOs.get(servico.atendimento_id) ?? [];
    grupo.push(servico);
    servicosPorOs.set(servico.atendimento_id, grupo);
  }

  const resultado = new Map<string, ResultadoMecanico>();
  for (const [atendimentoId, grupo] of servicosPorOs) {
    const os = osElegiveis.get(atendimentoId)!;
    const finalizadoAt = os.finalizado_at!;
    const diaLocal = dataLocalIso(finalizadoAt);
    const mesLocal = diaLocal.slice(0, 7);
    const regra = args.regrasPorMes.get(mesLocal) ?? {
      incluirPecas: false,
      percentualBonus: null,
      tipoBonus: "percentual_excedente" as const,
      valorBonusFixoCentavos: null,
    };
    const base = grupo
      .map((servico) => {
        const valorCentavos = Math.max(centavos(servico.valor), 0);
        const pecaCentavos = Math.max(centavos(servico.preco_peca), 0);
        const maoDeObraCentavos = Math.max(centavos(servico.mao_de_obra), 0);
        const descontoPercentual = limitar(Number(servico.desconto_percentual ?? 0), 0, 100);
        const descontoPecaCentavos =
          (servico.peca_id || servico.tipo_item === "peca") && descontoPercentual > 0
            ? limitar(Math.round((pecaCentavos * descontoPercentual) / 100), 0, pecaCentavos)
            : 0;
        const valorLiquidoLinha = limitar(valorCentavos - descontoPecaCentavos, 0, valorCentavos);
        const maoDeObraBase =
          maoDeObraCentavos === 0 && !servico.peca_id && servico.tipo_item !== "peca"
            ? valorCentavos
            : maoDeObraCentavos;
        const maoDeObraAposDescontoPeca = limitar(maoDeObraBase, 0, valorLiquidoLinha);
        return {
          servico,
          valorLiquidoLinha,
          maoDeObraCentavos: maoDeObraAposDescontoPeca,
          descontoGeralCentavos: 0,
        };
      })
      .sort((a, b) => a.servico.id.localeCompare(b.servico.id));

    const totalLiquidoItens = base.reduce((total, linha) => total + linha.valorLiquidoLinha, 0);
    const somaDescontoPorPeca = grupo.reduce((total, servico) => {
      const pecaCentavos = Math.max(centavos(servico.preco_peca), 0);
      const descontoPercentual = limitar(Number(servico.desconto_percentual ?? 0), 0, 100);
      return (
        total +
        ((servico.peca_id || servico.tipo_item === "peca") && descontoPercentual > 0
          ? limitar(Math.round((pecaCentavos * descontoPercentual) / 100), 0, pecaCentavos)
          : 0)
      );
    }, 0);
    const descontoHistoricoCentavos = Math.max(centavos(os.desconto) - somaDescontoPorPeca, 0);
    const descontoBalcaoDeclarado =
      os.desconto_balcao === null || os.desconto_balcao === undefined
        ? descontoHistoricoCentavos
        : Math.max(centavos(os.desconto_balcao), 0);
    const descontoBalcaoCentavos = limitar(descontoBalcaoDeclarado, 0, totalLiquidoItens);

    if (descontoBalcaoCentavos > 0 && totalLiquidoItens > 0) {
      const parcelas = base.map((linha) => {
        const numerador = descontoBalcaoCentavos * linha.valorLiquidoLinha;
        const parcelaInteira = Math.floor(numerador / totalLiquidoItens);
        return {
          linha,
          valor: parcelaInteira,
          resto: numerador % totalLiquidoItens,
        };
      });
      let centavosRestantes =
        descontoBalcaoCentavos - parcelas.reduce((total, parcela) => total + parcela.valor, 0);
      const ordemDeRestos = [...parcelas].sort(
        (a, b) => b.resto - a.resto || a.linha.servico.id.localeCompare(b.linha.servico.id),
      );
      for (const parcela of ordemDeRestos) {
        if (centavosRestantes <= 0) break;
        if (parcela.valor < parcela.linha.valorLiquidoLinha) {
          parcela.valor += 1;
          centavosRestantes -= 1;
        }
      }
      for (const parcela of parcelas) {
        parcela.linha.descontoGeralCentavos = parcela.valor;
      }
    }

    for (const linha of base) {
      const servico = linha.servico;
      if (servico.status !== "concluido" || !servico.mecanico_id) continue;

      let valorBaseCentavos: number;
      if (regra.incluirPecas) {
        valorBaseCentavos = linha.valorLiquidoLinha - linha.descontoGeralCentavos;
      } else if (linha.valorLiquidoLinha > 0) {
        const descontoSobreMaoDeObra = Math.round(
          (linha.descontoGeralCentavos * linha.maoDeObraCentavos) / linha.valorLiquidoLinha,
        );
        valorBaseCentavos = linha.maoDeObraCentavos - descontoSobreMaoDeObra;
      } else {
        valorBaseCentavos = 0;
      }
      valorBaseCentavos = Math.max(valorBaseCentavos, 0);
      if (valorBaseCentavos === 0) continue;

      const resultadoMecanico = resultado.get(servico.mecanico_id) ?? {
        mecanicoId: servico.mecanico_id,
        totalCentavos: 0,
        bonusCentavos: null,
        bonusPorMes: {},
        linhas: [],
      };
      resultadoMecanico.totalCentavos += valorBaseCentavos;
      resultadoMecanico.linhas.push({
        atendimentoId,
        numeroOs: os.numero,
        servicoId: servico.id,
        servico: servico.servico_pai_id ? `Peça adicional: ${servico.nome}` : servico.nome,
        mecanicoId: servico.mecanico_id,
        finalizadoAt,
        diaLocal,
        mesLocal,
        valorBaseCentavos,
      });
      resultado.set(servico.mecanico_id, resultadoMecanico);
    }
  }

  for (const [mecanicoId, item] of resultado) {
    const totalPorMes = new Map<string, number>();
    for (const linha of item.linhas) {
      totalPorMes.set(
        linha.mesLocal,
        (totalPorMes.get(linha.mesLocal) ?? 0) + linha.valorBaseCentavos,
      );
    }
    let bonusTotal = 0;
    let bonusCompleto = totalPorMes.size > 0;
    for (const [mes, totalMes] of totalPorMes) {
      const metaCentavos = args.metasCentavos.get(`${mecanicoId}:${mes}`);
      const regra = args.regrasPorMes.get(mes);
      const percentual = regra?.percentualBonus ?? null;
      const tipoBonus = regra?.tipoBonus ?? "percentual_excedente";
      const valorFixo = regra?.valorBonusFixoCentavos ?? null;
      if (
        metaCentavos === undefined ||
        (tipoBonus === "valor_fixo"
          ? valorFixo === null || !Number.isFinite(valorFixo)
          : percentual === null || !Number.isFinite(percentual))
      ) {
        item.bonusPorMes[mes] = null;
        bonusCompleto = false;
        continue;
      }
      const atingiuMeta = totalMes >= Math.max(metaCentavos, 0);
      const bonus =
        tipoBonus === "valor_fixo"
          ? atingiuMeta
            ? Math.max(Math.round(valorFixo!), 0)
            : 0
          : Math.round(
              (Math.max(totalMes - Math.max(metaCentavos, 0), 0) * limitar(percentual!, 0, 100)) /
                100,
            );
      item.bonusPorMes[mes] = bonus;
      bonusTotal += bonus;
    }
    item.bonusCentavos = bonusCompleto ? bonusTotal : null;
    item.linhas.sort(
      (a, b) => a.finalizadoAt.localeCompare(b.finalizadoAt) || a.numeroOs - b.numeroOs,
    );
  }

  return resultado;
}

export function formatarReais(centavosValor: number): string {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(centavosValor / 100);
}

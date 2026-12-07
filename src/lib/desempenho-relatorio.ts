export type LinhaRelatorioDesempenho = {
  numeroOs: number;
  servico: string;
  dia: string;
  mes: string;
  valorCentavos: number;
};

export type MesRelatorioDesempenho = {
  mes: string;
  totalCentavos: number;
  metaCentavos: number | null;
  tipoBonus: "percentual_excedente" | "valor_fixo";
  percentualBonus: number | null;
  valorBonusFixoCentavos: number | null;
  bonusCentavos: number | null;
  incluirPecas: boolean;
};

export type ResultadoRelatorioDesempenho = {
  mecanicoId: string;
  nome: string;
  ativo: boolean;
  totalPeriodoCentavos: number;
  meses: MesRelatorioDesempenho[];
  linhas: LinhaRelatorioDesempenho[];
};

export type PeriodoRelatorioDesempenho = { inicio: string; fim: string };

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatarMoeda(centavos: number | null) {
  if (centavos === null) return "Não configurado";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    centavos / 100,
  );
}

function formatarPercentual(valor: number | null) {
  if (valor === null) return "Não configurada";
  return `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 3 }).format(valor)}%`;
}

function formatarData(iso: string) {
  const data = new Date(`${iso}T12:00:00.000Z`);
  if (Number.isNaN(data.getTime())) return escapeHtml(iso);
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "UTC" }).format(data);
}

function formatarMes(mes: string) {
  const data = new Date(`${mes}-01T12:00:00.000Z`);
  if (Number.isNaN(data.getTime())) return escapeHtml(mes);
  return new Intl.DateTimeFormat("pt-BR", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(data);
}

function htmlMecanico(resultado: ResultadoRelatorioDesempenho, individual: boolean) {
  const meses = resultado.meses
    .map(
      (mes) => `<tr>
        <td>${escapeHtml(formatarMes(mes.mes))}</td>
        <td class="num">${formatarMoeda(mes.totalCentavos)}</td>
        <td class="num">${formatarMoeda(mes.metaCentavos)}</td>
        <td class="num">${formatarMoeda(mes.bonusCentavos)}<br><small>Estimativa mensal a pagar · ${mes.tipoBonus === "valor_fixo" ? `Bônus fixo: ${formatarMoeda(mes.valorBonusFixoCentavos)}` : `Percentual sobre excedente: ${formatarPercentual(mes.percentualBonus)}`}</small></td>
        <td>${mes.incluirPecas ? "Mão de obra + peças" : "Mão de obra"}</td>
      </tr>`,
    )
    .join("");
  const linhas = resultado.linhas
    .map(
      (linha) => `<tr>
        <td>${formatarData(linha.dia)}</td>
        <td>#${escapeHtml(String(linha.numeroOs))}</td>
        <td>${escapeHtml(linha.servico)}</td>
        <td class="num">${formatarMoeda(linha.valorCentavos)}</td>
      </tr>`,
    )
    .join("");
  const bonusPendente = resultado.meses.some((mes) => mes.bonusCentavos === null);

  return `<section class="mecanico${individual ? " individual" : ""}">
    <div class="mecanico-heading">
      <h2>${escapeHtml(resultado.nome)}${resultado.ativo ? "" : " <small>(inativo)</small>"}</h2>
      <p class="total">Realizado no período: <strong>${formatarMoeda(resultado.totalPeriodoCentavos)}</strong></p>
    </div>
    ${bonusPendente ? '<p class="nota">Bônus não calculado nos meses sem meta ou regra de bonificação configurada.</p>' : ""}
    <h3>Bônus estimado a pagar — resumo mensal</h3>
    <table class="monthly">
      <thead><tr><th>Mês-calendário</th><th>Realizado no mês</th><th>Meta</th><th>Bônus estimado a pagar</th><th>Base</th></tr></thead>
      <tbody>${meses || '<tr><td colspan="5" class="empty">Sem resumo mensal para o período.</td></tr>'}</tbody>
    </table>
    <h3>Serviços contabilizados</h3>
    <table class="details">
      <thead><tr><th>Data</th><th>OS</th><th>Serviço</th><th class="num">Valor para a meta</th></tr></thead>
      <tbody>${linhas || '<tr><td colspan="4" class="empty">Nenhum serviço elegível no período.</td></tr>'}</tbody>
    </table>
  </section>`;
}

export function criarHtmlRelatorioDesempenho(args: {
  resultados: ResultadoRelatorioDesempenho[];
  periodo: PeriodoRelatorioDesempenho;
  titulo: string;
  servicosSemMecanico?: number;
}) {
  const corpo = args.resultados
    .map((resultado, index) => htmlMecanico(resultado, args.resultados.length === 1 && index === 0))
    .join("");
  const tituloSeguro = escapeHtml(args.titulo);
  const periodo = `${formatarData(args.periodo.inicio)} a ${formatarData(args.periodo.fim)}`;

  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${tituloSeguro} | DK Auto Center</title>
  <style>
    @page { size: A4 portrait; margin: 13mm 12mm 15mm; }
    * { box-sizing: border-box; }
    body { margin: 0; color: #17191c; font: 10pt/1.4 Arial, Helvetica, sans-serif; }
    header { border-bottom: 2px solid #991b1b; margin-bottom: 7mm; padding-bottom: 4mm; }
    header .brand { color: #991b1b; font-size: 9pt; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
    h1 { margin: 2mm 0 1mm; font-size: 18pt; line-height: 1.15; }
    header p { margin: 0; color: #4b5563; }
    .mecanico { margin: 0 0 8mm; break-inside: auto; }
    .mecanico + .mecanico { break-before: page; }
    .mecanico-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 8mm; border-bottom: 1px solid #d1d5db; padding-bottom: 2mm; }
    h2 { margin: 0; font-size: 14pt; }
    h2 small { color: #6b7280; font-size: 8pt; font-weight: 400; }
    .total { margin: 0; text-align: right; white-space: nowrap; }
    .total strong { font-size: 12pt; }
    h3 { margin: 5mm 0 2mm; font-size: 10pt; text-transform: uppercase; letter-spacing: .03em; }
    .nota { margin: 2mm 0 0; color: #6b4b00; font-size: 8pt; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th, td { border-bottom: 1px solid #e5e7eb; padding: 1.5mm 1.5mm; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
    th { background: #f3f4f6; color: #374151; font-size: 8pt; font-weight: 700; }
    td { font-size: 8.5pt; }
    .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .monthly th:nth-child(1) { width: 26%; }
    .monthly th:nth-child(2), .monthly th:nth-child(3), .monthly th:nth-child(4) { width: 17%; }
    .monthly th:nth-child(5) { width: 23%; }
    .details th:nth-child(1) { width: 15%; }
    .details th:nth-child(2) { width: 11%; }
    .details th:nth-child(3) { width: 50%; }
    .details th:nth-child(4) { width: 24%; }
    .empty { padding: 4mm 2mm; color: #6b7280; text-align: center; }
    .actions { margin: 8mm 0; text-align: center; }
    button { border: 1px solid #991b1b; border-radius: 4px; background: #991b1b; color: #fff; padding: 8px 14px; font: inherit; cursor: pointer; }
    @media print { .actions { display: none; } }
    @media screen { body { max-width: 186mm; margin: 12mm auto; padding: 10mm; box-shadow: 0 1px 8px #0002; } }
  </style>
</head>
<body>
  <header>
    <div class="brand">DK Auto Center</div>
    <h1>${tituloSeguro}</h1>
    <p>Período: ${periodo}</p>
    <p>Valor reconhecido por OS finalizada e serviço concluído; não representa confirmação de recebimento no Caixa.</p>
    <p class="nota">O bônus é uma estimativa do mês-calendário completo, mesmo quando o filtro do relatório é de um dia ou semana. O filtro limita o realizado e a lista de serviços; não confirma pagamento.</p>
    ${args.servicosSemMecanico ? `<p class="nota">${args.servicosSemMecanico} serviço(s) concluído(s) sem mecânico atribuído foram deixados fora dos totais individuais.</p>` : ""}
  </header>
  ${corpo || '<p class="empty">Nenhum mecânico encontrado.</p>'}
  <div class="actions"><button onclick="window.print()">Imprimir / Salvar como PDF</button></div>
</body>
</html>`;
}

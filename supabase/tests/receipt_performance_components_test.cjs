const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "../..");

function loadTs(relativePath, stubs = {}) {
  const source = fs.readFileSync(path.join(root, relativePath), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (id) => {
    if (Object.hasOwn(stubs, id)) return stubs[id];
    return require(id);
  };
  new Function("require", "module", "exports", compiled)(localRequire, module, module.exports);
  return module.exports;
}

const format = {
  brl: (value) => `R$ ${Number(value).toFixed(2)}`,
  d: (value) => String(value ?? ""),
  dt: (value) => String(value ?? ""),
  whatsappLink: () => "https://wa.me/",
};
const { formatarServicosParaRecibo, buildReceiptHtml } = loadTs("src/lib/receipt.ts", {
  "qrcode": {},
  "@/lib/format": format,
  "@/lib/pix": { buildPixPayload: () => "pix-test" },
});

const sourceRows = [
  {
    nome: "Troca de óleo",
    valor: 100,
    mao_de_obra: 100,
    peca_id: null,
    tipo_item: "servico",
    desconto_percentual: null,
  },
  {
    nome: "Óleo 5W30",
    valor: 30,
    preco_peca: 30,
    mao_de_obra: 0,
    peca_id: "oleo",
    tipo_item: "peca",
    servico_pai_id: "servico-1",
    quantidade: 2,
    desconto_percentual: 10,
    aceita_desconto_pix: true,
    nome_peca_snapshot: "Óleo 5W30",
  },
  {
    nome: "Filtro",
    valor: 20,
    preco_peca: 20,
    mao_de_obra: 0,
    peca_id: "filtro",
    tipo_item: "peca",
    servico_pai_id: "servico-1",
    quantidade: 1,
    desconto_percentual: 20,
    aceita_desconto_pix: true,
    nome_peca_snapshot: "Filtro",
  },
];
const formatted = formatarServicosParaRecibo(sourceRows);
assert.equal(formatted.length, 3, "esperados mão de obra e duas peças discriminadas");
assert.deepEqual(formatted.map((line) => [line.tipo, line.nome, line.valor, line.desconto]), [
  ["mao_de_obra", "Troca de óleo", 100, undefined],
  ["peca", "Óleo 5W30", 30, 3],
  ["peca", "Filtro", 20, 4],
]);

const config = { nome_oficina: "DK Auto Center", endereco: "Salgueiro", telefone: "", cnpj: "" };
const receipt = buildReceiptHtml(
  {
    numero: 101,
    placa: "ABC1D23",
    modelo: "Carro",
    fabricante: "Marca",
    km: 1000,
    cliente_nome: "Cliente",
    cliente_telefone: null,
    desconto: 13,
    desconto_balcao: 6,
    total: 137,
    finalizado_at: null,
    garantia_ate: null,
  },
  formatted,
  [],
  config,
);
assert.match(receipt, /Subtotal<\/td><td class="num">R\$ 150\.00/);
assert.equal((receipt.match(/Desconto na peça/g) ?? []).length, 2);
assert.equal((receipt.match(/Desconto do balcão/g) ?? []).length, 1);
assert.match(receipt, /R\$ 137\.00/);

const balconyOnlyLegacyReceipt = buildReceiptHtml(
  {
    numero: 102,
    placa: "ABC1D23",
    modelo: null,
    fabricante: null,
    km: null,
    cliente_nome: "Cliente",
    cliente_telefone: null,
    desconto: 5,
    desconto_balcao: 5,
    total: 95,
    finalizado_at: null,
    garantia_ate: null,
  },
  [{ nome: "Serviço", valor: 100, tipo: "mao_de_obra" }],
  [],
  config,
);
assert.equal((balconyOnlyLegacyReceipt.match(/Desconto do balcão/g) ?? []).length, 1);

const genericLegacyReceipt = buildReceiptHtml(
  {
    numero: 103,
    placa: "ABC1D23",
    modelo: null,
    fabricante: null,
    km: null,
    cliente_nome: "Cliente",
    cliente_telefone: null,
    desconto: 5,
    total: 95,
    finalizado_at: null,
    garantia_ate: null,
  },
  [{ nome: "Serviço", valor: 100, tipo: "mao_de_obra" }],
  [],
  config,
);
assert.match(genericLegacyReceipt, /<td>Desconto<\/td>/);
assert.doesNotMatch(genericLegacyReceipt, /Desconto adicional/);

const cashReceiptBase = {
  numero: 104,
  placa: "ABC1D23",
  modelo: null,
  fabricante: null,
  km: null,
  cliente_nome: "Cliente",
  cliente_telefone: null,
  desconto: 0,
  total: 100,
  finalizado_at: null,
  garantia_ate: null,
};
const pendingWithoutCashReceived = buildReceiptHtml(
  cashReceiptBase,
  [{ nome: "Serviço", valor: 100, tipo: "mao_de_obra" }],
  [{ forma: "Dinheiro", valor: 100, parcelas: 1, pago: false }],
  config,
);
assert.match(pendingWithoutCashReceived, /Dinheiro · pendente/);
assert.doesNotMatch(pendingWithoutCashReceived, /Recebido em dinheiro|Troco/);

const pendingWithCashReceived = buildReceiptHtml(
  cashReceiptBase,
  [{ nome: "Serviço", valor: 100, tipo: "mao_de_obra" }],
  [{ forma: "Dinheiro", valor: 100, parcelas: 1, pago: false, valor_recebido: 110 }],
  config,
);
assert.match(pendingWithCashReceived, /Dinheiro · pendente/);
assert.match(pendingWithCashReceived, /Recebido em dinheiro/);
assert.match(pendingWithCashReceived, /Troco<\/td><td class="num">R\$ 10\.00/);

const paidCashReceipt = buildReceiptHtml(
  cashReceiptBase,
  [{ nome: "Serviço", valor: 100, tipo: "mao_de_obra" }],
  [{ forma: "Dinheiro", valor: 100, parcelas: 1, pago: true, valor_recebido: 120 }],
  config,
);
assert.match(paidCashReceipt, /Recebido em dinheiro<\/td><td class="num">R\$ 120\.00/);
assert.match(paidCashReceipt, /Troco<\/td><td class="num">R\$ 20\.00/);
assert.match(paidCashReceipt, /<tr><td>Dinheiro<\/td><td class="num">R\$ 100\.00/);
assert.doesNotMatch(paidCashReceipt, /Garantia válida até/);

const { criarHtmlRelatorioDesempenho } = loadTs("src/lib/desempenho-relatorio.ts");
const relatorioDia = criarHtmlRelatorioDesempenho({
  titulo: "Relatório individual",
  periodo: { inicio: "2026-12-07", fim: "2026-12-07" },
  resultados: [
    {
      mecanicoId: "mecanico-1",
      nome: "Mecânico",
      ativo: true,
      totalPeriodoCentavos: 5000,
      meses: [
        {
          mes: "2026-12",
          totalCentavos: 100000,
          metaCentavos: 90000,
          tipoBonus: "percentual_excedente",
          percentualBonus: 10,
          valorBonusFixoCentavos: null,
          bonusCentavos: 1000,
          incluirPecas: false,
        },
      ],
      linhas: [],
    },
  ],
});
assert.match(relatorioDia, /Bônus estimado a pagar/);
assert.match(relatorioDia, /mês-calendário completo/);
assert.match(relatorioDia, /R\$\s*10,00/);

const { invalidarConsultasDesempenho } = loadTs("src/lib/desempenho-query.ts");
const invalidadas = [];
void invalidarConsultasDesempenho(
  {
    invalidateQueries: ({ queryKey }) => {
      invalidadas.push(queryKey);
    },
  },
  "2026-12",
);
assert.deepEqual(invalidadas, [
  ["metas-mecanicos", "2026-12"],
  ["desempenho-metas-mensais", "2026-12"],
  ["desempenho-mecanicos"],
]);

const { calcularDesempenhoMecanicos } = loadTs("src/lib/desempenho-mecanicos.ts");
const mechanicId = "mecanico-1";
const osId = "os-1";
const common = {
  atendimentos: [{
    id: osId,
    numero: 101,
    status: "finalizado",
    finalizado_at: "2026-12-05T15:00:00.000Z",
    deleted_at: null,
    desconto: 13,
    desconto_balcao: 6,
  }],
  servicos: [
    {
      id: "servico-1",
      atendimento_id: osId,
      mecanico_id: mechanicId,
      nome: "Troca de óleo",
      status: "concluido",
      tipo_item: "servico",
      valor: 100,
      preco_peca: 0,
      mao_de_obra: 100,
      desconto_percentual: null,
    },
    {
      id: "componente-oleo",
      atendimento_id: osId,
      mecanico_id: mechanicId,
      nome: "Óleo 5W30",
      status: "concluido",
      servico_pai_id: "servico-1",
      tipo_item: "peca",
      peca_id: "oleo",
      valor: 30,
      preco_peca: 30,
      mao_de_obra: 0,
      desconto_percentual: 10,
    },
    {
      id: "componente-filtro",
      atendimento_id: osId,
      mecanico_id: mechanicId,
      nome: "Filtro",
      status: "concluido",
      servico_pai_id: "servico-1",
      tipo_item: "peca",
      peca_id: "filtro",
      valor: 20,
      preco_peca: 20,
      mao_de_obra: 0,
      desconto_percentual: 20,
    },
  ],
};
const monthKey = "2026-12";
const metas = new Map([[`${mechanicId}:${monthKey}`, 0]]);
const withParts = calcularDesempenhoMecanicos({
  ...common,
  metasCentavos: metas,
  regrasPorMes: new Map([[monthKey, { incluirPecas: true, percentualBonus: null }]]),
}).get(mechanicId);
assert.equal(withParts?.totalCentavos, 13700, "com peças: linhas líquidas menos descontos" );
assert.equal(withParts?.linhas.length, 3);

const laborOnly = calcularDesempenhoMecanicos({
  ...common,
  metasCentavos: metas,
  regrasPorMes: new Map([[monthKey, { incluirPecas: false, percentualBonus: null }]]),
}).get(mechanicId);
assert.equal(laborOnly?.totalCentavos, 9580, "sem peças: mão de obra líquida do rateio do desconto geral" );
assert.equal(laborOnly?.linhas.length, 1, "peças não podem aparecer como mão de obra" );
assert.equal(laborOnly?.linhas[0]?.servicoId, "servico-1");

const percentualSobreExcedente = calcularDesempenhoMecanicos({
  ...common,
  metasCentavos: new Map([[`${mechanicId}:${monthKey}`, 9000]]),
  regrasPorMes: new Map([
    [
      monthKey,
      {
        incluirPecas: false,
        percentualBonus: 10,
        tipoBonus: "percentual_excedente",
        valorBonusFixoCentavos: null,
      },
    ],
  ]),
}).get(mechanicId);
assert.equal(percentualSobreExcedente?.bonusPorMes[monthKey], 58, "10% de R$ 5,80 acima da meta");

const bonusFixoAtingido = calcularDesempenhoMecanicos({
  ...common,
  metasCentavos: new Map([[`${mechanicId}:${monthKey}`, 9500]]),
  regrasPorMes: new Map([
    [
      monthKey,
      {
        incluirPecas: false,
        percentualBonus: null,
        tipoBonus: "valor_fixo",
        valorBonusFixoCentavos: 2500,
      },
    ],
  ]),
}).get(mechanicId);
assert.equal(
  bonusFixoAtingido?.bonusPorMes[monthKey],
  2500,
  "bônus fixo é concedido uma vez ao atingir a meta",
);

const bonusFixoNaoAtingido = calcularDesempenhoMecanicos({
  ...common,
  metasCentavos: new Map([[`${mechanicId}:${monthKey}`, 10000]]),
  regrasPorMes: new Map([
    [
      monthKey,
      {
        incluirPecas: false,
        percentualBonus: null,
        tipoBonus: "valor_fixo",
        valorBonusFixoCentavos: 2500,
      },
    ],
  ]),
}).get(mechanicId);
assert.equal(
  bonusFixoNaoAtingido?.bonusPorMes[monthKey],
  0,
  "sem atingir a meta, o bônus fixo é zero",
);

console.log(
  "PASS: recibo/troco pendente e pago, PDF mensal, cache de bônus, cálculos de bônus e desempenho com/sem peças.",
);

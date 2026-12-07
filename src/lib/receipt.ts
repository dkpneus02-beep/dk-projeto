import QRCode from "qrcode";
import { brl, d, dt, whatsappLink } from "@/lib/format";
import { buildPixPayload } from "@/lib/pix";

export type ReciboAtendimento = {
  numero: number;
  placa: string;
  modelo: string | null;
  fabricante: string | null;
  km: number | null;
  cliente_nome: string;
  cliente_telefone: string | null;
  desconto: number;
  desconto_pecas?: number | null;
  desconto_balcao?: number | null;
  total: number;
  finalizado_at: string | null;
  garantia_ate: string | null;
};

export type ReciboServico = {
  nome: string;
  valor: number;
  quantidade?: number;
  tipo?: "mao_de_obra" | "peca";
  desconto?: number;
  percentual_desconto?: number;
};
export type ReciboServicoFonte = {
  nome: string;
  valor: number | string | null;
  tipo_item?: string | null;
  peca_id?: string | null;
  servico_pai_id?: string | null;
  nome_peca_snapshot?: string | null;
  peca_nome?: string | null;
  quantidade?: number | string | null;
  preco_peca?: number | string | null;
  mao_de_obra?: number | string | null;
  desconto_percentual?: number | string | null;
  aceita_desconto_pix?: boolean | null;
};

/** Expande cada linha da OS em linhas claras para o cliente, sem modificar os valores gravados. */
export function formatarServicosParaRecibo(servicos: ReciboServicoFonte[]): ReciboServico[] {
  const linhas: ReciboServico[] = [];
  for (const servico of servicos) {
    const temPeca = Boolean(servico.peca_id) || servico.tipo_item === "peca";
    const nomePeca =
      servico.nome_peca_snapshot?.trim() || servico.peca_nome?.trim() || servico.nome;
    const quantidade = Math.max(Number(servico.quantidade ?? 1), 0.01);
    const valorBruto = Math.max(Number(servico.valor ?? 0), 0);
    const valorPeca = Math.max(Number(servico.preco_peca ?? (temPeca ? valorBruto : 0)), 0);
    const valorMaoDeObra = Math.max(
      Number(servico.mao_de_obra ?? (temPeca ? 0 : valorBruto)),
      0,
    );
    const percentualDesconto = servico.aceita_desconto_pix === false
      ? 0
      : Math.min(Math.max(Number(servico.desconto_percentual ?? 0), 0), 100);
    const descontoPeca =
      Math.round(((valorPeca * percentualDesconto) / 100 + Number.EPSILON) * 100) / 100;

    if (servico.servico_pai_id) {
      linhas.push({
        nome: nomePeca,
        valor: valorPeca || valorBruto,
        quantidade,
        tipo: "peca",
        desconto: descontoPeca,
        percentual_desconto: percentualDesconto,
      });
      continue;
    }

    if (temPeca) {
      if (valorMaoDeObra > 0) {
        linhas.push({ nome: servico.nome, valor: valorMaoDeObra, tipo: "mao_de_obra" });
      }
      const valorPecaNota = valorPeca || (valorMaoDeObra === 0 ? valorBruto : 0);
      if (valorPecaNota > 0 || (valorMaoDeObra === 0 && valorBruto === 0)) {
        const descontoNota =
          Math.round(((valorPecaNota * percentualDesconto) / 100 + Number.EPSILON) * 100) / 100;
        linhas.push({
          nome: nomePeca,
          valor: valorPecaNota,
          quantidade,
          tipo: "peca",
          desconto: descontoNota,
          percentual_desconto: percentualDesconto,
        });
      }
      continue;
    }

    linhas.push({
      nome: servico.nome,
      valor: valorMaoDeObra || valorBruto,
      tipo: "mao_de_obra",
    });
  }
  return linhas;
}
export type ReciboPagamento = {
  forma: string;
  valor: number;
  parcelas: number;
  pago?: boolean;
  valor_recebido?: number | null;
};
export type ReciboConfig = {
  nome_oficina: string;
  endereco: string;
  telefone: string;
  cnpj: string;
  pix_chave?: string;
  pix_nome_recebedor?: string;
  pix_cidade?: string;
};

/** Monta o HTML do cupom em largura térmica de 80mm. */
export function buildReceiptHtml(
  atendimento: ReciboAtendimento,
  servicos: ReciboServico[],
  pagamentos: ReciboPagamento[],
  config: ReciboConfig,
  pix?: { payload: string; valor: number; chave: string; whatsappUrl: string; qrDataUrl: string },
): string {
  const bruto = servicos.reduce((s, x) => s + Number(x.valor), 0);
  const descontoTotal = Number(atendimento.desconto || 0);
  const descontoDetalhadoPecas = Math.round(
    servicos.reduce((soma, servico) => soma + Number(servico.desconto ?? 0), 0) * 100,
  ) / 100;
  const descontoRestante = Math.max(
    Math.round((descontoTotal - descontoDetalhadoPecas) * 100) / 100,
    0,
  );
  const linhasDescontos = descontoRestante > 0
    ? `<tr><td>${atendimento.desconto_balcao == null
        ? descontoDetalhadoPecas > 0 ? "Desconto adicional" : "Desconto"
        : "Desconto do balcão"}</td><td class="num">- ${brl(descontoRestante)}</td></tr>`
    : descontoDetalhadoPecas === 0 && descontoTotal > 0
      ? `<tr><td>Desconto</td><td class="num">- ${brl(descontoTotal)}</td></tr>`
      : "";
  const linhasServicos = servicos
    .map((s) => {
      const prefixo = s.tipo === "peca" ? "Peça: " : s.tipo === "mao_de_obra" ? "Mão de obra: " : "";
      const quantidade = s.quantidade && s.quantidade !== 1 ? ` x${s.quantidade}` : "";
      const desconto = Number(s.desconto ?? 0);
      const linhaDesconto =
        s.tipo === "peca" && desconto > 0
          ? `<tr><td class="muted">Desconto na peça${s.percentual_desconto ? ` (${s.percentual_desconto}%)` : ""}</td><td class="num">- ${brl(desconto)}</td></tr>`
          : "";
      return `<tr><td>${prefixo}${escapeHtml(s.nome)}${quantidade}</td><td class="num">${brl(s.valor)}</td></tr>${linhaDesconto}`;
    })
    .join("");
  const linhasPagamentos = pagamentos
    .map(
      (p) => {
        const dinheiroRecebido =
          p.forma.toLocaleLowerCase("pt-BR") === "dinheiro" &&
          p.pago !== false &&
          p.valor_recebido != null
            ? Number(p.valor_recebido)
            : null;
        const troco = dinheiroRecebido === null ? 0 : Math.max(dinheiroRecebido - p.valor, 0);
        return `<tr><td>${escapeHtml(p.forma)}${p.parcelas > 1 ? ` (${p.parcelas}x)` : ""}${p.pago === false ? " · pendente" : ""}</td><td class="num">${brl(p.valor)}</td></tr>${dinheiroRecebido !== null ? `<tr><td class="muted">Recebido em dinheiro</td><td class="num">${brl(dinheiroRecebido)}</td></tr><tr><td class="muted">Troco</td><td class="num">${brl(troco)}</td></tr>` : ""}`;
      },
    )
    .join("");
  const pixSection = pix
    ? `<hr /><div class="pix center"><strong>PIX PENDENTE: ${brl(pix.valor)}</strong><br/><img class="qr" src="${pix.qrDataUrl}" alt="QR Code Pix no valor de ${brl(pix.valor)}"/><p>Abra o app do banco e escaneie o QR Code.</p><p>Chave Pix: ${escapeHtml(pix.chave)}</p><p class="no-print">Atalho Alt+P: copiar o código Pix copia e cola e abrir o WhatsApp.</p></div>`
    : "";

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Recibo OS #${atendimento.numero}</title>
<style>
  @page { size: 80mm auto; margin: 0; }
  * { box-sizing: border-box; }
  body { width: 80mm; margin: 0 auto; padding: 5mm 4mm; font-family: Arial, Helvetica, sans-serif; font-size: 12px; font-weight: 600; line-height: 1.4; color: #000; }
  h1 { font-size: 16px; font-weight: 800; text-align: center; margin: 0 0 3px; text-transform: uppercase; }
  .center { text-align: center; }
  .muted { color: #000; font-weight: 700; letter-spacing: .15px; }
  hr { border: none; border-top: 1px solid #000; margin: 7px 0; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 3px 0; vertical-align: top; }
  td.label { width: 28%; padding-right: 2mm; font-weight: 700; }
  td.value { text-align: left; overflow-wrap: anywhere; word-break: normal; }
  td.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .items td:first-child { width: 68%; padding-right: 2mm; overflow-wrap: anywhere; word-break: break-word; }
  .items td.num { width: 32%; }
  .total { font-size: 15px; font-weight: 800; }
  .foot { margin-top: 9px; text-align: center; font-size: 11px; font-weight: 600; }
  .pix { padding: 3mm 0; font-size: 12px; }
  .qr { display: block; width: 42mm; height: 42mm; margin: 3mm auto; image-rendering: pixelated; }
  .no-print button { margin: 3px; padding: 7px 10px; font: inherit; }
  @media print { .no-print { display: none !important; } body { width: 80mm; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style>
</head>
<body>
  <h1>${escapeHtml(config.nome_oficina || "DK Auto Center")}</h1>
  <p class="center muted">
    ${config.endereco ? escapeHtml(config.endereco) + "<br/>" : ""}
    ${config.telefone ? "Tel: " + escapeHtml(config.telefone) + "<br/>" : ""}
    ${config.cnpj ? "CNPJ: " + escapeHtml(config.cnpj) : ""}
  </p>
  <hr />
  <p class="center">COMPROVANTE DE SERVIÇO — OS #${atendimento.numero}</p>
  <hr />
  <table>
    <tr><td class="label">Cliente</td><td class="value">${escapeHtml(atendimento.cliente_nome)}</td></tr>
    ${atendimento.cliente_telefone ? `<tr><td class="label">Telefone</td><td class="value">${escapeHtml(atendimento.cliente_telefone)}</td></tr>` : ""}
    <tr><td class="label">Veículo</td><td class="value">${escapeHtml([atendimento.fabricante, atendimento.modelo].filter(Boolean).join(" "))}</td></tr>
    <tr><td class="label">Placa</td><td class="value">${escapeHtml(atendimento.placa)}</td></tr>
    ${atendimento.km ? `<tr><td class="label">KM</td><td class="value">${atendimento.km.toLocaleString("pt-BR")}</td></tr>` : ""}
  </table>
  <hr />
  <p class="muted">SERVIÇOS / PEÇAS</p>
  <table class="items">${linhasServicos}</table>
  <hr />
  <table>
    <tr><td>Subtotal</td><td class="num">${brl(bruto)}</td></tr>
    ${linhasDescontos}
    <tr class="total"><td>TOTAL</td><td class="num">${brl(atendimento.total)}</td></tr>
  </table>
  <hr />
  <p class="muted">FORMA DE PAGAMENTO</p>
  <table class="items">${linhasPagamentos}</table>
  ${pixSection}
  <hr />
  ${atendimento.garantia_ate ? `<p class="center">Garantia válida até ${d(atendimento.garantia_ate)}</p><hr />` : ""}
  <p class="foot">Encerrado em ${dt(atendimento.finalizado_at)}<br/>Obrigado pela preferência!</p>
  <p class="center no-print" style="margin-top:12px;">
    <button onclick="window.print()">Imprimir</button>
    ${pix ? `<button id="pix-whatsapp" type="button">Copiar código Pix copia e cola e abrir WhatsApp (Alt+P)</button>` : ""}
  </p>
  ${
    pix
      ? `<script>
    const pixPayload = ${safeScriptString(pix.payload)};
    const whatsappUrl = ${safeScriptString(pix.whatsappUrl)};
    async function copyPixAndOpenWhatsApp() {
      window.open(whatsappUrl, "_blank", "noopener,noreferrer");
      try {
        await navigator.clipboard.writeText(pixPayload);
        const button = document.getElementById("pix-whatsapp");
        if (button) button.textContent = "Código Pix copiado — cole no WhatsApp";
      } catch {
        window.prompt("Copie o código Pix copia e cola:", pixPayload);
      }
    }
    document.getElementById("pix-whatsapp")?.addEventListener("click", copyPixAndOpenWhatsApp);
    window.addEventListener("keydown", (event) => {
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === "KeyP") {
        event.preventDefault();
        void copyPixAndOpenWhatsApp();
      }
    });
  </script>`
      : ""
  }
</body>
</html>`;
}

function safeScriptString(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeHtml(v: string): string {
  return v
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Abre o recibo; usa apenas um QR offline da parcela Pix ainda não paga. */
export async function printReceipt(
  atendimento: ReciboAtendimento,
  servicos: ReciboServico[],
  pagamentos: ReciboPagamento[],
  config: ReciboConfig,
  targetWindow?: Window | null,
): Promise<boolean> {
  const win =
    targetWindow === undefined ? window.open("", "_blank", "width=420,height=760") : targetWindow;
  if (!win) return false;
  const pixPendente = pagamentos
    .filter(
      (pagamento) =>
        pagamento.forma.toLocaleLowerCase("pt-BR") === "pix" && pagamento.pago === false,
    )
    .reduce((soma, pagamento) => soma + Number(pagamento.valor), 0);

  try {
    let pixData:
      | { payload: string; valor: number; chave: string; whatsappUrl: string; qrDataUrl: string }
      | undefined;
    if (pixPendente > 0 && config.pix_chave?.trim()) {
      const pix = {
        chave: config.pix_chave,
        valor: Math.round(pixPendente * 100) / 100,
        nomeRecebedor: config.pix_nome_recebedor || config.nome_oficina || "DK AUTO CENTER",
        cidade: config.pix_cidade || "SALGUEIRO",
        txid: `OS${atendimento.numero}`,
      };
      const payload = buildPixPayload(pix);
      const qrDataUrl = await QRCode.toDataURL(payload, {
        errorCorrectionLevel: "M",
        margin: 2,
        width: 512,
        color: { dark: "#000000", light: "#FFFFFF" },
      });
      const mensagem = `Olá ${atendimento.cliente_nome}, segue a cobrança Pix de ${brl(pixPendente)} referente à OS #${atendimento.numero} da DK Auto Center. Código Pix copia e cola: ${payload}`;
      pixData = {
        payload,
        valor: pixPendente,
        chave: pix.chave,
        qrDataUrl,
        whatsappUrl: atendimento.cliente_telefone
          ? whatsappLink(atendimento.cliente_telefone, mensagem)
          : `https://wa.me/?text=${encodeURIComponent(mensagem)}`,
      };
    }
    const html = buildReceiptHtml(atendimento, servicos, pagamentos, config, pixData);
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    return true;
  } catch (error) {
    win.document.body.textContent =
      error instanceof Error ? error.message : "Não foi possível gerar o recibo Pix.";
    win.focus();
    return false;
  }
}

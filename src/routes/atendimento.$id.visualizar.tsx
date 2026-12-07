import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { AppShell, PageHeader } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import { brl, dt } from "@/lib/format";
import { formatarServicosParaRecibo } from "@/lib/receipt";
import { normalizarFotos } from "@/lib/vistoria";

export const Route = createFileRoute("/atendimento/$id/visualizar")({
  head: () => ({
    meta: [
      { title: "Visualizar OS finalizada | DK Auto Center" },
      { name: "description", content: "Consulta somente leitura de ordem de serviço finalizada." },
    ],
  }),
  component: VisualizarAtendimentoPage,
});

function VisualizarAtendimentoPage() {
  const { id } = Route.useParams();
  const navigate = useNavigate();
  const { data, isPending, error } = useQuery({
    queryKey: ["atendimento-readonly", id],
    queryFn: async () => {
      const { data: atendimento, error: erro } = await supabase
        .from("atendimentos")
        .select("*, atendimento_servicos(*, pecas(nome, aceita_desconto_pix)), pagamentos(*)")
        .eq("id", id)
        .eq("status", "finalizado")
        .is("deleted_at", null)
        .single();
      if (erro) throw erro;
      return atendimento;
    },
  });

  if (isPending) {
    return (
      <AppShell>
        <p className="text-muted-foreground">Carregando consulta da OS…</p>
      </AppShell>
    );
  }

  if (error || !data) {
    return (
      <AppShell>
        <PageHeader title="OS indisponível" subtitle="Não foi possível abrir esta consulta." />
        <Button variant="outline" onClick={() => void navigate({ to: "/historico" })}>
          Voltar ao Histórico
        </Button>
      </AppShell>
    );
  }

  const fotos = normalizarFotos(data.fotos);
  const servicos = [...(data.atendimento_servicos ?? [])].sort((a, b) =>
    a.nome.localeCompare(b.nome),
  );
  const linhasDetalhadas = formatarServicosParaRecibo(
    servicos.map((servico) => ({
      ...servico,
      peca_nome: servico.pecas?.nome ?? null,
      aceita_desconto_pix: servico.pecas?.aceita_desconto_pix,
    })),
  );
  const descontoDetalhadoPecas = Math.round(
    linhasDetalhadas
      .filter((linha) => linha.tipo === "peca")
      .reduce((total, linha) => total + Number(linha.desconto ?? 0), 0) * 100,
  ) / 100;
  const descontoResidual = Math.max(
    Math.round((Number(data.desconto ?? 0) - descontoDetalhadoPecas) * 100) / 100,
    0,
  );
  const descontoMostrado =
    data.desconto_balcao == null ? descontoResidual : Number(data.desconto_balcao);

  return (
    <AppShell>
      <PageHeader
        title={`Consulta da OS #${data.numero}`}
        subtitle="Somente leitura — nenhum campo desta tela grava alterações."
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Button variant="outline" onClick={() => void navigate({ to: "/historico" })}>
          <i className="fa-solid fa-arrow-left" /> Voltar ao Histórico
        </Button>
        <Badge variant={data.status === "finalizado" ? "default" : "secondary"}>
          {data.status === "finalizado" ? "Finalizada" : `Status: ${data.status}`}
        </Badge>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card-surface space-y-3 p-4">
          <h2 className="font-display text-lg font-bold uppercase">Cliente e veículo</h2>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">Cliente</dt>
              <dd>{data.cliente_nome || "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Telefone</dt>
              <dd>{data.cliente_telefone || "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Placa</dt>
              <dd className="font-semibold">{data.placa || "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Veículo</dt>
              <dd>{[data.fabricante, data.modelo, data.cor].filter(Boolean).join(" ") || "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">KM</dt>
              <dd>{data.km ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Finalizada em</dt>
              <dd>{data.finalizado_at ? dt(data.finalizado_at) : "—"}</dd>
            </div>
          </dl>
        </section>

        <section className="card-surface space-y-3 p-4">
          <h2 className="font-display text-lg font-bold uppercase">Serviços e peças</h2>
          {linhasDetalhadas.length ? (
            <div className="divide-y">
              {linhasDetalhadas.map((servico, index) => (
                <div key={`${servico.tipo ?? "item"}-${index}`} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                  <div>
                    <p className="font-medium">
                      {servico.tipo === "peca" ? "Peça: " : servico.tipo === "mao_de_obra" ? "Mão de obra: " : ""}
                      {servico.nome}
                      {servico.quantidade && servico.quantidade !== 1 ? ` × ${servico.quantidade}` : ""}
                    </p>
                    {servico.tipo === "peca" && Number(servico.desconto ?? 0) > 0 && (
                      <p className="text-xs font-medium text-muted-foreground">
                        Desconto na peça{servico.percentual_desconto ? ` (${servico.percentual_desconto}%)` : ""}: − {brl(servico.desconto)}
                      </p>
                    )}
                  </div>
                  <strong className="num">{brl(servico.valor)}</strong>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Nenhum serviço registrado.</p>
          )}
          <div className="flex justify-between border-t pt-3 font-bold">
            <span>Total da OS</span>
            <span className="num">{brl(Number(data.total))}</span>
          </div>
          {descontoMostrado > 0 && (
            <div className="space-y-1 border-t pt-3 text-sm">
              <p className="flex justify-between gap-2">
                <span>
                  {data.desconto_balcao != null
                    ? "Desconto do balcão"
                    : descontoDetalhadoPecas > 0
                      ? "Desconto adicional"
                      : "Desconto total registrado"}
                </span>
                <span className="num">{brl(descontoMostrado)}</span>
              </p>
            </div>
          )}
          {(data.pagamentos ?? []).length > 0 && (
            <div className="border-t pt-3">
              <h3 className="mb-2 text-sm font-semibold">Pagamentos registrados</h3>
              {(data.pagamentos ?? []).map((pagamento) => (
                <div key={pagamento.id} className="flex justify-between gap-2 text-sm">
                  <span>
                    {pagamento.forma}
                    {pagamento.pago ? " · recebido" : " · pendente"}
                  </span>
                  <span className="num">{brl(Number(pagamento.valor))}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="card-surface space-y-3 p-4 lg:col-span-2">
          <h2 className="font-display text-lg font-bold uppercase">Observações e vistoria</h2>
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <h3 className="text-sm font-semibold">Observação geral</h3>
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                {data.observacao?.trim() || "Sem observações."}
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold">Alertas técnicos</h3>
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                {data.alertas_tecnicos?.trim() || "Sem alertas técnicos."}
              </p>
            </div>
          </div>
          {Array.isArray(data.avarias) && data.avarias.length > 0 && (
            <div>
              <h3 className="mb-1 text-sm font-semibold">Avarias registradas</h3>
              <ul className="list-inside list-disc text-sm text-muted-foreground">
                {(data.avarias as string[]).map((avaria, index) => (
                  <li key={`${avaria}-${index}`}>{avaria}</li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <h3 className="mb-2 text-sm font-semibold">Fotos da vistoria ({fotos.length})</h3>
            {fotos.length ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                {fotos.map((foto, index) => (
                  <FotoVistoria key={`${foto.url}-${index}`} url={foto.url} index={index} />
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Nenhuma foto registrada.</p>
            )}
          </div>
        </section>
      </div>
    </AppShell>
  );
}

function FotoVistoria({ url, index }: { url: string; index: number }) {
  const [falhou, setFalhou] = useState(false);
  const [tentativa, setTentativa] = useState(0);

  return (
    <div className="min-w-0">
      {falhou ? (
        <div
          className="flex aspect-square flex-col items-center justify-center gap-2 rounded-md border bg-muted/40 p-3 text-center"
          role="status"
        >
          <i className="fa-solid fa-image text-2xl text-muted-foreground" aria-hidden="true" />
          <p className="text-sm font-medium">Não foi possível carregar esta foto.</p>
          <a href={url} target="_blank" rel="noreferrer" className="text-xs underline">
            Abrir endereço salvo
          </a>
          <button
            type="button"
            className="text-xs font-medium text-primary underline"
            onClick={() => {
              setFalhou(false);
              setTentativa((atual) => atual + 1);
            }}
          >
            Tentar novamente
          </button>
        </div>
      ) : (
        <a href={url} target="_blank" rel="noreferrer" className="block">
          <img
            key={tentativa}
            src={url}
            alt={`Foto ${index + 1} da vistoria`}
            loading="lazy"
            onError={() => setFalhou(true)}
            className="aspect-square w-full rounded-md border object-cover"
          />
          <span className="mt-1 block text-xs text-muted-foreground">Abrir foto {index + 1}</span>
        </a>
      )}
    </div>
  );
}

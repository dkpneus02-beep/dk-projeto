import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/hooks/useAuth";
import { carregarDesempenhoMecanicos } from "@/lib/desempenho-mecanicos.server";
import { criarHtmlRelatorioDesempenho } from "@/lib/desempenho-relatorio";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Modo = "gerente" | "proprio";
type Periodo = "dia" | "semana" | "mes";

function hojeRecife() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Recife",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function dataComDia(dia: string, deslocamento: number) {
  const data = new Date(`${dia}T00:00:00.000Z`);
  data.setUTCDate(data.getUTCDate() + deslocamento);
  return data.toISOString().slice(0, 10);
}

function intervaloDaSemana(dia: string) {
  const semanaDia = new Date(`${dia}T00:00:00.000Z`).getUTCDay();
  const segunda = semanaDia === 0 ? -6 : 1 - semanaDia;
  return { inicio: dataComDia(dia, segunda), fim: dataComDia(dia, segunda + 6) };
}

function fimDoMes(mes: string) {
  const [ano, numeroMes] = mes.split("-");
  return new Date(Date.UTC(Number(ano), Number(numeroMes), 0)).toISOString().slice(0, 10);
}

function moeda(centavos: number | null) {
  if (centavos === null) return "Não configurado";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    centavos / 100,
  );
}

function percentual(valor: number | null) {
  if (valor === null) return "Não configurada";
  return `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 3 }).format(valor)}%`;
}

function dataLegivel(dia: string) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "UTC" }).format(
    new Date(`${dia}T12:00:00.000Z`),
  );
}

function imprimirRelatorio(args: {
  resultados: Awaited<ReturnType<typeof carregarDesempenhoMecanicos>>["resultados"];
  periodo: { inicio: string; fim: string };
  titulo: string;
  servicosSemMecanico?: number;
}) {
  const janela = window.open("", "_blank");
  if (!janela) {
    toast.error("Permita pop-ups para abrir o relatório e salvar ou imprimir o PDF.");
    return;
  }
  const html = criarHtmlRelatorioDesempenho(args);
  janela.document.open();
  janela.document.write(html);
  janela.document.close();
  janela.focus();
  window.setTimeout(() => janela.print(), 300);
}

export function DesempenhoMecanicosPanel({ modo }: { modo: Modo }) {
  const proprio = modo === "proprio";
  const { session, role } = useAuth();
  const hoje = hojeRecife();
  const [periodo, setPeriodo] = useState<Periodo>("mes");
  const [mes, setMes] = useState(hoje.slice(0, 7));
  const [diaReferencia, setDiaReferencia] = useState(hoje);
  const [mecanicoId, setMecanicoId] = useState("");
  const [detalheAberto, setDetalheAberto] = useState<string | null>(null);

  const intervalo = useMemo(() => {
    if (periodo === "dia") return { inicio: diaReferencia, fim: diaReferencia };
    if (periodo === "semana") return intervaloDaSemana(diaReferencia);
    return { inicio: `${mes}-01`, fim: fimDoMes(mes) };
  }, [diaReferencia, mes, periodo]);

  const headers = session?.access_token
    ? { Authorization: `Bearer ${session.access_token}` }
    : undefined;
  const queryKey = ["desempenho-mecanicos", modo, intervalo.inicio, intervalo.fim];
  const { data, isPending, error } = useQuery({
    queryKey,
    enabled: !!headers && (proprio || role === "gerente"),
    queryFn: async () => {
      if (!headers) throw new Error("Sessão expirada. Entre novamente.");
      return carregarDesempenhoMecanicos({
        headers,
        data: {
          inicio: intervalo.inicio,
          fim: intervalo.fim,
        },
      });
    },
    staleTime: 30_000,
  });

  const resultados = data?.resultados ?? [];
  const resultadosVisiveis =
    !proprio && mecanicoId
      ? resultados.filter((resultado) => resultado.mecanicoId === mecanicoId)
      : resultados;

  return (
    <section className="mb-8 space-y-4">
      <div className="card-surface space-y-4 p-4 md:p-6">
        <div>
          <h2 className="font-display text-xl font-bold uppercase">
            {proprio ? "Meu desempenho" : "Desempenho da equipe"}
          </h2>
          <p className="text-sm text-muted-foreground">
            Valor reconhecido para a meta por OS finalizada e serviço concluído; não é uma
            confirmação de recebimento no Caixa.
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Período do desempenho">
            {(["dia", "semana", "mes"] as const).map((opcao) => (
              <Button
                key={opcao}
                size="sm"
                variant={periodo === opcao ? "default" : "outline"}
                onClick={() => setPeriodo(opcao)}
              >
                {opcao === "dia" ? "Dia" : opcao === "semana" ? "Semana" : "Mês"}
              </Button>
            ))}
          </div>
          {periodo === "mes" ? (
            <div className="grid gap-1">
              <Label htmlFor={`periodo-mes-${modo}`}>Mês</Label>
              <Input
                id={`periodo-mes-${modo}`}
                type="month"
                value={mes}
                onChange={(event) => setMes(event.target.value)}
                className="w-auto"
              />
            </div>
          ) : (
            <div className="grid gap-1">
              <Label htmlFor={`periodo-dia-${modo}`}>
                {periodo === "dia" ? "Dia" : "Um dia dentro da semana"}
              </Label>
              <Input
                id={`periodo-dia-${modo}`}
                type="date"
                value={diaReferencia}
                onChange={(event) => setDiaReferencia(event.target.value)}
                className="w-auto"
              />
            </div>
          )}
          {!proprio && (
            <div className="grid min-w-56 gap-1">
              <Label htmlFor="filtro-mecanico-desempenho">Mecânico</Label>
              <select
                id="filtro-mecanico-desempenho"
                className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                value={mecanicoId}
                onChange={(event) => {
                  setMecanicoId(event.target.value);
                  setDetalheAberto(null);
                }}
              >
                <option value="">Todos os mecânicos</option>
                {resultados.map((resultado) => (
                  <option key={resultado.mecanicoId} value={resultado.mecanicoId}>
                    {resultado.nome}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {isPending && <p className="text-sm text-muted-foreground">Calculando o período…</p>}
        {error && (
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            {proprio
              ? "Seu desempenho ainda não está habilitado pelo gerente ou não foi possível carregar esta consulta."
              : "Não foi possível carregar o desempenho para este período."}
          </p>
        )}
        {data && !error && (
          <>
            <p className="text-xs text-muted-foreground">
              Período: {dataLegivel(data.periodo.inicio)} a {dataLegivel(data.periodo.fim)}
            </p>
            <p className="rounded-md border border-primary/20 bg-primary/5 p-3 text-sm">
              O realizado e os serviços seguem o filtro escolhido. O bônus estimado a pagar é
              calculado por mês-calendário completo e aparece no resumo mensal; não é confirmação de
              pagamento no Caixa.
            </p>
            {!proprio && (
              <div className="flex justify-end print:hidden">
                <Button
                  variant="outline"
                  onClick={() =>
                    imprimirRelatorio({
                      resultados,
                      periodo: data.periodo,
                      titulo: "Relatório consolidado de desempenho",
                      ...(typeof data.servicosSemMecanico === "number"
                        ? { servicosSemMecanico: data.servicosSemMecanico }
                        : {}),
                    })
                  }
                >
                  <i className="fa-solid fa-file-pdf" /> Imprimir / Salvar PDF de todos
                </Button>
              </div>
            )}
            {modo === "gerente" && (data.servicosSemMecanico ?? 0) > 0 && (
              <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                {data.servicosSemMecanico} serviço(s) concluído(s) sem mecânico atribuído foram
                deixados fora dos totais individuais.
              </p>
            )}
            <div className="space-y-3">
              {resultadosVisiveis.map((resultado) => {
                const aberto = detalheAberto === resultado.mecanicoId;
                return (
                  <article key={resultado.mecanicoId} className="rounded-md border p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold">
                          {resultado.nome}
                          {!resultado.ativo && (
                            <span className="ml-2 text-xs text-muted-foreground">(inativo)</span>
                          )}
                        </p>
                        <p className="mt-1 text-sm text-muted-foreground">Realizado no período</p>
                        <p className="num text-xl font-bold">
                          {moeda(resultado.totalPeriodoCentavos)}
                        </p>
                      </div>
                      {!proprio && (
                        <div className="flex flex-wrap gap-2 print:hidden">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              imprimirRelatorio({
                                resultados: [resultado],
                                periodo: data.periodo,
                                titulo: `Relatório individual — ${resultado.nome}`,
                              })
                            }
                          >
                            <i className="fa-solid fa-file-pdf" /> Relatório individual
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setDetalheAberto(aberto ? null : resultado.mecanicoId)}
                          >
                            {aberto ? "Ocultar detalhes" : "Mostrar detalhes"}
                          </Button>
                        </div>
                      )}
                    </div>

                    <div className="mt-4 overflow-x-auto">
                      <table className="w-full min-w-[32rem] text-left text-sm">
                        <thead>
                          <tr className="border-b text-xs text-muted-foreground">
                            <th className="py-2 pr-3 font-medium">Mês</th>
                            <th className="py-2 pr-3 font-medium">Realizado no mês</th>
                            <th className="py-2 pr-3 font-medium">Meta</th>
                            <th className="py-2 pr-3 font-medium">Bônus estimado a pagar</th>
                            <th className="py-2 font-medium">Base</th>
                          </tr>
                        </thead>
                        <tbody>
                          {resultado.meses.map((resumo) => (
                            <tr key={resumo.mes} className="border-b last:border-0">
                              <td className="py-2 pr-3">{resumo.mes}</td>
                              <td className="py-2 pr-3">{moeda(resumo.totalCentavos)}</td>
                              <td className="py-2 pr-3">{moeda(resumo.metaCentavos)}</td>
                              <td className="py-2 pr-3">
                                {moeda(resumo.bonusCentavos)}
                                <span className="block text-xs text-muted-foreground">
                                  {resumo.tipoBonus === "valor_fixo"
                                    ? `Fixo: ${moeda(resumo.valorBonusFixoCentavos)}`
                                    : `Taxa sobre excedente: ${percentual(resumo.percentualBonus)}`}
                                </span>
                              </td>
                              <td className="py-2">
                                {resumo.incluirPecas ? "Mão de obra + peças" : "Mão de obra"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {(aberto || proprio) && (
                      <div className="mt-4 overflow-x-auto">
                        <h3 className="mb-2 text-sm font-semibold">Serviços no período</h3>
                        <table className="w-full min-w-[30rem] text-left text-sm">
                          <thead>
                            <tr className="border-b text-xs text-muted-foreground">
                              <th className="py-2 pr-3 font-medium">Dia</th>
                              <th className="py-2 pr-3 font-medium">OS</th>
                              <th className="py-2 pr-3 font-medium">Serviço</th>
                              <th className="py-2 text-right font-medium">Valor para a meta</th>
                            </tr>
                          </thead>
                          <tbody>
                            {resultado.linhas.map((linha, index) => (
                              <tr
                                key={`${linha.numeroOs}-${linha.dia}-${index}`}
                                className="border-b last:border-0"
                              >
                                <td className="py-2 pr-3">{dataLegivel(linha.dia)}</td>
                                <td className="py-2 pr-3">#{linha.numeroOs}</td>
                                <td className="py-2 pr-3">{linha.servico}</td>
                                <td className="py-2 text-right">{moeda(linha.valorCentavos)}</td>
                              </tr>
                            ))}
                            {resultado.linhas.length === 0 && (
                              <tr>
                                <td colSpan={4} className="py-4 text-center text-muted-foreground">
                                  Nenhum serviço elegível neste período.
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </article>
                );
              })}
              {resultadosVisiveis.length === 0 && (
                <p className="rounded-md border p-4 text-sm text-muted-foreground">
                  Nenhum mecânico ou resultado encontrado.
                </p>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

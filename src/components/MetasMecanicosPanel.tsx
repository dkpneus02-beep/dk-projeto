import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/hooks/useAuth";
import {
  alterarVisibilidadeDesempenho,
  carregarDesempenhoMecanicos,
  carregarConfiguracaoMetas,
  salvarMetaMensal,
  salvarRegraMensal,
} from "@/lib/desempenho-mecanicos.server";
import { invalidarConsultasDesempenho } from "@/lib/desempenho-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

function mesOficinaAtual() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Recife",
    year: "numeric",
    month: "2-digit",
  }).format(new Date());
}

function ultimoDiaDoMes(mes: string) {
  const [ano, numeroMes] = mes.split("-").map(Number);
  return new Date(Date.UTC(ano, numeroMes, 0)).toISOString().slice(0, 10);
}

function formatarMoeda(valor: number) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(valor);
}

function percentualComNoMaximoTresCasas(valor: number) {
  return Math.abs(valor * 1000 - Math.round(valor * 1000)) < 1e-7;
}

export function MetasMecanicosPanel() {
  const queryClient = useQueryClient();
  const { session } = useAuth();
  const [mes, setMes] = useState(mesOficinaAtual);
  const [metaRascunho, setMetaRascunho] = useState<Record<string, string>>({});
  const [incluirPecas, setIncluirPecas] = useState(false);
  const [tipoBonus, setTipoBonus] = useState<"percentual_excedente" | "valor_fixo">(
    "percentual_excedente",
  );
  const [percentual, setPercentual] = useState("");
  const [valorBonusFixo, setValorBonusFixo] = useState("");
  const [motivo, setMotivo] = useState("");
  const queryKey = useMemo(() => ["metas-mecanicos", mes], [mes]);
  const headers = session?.access_token
    ? { Authorization: `Bearer ${session.access_token}` }
    : undefined;

  const { data, isPending, error } = useQuery({
    queryKey,
    enabled: !!headers,
    queryFn: async () => {
      if (!headers) throw new Error("Sessão expirada. Entre novamente.");
      return carregarConfiguracaoMetas({ headers, data: { mes } });
    },
  });

  const { data: apuracao } = useQuery({
    queryKey: ["desempenho-metas-mensais", mes],
    enabled: !!headers,
    queryFn: async () => {
      if (!headers) throw new Error("Sessão expirada. Entre novamente.");
      return carregarDesempenhoMecanicos({
        headers,
        data: { inicio: `${mes}-01`, fim: ultimoDiaDoMes(mes) },
      });
    },
    staleTime: 30_000,
  });

  useEffect(() => {
    if (!data) return;
    setIncluirPecas(data.regra.incluir_pecas);
    setTipoBonus(data.regra.tipo_bonus ?? "percentual_excedente");
    setPercentual(data.regra.percentual_bonus?.toString() ?? "");
    setValorBonusFixo(data.regra.valor_bonus_fixo?.toString() ?? "");
    setMotivo("");
    setMetaRascunho(
      Object.fromEntries(
        data.mecanicos.map((mecanico) => [mecanico.id, String(data.metas[mecanico.id] ?? "")]),
      ),
    );
  }, [data]);

  const invalidar = () => invalidarConsultasDesempenho(queryClient, mes);
  const salvarRegra = useMutation({
    mutationFn: async () => {
      if (!headers) throw new Error("Sessão expirada. Entre novamente.");
      const valor = percentual.trim() === "" ? null : Number(percentual);
      if (valor !== null && (!Number.isFinite(valor) || valor < 0 || valor > 100)) {
        throw new Error("Informe um percentual entre 0 e 100, ou deixe em branco.");
      }
      const fixo = valorBonusFixo.trim() === "" ? null : Number(valorBonusFixo);
      if (fixo !== null && (!Number.isFinite(fixo) || fixo < 0)) {
        throw new Error("Informe um valor fixo válido ou deixe em branco.");
      }
      return salvarRegraMensal({
        headers,
        data: {
          mes,
          incluirPecas,
          tipoBonus,
          percentualBonus: tipoBonus === "percentual_excedente" ? valor : null,
          valorBonusFixo: tipoBonus === "valor_fixo" ? fixo : null,
          motivo,
        },
      });
    },
    onSuccess: () => {
      toast.success("Regra mensal salva.");
      setMotivo("");
      return invalidar();
    },
    onError: (erro: Error) => toast.error(erro.message),
  });

  const salvarMeta = useMutation({
    mutationFn: async ({ mecanicoId, valor }: { mecanicoId: string; valor: number }) => {
      if (!headers) throw new Error("Sessão expirada. Entre novamente.");
      return salvarMetaMensal({ headers, data: { mes, mecanicoId, valor, motivo } });
    },
    onSuccess: () => {
      toast.success("Meta mensal salva.");
      setMotivo("");
      return invalidar();
    },
    onError: (erro: Error) => toast.error(erro.message),
  });

  const alterarVisibilidade = useMutation({
    mutationFn: async ({ mecanicoId, mostrar }: { mecanicoId: string; mostrar: boolean }) => {
      if (!headers) throw new Error("Sessão expirada. Entre novamente.");
      return alterarVisibilidadeDesempenho({ headers, data: { mecanicoId, mostrar } });
    },
    onSuccess: () => {
      toast.success("Permissão de desempenho atualizada.");
      return invalidar();
    },
    onError: (erro: Error) => toast.error(erro.message),
  });

  const mesFechado = data?.regra.fechado === true || mes < mesOficinaAtual();
  const motivoAnterior = data?.regra.motivo_ultima_alteracao?.trim();
  const motivoObrigatorio =
    mesFechado &&
    (motivo.trim().length === 0 || (!!motivoAnterior && motivoAnterior === motivo.trim()));
  const percentualNumerico = percentual.trim() === "" ? null : Number(percentual);
  const percentualValido =
    percentualNumerico === null ||
    (Number.isFinite(percentualNumerico) &&
      percentualNumerico >= 0 &&
      percentualNumerico <= 100 &&
      percentualComNoMaximoTresCasas(percentualNumerico));
  const valorBonusFixoNumerico = valorBonusFixo.trim() === "" ? null : Number(valorBonusFixo);
  const valorBonusFixoValido =
    valorBonusFixoNumerico === null ||
    (Number.isFinite(valorBonusFixoNumerico) && valorBonusFixoNumerico >= 0);
  const regraBonusValida =
    tipoBonus === "percentual_excedente" ? percentualValido : valorBonusFixoValido;

  return (
    <section className="mb-8 space-y-4">
      <div className="card-surface space-y-4 p-4 md:p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-bold uppercase">Metas e bonificação</h2>
            <p className="text-sm text-muted-foreground">
              Cada meta é individual. A taxa e a inclusão de peças são comuns à equipe no mês.
            </p>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="mes-metas">Mês de referência</Label>
            <Input
              id="mes-metas"
              type="month"
              value={mes}
              onChange={(event) => setMes(event.target.value)}
              className="w-auto"
            />
          </div>
        </div>

        {isPending && <p className="text-sm text-muted-foreground">Carregando metas…</p>}
        {error && <p className="text-sm text-destructive">Não foi possível carregar as metas.</p>}

        {data && (
          <>
            {mesFechado && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                Mês encerrado. Qualquer correção exige um motivo novo, que ficará na auditoria.
              </div>
            )}

            <div className="grid gap-4 rounded-md border p-4 md:grid-cols-[1fr_1fr_1fr_auto] md:items-end">
              <div className="flex items-center gap-3">
                <Switch
                  id="incluir-pecas-meta"
                  checked={incluirPecas}
                  onCheckedChange={setIncluirPecas}
                />
                <Label htmlFor="incluir-pecas-meta" className="cursor-pointer">
                  Incluir preço de venda das peças na base
                </Label>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="tipo-bonus">Regra da bonificação</Label>
                <select
                  id="tipo-bonus"
                  className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                  value={tipoBonus}
                  onChange={(event) =>
                    setTipoBonus(event.target.value as "percentual_excedente" | "valor_fixo")
                  }
                >
                  <option value="percentual_excedente">Percentual somente sobre o excedente</option>
                  <option value="valor_fixo">Valor fixo ao atingir/superar a meta</option>
                </select>
                {tipoBonus === "percentual_excedente" ? (
                  <>
                    <Label htmlFor="percentual-bonus">Percentual sobre o excedente (%)</Label>
                    <Input
                      id="percentual-bonus"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      max="100"
                      step="0.001"
                      placeholder="Não configurado"
                      value={percentual}
                      onChange={(event) => setPercentual(event.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      Até 3 casas decimais. Deixe em branco para não calcular o bônus.
                    </p>
                  </>
                ) : (
                  <>
                    <Label htmlFor="valor-bonus-fixo">Valor fixo (R$)</Label>
                    <Input
                      id="valor-bonus-fixo"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      placeholder="Não configurado"
                      value={valorBonusFixo}
                      onChange={(event) => setValorBonusFixo(event.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      Pago uma única vez quando o realizado alcançar a meta.
                    </p>
                  </>
                )}
              </div>
              <Button
                onClick={() => salvarRegra.mutate()}
                disabled={salvarRegra.isPending || !regraBonusValida || motivoObrigatorio}
              >
                {salvarRegra.isPending && <i className="fa-solid fa-circle-notch fa-spin" />}
                Salvar regra do mês
              </Button>
            </div>

            {mesFechado && (
              <div className="grid gap-1">
                <Label htmlFor="motivo-correcao">
                  Motivo obrigatório para correção do mês fechado
                </Label>
                <Input
                  id="motivo-correcao"
                  value={motivo}
                  onChange={(event) => setMotivo(event.target.value)}
                  maxLength={500}
                  placeholder="Descreva por que esta correção é necessária"
                />
              </div>
            )}

            <div className="space-y-3">
              {(data.mecanicos ?? []).map((mecanico) => {
                const valorRascunho = metaRascunho[mecanico.id] ?? "";
                const metaConfigurada = valorRascunho.trim() !== "";
                const valor = metaConfigurada ? Number(valorRascunho) : Number.NaN;
                const maxSlider = Math.max(
                  10_000,
                  Math.ceil((Math.max(Number.isFinite(valor) ? valor : 1, 1) * 2) / 1000) * 1000,
                );
                const resumoBonus = apuracao?.resultados
                  .find((resultado) => resultado.mecanicoId === mecanico.id)
                  ?.meses.find((item) => item.mes === mes);
                return (
                  <article key={mecanico.id} className="rounded-md border p-4">
                    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold">{mecanico.nome || "Mecânico sem nome"}</p>
                        {!mecanico.ativo && (
                          <p className="text-xs text-muted-foreground">Inativo</p>
                        )}
                        <p className="mt-1 text-sm">
                          Bônus estimado a pagar neste mês:{" "}
                          <strong>
                            {resumoBonus?.bonusCentavos == null
                              ? apuracao
                                ? "Não configurado"
                                : "Calculando…"
                              : formatarMoeda(resumoBonus.bonusCentavos / 100)}
                          </strong>
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Label htmlFor={`mostrar-${mecanico.id}`} className="text-sm">
                          Mostrar somente o próprio desempenho
                        </Label>
                        <Switch
                          id={`mostrar-${mecanico.id}`}
                          checked={mecanico.mostrar_desempenho}
                          disabled={alterarVisibilidade.isPending}
                          onCheckedChange={(mostrar) =>
                            alterarVisibilidade.mutate({ mecanicoId: mecanico.id, mostrar })
                          }
                        />
                      </div>
                    </div>
                    <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_10rem_auto] md:items-end">
                      <div className="grid gap-2">
                        <Label htmlFor={`slider-${mecanico.id}`}>
                          Meta mensal:{" "}
                          {metaConfigurada && Number.isFinite(valor)
                            ? formatarMoeda(valor)
                            : "Não configurada"}
                        </Label>
                        <input
                          id={`slider-${mecanico.id}`}
                          className="w-full accent-primary"
                          type="range"
                          min="0"
                          max={maxSlider}
                          step="10"
                          value={
                            Number.isFinite(valor) ? Math.min(Math.max(valor, 0), maxSlider) : 0
                          }
                          onChange={(event) =>
                            setMetaRascunho((atual) => ({
                              ...atual,
                              [mecanico.id]: event.target.value,
                            }))
                          }
                          aria-label={`Ajustar meta de ${mecanico.nome ?? "mecânico"}`}
                        />
                        <div className="flex justify-between text-xs text-muted-foreground">
                          <span>R$ 0,00</span>
                          <span>{formatarMoeda(maxSlider)} (faixa ajustável)</span>
                        </div>
                      </div>
                      <div className="grid gap-1">
                        <Label htmlFor={`meta-${mecanico.id}`}>Digitar valor (R$)</Label>
                        <Input
                          id={`meta-${mecanico.id}`}
                          type="number"
                          min="0"
                          step="0.01"
                          inputMode="decimal"
                          value={metaRascunho[mecanico.id] ?? ""}
                          onChange={(event) =>
                            setMetaRascunho((atual) => ({
                              ...atual,
                              [mecanico.id]: event.target.value,
                            }))
                          }
                        />
                      </div>
                      <Button
                        variant="outline"
                        disabled={
                          salvarMeta.isPending ||
                          !metaConfigurada ||
                          !Number.isFinite(valor) ||
                          valor < 0 ||
                          motivoObrigatorio
                        }
                        onClick={() => salvarMeta.mutate({ mecanicoId: mecanico.id, valor })}
                      >
                        Salvar meta
                      </Button>
                    </div>
                  </article>
                );
              })}
              {data.mecanicos.length === 0 && (
                <p className="rounded-md border p-4 text-sm text-muted-foreground">
                  Não há mecânicos ativos ou cadastrados para configurar.
                </p>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

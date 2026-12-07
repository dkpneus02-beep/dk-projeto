import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { brl, FORMAS_PAGAMENTO } from "@/lib/format";
import { calculateChange, isValidCashReceived } from "@/lib/payment";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type FormaPagamentoConfirmada = {
  id: string;
  forma: string;
  valor_recebido?: number | null;
};

type PagamentoPendente = {
  id: string;
  forma: string;
  valor: number;
  parcelas: number;
};

export function ConfirmarRecebimentoDialog({
  atendimentoId,
  total,
  trigger,
  disabled = false,
  onConfirm,
  onPendingFormUpdated,
}: {
  atendimentoId: string;
  total: number;
  trigger: ReactNode;
  disabled?: boolean;
  onConfirm: (pagamentos: FormaPagamentoConfirmada[]) => Promise<void>;
  onPendingFormUpdated?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [carregando, setCarregando] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [salvandoFormaId, setSalvandoFormaId] = useState<string | null>(null);
  const [pagamentos, setPagamentos] = useState<PagamentoPendente[]>([]);
  const [formas, setFormas] = useState<Record<string, string>>({});
  const [valoresRecebidos, setValoresRecebidos] = useState<Record<string, string>>({});

  const carregarPagamentos = async () => {
    setCarregando(true);
    setPagamentos([]);
    setFormas({});
    setValoresRecebidos({});
    try {
      const { data, error } = await supabase
        .from("pagamentos")
        .select("id, forma, valor, parcelas")
        .eq("atendimento_id", atendimentoId)
        .eq("pago", false)
        .order("created_at", { ascending: true });
      if (error) throw error;
      const pendentes = (data ?? []).map((pagamento) => ({
        id: pagamento.id,
        forma: pagamento.forma,
        valor: Number(pagamento.valor),
        parcelas: pagamento.parcelas,
      }));
      setPagamentos(pendentes);
      setValoresRecebidos(
        Object.fromEntries(
          pendentes.map((pagamento) => [pagamento.id, pagamento.valor.toFixed(2)]),
        ),
      );
      setFormas(
        Object.fromEntries(
          pendentes.map((pagamento) => [
            pagamento.id,
            (FORMAS_PAGAMENTO as readonly string[]).includes(pagamento.forma)
              ? pagamento.forma
              : "",
          ]),
        ),
      );
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Não foi possível carregar os pagamentos pendentes.",
      );
    } finally {
      setCarregando(false);
    }
  };

  const confirmar = async () => {
    if (!pagamentos.length) return;
    const formasSelecionadas = pagamentos.map((pagamento) => ({
      id: pagamento.id,
      forma: formas[pagamento.id] ?? "",
      valor_recebido:
        formas[pagamento.id] === "Dinheiro" ? Number(valoresRecebidos[pagamento.id]) : null,
    }));
    if (
      formasSelecionadas.some(
        (pagamento) => !(FORMAS_PAGAMENTO as readonly string[]).includes(pagamento.forma),
      )
    ) {
      toast.error("Selecione uma forma válida para cada pagamento pendente.");
      return;
    }
    if (
      pagamentos.some((pagamento) => {
        if (formas[pagamento.id] !== "Dinheiro") return false;
        const recebido = Number(valoresRecebidos[pagamento.id]);
        return !isValidCashReceived(recebido, pagamento.valor);
      })
    ) {
      toast.error(
        "O valor recebido deve ter até duas casas decimais e ser igual ou maior que o pagamento.",
      );
      return;
    }

    setConfirmando(true);
    try {
      await onConfirm(formasSelecionadas);
      setOpen(false);
    } catch {
      // A mutation de origem mostra o erro; mantendo o diálogo aberto, a pessoa pode corrigir ou cancelar.
    } finally {
      setConfirmando(false);
    }
  };

  const salvarFormaPendente = async (pagamento: PagamentoPendente) => {
    const forma = formas[pagamento.id] ?? "";
    if (!(FORMAS_PAGAMENTO as readonly string[]).includes(forma)) {
      toast.error("Selecione uma forma de pagamento válida.");
      return;
    }
    if (forma === pagamento.forma) return;

    setSalvandoFormaId(pagamento.id);
    try {
      const { error } = await supabase.rpc("alterar_forma_pagamento_pendente", {
        _pagamento_id: pagamento.id,
        _forma: forma,
      });
      if (error) throw error;
      setPagamentos((atuais) =>
        atuais.map((item) => (item.id === pagamento.id ? { ...item, forma } : item)),
      );
      toast.success(`Forma alterada para ${forma}. O pagamento continua pendente e nada foi lançado no Caixa.`);
      onPendingFormUpdated?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível salvar a forma pendente.");
    } finally {
      setSalvandoFormaId(null);
    }
  };

  const podeConfirmar =
    !disabled &&
    !carregando &&
    !confirmando &&
    salvandoFormaId === null &&
    pagamentos.length > 0 &&
    pagamentos.every((pagamento) => {
      const forma = formas[pagamento.id] ?? "";
      if (!(FORMAS_PAGAMENTO as readonly string[]).includes(forma)) return false;
      if (forma !== "Dinheiro") return true;
      const recebido = Number(valoresRecebidos[pagamento.id]);
      return isValidCashReceived(recebido, pagamento.valor);
    });
  const somaPendente = pagamentos.reduce((soma, pagamento) => soma + pagamento.valor, 0);

  return (
    <Dialog
      open={open}
      onOpenChange={(proximo) => {
        if (confirmando || salvandoFormaId !== null || disabled) return;
        setOpen(proximo);
        if (proximo) void carregarPagamentos();
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[90vh] w-[calc(100vw-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-display uppercase">Revisar pagamento recebido</DialogTitle>
          <DialogDescription>
            Você pode salvar uma nova forma e manter o pagamento pendente; isso não lança nada no
            Caixa. Selecione Dinheiro para informar quanto o cliente entregou e ver o troco; a nota
            guarda esse valor quando o recebimento é confirmado. O troco é informativo e não aumenta
            o valor lançado no Caixa.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="flex justify-between gap-3 rounded-md bg-muted/60 p-3 text-sm">
            <span>Total da OS</span>
            <strong className="num">{brl(total)}</strong>
          </div>
          {carregando ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              Carregando pagamentos pendentes…
            </p>
          ) : pagamentos.length === 0 ? (
            <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              Não há pagamentos pendentes nesta OS. Atualize a tela antes de tentar novamente.
            </p>
          ) : (
            <>
              {pagamentos.map((pagamento, index) => {
                const selectId = `forma-pendente-${atendimentoId}-${pagamento.id}`;
                return (
                  <div key={pagamento.id} className="space-y-3 rounded-md border p-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="font-medium">Pagamento {index + 1}</p>
                      <p className="num font-semibold">
                        {brl(pagamento.valor)}
                        {pagamento.parcelas > 1 ? ` · ${pagamento.parcelas}x` : ""}
                      </p>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor={selectId}>Forma de pagamento</Label>
                      <Select
                        value={formas[pagamento.id] ?? ""}
                        onValueChange={(forma) =>
                          setFormas((atuais) => ({ ...atuais, [pagamento.id]: forma }))
                        }
                        disabled={confirmando || salvandoFormaId !== null || disabled}
                      >
                        <SelectTrigger id={selectId}>
                          <SelectValue placeholder="Selecione a forma" />
                        </SelectTrigger>
                        <SelectContent>
                          {FORMAS_PAGAMENTO.map((forma) => (
                            <SelectItem key={forma} value={forma}>
                              {forma}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {!(FORMAS_PAGAMENTO as readonly string[]).includes(pagamento.forma) && (
                        <p className="text-xs text-muted-foreground">
                          Forma atual: {pagamento.forma || "não informada"}. Selecione uma forma
                          válida.
                        </p>
                      )}
                      {(formas[pagamento.id] ?? "") !== pagamento.forma && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="mt-2 w-full"
                          disabled={disabled || confirmando || salvandoFormaId !== null}
                          onClick={() => void salvarFormaPendente(pagamento)}
                        >
                          {salvandoFormaId === pagamento.id && (
                            <i className="fa-solid fa-circle-notch fa-spin" />
                          )}
                          Salvar forma e manter pendente
                        </Button>
                      )}
                    </div>
                    {formas[pagamento.id] === "Dinheiro" && (
                      <div className="space-y-1.5 border-t pt-3">
                        <Label htmlFor={`dinheiro-recebido-${pagamento.id}`}>
                          Valor recebido em dinheiro (para calcular o troco)
                        </Label>
                        <Input
                          id={`dinheiro-recebido-${pagamento.id}`}
                          type="number"
                          inputMode="decimal"
                          min={pagamento.valor}
                          step="0.01"
                          value={valoresRecebidos[pagamento.id] ?? ""}
                          onChange={(event) =>
                            setValoresRecebidos((atuais) => ({
                              ...atuais,
                              [pagamento.id]: event.target.value,
                            }))
                          }
                          disabled={confirmando || salvandoFormaId !== null || disabled}
                        />
                        <p className="flex justify-between text-sm">
                          <span className="text-muted-foreground">
                            Troco (informativo; não vai para o Caixa)
                          </span>
                          <strong className="num">
                            {brl(
                              calculateChange(
                                Number(valoresRecebidos[pagamento.id] || 0),
                                pagamento.valor,
                              ),
                            )}
                          </strong>
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
              <div className="flex justify-between gap-3 border-t pt-3 text-sm">
                <span>Total a confirmar</span>
                <strong className="num">{brl(somaPendente)}</strong>
              </div>
            </>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={confirmando || salvandoFormaId !== null}
            onClick={() => setOpen(false)}
          >
            Cancelar
          </Button>
          <Button type="button" disabled={!podeConfirmar} onClick={() => void confirmar()}>
            {confirmando && <i className="fa-solid fa-circle-notch fa-spin" />}
            Confirmar recebimento e lançar no caixa
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

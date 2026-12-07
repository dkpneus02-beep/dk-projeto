import type { QueryClient } from "@tanstack/react-query";

/** Mantém a configuração, a apuração mensal e o painel de desempenho sincronizados. */
export function invalidarConsultasDesempenho(
  queryClient: Pick<QueryClient, "invalidateQueries">,
  mes: string,
) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ["metas-mecanicos", mes] }),
    queryClient.invalidateQueries({ queryKey: ["desempenho-metas-mensais", mes] }),
    queryClient.invalidateQueries({ queryKey: ["desempenho-mecanicos"] }),
  ]);
}

# Seguimento das correções DK — 2026-12-04

## Escopo confirmado

Concluir cuidadosamente as alterações pedidas e publicar somente ao fim das verificações: desempenho e bônus; consulta somente leitura de OS finalizada; várias peças no mesmo serviço e recibo discriminado; troco em pagamento em dinheiro; cópia do código Pix copia-e-cola; identificação de clientes recorrentes pela placa e abertura de uma OS nova.

Decisões confirmadas pelo gerente:

- Bônus configurável por mês: percentual somente sobre o excedente da meta **ou** valor fixo pago uma única vez ao atingir/superar a meta.
- Ocultar mecânicos inativos/excluídos das telas de desempenho, sem apagar cadastros nem histórico. Não classificar mecânicos de teste por nome/e-mail aproximado.
- Na busca pela placa, copiar apenas dados de identificação de um registro escolhido; serviços, pagamentos, fotos, vistoria e observações antigas não devem ir para a nova OS.
- Troco é informativo: o Caixa deve continuar lançando somente o valor devido.

## Ambiente e limites preservados

- Workspace isolado: `/home/ubuntu/dk-followup-20261204`, branch `fix/pecas-layout-desconto-atalho-20260930`, baseado em `77a2518fb9f84ca59e65e803849ceb406e18d2b9`.
- A cópia publicada/original não foi modificada. Não houve commit ou push nesta etapa.
- Não foram consultados registros pessoais/operacionais de OS, clientes ou pagamentos. Não houve escrita no Supabase, aplicação de migration, alteração no Netlify nem novo deploy.
- Supabase principal já identificado em auditoria anterior: `fkkplzwefhjohpfjwcwn`. Site Netlify principal: `dkautocenterr` (`9ff7c002-64c2-4b64-8eac-947511af62e2`). O deploy observado anteriormente era `6b12c519fe689fc382ec3562` (`ready`); nenhum deploy novo foi iniciado.

## Implementado localmente

- Relatório server-side e tela de metas ocultam mecânicos com `ativo=false` ou `deleted_at` preenchido, sem exclusão de registros.
- Regra de bônus implementada como percentual no excedente ou valor fixo mensal pago uma vez ao atingir/superar a meta; a interface mostra estimativa por mecânico e a exportação imprimível/PDF indica a modalidade.
- Criada rota separada de consulta read-only para OS finalizada, com identificação, serviços, pagamentos, observações, vistoria e fotos. A busca da rota restringe-se a OS finalizadas; inclui retorno ao Histórico. O Histórico mantém o botão de desfinalização.
- Nova OS pesquisa histórico por placa normalizada e permite selecionar um registro para copiar apenas os dados de identificação. Não copia serviços, pagamentos, fotos, vistoria ou observações.
- Confirmação de recebimento e finalização imediata capturam valor recebido em espécie; helper comum valida limite e precisão de centavos e calcula o troco. Recibo mostra valor devido, recebido e troco sem mudar o valor enviado ao Caixa.
- Botão/atalho Pix copia o payload de copia-e-cola, e não só uma mensagem; o texto do WhatsApp inclui o código Pix.
- Migration aditiva local `20261204150000_bonus_fixo_e_troco.sql` acrescenta modo fixo de bônus e `pagamentos.valor_recebido`, substitui as RPCs de confirmação para gravar troco informativo e mantém o Caixa no valor devido. A RPC rejeita valor recebido ausente/nulo e valores com mais de duas casas decimais.

## Bloqueio crítico ainda não implementado: várias peças no mesmo serviço

A funcionalidade pedida de associar mais de uma peça a um serviço e imprimir mão de obra e cada peça com seu valor/desconto ainda **não foi implementada**. A tabela atual `atendimento_servicos` armazena um único `peca_id`, quantidade, preço e desconto por linha. Os movimentos de estoque têm unicidade por serviço; a migration local de novembro percorre uma peça por serviço para baixar estoque e inserir CMV. Total, desconto, finalização, estorno, reabertura e recibos também usam o modelo de uma peça por linha.

A revisão estática independente concluiu que não é seguro apenas repetir linhas na UI ou improvisar um agrupamento. O desenho provável precisa de componentes de peça por serviço e de ajustes coordenados em total/descontos, pagamentos, baixas de lotes, movimentos, CMV, estorno/reabertura, leitores/edição/visualização e impressão. A estrutura remota de CMV e seus índices/constraints não estão integralmente descritos no histórico de migrations local. Não foi executada migration ou escrita de dados para esta feature.

## Verificações locais executadas

- `npm ci` concluiu, mas informou 23 vulnerabilidades nas dependências: 7 moderadas, 9 altas e 7 críticas.
- `npm run build` passou após as alterações locais e gerou a rota de consulta read-only.
- Regras de ESLint exceto `prettier/prettier` passaram nos arquivos tocados. O lint global ainda falha: 2.206 diagnósticos (2.195 erros e 11 avisos), principalmente formatação Prettier espalhada pelo repositório e em tipos gerados; não foi aplicado `--fix` global para não criar uma mudança massiva fora do escopo.
- Casos sintéticos passaram para bônus fixo abaixo/igual/acima da meta e percentual somente sobre excedente.
- Casos sintéticos passaram para helper monetário: valor exato, excedente, insuficiente, precisão de centavos, limite e cálculo do troco.
- `git diff --check` passou.
- Parser PostgreSQL `pglast` aceitou os 13 statements externos da migration local. Isso não executa nem valida os corpos PL/pgSQL contra um servidor real; nenhuma migration foi aplicada.
- Uma tentativa de teste direto do HTML do recibo em Node foi bloqueada pelo alias `@/` do projeto; esse teste de impressão permanece pendente. O build passou, mas não equivale a teste de impressão física.

## Pendências e sequência segura

1. Desenhar e implementar a modelagem de várias peças por serviço, preservando OS legadas e evitando dupla contagem; incluir discriminação de mão de obra, cada peça e respectivos descontos no recibo e na reimpressão.
2. Auditar schema remoto de movimentos/CMV e constraints, sem acessar registros pessoais; reconciliar o histórico de migrations. A migration local de metas tem prefixo `20261127160000`, enquanto a produção foi vista anteriormente registrando `20261204134743`; não fazer `db push` antes de reconciliar.
3. Validar em PostgreSQL isolado/staging migrations e fluxos transacionais de total, descontos, igualdade dos pagamentos, estoque/lotes, CMV, estorno, reabertura, recibo e compatibilidade legada. O parser local apenas validou statements externos; corpos PL/pgSQL não foram executados.
4. Adicionar testes da nota discriminada e testar localmente os caminhos finais de pagamento/recibo; investigar as vulnerabilidades existentes sem atualizar dependências fora do escopo sem avaliar impacto.
5. Depois que todo o escopo passar nas verificações, preparar a sequência exata de migrations do banco principal e deploy Netlify autorizado; conferir o status/URL e registrar o resultado.

**Estado final desta sessão:** não está pronto para publicar o escopo completo, pois a alteração de várias peças/nota discriminada é uma exigência central e ainda não foi implementada nem validada com estoque/CMV. Nenhuma publicação parcial foi feita.


## Revalidação read-only do banco — 2026-12-04

Depois da revisão local, foram consultados somente metadados públicos do Supabase principal `fkkplzwefhjohpfjwcwn` (sem executar SQL de escrita e sem selecionar registros de OS/clientes/pagamentos): o histórico lista `20261204134743 / metas_desempenho_mecanicos`, enquanto o arquivo local da migration correspondente mantém prefixo `20261127160000`; isso confirma a divergência de nome/versão e ainda exige reconciliar o histórico antes de um `db push`. O banco ainda não contém `tipo_bonus`, `valor_bonus_fixo` ou `pagamentos.valor_recebido`; a migration local nova é posterior à versão registrada, mas não foi aplicada.

A inspeção de schema confirmou que `atendimento_pecas_movimentos.atendimento_servico_id` tem índice `UNIQUE`; portanto não cabe gravar vários movimentos de estoque para o mesmo serviço. A tabela remota de CMV possui colunas de peça, serviço, quantidade e custo, índice não único por serviço/data e fluxo de estorno que grava movimento CMV de `tipo='estorno'`. Para várias peças, a associação de baixa/CMV precisa ser identificável por componente, sem perder o vínculo ao serviço. O estágio Supabase existente (`cpumvmcxqpzgphvnkaug`) aparece `INACTIVE`; não foi reativado.

## Continuação após autorização do usuário — 2026-12-04/05

- A tentativa de restaurar exclusivamente a homologação existente foi rejeitada pela Supabase: o membro da organização atingiu o limite de 2 projetos gratuitos ativos. A chamada não alterou projeto algum. Não pausar produção, não criar projeto pago e não substituir homologação por testes de escrita em produção.
- A produção foi confirmada como `ACTIVE_HEALTHY`; homologação segue `INACTIVE`. O histórico remoto atual mantém `20261204134743 / metas_desempenho_mecanicos`; migrations de lotes/CMV e descontos aplicadas na produção incluem versões/nomes que não estão representadas da mesma forma no diretório local. **Não usar `db push` cego**; publicar apenas migration aditiva posterior, explicitamente, após validação local e inspeção final do diff.
- Inspeção read-only dos corpos das RPCs remotas confirmou que a finalização transacional grava pagamentos pendentes e a transição de status aciona baixa de estoque e custo de mão de obra; reabertura remove caixa/pagamentos, repõe estoque com custo histórico, grava CMV de estorno, remove movimentos de consumo e estorna custo de mão de obra. Preservar todos esses fluxos.
- Schema remoto observado: movimentos têm `atendimento_servico_id UNIQUE`; CMV tem várias linhas por serviço com tipos `consumo` e `estorno`, mas ainda sem identificador de subcomponente. Evitar backfill ou movimentos/CMV retroativos de OS existentes.
- PostgreSQL 16 foi instalado no Sandbox isolado para testar SQL/PLpgSQL localmente. A instalação terminou; o serviço ainda precisa ser iniciado/configurado.
- A camada de desempenho também precisa considerar componentes de peça quando `incluir_pecas=true`; quando falso, não deve incluir preço de peça adicional como mão de obra do mecânico. Revisar também as telas do Histórico e de visualização read-only, recibos/reimpressão e backup.
- Autorização vigente: continuar as correções e publicar ao final se passar. Testes temporários externos seguem limitados ao staging; enquanto este estiver bloqueado, usar somente banco local sintético. Nenhuma escrita em produção, migration, commit/push ou deploy foi feita durante esta continuação.
- Fontes read-only desta revisão: ferramentas Supabase MCP (`list_projects`, `list_tables` verbose e consultas `execute_sql`) para produção `fkkplzwefhjohpfjwcwn`, sem `SELECT` de linhas de OS, clientes ou pagamentos. `list_tables` retornou também contagens aproximadas de tabelas; elas não foram usadas como dados operacionais. O projeto de homologação `cpumvmcxqpzgphvnkaug` segue inativo.
- Schema exato: `atendimento_pecas_movimentos_atendimento_servico_id_key` é índice UNIQUE sobre `atendimento_servico_id`; `atendimento_pecas_cmv` contém `atendimento_servico_id`, `atendimento_id`, `peca_id`, `quantidade`, `custo_unitario`, `custo_total`, `tipo` e `criado_em`, com índices de consulta por OS e serviço/data, sem unicidade por serviço. A política RLS da tabela de serviços exige `can_view_atendimento` e `mecanico_id_permitido` para INSERT; UPDATE/DELETE só gerente ou o mecânico usuário responsável.
- A RPC remota `reabrir_atendimento_transacional(_atendimento_id)` confirma a remoção transacional de caixa/pagamentos seguida da atualização de status, que dispara os estornos existentes. A RPC `baixar_pecas_atendimento` percorre todas as linhas de `atendimento_servicos` com `peca_id`, chama `consumir_lotes_estoque`, registra movimento pelo ID da linha e CMV; a nova solução deve usar um ID de linha diferente para cada componente e deixar essa rotina/índice sem alterações.
- PostgreSQL 16.15 agora está ativo no Sandbox e a base vazia `dk_components_test` foi criada (sem dados reais). A migration local proposta é `20261205103000_pecas_componentes_no_servico.sql`; nenhum SQL foi aplicado ao Supabase nesta revisão.
- Decisão técnica provisória: cada peça adicional vira uma linha filha em `atendimento_servicos`, com `servico_pai_id`, ID de operação único e validação server-side. Isso reaproveita totais, descontos por linha, consumo de lotes, CMV e estorno existentes; nenhuma OS legada recebe backfill. A migration e a implementação ainda exigem build, teste no PostgreSQL isolado e revisão antes de qualquer publicação.

## Fechamento da continuação — 2026-12-07

Este registro atualiza as pendências anteriores: a funcionalidade de várias peças no mesmo serviço e a nota discriminada **foram implementadas localmente**; o bloqueio atual é de validação contra o schema real e reconciliação do rollout, não falta de implementação local.

### Implementado e revalidado localmente

- Cada peça adicional é uma linha filha própria em `atendimento_servicos`, ligada ao serviço principal, com chave idempotente, preço unitário manual, validações de acesso/status e sem backfill das OS legadas. O movimento mantém IDs próprios por linha para compatibilidade com índice único de estoque e CMV.
- A tela da OS, pátio, dashboard, relatórios, alertas e desempenho distinguem componentes de peças do serviço principal. Componentes acompanham o status do pai, não são contados como mão de obra e não podem ser incluídos/editados após conclusão/finalização.
- Recibo e reimpressão discriminam mão de obra, cada peça, desconto por peça e desconto do balcão; a consulta read-only da OS finalizada mostra dados da OS, serviços/peças, observações e fotos sem expor ação de finalização. O Histórico conserva a desfinalização.
- Metas/bônus contemplam percentual somente sobre o excedente ou valor fixo uma vez ao atingir/superar a meta; há seletor de inclusão de peças, valor previsto do bônus, detalhes e relatório imprimível. Consultas gerenciais filtram mecânicos inativos/excluídos; a conta própria só consulta o próprio desempenho se habilitado. Cadastros e histórico não são apagados.
- Busca por placa normalizada avisa sobre atendimentos anteriores e permite copiar somente dados de identificação para uma OS nova; serviços, pagamentos, fotos, vistoria e observações não são copiados.
- Troco é armazenado como valor recebido informativo e impresso na nota; o Caixa continua recebendo apenas o valor devido. Pix copia-e-cola copia o payload, em vez de apenas a chave ou uma mensagem.

### Verificações repetidas nesta continuação

- `bash supabase/tests/run_pecas_componentes_local.sh`: **PASS** exclusivamente na base PostgreSQL local `dk_components_test`. O fixture cobre retry idempotente, IDs distintos, autorização de mecânico atribuído, preço manual, quantidade/preço, descontos/totais, compatibilidade legada, sincronização de status, baixa/CMV sintéticos, rollback por estoque insuficiente e reabertura/estorno sintéticos.
- Limite importante do fixture: consumidor de lotes e estorno são stubs sintéticos mínimos, não as rotinas reais do Supabase; o teste não substitui homologação no schema remoto. O fixture é destrutivo e o runner bloqueia qualquer database name diferente de `dk_components_test`.
- `node supabase/tests/receipt_performance_components_test.cjs`: **PASS** para mão de obra + duas peças com descontos, desconto de balcão e legado, além da base de desempenho com `incluir_pecas=true/false`.
- Assertions locais adicionais de bônus: **PASS** para percentual apenas sobre excedente e valor fixo pago uma única vez ao atingir/superar a meta.
- `npm run build`: **PASS**, incluindo a rota `atendimento/$id/visualizar`. `src/routeTree.gen.ts` foi regenerado e sua mudança corresponde a essa rota; `.output`/`dist` não aparecem como alterações pendentes no Git.
- ESLint focal: **0 erros e 4 avisos**. A comparação com `HEAD` confirmou que os quatro avisos (`useAlertas.ts`, dois em `index.tsx`, um em `patio.tsx`) já existiam antes destas alterações. A regra de Prettier foi desativada somente nessa execução focal porque o repositório já tem ruído de formatação; o lint global não foi tratado como limpo.
- `git diff --check`: **PASS**. Branch continua `fix/pecas-layout-desconto-atalho-20260930`, HEAD base `77a2518`; alterações permanecem locais, sem commit ou push.

### Gatilhos de publicação ainda bloqueados

- A consulta read-only atual confirmou Supabase de produção `fkkplzwefhjohpfjwcwn` como `ACTIVE_HEALTHY` e homologação `cpumvmcxqpzgphvnkaug` como `INACTIVE`. Não tentei reativá-la, pois a tentativa anterior foi recusada pelo limite de projetos gratuitos ativos da organização.
- O histórico remoto ainda registra `20261204134743 / metas_desempenho_mecanicos`, enquanto o arquivo local correspondente se chama `20261127160000_metas_desempenho_mecanicos.sql`; as migrations locais de bônus/troco e componentes também não aparecem como aplicadas no histórico consultado. As migrations locais de lotes/CMV/descontos têm divergências adicionais de versão/nome. Portanto, **não executar `db push` nem aplicar as migrations em produção** sem reconciliar formalmente o histórico e validar a sequência.
- Não foi possível testar a migration de componentes, regras de bônus/troco, RLS, concorrência e transações completas contra uma homologação ativa com o schema real. O build e a fixture local não demonstram, por si sós, que a sequência de publicação é segura.
- No checkpoint anterior à publicação, não houve teste autenticado ponta a ponta no app nem teste físico de impressão; naquele momento também não havia escrita remota, migration, deploy, commit ou push. Os eventos posteriores estão registrados abaixo.

**Estado naquele checkpoint:** as correções locais passaram nos testes disponíveis, mas a publicação ainda estava bloqueada por reconciliação de schema/histórico. A decisão e os resultados posteriores substituem aquele estado.

## Resultado da comparação read-only de produção — 2026-12-07

Para estreitar a pendência, foram consultados apenas catálogos de schema e definições de funções/triggers do Supabase `fkkplzwefhjohpfjwcwn`; não foram selecionados dados de OS, clientes, pagamentos ou estoque, e nenhuma alteração foi feita.

- A produção já possui `regras_metas_mecanicos_mensais`, `metas_mecanicos_mensais`, `mecanicos.mostrar_desempenho` e `atendimentos.desconto_balcao`. A RPC `finalizar_atendimento_transacional_v2` também existe com `_descontos` e `_desconto_balcao`; portanto o código local não depende de criar novamente a base de metas nem a RPC v2 de finalização.
- Ainda faltam no schema remoto os campos `regras_metas_mecanicos_mensais.tipo_bonus`, `valor_bonus_fixo` e `pagamentos.valor_recebido`, bem como `atendimento_servicos.servico_pai_id`, `operacao_id` e `preco_peca_unitario` e a RPC `adicionar_peca_a_servico`. A versão remota atual de `marcar_atendimento_pago_com_formas` confirma o pagamento e lança o valor devido no Caixa, mas ainda não grava valor recebido/troco.
- Triggers remotos existentes protegem edição de serviços, estado finalizado, inserção, estoque e auditoria. O gatilho legado `recalcular_valor_servico` substitui preço manual pelo preço do catálogo em certas atualizações; a migration local de componentes já inclui um trigger posterior para preservar o preço manual, validado no fixture local.
- A divergência de histórico não significou que se devesse reaplicar todas as migrations locais: a base de metas já existia no remoto sob `20261204134743 / metas_desempenho_mecanicos`, embora o arquivo local correspondente tenha prefixo `20261127160000`. O caminho mínimo aplicado foi não executar essa base nem `db push`, aplicando apenas as duas migrations aditivas posteriores. O staging continua inativo, então os testes locais não equivalem a homologação remota.
- A migration `20261204150000_bonus_fixo_e_troco.sql` foi executada em PostgreSQL local sintético temporário isolado, com PASS: criação das colunas/constraints, confirmação multi-forma com valor recebido e troco informativo, Caixa somente pelo valor devido, compatibilidade do RPC legado e rejeição de recebido inferior/mais de duas casas e bônus inválido. O banco temporário foi removido ao final. O fixture imita apenas as estruturas/colunas usadas pelas funções; não substitui a validação no schema remoto.
- O `finalizar_atendimento_transacional_v2` remoto existente foi lido e confirma suporte aos descontos por peça e desconto do balcão. Não se identificou, nesta comparação, razão para criar outro site, projeto Supabase ou usuário temporário.

**Escopo desta checagem:** somente leitura de metadados/rotinas no banco ativo. Nenhuma migration foi aplicada, nenhum registro de negócio foi lido, e nenhum deploy, commit ou push foi iniciado.

## Aplicação final do schema e prontidão do deploy — 2026-12-07

- A validação local sintética da migration de bônus/troco passou. Considerando o schema remoto lido e a homologação inativa, foram aplicadas somente as duas migrations aditivas aprovadas, em ordem: `20261204150000_bonus_fixo_e_troco` e `20261205103000_pecas_componentes_no_servico`. **Não** foi executada a migration-base de metas `20261127160000` nem `db push`.
- O Supabase registrou os números remotos `20261207115449` e `20261207115538`, respectivamente. Leitura read-only confirmou as três colunas de componente, constraint, índices e a RPC `adicionar_peca_a_servico`; também confirmou `tipo_bonus`, `valor_bonus_fixo` e `pagamentos.valor_recebido`. Não foram criadas OS, peças, pagamentos ou linhas de teste no banco de produção; não houve backfill.
- `npm run build` e `git diff --check` passaram depois das migrations. O commit `cc4706086f631675d00d9fe9108fb2006fe5a0e5` foi criado e enviado à branch `fix/pecas-layout-desconto-atalho-20260930` do repositório GitHub `dkpneus02-beep/dk-projeto`; a branch `main` não foi alterada.
- O deploy de produção Netlify `6b169ef283b4cda0abdbfa88` foi iniciado no site existente `dkautocenterr`. O link exclusivo do deploy respondeu HTTP 200 e serviu HTML: `https://6b169ef283b4cda0abdbfa88--dkautocenterr.netlify.app`; o domínio principal é `https://dkautocenterr.netlify.app`. Nenhum site novo foi criado.
- Não houve teste autenticado ponta a ponta nem teste físico de impressão; o staging permanece inativo. Não foram inseridos dados de teste no Supabase de produção. O deploy e a resposta HTTP confirmam publicação/serviço do bundle, não substituem a validação operacional da loja.


## Diagnóstico pontual após a reclamação — 2026-12-07

Checagens read-only feitas no domínio ativo `https://dkautocenterr.netlify.app` e no Supabase de produção `fkkplzwefhjohpfjwcwn`; sem escrita de dados nesta checagem.

- A comparação SHA-256 dos módulos locais com os URLs publicados confirmou que o Netlify realmente serviu o bundle local publicado: `atendimento._id-BY1RBtor.js`, `ConfirmarRecebimentoDialog-CW5vVAcH.js` e `receipt-Bxosauku.js`. O bundle contém o botão de adicionar componente e a UI de troco; portanto não se tratava apenas de deploy antigo. O recibo publicado também contém a linha indevida de garantia.
- A UI atual oculta a edição de peças quando o serviço está `concluido`, mesmo com a OS ainda aberta; a RPC e o trigger do banco repetem a mesma restrição. Isso bloqueia o gerente de anexar uma segunda peça a um serviço já concluído, antes de finalizar a OS.
- O recibo condiciona `valor_recebido` à forma Dinheiro **e** `pago !== false`; se o valor recebido estiver presente em um pagamento pendente, a nota o esconde. A nota pendente sem valor recebido continua sem troco, corretamente; não deve marcar pagamento como pago nem lançar Caixa para imprimir troco.
- A tela de edição de peça marca “Custo médio ponderado” como somente leitura e o trigger de produção `pecas_bloquear_alteracao_direta_saldo` rejeita qualquer UPDATE direto de `pecas.preco_custo`, orientando usar operação autorizada. A rotina de ajuste de saldo altera custo apenas quando cria entrada de quantidade; não existe operação de correção de custo sem mexer no saldo.
- Consulta read-only de `peca_lotes` encontrou 7 itens soft-deleted (ocultos da tela normal) ainda com estoque e lotes de saldo positivo: BUCHA MAIOR DA BANDEIJA DIANTEIRA, MIC, Mann-Filter, PNEU HIFLY 175/75R14, PNEU HIFLY 175/70R13, Selenia 15W40 e PNEU IRONHEAD 185/70R14. Nenhum lote/item foi restaurado, excluído ou alterado; esse dado deve ser conciliado pelo gerente, sem apagar histórico.
- O diálogo de revisão de recebimento carrega a nova forma localmente, mas só persiste quando executa a RPC que também confirma o pagamento. Não existe ação distinta para alterar forma com `pago=false` e sem lançamento em Caixa.


## Correções da reclamação e validação de 2026-12-07

O recibo agora exibe recebido/troco informativo quando há `valor_recebido`, inclusive se o pagamento permanece pendente, e remove a linha de garantia; o valor lançado no Caixa continua sendo somente o devido. O gerente pode anexar peças distintas a serviço concluído enquanto a OS estiver aberta; o mecânico continua bloqueado nesse estado. A forma de pagamento pendente pode ser salva separadamente, sem confirmação nem movimento de Caixa.

A correção de custo requer motivo e grava custo anterior/novo, operador, saldo e snapshots dos lotes afetados. Atualiza `pecas.preco_custo` e apenas lotes com saldo positivo; lotes consumidos não mudam. A operação aborta se os saldos dos lotes não conferirem com o estoque. O gerente pode revisar itens arquivados com saldo e restaurar cada um manualmente; não houve restauração automática nem alteração de estoque/lotes, e a RPC recusa SKU duplicado ativo.

`bash supabase/tests/run_pecas_componentes_local.sh` e `node supabase/tests/receipt_performance_components_test.cjs`: **PASS** na base sintética local, cobrindo autorização, serviço concluído, pagamento pendente sem Caixa, custo auditado/idempotente, lotes consumidos, restauração sem alteração de saldo, recibo discriminado, descontos e desempenho com/sem peças. `npm run build` e `git diff --check`: **PASS**. ESLint focal: **0 erros e 1 aviso preexistente** em `patio.tsx`. `npx tsc --noEmit` ainda retorna 16 erros preexistentes em oito arquivos; os diagnósticos do arquivo `atendimento.$id.tsx` estão em trechos distintos das alterações desta correção, e nenhum aponta para a nova UI de custo/recebimento.

A migration `20261207120000_corrigir_fluxos_pecas_pagamentos_custo.sql` foi aplicada somente ao Supabase principal `fkkplzwefhjohpfjwcwn`, registrado como versão remota `20261207123230`. Não foram inseridos dados de OS, pagamentos, lotes ou peças. A leitura de metadados confirmou que a RPC de custo é `SECURITY DEFINER` do proprietário `postgres`; o trigger existente só bloqueia `CURRENT_USER` `anon` ou `authenticated`, não essa operação autorizada. O linter reportou avisos de segurança/performance já existentes e avisos gerais para funções `SECURITY DEFINER` acessíveis a `authenticated`; as novas RPCs validam internamente o papel/gerente. Nenhum registro operacional foi consultado.

O commit `36217b5` foi criado e enviado em fast-forward à branch `fix/pecas-layout-desconto-atalho-20260930` do repositório `dkpneus02-beep/dk-projeto`; `main` não foi alterada. O deploy Netlify existente `6b16a8080a62156889973804` ficou `ready` no site `dkautocenterr` (site ID `9ff7c002-64c2-4b64-8eac-947511af62e2`), com 21 assets enviados e uma função de servidor.

O permalink do deploy `https://6b16a8080a62156889973804--dkautocenterr.netlify.app` e o domínio principal `https://dkautocenterr.netlify.app` responderam HTTP 200. Os quatro bundles abaixo tiveram SHA-256 idêntico ao build local nos dois endereços; o bundle do recibo não contém mais `Garantia válida até`:

| Asset | SHA-256 |
|---|---|
| `ConfirmarRecebimentoDialog-DGdjoaB3.js` | `84feebc66f7f4cc802f333ec733090bbdf3f560f54f593cfa69718ac6fe88542` |
| `atendimento._id-DuK3QBfH.js` | `4c26550927d173e8ad48a88e6e43a355eab6e30b6cde53effb8063401d4b8d28` |
| `pecas-DXsEfOZC.js` | `a654bebc87a209c6a6373f1e1e6da5976ba736b14b0933cf9198416c603eff43` |
| `receipt-aLG2Yby2.js` | `fdd2a7a6aadaba9681aa47d97c00564a2f6242757c3bf2bf26a0cdb2412d63d1` |

Não houve teste autenticado ponta a ponta na loja nem impressão física. Os sete itens arquivados com saldo apontados no diagnóstico anterior continuam sem restauração automática; cabe ao gerente revisar cada item pela nova lista e restaurar apenas os que conferir.


## Ajustes adicionais após a reclamação — 2026-12-07 (pré-publicação)

- Nova compra de peça: a instrução agora pede quantidade e custo no fluxo de entrada, explica que isso aumenta o saldo, cria lote e recalcula o custo médio. Correção de custo antigo continua em ação separada, com motivo/auditoria e sem alterar a quantidade. A operação é restrita ao gerente; não alterei lotes nem registros nesta rodada.
- O botão foi renomeado para **“Revisar itens arquivados com saldo”**. O diálogo explica que é uma lista para conferência/restauração individual: restaurar só torna aquele item visível e não altera saldo, lotes ou custo. Continua sem restauração automática.
- Detalhes e PDF identificam o bônus como **estimativa mensal a pagar**, calculada pelo mês-calendário completo. A explicação esclarece que filtro diário/semanal limita os serviços/realizado apresentados, não muda o bônus mensal nem confirma lançamento no Caixa. Salvar meta/regra/visibilidade invalida as consultas relacionadas de configuração, apuração mensal e desempenho.
- Finalização com dinheiro inicializa o campo recebido com o devido, calcula o troco, grava o valor informativo para a nota e deixa explícito que o Caixa lança apenas o devido. Pagamento pendente sem valor recebido continua sem troco inventado; alterar forma pendente continua sem confirmar recebimento nem lançar Caixa.
- Foto indisponível na visualização mostra placeholder, link do endereço salvo e tentativa de recarregar. Não altera a URL/OS e não recupera arquivo que o ImgBB tenha removido ou tornado inacessível.
- Diálogos têm altura máxima e rolagem interna para telas menores. **Isso não demonstra que a rolagem da página Mecânicos foi corrigida.** A composição principal usa a rolagem nativa da página e não foi reproduzida em sessão autenticada; não há confirmação visual da barra parar no meio nem base segura para mudar overflow global. Esse problema permanece pendente de reprodução.

### Verificações desta rodada

- `npm run build`: **PASS** após os ajustes finais.
- `node supabase/tests/receipt_performance_components_test.cjs`: **PASS** (troco em nota pendente com valor recebido e paga, recibo pendente sem valor recebido, devido do Caixa, remoção de garantia, estimativa mensal no PDF, invalidação de cache, percentual no excedente e bônus fixo).
- `git diff --check`: **PASS**. ESLint no helper novo: **PASS**. Nos trechos adicionados: **nenhum diagnóstico novo**; comparação de nove arquivos com `HEAD` encontrou 620 erros de formatação ESLint atuais contra 622 na base (redução de 2), concentrados em trechos antigos; não foi aplicada formatação global.
- `npx tsc --noEmit`: continua com **16 erros em 8 arquivos**, já documentados como preexistentes nesta branch; o helper novo não aparece nos diagnósticos. Não corrigi tipos alheios ao escopo.
- A página Mecânicos, sessão autenticada, impressão física e disponibilidade real das fotos ImgBB ainda não foram homologadas ponta a ponta. Nenhuma migration, consulta/escrita de dados operacionais, commit, push ou deploy ocorreu nesta subetapa.


## Resultado da publicação — 2026-12-07

O commit `9dc9a60` (`fix: clarify bonus, cost, cash change and mechanic review`) foi enviado em fast-forward somente para `fix/pecas-layout-desconto-atalho-20260930` no repositório `dkpneus02-beep/dk-projeto`. A leitura da API GitHub confirmou a branch no SHA completo `9dc9a60e6e22e4901b672101c78c375aed3d82ea`; `main` não foi alterada.

O deploy de produção Netlify `6b16b5b1bf997b27aaab9346` ficou `ready` no site existente `dkautocenterr` (site ID `9ff7c002-64c2-4b64-8eac-947511af62e2`). O permalink `https://6b16b5b1bf997b27aaab9346--dkautocenterr.netlify.app` e o domínio principal `https://dkautocenterr.netlify.app` responderam HTTP 200. Os hashes SHA-256 locais/publicados coincidiram nos estilos globais e nos bundles de recebimento, desempenho, OS, consulta read-only, Mecânicos, Peças, recibo e diálogos; a publicação enviou 23 assets e uma função server-side.

Nenhuma migration foi aplicada e nenhum dado de OS, cliente, pagamento, peça, estoque ou lote foi lido ou alterado nesta rodada. Não foram criadas OS/pagamentos de teste. O deploy comprova que o bundle chegou aos dois URLs, mas não comprova operação autenticada na loja, impressão física, acessibilidade de cada foto ImgBB nem correção da barra de rolagem principal da página Mecânicos. Esta última continua explicitamente **não reproduzida e não declarada resolvida**; os ajustes de rolagem interna referem-se apenas aos diálogos.

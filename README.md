# promo-tarefas

Fonte única do módulo de **tarefas, kanban, calendário e robôs** do ecossistema Promo Brindes (decisão DD-88 / DEC-01).

- Nasce do módulo Tarefas do Zapp Web V2 (WorkItem): quadro, lista, agenda, regras de estado, lembretes e testes.
- **Nenhum sistema edita o código daqui dentro do próprio repositório.** Cada sistema recebe uma **cópia versionada** em `src/vendor/promo-tarefas/`, com um arquivo de trava (versão + hash). A checagem de hash reprova a PR de quem editar a cópia: mudança só entra por PR neste repositório.
- O acesso ao banco fica atrás de um **adaptador**: cada sistema pluga o próprio Supabase sem mudar o componente.
- Adaptação local (cores, nomes de times, ícones) só por configuração, nunca na cópia.

Repositório privado. Mudanças só por PR a partir de branch.

## Origem

Extraído de `adm01-debug/Zapp_Web_V2@57724297b4f9e20ce08d57381d2cd1a5a72f50c8` (`src/components/tasks/**`, `src/hooks/tasks/**` e as bibliotecas puras que eles usam), sem mudar comportamento. A estrutura de pastas foi mantida (`src/components/tasks`, `src/hooks/tasks`) para o histórico do Zapp continuar legível.

Ficaram no Zapp, por testarem peças do próprio Zapp e não do módulo: `zen.tarefas.test.tsx` (casca do app), `TasksModule.atalhosDeModo.test.tsx` (registro global de atalhos) e o bloco `useDocumentBadge` de `useWorkItemNotifications.test.ts` (título da aba).

## O que tem aqui

| Pasta | O que é | Vai para os sistemas |
|---|---|---|
| `src/` | O módulo (componentes, hooks, regras, testes) | Sim, em `src/vendor/promo-tarefas/` |
| `src/adapter.ts` | O contrato com o sistema: banco, usuário, contatos, navegação | Sim |
| `src/adapters/` | Adaptadores de referência (hoje: `conversation_tasks` do Zapp). **Único lugar com Supabase** | Sim |
| `src/hospedeiro/` | Pontes finas para o que é do sistema (abrir conversa, busca de contato, cabeçalho, log) | Sim |
| `sql/promo_tarefas_modelo.sql` | Migration-modelo: `tarefas`, quadros, colunas, checklist, comentários, anexos, eventos, regras, inbox + `acesso_usuario`; GRANT + RLS + policy juntos | Sim, em `supabase/promo-tarefas/` (referência; a PR de adoção copia para `supabase/migrations/` com a versão do repo) |
| `edge/tarefas-inbox`, `edge/tarefas-api`, `edge/_shared/promo-tarefas` | Recebe eventos assinados e cria/fecha tarefas pelas regras; leitura/mudança assinada por outro sistema | Sim, em `supabase/functions/` |
| `contratos/` | Registro central de contratos de evento (`registro.json` + um JSON Schema por `tipo`/versão) + a trava `compat.lock.json` | Não (vai compilado em `edge/_shared/promo-tarefas/contratos.gerado.ts`) |
| `scripts/check-contratos.mjs` | Confere o registro, reprova tipo sem schema, schema sem registro e quebra de compatibilidade na mesma versão | Não |
| `sql/promo_eventos_modelo.sql`, `edge/eventos-despachante`, `edge/eventos-inbox` | Kit de eventos (RB-004): `outbox` + entrega assinada por destino com retentativa (chave com nome, rotação sem apagão) + recebedor `evento_inbox` sem duplicar | Sim (mesmas pastas acima) |
| `edge/testes/` | Testes da migration e das edges em Postgres descartável | Não |
| `host-teste/` | Sistema de mentira para os testes daqui: shadcn (`@/components/ui/*`), `cn` e o CSS de tokens do Zapp | Não |
| `scripts/vendor-sync.mjs` | Copia `src/` para um sistema e grava `.promo-tarefas.lock` | Não |
| `scripts/check-promo-tarefas.mjs` | Recalcula o hash da cópia e reprova edição local | Sim, em `scripts/` |
| `scripts/check-isolamento.mjs` | Reprova Supabase fora de `src/adapters/` e `@/` fora do contrato | Não |
| `scripts/check-migrations.mjs`, `.github/workflows/canonical-migrations.yml` | Gate do ledger de migrations (E011): lista fechada, data do arquivo, corpo, alvo e imutabilidade do que já foi aplicado; o workflow é `workflow_call` para os 14 repos chamarem | Sim, em `scripts/` |

## Como um sistema pluga o módulo

```ts
import { registrarAdaptadorTarefas, criarFonteConversationTasks } from '@/vendor/promo-tarefas';

registrarAdaptadorTarefas({
  fonte: criarFonteConversationTasks(supabase),        // ou a fonte da tabela `tarefas` (RB-003)
  useUsuarioId: () => useAuth().profile?.id ?? '',
  // opcionais: contatos, navegacao, notificacoes, componentes.PageHeader, log
});
```

**Contrato do hospedeiro** (o que o sistema precisa ter): componentes shadcn em `@/components/ui/*` (`button`, `input`, `label`, `popover`, `tooltip`, `dropdown-menu`, `select`, `switch`, `command`, `calendar`, `textarea`, `sheet`, `dialog`, `collapsible`, `alert-dialog`), `cn` em `@/lib/utils`, as classes e variáveis do CSS de tokens (`host-teste/styles/`, cópia do Zapp) e as bibliotecas `react` 19, `@tanstack/react-query` 5, `react-router-dom` 7, `@hello-pangea/dnd` 18, `date-fns` 3, `framer-motion` 12, `lucide-react`, `sonner` 2.

## Banco e edges (RB-003)

- **Quem é "eu":** `acesso_usuario` liga o login (`auth.uid()`) ao colaborador do DP V3; `tarefas_meu_colaborador_id()` devolve nulo para conta inativa ou vencida. Alimentada pelos eventos do DP (RB-006); até lá, carga pela TI (service_role).
- **Quem vê:** `tarefas_pode()` — responsável ou criador, chefe imediato do responsável e a fila sem dono do próprio time. Visão de departamento inteiro depende do nível do papel: quando o `promo-acessos` existir, o corpo dessa função passa a chamar `acesso_pode(...)`.
- **Nada é apagado** (sem DELETE para o app); o app só grava as colunas de trabalho; origem, regra, chave e conclusão são da regra.
- **Travas:** evento repetido (`tarefa_inbox`), mesmo fato (`chave_idempotencia`), conclusão por evento idempotente; tarefa "por evento" não fecha à mão; item obrigatório do checklist pendente impede concluir à mão; `tarefas-api` decide conflito pela `versao` e respeita `campos_travados`.
- **Vários quadros por time** (plano 200, A-03): `tarefa_quadros` ganha `tipo` (`time`, `cargo`, `departamento`, `rotina`), `cargo_id`, `departamento_id`, `slug` (único por sistema, vai na URL como `?quadro=<slug>`) e `posicao` (ordem do seletor). Quem vê o quadro e as colunas dele é a RLS (`tarefas_pode_ver_quadro`): `time` e `rotina` para quem é do `time_id`, `cargo` para quem tem o `acesso_usuario.cargo_id`, `departamento` para quem é do `departamento_id`. A fonte `criarFonteTarefas` lê com `listarQuadros()`; o modo Quadro mostra o seletor e só os cartões do quadro à vista (a opção "Minhas tarefas sem quadro" mostra as pessoais nas 5 colunas padrão). Fonte sem `listarQuadros` (Zapp) segue igual. Concluir pela Lista ou pela API (só o status muda) leva o cartão para a 1ª coluna do mesmo quadro com o status novo; sem ela, o cartão sai da coluna.
- **Limite por coluna no banco** (A-05): `tarefas_conferir_coluna` (gatilho `SECURITY DEFINER`, conta os cartões que a RLS esconde) recusa entrar numa coluna com `limite_cartoes` cheio (`coluna_cheia`) e, no quadro com `limite_por_pessoa`, o responsável que puxa o cartão a mais para `doing` naquele quadro (`limite_por_pessoa`). Vale na tela, na API (`tarefas-api` responde 422, e `patch.coluna_id` move de coluna) e na regra: regra que aponta para coluna cheia cria a tarefa **retida** (`coluna_id` nulo, `coluna_retida_id` = a pedida, `retidas` no resultado do inbox), sem perder o fato; a tela mostra a faixa "Aguardando vaga". Coluna de `done`/`cancelled` não enche. O limite pessoal de 3 em "Fazendo" continua só no quadro pessoal e em "Minhas tarefas".
- **Perda com motivo** (A-04): `tarefa_motivos_cancelamento` guarda a lista FECHADA por quadro (`quadro_id` nulo = padrão: Valor, Prazo, Atendimento, Desistiu). O gatilho `tarefas_conferir_fechamento` recusa cancelar sem motivo (`motivo_cancelamento_obrigatorio`) ou fora da lista do quadro (`motivo_cancelamento_invalido`) na tela, na API (`patch.motivo_cancelamento`, 422), na regra e no robô; grava com a grafia da lista e limpa ao reabrir. Com `motivosCancelamento()` na fonte, "Cancelar" abre a lista e o Quadro ganha a faixa recolhida "Perdido / Cancelado" dos últimos 30 dias (`listarCanceladas()`), com o motivo no cartão. Sem esses métodos (Zapp), cancelar segue igual.
- **Painel da tarefa** (A-06): com `painel` na fonte (`criarFonteTarefas` já traz), o Sheet ganha Resultado, Tempo (estimativa, cronômetro iniciar/pausar e lançar minutos pelo RPC `tarefas_cronometro`, tudo no histórico e sem efeito em pontos), Checklist, Comentários com `@Nome` (os nomes vêm de `colegas` nas opções da fonte), Anexos (bucket privado `tarefas-anexos`, até 25 MB, caminho `<tarefa>/<sha256>-<nome>`, conferidos no banco; ninguém troca nem apaga) e Histórico (`tarefa_eventos`, com coluna, motivo, resultado e cronômetro). `tarefas.resultado` é obrigatório ao concluir quando o quadro manda (`exigir_resultado`: `regra`, o padrão, exige da tarefa de regra; `sempre`; `nunca`) — `resultado_obrigatorio`, 422 na API; a conclusão pelo evento grava o resultado sozinha. Abrir o arquivo anexado não está ligado: download só pelo caminho de permissão que o dono decidir.
- **Criar pela tela** (0.17.1): o "+" com a fonte `tarefas` grava a chave do clique como `tela:<criado_por_id>:<client_task_id>`; o banco dá GRANT de INSERT em `chave_idempotencia` e a policy `tarefas_criar` só aceita a chave nesse espaço (ou nula). Repetir o clique cai no índice único (23505, a fonte devolve `null`); a chave de regra (`<regra_id>:<chave de negócio>`) continua fora do alcance do app, então ninguém cala uma regra ocupando a chave dela.
- **Quem recebe a tarefa** (A-08..A-10, seção 5.2 do SQL): `regras_tarefa.responsavel` aceita, além de `fixo`, `campo` e `fila`, o **papel** (`{"tipo":"papel","papel":"analista_financeiro"}`, com `do_time`, `departamento_id` e `sistema` opcionais), o **chefe imediato** (`{"tipo":"chefe_imediato","campo":"..."}`, pelo `chefe_id` do DP), o **rodízio** (`{"tipo":"rodizio","criterio":"vez"|"menor_carga"}`) e a **carteira** (`{"tipo":"carteira","campo_empresa":"singu_empresa_id"}`). Ocupa o papel quem está disponível (ativo, no prazo e fora de férias, afastado e desligado) e tem o cargo do DP igual ao papel ou o papel provisionado. Os eventos do DP chegam pelo `tarefas-inbox`: `colaborador.*` atualiza cargo, chefe, situação e departamento (pelo de-para `tarefa_times_dp`) de `acesso_usuario`; evento mais velho não desfaz o novo. `acesso.provisionar`/`revogar` mantém `acesso_papeis`, e revogar não apaga. Papel vago deixa a tarefa na fila e abre **uma** "Papel X sem ocupante" para o coordenador do time, que fecha sozinha quando o papel ganha ocupante. O rodízio guarda a vez em `tarefa_rodizio_posicao`, com trava de linha, para dois eventos simultâneos não caírem na mesma pessoa. O quadro escolhe se a regra de fila distribui (`tarefa_quadros.distribuicao`: `fila`, `rodizio` ou `menor_carga`). A carteira é o espelho `tarefa_carteira`, alimentado só pelo `singu.carteira.transferida` (contrato novo; o Singu ainda não publica); nenhuma regra nem o app escrevem nele. `tarefas.responsavel_origem` guarda de onde veio o responsável (`manual` quando a pessoa escolhe). O que é decisão do dono fica em `tarefa_config` (`papel_coordenador`, `papel_vago_sla_horas_uteis`), não no código. Regra com responsável inválido é recusada ao gravar.
- **Robôs por coluna** (A-19..A-22, seção 8 do SQL): `tarefa_robos` liga um gatilho (`entrar_coluna`, `sair_coluna`, `criada`, `comentario`, `campo_mudou`, `prazo_vencido` ou `evento`), uma condição e até 10 ações (`mover`, `avisar`, `atribuir`, `comentar`, `cancelar`, `criar_tarefa`). O disparo entra na fila `tarefa_robo_execucoes` na mesma transação da mudança, com chave única: o mesmo fato não roda duas vezes, e sair e voltar à coluna é fato novo. Quem executa é `tarefas_robos_rodar()` (pg_cron a cada minuto, quando existe). Cada execução roda num subbloco: se falha, desfaz o que fez, grava os passos em `tarefa_robo_passos` e tenta de novo em 30 s, 1, 2 e 4 min. Na 5ª falha vira `morta` e abre "Tratar robô parado" para o coordenador do time (`tarefa_config.robo_parado_sla_horas_uteis`). A tarefa fica onde estava, e `tarefas_robos_reprocessar()` (servidor) roda de novo. A cascata vai até o 3º nível; o 4º fica registrado como ignorado. Mover para coluna cheia deixa o cartão em espera ("Bloqueado: coluna cheia"). `avisar` só usa modelo aprovado (`tarefa_modelos_aviso`) e publica `tarefa.aviso`. `atribuir` não troca o vendedor da carteira. `comentar` grava como robô. `criar_tarefa` em outro sistema publica `tarefa.solicitada`, e o inbox de lá cria uma tarefa só. A condição (de regra e de robô) é a árvore `{"todos":[...]}`/`{"algum":[...]}` com até 3 níveis, usando os operadores de antes mais `contem`, `vazio`, `comeca_com`, `antes_de`, `depois_de` e `entre` (`{"hoje_mais_horas_uteis":N}` vale como data). A lista antiga continua valendo. No **mover por evento** (A-22), o robô `evento` acha a tarefa aberta da regra pela chave de negócio e roda na hora (ex.: `credito.decidido` move para "Liberado"); sem tarefa, o resultado do inbox diz `nada_a_mover`. Toda versão do robô fica em `tarefa_robo_versoes`. O robô não se apaga, só desliga.
- **Assinatura:** `x-webhook-signature: sha256=<HMAC-SHA256 hex de "${x-timestamp}.${corpo}">`, janela de 5 min. Segredo por sistema: `PROMO_TAREFAS_WEBHOOK_SECRETS` (vários separados por vírgula = rotação). Sem segredo, a edge recusa tudo. Deploy das duas edges com `verify_jwt = false` (a autenticação é a assinatura).
- **Prazo em horas úteis** (E071): a regra guarda `sla_horas_uteis` e a tarefa nasce **com prazo** — `tarefas_prazo_horas_uteis(now(), sla)` quando a regra não aponta uma data pronta em `prazo_campo` (antes esse caso nascia sem prazo, e sem prazo não existe SLA por etapa, alarme nem "Atrasado"). A régua é a da Parte 5.11: fuso `America/Sao_Paulo`, expediente das 08:00 às 18:00 de segunda a sexta, feriado pula para o próximo dia útil; começar fora do expediente conta da próxima abertura. Os feriados ficam em `tarefa_feriados`, espelho do DP V3 (dono único, DD-89), alimentado pelos eventos `calendario.feriado.criado` e `calendario.feriado.removido` que chegam pelo próprio `tarefas-inbox`. **Espelho vazio devolve horas corridas**, nunca null: sem o calendário do DP não há como contar hora útil, e prazo corrido explícito é melhor que prazo errado em hora útil. Na tela, o cálculo é o de `src/hooks/tasks/horasUteis.ts` (RB-002, abaixo).

## Kit de eventos (RB-004)

- **Publicar** (na mesma transação do fato, por gatilho `SECURITY DEFINER` do sistema): `select eventos_publicar('pagamento.solicitado', 'supply', dados, ids, chave_negocio)`. A chave de negócio é **obrigatória** (sem ela o publish é recusado com `chave_negocio_obrigatoria`) e é única **por tipo**: o mesmo fato publicado 2× vira um evento só e devolve o mesmo `evento_id`; `ids` são os identificadores universais da Parte 2.5. O 6º argumento, `p_versao` (padrão 1), é a versão do contrato que vai em `outbox.versao` e no envelope: quem chama com 5 argumentos segue igual (a assinatura antiga de 5 argumentos é removida na mesma migration, senão a chamada ficaria ambígua).
- **Destinos** em `evento_destinos` (URL, tipos assinados ou `*`, nome da variável com o segredo — sempre `PROMO_EVENTOS_*`; o segredo nunca fica no banco). Uma entrega por destino: destino fora do ar não segura os outros.
- **Despachante** `eventos-despachante` (cron a cada minuto, `x-cron-secret` = `PROMO_EVENTOS_CRON_SECRET`): reserva com `SKIP LOCKED`, POST assinado, espera crescente 2→64 min, "morto" no máximo de tentativas (8 por padrão), reserva parada há 5 min volta para a fila.
- **Contrato** (E013): `contratos/registro.json` diz, por `tipo` e versão, quem é o dono e quais são os destinos; `contratos/eventos/<tipo>/v<n>.json` é o JSON Schema do par `{ ids, dados }`. `validarContrato(tipo, versao, payload)` (`edge/_shared/promo-tarefas/contrato.ts`) é o que o recebedor usa. Quanto ele cobra vem de `PROMO_EVENTOS_CONTRATO`: `off` (padrão, nada muda), `avisar` (aceita e registra o defeito no log) ou `exigir` (recusa com 422 e o motivo). `node scripts/check-contratos.mjs` reprova tipo registrado sem schema, schema sem registro, palavra de JSON Schema que o validador não entende e quebra de compatibilidade dentro da mesma versão; `--gravar` regrava o pacote da edge e `--gravar-lock` aceita a mudança na trava.
- **Envelope v2** (E014, `edge/_shared/promo-tarefas/envelope.ts`): `correlacao_id` acompanha o evento de ponta a ponta (no topo do corpo ou dentro de `ids`); o recebedor aceita o nome curto de id do contrato antigo e grava o universal (`pedido_id` -> `champions_pedido_id`); `x-evento-contrato: <tipo>@<versao>` viaja no cabeçalho (informativo, fora da assinatura). Quanto ele cobra vem de `PROMO_EVENTOS_ENVELOPE`: `v1` (padrão, nada muda) ou `v2` (sem correlação, versão ou `ocorrido_em` recusa com 422).
- **Rotação por nome de chave**: o segredo de um destino pode guardar várias chaves com nome (`{"ativa":"...","proxima":"..."}` ou `{"champions":{"ativa":"..."}}`). O destino confere com todas; o despachante assina com a de `evento_destinos.nome_chave` (padrão `ativa`). Rotação = trocar um nome no banco, sem janela de apagão e sem redeploy; texto puro separado por vírgula continua valendo.
- **Chave de negócio** (E015, `edge/_shared/promo-tarefas/chaveNegocio.ts`): o que decide se dois publishes são o mesmo fato. Ciclo, remessa e tentativa de pagamento sempre geram chave nova, senão a idempotência apaga fato novo — arte reprovada que volta, pedido em três remessas, pagamento estornado e refeito. O formato de cada tipo é declarado em `contratos/registro.json` (campo `chave_negocio`), conferido por `npm run check:contratos` e montado pelos construtores do módulo: `venda:{id}`, `os:{id}:v{ciclo}`, `pedido:{id}:remessa:{remessa_id}` e `compra:{oc}:parcela:{k}:pagamento:{pagamento_id}` (as tarefas usam `tarefa:{id}:v{versao}` e `tarefa:{id}:atraso:{dia}`). O banco cobra chave não vazia e unicidade por tipo; o formato é cobrado no TypeScript, então produtor escrito em SQL ainda consegue gravar chave fora do formato.
- **Fila com fim previsível e caminho de volta** (E016): a entrega que falha vira `erro` e espera 1, 2, 4, 8, 16 e 32 min (teto 32); na 7ª falha vira `morto` e não volta sozinha. O `ultimo_erro` guarda o corpo da resposta do destino. De volta, só por RPC: `eventos_reenfileirar(evento_id[, destino])` zera as tentativas de uma linha morta, `eventos_reprocessar_entrada(evento_id)` faz o destino processar de novo o que já recebeu, e `eventos_reenviar_janela(destino, de, ate)` devolve para a fila as entregas de uma janela (banco do destino restaurado de dump; a inbox de lá deduplica por `evento_id`). Publicar um tipo que **nenhum destino ativo assina** não grava na outbox: registra em `evento_publicacao_falha` com `motivo = 'sem_destino'` e devolve `null` (antes era 1 linha na outbox, 0 entregas e erro nenhum). Onde isso aparece: `select * from evento_fila_saude` — por destino, `pendentes`, `com_erro`, `mortos`, `sem_destino` e `idade_minutos` da mensagem mais velha ainda por entregar.
- **Publicar antes de o destino existir não perde o fato** (0.19.1): a tentativa sem destino ativo guarda `dados`, `ids` e `versao` em `evento_publicacao_falha`; quando o destino passa a existir (sistema novo, destino reativado, tipo acrescentado à assinatura), `eventos_republicar_sem_destino(p_tipo, p_limite)` devolve tudo para a fila pela mesma chave de negócio, sem duplicar. `sem_destino` em `evento_fila_saude` conta só o que ainda não foi republicado. Registro anterior à 0.19.1 fica com `dados` nulo: contado, sem o que republicar.
- **Canal do orçamento e da venda fechada** (0.19.2): contratos `orcamento.enviado` (Champions → Singu; `canais` = WhatsApp, e-mail ou os dois) e `pedido.formalizado` (Champions → Finance e Singu; `meio` só aceita e-mail). Regra do dono de 14/12/2026: orçamento sai por qualquer dos dois canais, venda fechada só por e-mail.
- **Ponte tarefa → pontos** (0.15.0, evento 46): a tarefa que muda de status publica na outbox, na mesma transação, para `Task_Gifts_V2` (que recebe **direto** de cada sistema dono, não via Zapp) e `Zapp_Web_V2`: `tarefa.concluida` v2 e `tarefa.cancelada` v2 (com `tipo`, `concluida_em`, `responsavel_colaborador_id` e `atraso_horas_uteis` — 0 = no prazo, ausente se a tarefa não tem prazo) e `tarefa.reaberta` v1 (status saindo de `done`/`cancelled`); chave `tarefa:{id}:v{versao}`, então reabrir e concluir de novo é fato novo. A **penalidade por atraso é diária**: `tarefas_varrer_atrasos()` (só `service_role`; agendada no `pg_cron` como `promo-tarefas-varrer-atrasos`, 08:15 de Brasília seg–sex, quando a extensão existe) publica `tarefa.atrasada` v1 para cada tarefa aberta com prazo vencido, uma vez por dia útil (chave `tarefa:{id}:atraso:{AAAA-MM-DD}`; fim de semana, feriado do espelho e sistema sem destino ativo que assine o tipo não publicam), com `dias_uteis_atraso` e `atraso_horas_uteis`. O atraso é medido **pelo dono** na régua das horas úteis (`tarefas_horas_uteis_entre`, inverso de `tarefas_prazo_horas_uteis`) e nunca recalculado no consumidor. Sem o kit de eventos instalado nada é publicado e a tarefa segue só com o histórico local (`tarefa_eventos`).
- **Recebedor** `eventos-inbox` (`PROMO_EVENTOS_WEBHOOK_SECRETS`) grava em `evento_inbox` sem duplicar; cada sistema liga o que fazer por gatilho nessa tabela. Para tarefas, o recebedor é o `tarefas-inbox` (os `ids` do envelope viram campos para as regras).

## Peças do WorkItem (RB-002)

Lógica pura (sem React nem banco), cada peça com origem citada no cabeçalho do arquivo e teste ao lado em `src/hooks/tasks/__tests__/`:

| Peça | Arquivo | Origem aproveitada |
|---|---|---|
| Colunas configuráveis por time | `colunasPorTime.ts` | Champions `useMultiplePipelines.ts` (funil → etapas ordenadas, etapa desconhecida cai na primeira) |
| Prazo e alerta em horas úteis + régua 5.11 | `horasUteis.ts`, `prazoUtil.ts` | Supply `kanbanSla.ts`; contas espelham as funções do DP (`calendario_somar_horas_uteis`, `calendario_horas_uteis_entre`) |
| Checklist com item obrigatório | `checklistObrigatorio.ts` | DP `admissoesComum.ts`/`kanbanComum.ts`; mesma trava do banco (`checklist_obrigatorio`) |
| Raias, ações em lote, filtros salvos | `quadroAvancado.ts` | Fast Gravações `KanbanBoard.tsx` (swimlanes, `handleBulkAction`, filtros no `localStorage`) |
| Delegar, comentários, anexos | `colaboracao.ts` | tabelas `tarefa_comentarios` / `tarefa_anexos`; delegar como o Champions atribui |
| Recorrência | `recorrencia.ts` | Champions `task_assignments.recurrence_rule` (`daily`/`weekly`/`monthly`) e `parent_recurrence_id` |

**Feriados nunca ficam no código:** `horasUteis` recebe a lista como entrada (`{ feriados }`). O hospedeiro a obtém do DP V3 pela edge `calendario-api` (ação `feriados`, que já inclui os nacionais de data fixa) e passa para as funções; sem lista, só o fim de semana fica sem expediente. O expediente padrão (08:00–18:00, seg–sex, America/Sao_Paulo) é o que o DP devolve.

Tela de exemplo com quadro, lista e agenda mostrando o prazo em horas úteis: `TarefasExemplo` (`src/components/tasks/exemplo/`, exportada no índice); os dados de demonstração ficam em `dadosDeExemplo.ts` e um sistema real passa os cartões e as colunas da própria fonte.

## Comandos

```bash
bun install --frozen-lockfile
bun run verificar          # isolamento + typecheck + testes dos scripts + testes do módulo
bun run test:banco         # migrations-modelo + edges em Postgres descartável (Deno)
node scripts/vendor-sync.mjs ~/projetos/_worktrees/<Repo>/<pasta>   # cópia para um sistema
node scripts/check-promo-tarefas.mjs                                 # (no sistema) confere a cópia
node scripts/check-migrations.mjs --ledger supabase/migrations/ledger.json  # (no sistema) gate do ledger
```

`test:banco` aplica `sql/*.sql` **2×** (tem de ser reaplicável) em dois bancos — origem e destino, como dois projetos — e roda `edge/testes/`. Escolhe o motor sozinho: Docker (contêineres `supabase/postgres`) quando o daemon responde, senão **local**, com `initdb` + `pg_ctl` num diretório temporário e `scripts/db/auth-stub.sql` fazendo o papel do que a imagem traz pronto (schema `auth`, `auth.uid()`, papéis `anon`/`authenticated`/`service_role`). Force com `PROMO_TAREFAS_MOTOR=docker|local`. Sem isso a suíte de banco só rodava em máquina com Docker, e era onde estavam os testes de aceite do envelope, da chave de negócio e da fila.

O `vendor-sync` só troca as pastas da cópia (`src/vendor/promo-tarefas/`, as edges e `supabase/promo-tarefas/`), copia `scripts/check-promo-tarefas.mjs` e `scripts/check-migrations.mjs`, e grava `.promo-tarefas.lock`; ligar a cópia ao app e a checagem ao CI é a PR de adoção de cada sistema.

## Gate do ledger de migrations (E011)

Nenhum banco do ecossistema pode ser recriado a partir do GitHub hoje: há migration vazia, migration com data de dia 32, migration com data futura e arquivo aplicado no banco que ninguém registrou. Este gate é a peça que cada repositório chama para que o repositório volte a ser a verdade do banco.

`supabase/migrations/ledger.json` passa a ser a lista fechada do que existe, com `arquivo`, `aplicada_em` e `sha256`:

```json
{
  "confirm_project_ref": "<project_id do supabase/config.toml>",
  "migrations": [
    { "arquivo": "20261214130000_cron.sql", "aplicada_em": "2026-12-14T13:00:00Z", "sha256": "<64 hex>" }
  ]
}
```

`node scripts/check-migrations.mjs --ledger <caminho>` reprova (saída 1) em cinco casos: `migration_fora_do_ledger` (arquivo que ninguém registrou), `data_invalida` (nome sem carimbo, data que não existe no calendário, ou data posterior à do commit), `migration_vazia` (corpo vazio, só comentário ou só `select 1`), `project_ref_divergente` (o ledger aponta para outro projeto que não o do `config.toml`) e `migration_imutavel` (o arquivo que o ledger diz que já está no banco mudou de conteúdo). `--registrar` grava o `sha256` das pendentes e das novas, e **nunca** reescreve o de uma já marcada como aplicada.

O workflow `canonical-migrations.yml` é `workflow_call` (não roda sozinho em repo nenhum). Entradas: `ledger_path`, `project_ref`, `modo` (`validate` | `apply`), `ambiente_aprovacao` e `script_path`. Em `modo: apply` ele exige branch `main`, passa pela aprovação do environment e aplica cada pendente numa transação, registrando a versão em `supabase_migrations.schema_migrations`. Ele **não** escreve o `aplicada_em` de volta no ledger — imprime as linhas a commitar.

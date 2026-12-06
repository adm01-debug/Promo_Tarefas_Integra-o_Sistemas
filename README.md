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
| `host-teste/` | Sistema de mentira para os testes daqui: shadcn (`@/components/ui/*`), `cn` e o CSS de tokens do Zapp | Não |
| `scripts/vendor-sync.mjs` | Copia `src/` para um sistema e grava `.promo-tarefas.lock` | Não |
| `scripts/check-promo-tarefas.mjs` | Recalcula o hash da cópia e reprova edição local | Sim, em `scripts/` |
| `scripts/check-isolamento.mjs` | Reprova Supabase fora de `src/adapters/` e `@/` fora do contrato | Não |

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

## Comandos

```bash
bun install --frozen-lockfile
bun run verificar          # isolamento + typecheck + testes dos scripts + testes do módulo
node scripts/vendor-sync.mjs ~/projetos/_worktrees/<Repo>/<pasta>   # cópia para um sistema
node scripts/check-promo-tarefas.mjs                                 # (no sistema) confere a cópia
```

O `vendor-sync` só troca `src/vendor/promo-tarefas/`, copia `scripts/check-promo-tarefas.mjs` e grava `.promo-tarefas.lock`; ligar a cópia ao app e a checagem ao CI é a PR de adoção de cada sistema.

# promo-tarefas

Fonte única do módulo de **tarefas, kanban, calendário e robôs** do ecossistema Promo Brindes (decisão DD-88 / DEC-01).

- Nasce do módulo Tarefas do Zapp Web V2 (WorkItem): quadro, lista, agenda, regras de estado, lembretes e testes.
- **Nenhum sistema edita o código daqui dentro do próprio repositório.** Cada sistema recebe uma **cópia versionada** em `src/vendor/promo-tarefas/`, com um arquivo de trava (versão + hash). A checagem de hash reprova a PR de quem editar a cópia: mudança só entra por PR neste repositório.
- O acesso ao banco fica atrás de um **adaptador**: cada sistema pluga o próprio Supabase sem mudar o componente.
- Adaptação local (cores, nomes de times, ícones) só por configuração, nunca na cópia.

Repositório privado. Mudanças só por PR a partir de branch.

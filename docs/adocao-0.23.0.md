# Subir para a 0.23.0

Todos sobem **uma vez**, direto da versão em que estão. Ninguém espera ninguém: a versão nova conversa com as antigas nos dois sentidos (`npm run test:cruzada`).

## 0.23.0 ou 0.23.1?

O código das funções é **idêntico** nas duas. A 0.23.1 muda:

- **banco, modelos de acessos e de tarefas:** sai a chave estrangeira `acesso_usuario_chefe_fk`. Com ela, o aviso do DP sobre quem tem um chefe ainda fora do espelho falhava inteiro. O modelo de eventos e a semente não mudam;
- telas: nome acessível nos campos e teto nas listas;
- `vendor-sync`: mantém o `scripts/check-migrations.mjs` do sistema quando ele não é o do kit;
- registro de contratos: entra `comissao.percentual.definido` (Departamento Pessoal -> Champions) e `pedido.decisao_tomada` ganha `itens`, opcional, com o que pode sair num envio parcial aprovado (Champions -> Loggi).

| Situação | O que fazer |
|---|---|
| **Banco com a parte de acessos** (Finance, Gifts, Supply, Zapp e, no futuro, Estoki e Champions) | Obrigatório, mesmo já na 0.23.0: `alter table public.acesso_usuario drop constraint if exists acesso_usuario_chefe_fk;` no fim da migration que ainda não foi aplicada, ou em uma nova. Sem isso, a carga de colaboradores do DP perde avisos |
| Banco só com eventos (Design, Loggi, Lalamove, Departamento Pessoal, Fast, Hello, Singu) | Nada |
| Arquivos: ainda não subiu | Subir direto para a 0.23.1. Vale para Estoki e Supply, que copiam as telas |
| Arquivos: já subiu ou está subindo para a 0.23.0 | Não refazer. Com `PROMO_EVENTOS_CONTRATO` em `off` ou `avisar`, a 0.23.0 aceita os dois avisos novos |
| Champions, Loggi e Departamento Pessoal | Só antes de ligar `exigir`: em `exigir`, a 0.23.0 recusa o que não conhece |
| Zapp, que copia as telas | Recebe os rótulos e o teto na próxima subida |

## 0.23.2: nome da pessoa, administrador e retirada de consentimento

Nas funções muda só o registro de contratos. Muda:

- **banco, modelo de acessos:** `acesso_usuario` ganha `nome`, e entra `acesso_colegas_do_time()`, que devolve os colegas do time com nome. Quem já tinha uma função com esse nome (Supply) passa a ter a do kit;
- **banco, modelo de tarefas:** o aviso `colaborador.*` do DP grava o nome (o social, se houver; sem o campo `nome_social` no aviso, o nome que já estava fica), e regra com `{nome}` no título usa o mesmo. O administrador do módulo, papel `admin` ou `*` no sistema `tarefa`, configura regra, robô e modelo de aviso de qualquer time. Aprovar texto de aviso continua só com quem o dono listar;
- **banco, modelo de acessos:** delegação só vale enquanto quem delegou está ativo e no prazo;
- telas: sem lista de colegas do sistema, o painel da tarefa usa a do time, e o comentário mostra o nome em vez de "Colega";
- registro de contratos: entra `lead.consentimento.retirado` (site -> Singu e Champions), e `lead.atribuido` ganha `lead_captado_id`, opcional, com o site entre os destinos. `singu.consentimento.alterado` ganha a finalidade `contato_comercial`. **Não cadastre o site como destino ainda:** ele não tem a porta de entrada.

| Situação | O que fazer |
|---|---|
| Banco com a parte de acessos e de tarefas (Finance, Gifts, Supply, Zapp e, no futuro, Estoki e Champions) | Uma migration nova com os dois modelos, nesta ordem: acessos, tarefas. Quem tem ajuste próprio por cima (Supply) repete o ajuste no fim |
| Banco só com eventos | Nada |
| Site, Singu e Champions | Subir os arquivos antes de ligar `exigir`: em `exigir`, a 0.23.0 e a 0.23.1 recusam o contrato novo e o campo novo. Em `off` ou `avisar`, aceitam os dois |
| Pessoas que já estão no espelho | O nome chega no próximo aviso do DP sobre cada uma. Para vir de uma vez, o DP reenvia `colaborador.atualizado` |

## 0.23.4: o login de cada sistema se liga à pessoa

A pessoa nasce no Departamento Pessoal; o login, em cada sistema. Sem ligar os dois, a pessoa entra e nenhum papel vale. Mudam os três modelos do banco: acessos, eventos e tarefas.

- **Sozinho, só sem dúvida nenhuma:** e-mail da empresa igual ao do login, login confirmado e sem bloqueio, uma pessoa e um login com aquele e-mail. **Nasce desligado em cada sistema.**
- **Administrador, nunca sozinho:** pessoa com papel `admin` ou `*` vai para a lista; quem liga é gente. Vale também depois: se o login foi ligado sozinho e a pessoa vira administradora, a ligação se solta e espera alguém confirmar. Até lá ela fica sem os papéis; ligação feita por gente não muda.
- **O resto é lista** (`acesso_login_pendencias`), com o motivo, para quem tem o papel `admin` do sistema `acesso`. Ele liga (`acesso_login_ligar`, dizendo quem pediu) e desliga (`acesso_login_desligar`, dizendo o motivo), nunca a si mesmo. Quem entrou e não foi reconhecido pede com `acesso_login_pedir`.
- Tudo fica em `acesso_auditoria` (entidade `acesso_login`): quem pediu, quem ligou, quem desligou, quem mudou a configuração.
- Ninguém muda mais o e-mail do próprio cadastro: ele virou a chave da ligação.
- Sai o que a 0.23.3 fazia para o recontratado (`tarefas_passar_login`, `acesso_login_com_outra_pessoa`): agora é o mesmo caminho, com a mesma chave.

Para ligar o automático num sistema, nesta ordem: as pessoas reais do DP já entraram; alguém conferiu que **o cadastro de login daquele sistema é fechado** (Supabase, Authentication, "Allow new users to sign up" desligado, e nenhum provedor social aberto); então `select acesso_login_configurar(true, '{promobrindes.com.br}', '<quem conferiu>', '<quem mudou>')`. Com o cadastro aberto, quem criasse um login com o e-mail de outra pessoa herdaria os papéis dela.

**Material para o cliente** (imagem do Magic Up, revista): `material.preparado` (Gifts -> Champions, com os canais que o vendedor escolheu) e `material.envio_solicitado` (Champions -> Zapp, um por canal, também para orçamento). O resultado é o `mensagem.status` que já existe, com `origem_registro_id` = `champions_envio_id` (e o `gifts_envio_id`, para o Gifts). Arquivo só por referência interna; link é recusado na porta. SMS fora até o dono aprovar o gasto. O validador de contratos passa a conferir `pattern` e `maxLength`.

**Pedido de cancelamento:** `pedido.cancelamento_solicitado` (Champions -> Supply) trava a compra; `pedido.cancelamento_consultado` (Supply -> Champions) diz se já comprou, e só entra com a chave própria do Supply; `pedido.cancelamento_decidido` (Champions -> Supply) solta a trava.

**Dinheiro:** `pedido.cancelado` diz se o material já foi comprado e quem da direção aprovou; cada setor responde com `pedido.cancelamento_atendido`; `credito_cliente.alterado` (Finance -> Champions); `comissao.apurada` diz quem paga (`destino_pagamento`: `conta_a_pagar` ou `folha`), decidido no DP e trazido em `comissao.percentual.definido`. Finance e DP recebem os dois; **só o indicado lança**.

**Logística e Estoque:** regra nova R-32, "Planejar o frete", assim que o pedido é fechado; a R-27a é o segundo aviso, quando fica pronto. `compra.previsao_alterada` (Supply -> Estoki, Loggi e Champions): a data prevista já vai em `compra.emitida` v2, e este aviso diz quando ela muda. Compra cancelada sai em `compra.encerrada`.

**Item fora do catálogo:** `cotacao.solicitada` e `cotacao.cancelada` (Gifts -> Supply) e `cotacao.respondida` (Supply -> Gifts). A resposta vira custo de compra: só entra com a chave própria do Supply (`PROMO_EVENTOS_DE_SUPPLY` no Gifts), nunca com a comum.

**Quem é quem:** com a chave de um sistema, o aviso não pode dizer que veio de outro: `403 origem_nao_confere`. Nome livre em `origem` continua passando; o que prova quem mandou é a chave.

**Prazo:** conta só o expediente (segunda a sexta, 8h às 18h) mesmo onde o calendário de feriados do DP ainda não chegou; antes, ali, contava hora corrida. **Antes de adotar, veja se `tarefa_feriados` tem os feriados do ano que vem:** com a lista vazia, feriado conta como dia de trabalho. Prazo de tarefa que já existe não muda.

**Quem cobre a pessoa:** `dp_substituto_id` em `ferias.aprovada`, `ferias.alterada` e `ferias.iniciada`, e `ausencia.alterada` (DP -> Singu) para as outras ausências. O motivo nunca sai do DP.

**Aviso histórico:** o que aconteceu antes de um destino ser ligado chega com a data original e a marca `historico`. O espelho fica em dia; não nasce tarefa e ninguém é avisado. Depois que o destino estiver na 0.23.4, quem publica confere lá, roda `select eventos_destino_aceitar_historico('<destino>', true)` e, **uma vez**, `select eventos_republicar_sem_destino('<tipo>')`. Nunca por rotina. Quem trata avisos com função própria lê `evento_inbox.historico`. Atenção: até a 0.23.3 a mesma chamada republicava o que estava guardado como aviso de agora; quem quer isso, de propósito, chama `select eventos_republicar_como_atual('<tipo>')`. A data e a marca já vão na gravação da outbox: sistema com gatilho próprio ali (o Finance) não cria tarefa de aviso velho, sem mudar nada nele.

**Aviso parado sem time:** se ninguém disponível é do time configurado em `tarefa_config.aviso_parado`, a tarefa vai para quem administra o módulo.

**Feriado só onde vale:** grave o lugar do sistema em `tarefa_config`, chave `calendario_local`: `{"uf": "SP", "cidade": "São Paulo"}`, escrito como o DP escreve. Sem ela, todo feriado do espelho conta.

**Retirada de acesso:** só se desfaz por `acesso.provisionar` mais novo; atualização de cadastro nunca devolve papel. Com hora, vale o aviso mais novo. Retirada que vem só com a data vale até o fim daquele dia (ou até agora, se for hoje). Empate, liberação sem data ou do mesmo dia sem ordem certa: a pessoa fica **sem** o papel e quem administra recebe a tarefa "Conferir acesso". Para o DP: mande sempre a hora, e nunca a retirada do sistema inteiro junto com uma liberação no mesmo instante; para trocar um papel por outro, retire só o antigo (`perfil`). Data ilegível não segura a retirada, nem a do próprio aviso, nem com o contrato em `exigir`: vale a hora de chegada, e o que veio fica em `dados._datas_corrigidas` e no log da função. Os demais avisos seguem recusados (422). Quem tem tratador próprio de `acesso.*` segue a mesma regra, ou deixa o kit cuidar.

**Segredo por sistema, antes de ligar qualquer destino para ele:** `PROMO_TAREFAS_WEBHOOK_SECRETS` (porta `tarefas-inbox` e `tarefas-api`) e `PROMO_EVENTOS_WEBHOOK_SECRETS` (`eventos-inbox`), cada um com um valor novo, só daquele sistema. Sem segredo nenhum cadastrado, a porta recusa tudo (`500 sem_segredo`). Confira com um aviso `kit.rota.teste` aceito.

**Aviso recusado pelo Finance:** `compra.aviso_recusado` (Finance -> Supply) mostra em Compras o que o Finance não aceitou de `pagamento.solicitado`, `compra.encerrada` ou `ocorrencia.resolvida`, com motivo de lista fechada e uma frase fixa. O Finance manda um aviso quando a recusa aparece, outro se o motivo muda e outro, com `resolvido_em`, quando se resolve; `revisao` sobe a cada um, e no Supply vale a maior de cada `aviso_id`. Nunca o texto do erro: ele pode citar outra conta.

**Ocorrência resolvida:** `ocorrencia.resolvida` aceita `quantidade_considerada` (número ou nulo): até qual correção do Estoque o Compras tinha visto. Quem ainda não manda continua válido; quem **recebe** precisa da 0.23.4 antes de o Compras passar a mandar.

**Ajustes do próprio sistema:** quem mudou uma função, visão ou regra do kit guarda a mudança em `public.promo_kit_ajustes_do_sistema()`. Os modelos a chamam no fim, e subir de versão não a desfaz. Crie a função na mesma migration, antes dos modelos. O Supply tem os dele prontos em `docs/ajustes/promo-supply.sql`.

**Voltar de versão:** reaplique, na ordem acessos, eventos, tarefas e semente, os modelos da versão anterior. Nada precisa ser apagado antes, e os dados ficam. `scripts/testar-volta.sh` prova isso para a 0.23.0, a 0.23.1 e a 0.23.3. **Exceção:** quem vem da 0.19 ou de antes (Zapp e Hello), porque lá `eventos_publicar` devolve outro tipo. Nesses, a volta começa por apagar essa função, com a assinatura que estiver no banco, e vai escrita e ensaiada na PR de adoção. O que é só da 0.23.4 (ligação de login, `historico`) continua no banco, sem uso.

O primeiro administrador de acessos de cada sistema é ligado pelo próprio sistema (`service_role`), com o sim do dono.

## 0.23.3: ordem dos avisos, chave por remetente, ciclo do lead e contrato desligado

- **banco, modelo de tarefas:** se o aviso que conclui chegar antes do que abre, a tarefa não nasce para ficar aberta para sempre. Decide a **hora do fato**, não a de chegada: fim de antes não engole a tarefa, e fim atrasado não fecha a que nasceu depois dele;
- **função `tarefas-inbox`:** passa a mandar a hora do fato junto dos dados (`_ocorrido_em`). Banco antigo só guarda o campo. Função antiga com banco novo: tudo como antes. A melhora só vale com os dois na 0.23.3;
- **banco, modelo de eventos:** aviso que esperou um destino e foi republicado sai com a hora do fato, e não a da republicação; `contratos_produzidos` ganha `ativo`, com quem e quando mudou, e `eventos_contrato_ativar(tipo, ativo, quem)`. Todo contrato já gravado fica ligado;
- **chave por remetente:** a porta passa a saber quem mandou. Cada sistema que envia ganha a própria variável em quem recebe, `PROMO_EVENTOS_DE_<SISTEMA>` (nomes em `sistemas`, no registro de contratos), e só entra com o que ele publica. `acesso.provisionar` e `acesso.revogar` **só entram com a chave do Departamento Pessoal**; o banco confere de novo;
- **um efeito não derruba o outro:** quem saiu perde o acesso antes de tudo (pessoa inativa e papéis desligados); cadastro, papéis, cada regra e cada robô rodam isolados; o que falha fica em `tarefa_inbox_erros` e é refeito sozinho pela rotina dos robôs. Aviso malformado e `acesso.*` continuam tudo ou nada;
- **tratador próprio do sistema** (`eventos_tratador_do_sistema`): pode devolver `{"falhas":[{"efeito","erro"}]}`. O que deu certo fica, o evento segue aberto e `eventos_reprocessar_erros()` tenta de novo;
- **pessoa:** ficha de desligado editada depois continua fora; quem volta recebe papel novo do DP (o antigo não renasce); recontratado com o mesmo e-mail recebe o login da ficha antiga quando não há dúvida, e o resto aparece em `acesso_login_com_outra_pessoa`;
- **auditoria de acesso:** para quem está logado, quem fez e a origem saem do login. Só o sistema grava em nome de outra pessoa ou de robô;
- registro de contratos: `compra.encerrada` (Supply -> Finance, Estoki e Loggi; serve também para compra cancelada, com `quantidade_final` zero) e, no `pagamento.solicitado`, `compra.quantidade_total`; `fornecedor.cadastro.alterado` (Singu -> Finance); `lead.fila.alterada` (Singu -> Champions), `lead.repassado` (Champions -> Singu), `lead.dados.corrigidos` (site -> Singu); `lead.atribuido` passa a ser do Singu e ganha o repasse;
- regras R-03 e R-04 com os avisos novos. A semente não reescreve o que já foi carregado: quem já semeou o Champions ajusta as duas na tela;
- a liberação de acesso mais velha que a retirada não religa o papel (`acesso_papeis.fato_em`);
- aviso que falha 5 vezes abre a tarefa "Tratar aviso parado" para o coordenador, no sistema e no time da regra. Para o que não é de regra (cadastro de pessoa), **preencha `tarefa_config.aviso_parado`** com o time que deve ver: `{"sistema": null, "time_id": "ti"}`;
- `acesso.*` que não vem assinado pelo DP é recusado sem ser guardado, nas duas portas, para o DP tentar de novo;
- sobre a rotina que refaz o que falhou: **Antes de adotar, veja o que já está em `evento_inbox_erros`:** a rotina nova refaz sozinha o que estiver lá (menos `acesso.*`). O Estoki tem 3 `compra.emitida` desde 24 e 25/12;
- `scripts/check-publicador.mjs`: reprova se dois sistemas publicarem o mesmo aviso de lead.

| Situação | O que fazer |
|---|---|
| Quem já vai aplicar os modelos da 0.23.2 (Finance, Gifts, Supply, Zapp) | Aplicar os desta versão no lugar: trazem tudo da 0.23.2. Ordem: acessos, eventos, tarefas, semente |
| Banco só com eventos | Quem publica aviso que abre ou fecha tarefa em outro sistema (Singu, por exemplo): aplicar o modelo de eventos, pela hora na republicação. Os demais, só se forem usar o `ativo` do contrato |
| Quem tem tratador próprio (Champions, Estoki, Finance, Zapp) | Cada efeito no próprio bloco, e tirar o acesso primeiro: chame `tarefas_tirar_acesso` antes do kit. Efeito seu tem de aguentar ser repetido pelo mesmo `evento_id`. Não some as falhas do kit às suas |
| Quem usa o módulo de tarefas ou recebe acesso do DP | Cadastrar `PROMO_EVENTOS_DE_DP` **antes** de aplicar o modelo de tarefas desta versão, com as funções novas no ar. Sem ela, ou com função antiga, o acesso que o DP mandar é recusado. O DP tenta 7 vezes, por cerca de 1 hora; depois o aviso vira `morto` e só sai à mão. **Uma retirada de acesso perdida assim deixa a pessoa com acesso:** depois de adotar, confira a fila de saída do DP e reenvie o que estiver morto |
| Singu, Champions e Zapp | Subir os arquivos antes de ligar `exigir`: as versões anteriores recusam os contratos e campos novos nesse modo |

### Trocar a chave comum pela chave de cada um

**Comece pelo DP.** Até ligar `exigir`, `colaborador.*` ainda entra com a chave comum, e ele muda o chefe da pessoa, que configura o time.

1. Em quem recebe: subir as funções desta versão e cadastrar `PROMO_EVENTOS_DE_<SISTEMA>` com uma chave **nova** para cada remetente. A comum (`PROMO_EVENTOS_WEBHOOK_SECRETS`, `PROMO_TAREFAS_WEBHOOK_SECRETS`) segue valendo, menos para `acesso.*`.
2. Em cada remetente: pôr a chave nova no cofre, no lugar da comum daquele destino.
3. Todos trocados: `PROMO_EVENTOS_REMETENTE=exigir` em quem recebe, e apagar a comum.

A mesma chave em dois sistemas, ou que também esteja na lista comum, não identifica ninguém e vale como comum: **não cadastre a chave comum em `PROMO_EVENTOS_DE_*`**. Recusas: `403 tipo_de_outro_sistema`, `403 remetente_nao_identificado`, `403 remetente_desconhecido`.

## Três regras

1. **Deixe `PROMO_EVENTOS_CONTRATO` em `off` ou `avisar`** até os sistemas que enviam para você terem subido. Em `exigir`, cópia antiga recusa `pedido.formalizado@2` e os contratos novos.
2. **Copiar arquivo não depende do banco.** As funções novas funcionam com o banco antigo (provado da 0.15.5 à 0.22.0). O banco pode vir depois, no ritmo de cada um.
3. **A semente de regras não liga nada.** Regra se liga uma a uma, com prova, depois do banco.

## Parte A: cópia de arquivo (Copilot)

Igual para todos. Uma entrega por sistema, sem migration:

```bash
# no kit, na main com VERSION 0.23.1 ou mais nova
node scripts/vendor-sync.mjs <worktree do sistema> --pastas=<as mesmas do .promo-tarefas.lock dele>
# no sistema
node scripts/check-promo-tarefas.mjs --kit <pasta do kit>      # tem de sair 0
```

Publique só as funções que o sistema já publica. **Prova:** aviso assinado e malformado responde **422**; sem assinatura, 401.

| Sistema | Está em | Pastas | Cuidado |
|---|---|---|---|
| Design | 0.22.0 | `_shared`, `eventos-inbox`, `eventos-despachante`, `sql` | nenhum |
| Estoki | 0.20.7 | todas | nenhum |
| Finance | 0.20.7 | `_shared`, `eventos-inbox`, `eventos-despachante`, `sql` | `tarefas-inbox` e `tarefas-api` são publicadas fora da trava: incluir as duas pastas |
| Supply | 0.20.1 | `src`, `_shared`, `tarefas-inbox`, `tarefas-api`, `sql` | **não** copiar `eventos-inbox` nem `eventos-despachante`: são versões próprias |
| Loggi | 0.20.1 | `_shared` | depois da cópia, rodar `scripts/promo-tarefas-overlay.mjs` do Loggi |
| Lalamove | 0.20.1 | `_shared`, `eventos-inbox`, `sql` | acrescentar `edge/eventos-despachante`: hoje ele não tem como enviar |
| Departamento Pessoal | 0.20.1 | `_shared`, `eventos-inbox`, `eventos-despachante`, `sql` | nenhum |
| Fast | 0.20.1 | idem | nenhum |
| Hello | 0.19.28 | `_shared`, `eventos-despachante`, `sql` | acrescentar `edge/eventos-inbox` só quando for receber |
| Gifts | 0.19.28 | `_shared`, `eventos-despachante`, `eventos-inbox`, `sql` | não aplicar a migration `20261226143000` |
| Zapp | 0.19.26 | todas | telas mudam (3 arquivos desde a 0.19.26): conferir o quadro de tarefas |
| Singu | 0.15.5 | `_shared`, `eventos-inbox`, `eventos-despachante`, `sql` | entrega #1031 trazia a 0.20.1: trocar pela 0.23.0 |

Não é cópia simples, é Claude: **Champions** (funções da 0.15.1 com quatro arquivos alterados e sem trava), **Fator X** (fila própria incompatível), **Promo 360** e **Task Gifts** (entrada própria; o Task Gifts precisa aceitar `kit.rota.teste`).

## Parte B: banco (Claude, com ensaio em banco descartável)

**Antes de ensaiar, compare as tabelas de verdade com as do modelo:** colunas, `check`, chaves, índices únicos e gatilhos (`pg_get_constraintdef`, `pg_indexes`, `pg_get_triggerdef`). Monte o banco de ensaio com o que está em produção, nunca recriando a tabela de memória. No Zapp, uma lista fechada de nomes de projeto existia na tabela real e faltava no ensaio: ele passou, e em produção teria falhado.

Migration nova em cada sistema, na ordem **acessos, eventos, tarefas, semente**, só os que ele já usa. O modelo é reaplicável. Quem não tem tarefas aplica só eventos.

| Sistema | O que muda no banco | O que confirmar |
|---|---|---|
| Design, Loggi, Lalamove, Departamento Pessoal, Fast | eventos | `evento_inbox_sem_tratador` passa a mostrar o que chega e ninguém trata |
| Hello, Gifts | eventos (o Gifts tem também tarefas) | publicar passa a devolver texto: quem guarda em `uuid` quebra |
| Estoki, Finance, Supply | acessos, eventos, tarefas, semente | manter o `eventos_tratador_do_sistema` do Estoki e do Finance; o Supply tem entrada própria |
| Zapp | acessos, eventos, tarefas, semente **na mesma transação** | declarar `eventos_tratador_do_sistema` chamando os tratadores de colaborador e de pedido |
| Singu | eventos inteiro | nomes do kit que ele já usa (`trg_evento_inbox_processar`, `eventos_destino_salvar`, `eventos_destino_ativar`): renomear antes, como na #1031; declarar o tratador do sistema |
| Champions | eventos; para receber as regras, também acessos, tarefas e semente | o tratador próprio só conhece `ligacao.registrada` |
| Fator X | trocar a fila própria | ler vendedor em `dp_colaborador_id` e `dp_sdr_colaborador_id` |

**Prova, igual para todos:** migration aplicada duas vezes no banco descartável; depois, no real, `eventos_rota_testar('<sistema>')` com `evento_rota_saude` = `ok`, e `evento_fila_motivos` sem linha ou só com `sem_tratador` explicado.

## Parte C: quem publica o quê (depois da parte B)

| Sistema | Passar a publicar | Observação |
|---|---|---|
| Champions | `pedido.formalizado` **v2** no lugar da v1 e do `pedido.criado`; `pedido.dados_incompletos` quando faltar dado; `os.aberta`, `lead.atribuido`, `credito.solicitado`, `pedido.decisao_*`, `comissao.apurada`, `devolucao.solicitada` | faltam no banco dele o vendedor no DP, o endereço de entrega e os ids do Gifts por item. **Não** reenviar o acumulado |
| Singu | `lead.criado`, `singu.consentimento.alterado`, `singu.carteira.transferida` | receber `lead.captado` e `interacao.registrada` |
| Hello | `lead.captado` no lugar de `contato.criado` | contato é do Singu |
| Zapp, Fuxico | `interacao.registrada`, `mensagem.status`, `lead.captado` | |
| Gifts | `layout.solicitado`; exceção com `tipo` `desconto` e `pedido_minimo` | |
| Design | `os.fechada` com `execucao`; `layout.entregue`, `primeira_peca.decidida` | |
| Supply | `primeira_peca.registrada` (fornecedor); trocar a R-16 antiga (`pedido.criado`) pela da semente | uma por vez, senão o item é cotado em dobro |
| Fast | `gravacao.concluida`, `manuseio.concluido`, `primeira_peca.*` pelo kit, com ids do pedido e do item | hoje saem por webhook próprio |
| Estoki | `pedido.completo`, `romaneio.pronto`, `devolucao.recebida` | |
| Finance | `credito.decidido`, `nf.autorizada` com `remessa_id`, `titulo.pago`, `aviso.financeiro.boleto`, `pagamento.estornado` | |
| Loggi | `corrida.solicitada`; ouvir `pedido.formalizado` no lugar de `pedido.aprovado`, que não existe | ligar a entrada do pedido espera o dono (também no Estoki) |
| Lalamove | já escreve `corrida.status` no formato do contrato; falta acrescentar os ids do Loggi e o custo | |
| Departamento Pessoal | já publica cargo e férias; falta o telefone corporativo no recorte | defeito dele: `ferias.iniciada` nunca sai, porque espera `em_andamento` e o banco usa `em_gozo`. O kit já cobre por `ferias.alterada` |
| Sicoob | `pedido_portal.criado` | entra no kit já nesta versão |

## Regras de tarefa por sistema

`select public.tarefas_regras_semear('<sistema>');` e, para cada regra, ler `antes_de_ligar` em `select public.tarefas_regras_semente('<sistema>');`.

| Sistema | Regras |
|---|---|
| champions | R-03, 04, 06b, 07, 08, 10, 11, 12, 19a, 19c, 30a |
| finance | R-01 (4 linhas, já ligada lá), 09, 13, 28, 30b, 31 |
| supply | R-02, 17, 22 (já ligadas lá), 16 |
| design | R-05, 06a, 15, 19b |
| estoki | R-21, 23, 27b, 29a |
| loggi | R-14, 20, 27a, 29b, 32 |
| fast | R-18, 25, 26 |

- A regra 24 (saldo do fabricado) é a própria R-01 "aguardando gatilho".
- Em 18 regras o aviso que abre ou fecha a tarefa sai do próprio sistema dono dela: nesses casos, cadastrar um destino do sistema para a **própria** `tarefas-inbox`.
- Papel usado nas regras (`coordenador_comercial`, `coordenador_criacao`, `coordenador_arte_final`, `coordenador_gravacao`, `analista_credito`, `analista_financeiro`, `diretora_financeira`) precisa de ocupante em `acesso_papeis`; sem ocupante, a tarefa fica na fila do time e o coordenador é avisado.
- Volta: `tarefas_regras_ligar('<sistema>', array['R-20'], false)`.

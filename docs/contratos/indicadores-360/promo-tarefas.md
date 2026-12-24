# Contrato `indicadores-360` — fonte `promo-tarefas`

Cópia do modelo `Promo_360_V1/docs/contratos/indicadores-360/_modelo.md`, preenchida pelo dono do módulo de Tarefas (`promo-tarefas`).
Decisão do dono: Q70 (23/12/2026). Formato: seção 3.4 da espinha (`docs/plano/PLANO.md`).
Pedido: etapa 138 de `docs/plano/PEDIDOS-AOS-DONOS.md` (Promo 360 → kit `promo-tarefas`).

## O que a porta é

- Uma porta **somente-leitura** no sistema dono, com chave própria só de leitura (uma por consumidor; a do Promo 360 fica no Vault do Promo 360, nunca em código).
- O Promo 360 chama a porta em intervalo fixo (um minuto por padrão). A porta precisa responder em até 5 segundos e aguentar essa cadência.
- Devolve **indicadores já calculados pelo dono**, nunca linhas cruas. O Promo 360 não refaz conta de outro sistema.
- Sem carga do passado: só vale o que acontecer da **data de estreia** em diante (Q51, Q55).
- Sem dado pessoal além da chave única do colaborador (`dp_colaborador_id`). Nada de nome, CPF, telefone, motivo de saúde, texto de conversa.
- Avisos críticos **não** passam por aqui: seguem por evento do kit, assinados.

## Transporte

- **Só `GET`.** A resposta é o JSON do modelo abaixo, em UTF-8.
- **Onde vai a chave de leitura do Promo 360:**
  - porta própria do sistema dono: `Authorization: Bearer <chave>`;
  - porta atrás de um gateway que já usa `Authorization` (caso de função ou edge function no Supabase do dono, que exige `apikey` e `Authorization: Bearer <chave pública do projeto>`): a chave do Promo 360 vai no cabeçalho `X-Indicadores-Chave`, e os cabeçalhos públicos do gateway são cadastrados à parte.
- **Chave inválida ou ausente: `401`.** O Promo 360 marca a fonte como "credencial recusada" e não insiste com a mesma chave.
- No cadastro da fonte (`ingestao.fonte`): `cabecalho_da_chave` (`Authorization`, `X-Indicadores-Chave` ou `x-api-key`), `prefixo_da_chave` (`Bearer ` só para `Authorization`) e `cabecalhos_publicos` (só valores **públicos**, como a chave publicável do projeto dono; segredo nunca entra ali: fica no Vault).

## Resposta

```json
{
  "contrato_versao": "1",
  "fonte": "tarefas",
  "gerado_em": "2026-12-24T08:30:00-03:00",
  "sinal_de_vida": "2026-12-24T08:29:58-03:00",
  "data_de_estreia": "2027-01-05",
  "itens": [
    {
      "codigo": "P10.F5.I01",
      "recorte": { "empresa": null, "setor": "gravacao", "pessoa": null, "cliente": null, "ramo": null, "produto": null },
      "periodo": { "tipo": "dia", "inicio": "2026-12-24", "fim": "2026-12-24" },
      "valor": 4,
      "unidade": "tarefas",
      "n_amostra": 37,
      "referencia_abrir": "https://<sistema-dono>/tarefas?filtro=concluidas"
    }
  ]
}
```

| Campo | Regra |
|---|---|
| `contrato_versao` | Texto. Mudança que quebra quem lê sobe a versão e é avisada no mural antes |
| `fonte` | Código fixo da fonte: `fast`, `dp`, `champions`, `finance`, `supply`, `estoki`, `loggi`, `lalamove`, `design`, `gifts`, `singu`, `zapp`, `hello`, `fuxico`, `sentinela`, `visao`, `fatorx` |
| `gerado_em` | Hora em que o dono calculou, com fuso |
| `sinal_de_vida` | Hora da última vez em que o sistema dono esteve de pé e lendo a própria base. É separado de movimento: sem pedido novo o sinal continua andando |
| `data_de_estreia` | A partir de quando o dado é real. Antes dela o Promo 360 mostra "aguardando implantação" |
| `codigo` | Código do indicador no catálogo do Promo 360 (`Pnn.Fx.Iyy` ou `Pnn.E.yy`), em `docs/paineis/catalogo/` |
| `recorte` | Empresa emissora, setor, pessoa (`dp_colaborador_id`), cliente (chave do Singu), ramo, produto e, opcionais, as chaves de "Filtros". O que não se aplica vai `null`. Um item por combinação |
| `periodo` | `tipo`: `agora`, `dia`, `semana`, `mes`, `trimestre`, `ano`; `inicio` e `fim` no fuso de São Paulo |
| `valor` e `unidade` | Número e unidade. Sem dado: omitir o item (o painel mostra "sem dado"); nunca mandar zero no lugar |
| `n_amostra` | Quantos casos sustentam o número. O painel esconde média com amostra pequena |
| `referencia_abrir` | Link para o item ou a lista no sistema dono. É o que o clique do diretor abre |

## Filtros (dimensões) — versão 1.1

Campos opcionais; quem não manda nada continua valendo como está.

- **No `recorte`**, além das seis chaves: `unidade`, `fornecedor`, `pedido`, `canal`, `tecnica`, `maquina`, `transportadora`, `rota`, `camera`, `sistema`, `turno`, `cargo`. Cada combinação é um item próprio; o item
  detalhado **não** entra no total, então o total continua sendo mandado num item sem essas chaves. Texto de até 120
  caracteres. `unidade` e `cargo` são as chaves do cadastro do DP; `pedido` é a chave única do pedido.
- **No topo**, `dimensoes`: lista de `{ "dimensao", "chave", "rotulo" }` para o filtro mostrar o nome de cada chave.
  `dimensao` é uma de `cliente`, `ramo`, `produto`, `fornecedor`, `pedido`, `canal`, `tecnica`, `maquina`,
  `transportadora`, `rota`, `camera`, `sistema`, `turno`. Só chave e rótulo: nenhum cadastro é copiado. **Nunca** nome
  de pessoa (departamento, cargo, unidade, empresa e pessoa vêm do cadastro espelhado). Sem carga, o filtro fica vazio.
- **`periodo.tipo`** aceita também `trimestre` e `ano`. Se a fonte não mandar, o Promo 360 só soma os meses nos
  indicadores marcados como acontecimento (hoje, só `P13.F2.I08`); foto do momento (em risco, aguardando, abertos) não é somada.

## Erros

- Chave inválida: 401. Fora do ar para manutenção: 503. Nunca devolver 200 com lista vazia para esconder erro.
- Indicador que o sistema ainda não calcula: não mandar. O estado fica "aguardando implantação" no painel.

## A preencher por fonte

| Código | Nome do indicador | De onde sai no sistema dono | Já entrega? | Observação |
|---|---|---|---|---|
| P10.F5.I01 | Tarefas concluídas | `tarefa_eventos` (tipo `tarefa.concluida`) + evento `tarefa.concluida` v2 | sim | Conta por `concluida_em` no fuso de São Paulo |
| P10.F5.I02 | Tarefas no prazo | `prazo` × `concluida_em`; evento `tarefa.concluida` v2 (`prazo` de antes do update) | sim | Prazo em horas úteis (08–18, seg–sex) |
| P10.F5.I03 | Tarefas abertas e atrasadas | `tarefas` com `status not in ('done','cancelled') and prazo < now()`; evento `tarefa.atrasada` v1 | sim | Varredura `tarefas_varrer_atrasos` roda 08:15 Brasília, seg–sex |
| P10.F5.I04 | Tempo de conclusão | `criada_em` → `concluida_em`; evento `tarefa.concluida` v2 | sim | Falta a hora do fato separada da hora do registro (item 3 da etapa 138) |
| P10.F5.I05 | Retrabalho | `tarefa_eventos` (reaberturas) + evento `tarefa.reaberta` v1 (`status_anterior`) | sim | Reabertura done↔cancelled sai na mesma transação |
| P10.F5.I06 | Quem delega para quem | `tarefa_eventos.autor_id` × `dados.responsavel_colaborador_id` | não | Precisa de `criado_por_id` publicado (item 1 da etapa 138) |
| P10.F5.I07 | Pontualidade e tempo ativo no computador | `tarefas_cronometro` (`tempo_gasto_minutos`) | não | Só o módulo de Tarefas; o "computador" é de outro dono |
| P10.F5.I08 | Entrega real por setor | `tarefas.quadro`/time × `concluida_em` | não | Precisa de `time_id`/quadro publicado (item 1 da etapa 138) |
| P10.F9.I01 | Tarefa concluída sem rastro | `tarefa_eventos` (concluída sem comentário/anexo) | não | Depende de `tarefa_comentarios` e `tarefa_anexos`; regra ainda não fechada |
| P10.F9.I02 | Tarefa aberta e esquecida | `tarefas` abertas sem movimento há N dias | não | Regra de "esquecida" ainda não definida |
| P10.F4.I01 | Resumo do colaborador | Consolida I01–I05 por `dp_colaborador_id` | não | Derivado; sai depois dos itens acima |
| P01.F1.I03 | Tarefas delegadas vencidas | `tarefas` com `prazo < now()` por quem delegou | não | Precisa de `criado_por_id` publicado (item 1 da etapa 138) |
| P13.F2.I07 | Rotinas automáticas com falha | `tarefa_robo_execucoes` (status `morta` / 5ª falha) | não | O módulo tem os dados; falta expor no contrato |

Estado da ligação e histórico do pedido: `docs/plano/PEDIDOS-AOS-DONOS.md`.

## Notas do dono (`promo-tarefas`) para o Promo 360

1. **`fonte` sem código fixo.** A lista fechada do modelo (`fast`, `dp`, `champions`, `finance`, `supply`, `estoki`, `loggi`, `lalamove`, `design`, `gifts`, `singu`, `zapp`, `hello`, `fuxico`, `sentinela`, `visao`, `fatorx`) **não tem** `tarefas`. O exemplo acima usa `"tarefas"` como proposta; o código definitivo é decisão do dono e entra no `_modelo.md` antes de qualquer porta subir.
2. **Porta ainda não codada.** `PEDIDOS-AOS-DONOS.md` linha 7 diz "Ainda não codar a porta" e a escolha do transporte é decisão do dono em aberto. Nada foi implementado no módulo de Tarefas além deste documento.
3. **O que o kit já publica hoje:** `tarefa.concluida` (v2), `tarefa.cancelada` (v2), `tarefa.reaberta` (v1) e `tarefa.atrasada` (v1). `tarefa.criada` e `tarefa.atualizada` estão registrados em `contratos/registro.json` mas **não são publicados** — `tarefas_registrar_evento` só chama a ponte em `UPDATE`, e `tarefas_publicar_ponte` só trata transição de/para `done`/`cancelled`.
4. **Quem reabriu** não está no envelope de `tarefa.reaberta` v1 (só `status_anterior` e `origem`). Item 2 da etapa 138.
5. **Hora do fato × hora do registro** não estão separadas no envelope (só `gerado_em` do kit). Item 3 da etapa 138.
6. **Destinos.** `Promo_360` já está em `destinos` dos 8 contratos `tarefa.*` que fazem sentido para ele (`tarefa.criada`, `tarefa.atualizada`, `tarefa.concluida` v1/v2, `tarefa.cancelada` v1/v2, `tarefa.reaberta`, `tarefa.atrasada`). O registro em `contratos/registro.json` é **registral**: o destino ligado de verdade mora em `public.evento_destinos` no banco de cada recebedor.
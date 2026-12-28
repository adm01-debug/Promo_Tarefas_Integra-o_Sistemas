# Dias úteis e horas úteis: o cálculo único

Decisão do dono (14/12/2026): cadência de orçamento, política de prazo de entrega e prazo de tarefa contam pela **mesma régua**, a do kit. Nenhum sistema escreve a própria conta.

## A régua

- **Dia útil** = segunda a sexta que não é feriado da lista (nacional ou do local informado).
- **Expediente** padrão 08:00–18:00, parametrizável. A janela vale **no fuso passado** (padrão `America/Sao_Paulo`; cliente em Manaus ou Rio Branco passa o fuso dele).
- Começar fora do expediente conta da próxima abertura; 18:00 em ponto já está fora.
- As funções são **puras**: feriados, janela e fuso entram por parâmetro; nenhuma lê relógio nem tabela. `n = 0` e `0 h` devolvem a própria entrada, sem ajustar.
- A conta de horas é feita no relógio de parede do fuso: horário de verão no caminho não muda a hora local do resultado, e hora que não existe vira o instante real seguinte (igual ao Postgres).

## De onde vêm os feriados

O dono do calendário é o **Departamento Pessoal V3**. Nenhum feriado fica no código.

| Onde roda | Fonte |
|---|---|
| Banco do sistema | espelho `public.tarefa_feriados`, alimentado pelos eventos `calendario.feriado.criado`, `calendario.feriado.alterado` e `calendario.feriado.removido` que chegam pelo `tarefas-inbox` (com `uf` e `cidade`). Leia com `tarefas_feriados_do_espelho(uf, cidade)`. |
| Edge (Deno) | o mesmo espelho: `select data, origem, uf, cidade from tarefa_feriados where removido_em is null` e passe a lista às funções. |
| Tela | a lista que a leitura assinada `calendario-api` do DP (ação `feriados`) devolve, ou a do espelho. |

Sem local, vale o lugar do sistema (0.23.4): `tarefa_config.calendario_local` = `{"uf": "SP", "cidade": "São Paulo"}`, usado também no prazo das tarefas; assim 25/01 só para o prazo de quem trabalha na capital paulista. Sem essa configuração, a lista inteira conta, como até a 0.23.3. Com local, ficam os nacionais e os do estado/cidade: `feriadosDoLocal(lista, { uf, cidade })` no TypeScript, `tarefas_feriados_do_espelho('GO', 'Goiânia')` no SQL. O nome da cidade é comparado como o DP escreve (maiúscula não importa; acento conta).

### Uma linha por feriado do DP (0.19.6)

- A chave do espelho é o **id do feriado no DP** (`dp_feriado_id`, o `ids.dp_feriado_id` do contrato; `dados.feriado_id` também é aceito). Dois feriados locais no mesmo dia — cidades ou estados diferentes — são duas linhas, cada uma com o seu `uf`/`cidade`.
- `calendario.feriado.removido` **não apaga**: marca `removido_em` só na linha daquele id. Linha com `removido_em` não conta em nenhuma função de dia útil nem aparece para `authenticated`; leitura direta com `service_role` precisa de `where removido_em is null`.
- Evento repetido do mesmo id não duplica; `criado` depois de `removido` do mesmo id reativa a mesma linha.
- Linha gravada antes da 0.19.6 (sem id) **continua valendo** como está. Quando o DP reenvia o `criado` daquele feriado (mesmo dia, `uf` e `cidade`), a linha ganha o id; uma remoção com id que o espelho não conhece vale para a linha sem id do mesmo dia e lugar — nunca para a de outra cidade.
- Evento sem id (formato antigo) usa a chave data + `uf` + `cidade`.
- A mesma data pode aparecer em mais de uma linha: `tarefas_feriados_do_espelho` já devolve cada dia uma vez.

### Feriado alterado no DP (0.19.8)

- `calendario.feriado.alterado` **regrava a linha daquele id** (`dp_feriado_id`; `dados.feriado_id` também é aceito) com a data, o nome, a origem, a `uf` e a `cidade` do evento — nunca cria segunda linha. Mudou a data: o dia antigo volta a ser útil e o novo deixa de ser. `uf`/`cidade` ausentes limpam o lugar (o feriado vira nacional).
- **Não reativa**: se a linha estava com `removido_em`, os dados mudam e ela segue fora da conta. Só o `criado` reativa (e já encontra a data nova).
- Id que o espelho ainda não conhece (evento fora de ordem): entra como linha nova e ativa; o `criado` atrasado cai na mesma linha. Se no dia e lugar de destino há linha antiga (sem id), é ela que ganha o id, no estado em que está.
- Feriado com id que muda para um dia e lugar onde já havia **linha antiga sem id**: vale a linha com id e a antiga recebe `removido_em` (nunca é apagada). Só quando a linha com id está ativa — feriado removido não derruba a linha antiga.
- Evento repetido não duplica. `alterado` sem id é recusado (`calendario_feriado_alterado_sem_id`): sem id não há como saber qual linha mudou.

## As três formas (mesmo resultado, mesmos testes)

| Forma | Arquivo | Teste |
|---|---|---|
| Tela | `src/hooks/tasks/horasUteis.ts` (exportado no índice) | `src/hooks/tasks/__tests__/diasUteis.test.ts`, `horasUteis.test.ts` |
| Edge | `edge/_shared/promo-tarefas/horasUteis.ts` — cópia byte a byte do arquivo da tela (`scripts/horas-uteis-espelho.test.mjs` reprova a divergência) | `edge/_shared/promo-tarefas/horasUteis.test.ts` |
| Banco | `sql/promo_tarefas_modelo.sql`, seção 0.2 | `edge/testes/diasUteis.test.ts` (`bun run test:banco`) |

| TypeScript (dia = `'AAAA-MM-DD'`) | SQL |
|---|---|
| `ehDiaUtil(dia, feriados)` | `tarefas_dia_util(data, feriados)` |
| `somarDiasUteis(inicio, n, feriados)` | `tarefas_somar_dias_uteis(inicio, n, feriados)` |
| `subtrairDiasUteis(fim, n, feriados)` | `tarefas_subtrair_dias_uteis(fim, n, feriados)` |
| `diasUteisEntre(a, b, feriados)` — depois de `a` até `b`, inclusive | `tarefas_dias_uteis_entre(a, b, feriados)` |
| `ultimoDiaUtilAte(dia, feriados)` | `tarefas_ultimo_dia_util_ate(data, feriados)` |
| `proximoDiaUtil(dia, feriados)` — inclui o próprio dia | `tarefas_proximo_dia_util(data, feriados)` |
| `somarHorasUteis(inicio, horas, { feriados, expediente })` | `tarefas_somar_horas_uteis(inicio, horas, feriados, abre, fecha, fuso)` |
| `ajustarParaJanela(instante, { feriados, expediente })` | `tarefas_ajustar_para_janela(instante, feriados, abre, fecha, fuso)` |
| `horasUteisEntre(inicio, fim, { feriados, expediente })` | `tarefas_horas_uteis_entre(inicio, fim)` (régua da tarefa, espelho e São Paulo fixos) |

`expediente` é `{ inicio: '08:00', fim: '18:00', fuso: 'America/Sao_Paulo' }` (`EXPEDIENTE_PADRAO`). Para tirar o dia de um instante: `diaNoFuso(instante, fuso)`. No SQL, `feriados` é `date[]`.

`tarefas_prazo_horas_uteis(inicio, horas)` (prazo da tarefa) continua como estava, inclusive com a regra "espelho vazio = horas corridas". As funções novas **não** têm essa regra: lista vazia = só o fim de semana não é útil.

## Exemplos de cadência

**"4 horas úteis depois do envio"** (sexta 16:30 → segunda 10:30)

```ts
import { somarHorasUteis } from '../_shared/promo-tarefas/horasUteis.ts';
const lembrarEm = somarHorasUteis(enviadoEm, 4, { feriados });
```

```sql
select public.tarefas_somar_horas_uteis(enviado_em, 4, public.tarefas_feriados_do_espelho());
```

**"2 dias úteis antes do vencimento"**

```ts
const avisarEm = subtrairDiasUteis(diaNoFuso(venceEm), 2, feriados);
```

```sql
select public.tarefas_subtrair_dias_uteis(vencimento, 2, public.tarefas_feriados_do_espelho());
```

**"Último dia útil dentro da validade"**

```ts
const ultimoDia = ultimoDiaUtilAte(validade, feriados);
```

```sql
select public.tarefas_ultimo_dia_util_ate(validade, public.tarefas_feriados_do_espelho());
```

**Cliente em outro fuso e outra cidade** (janela dele, feriados dele)

```ts
const exp = { inicio: '08:00', fim: '18:00', fuso: 'America/Manaus' };
const quando = ajustarParaJanela(agora, { feriados: feriadosDoLocal(feriados, { uf: 'AM', cidade: 'Manaus' }), expediente: exp });
```

```sql
select public.tarefas_ajustar_para_janela(now(), public.tarefas_feriados_do_espelho('AM', 'Manaus'), '08:00', '18:00', 'America/Manaus');
```

## Limites conhecidos

- Entrada fora da faixa (n negativo, mais de 3.700 dias, mais de 20.000 horas, janela invertida) é recusada: `RangeError` no TypeScript, `22023` no SQL.

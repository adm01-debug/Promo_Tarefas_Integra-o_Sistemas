# Carga das regras de tarefa (E274)

Regras nascem **desligadas**. Aplicar os modelos não grava nem liga regra. A carga é feita por quem cuida de cada sistema.

## Antes

1. O sistema tem o módulo de tarefas do kit instalado (tabela `regras_tarefa`), na versão 0.23.8 ou maior.
2. A migration do sistema copia `promo_tarefas_modelo.sql` e `promo_tarefas_regras_semente.sql` (rota normal do repositório dele).
3. Os quadros existem com o `slug` da semente; sem quadro a regra entra sem coluna e aparece em `sem_quadro`.
4. Os papéis usados têm ocupante em `acesso_papeis`; sem ocupante a tarefa fica na fila do time.

## Carregar (`champions`, `finance`, `supply`, `design`, `loggi`, `estoki`, `fast`)

```sql
select jsonb_pretty(s) from public.tarefas_regras_semente('<sistema>') s;  -- o que viria e o que falta (antes_de_ligar)
select public.tarefas_regras_semear('<sistema>');                           -- grava desligadas
select public.tarefas_regras_semear('<sistema>');                           -- repetir: criadas_desligadas = []
```

Gifts, Zapp e os demais não têm regra na semente: a carga é recusada com `sistema_sem_regra_na_semente` e nada é gravado.

## Conferir

```sql
select chave_regra, nome, ativa from public.regras_tarefa where sistema = '<sistema>' order by chave_regra nulls last;
```

## Ligar, uma a uma, depois de cumprir o `antes_de_ligar`

```sql
select public.tarefas_regras_ligar('<sistema>', array['R-20']);
```

## Desfazer (não apaga dado)

```sql
select public.tarefas_regras_ligar('<sistema>', array['R-20'], false);   -- desliga; regra e tarefas ficam
```

Para voltar a régua ou a semente à versão anterior, reaplicar por migration nova as funções da 0.23.6
(`create or replace`). Nenhuma tabela ou coluna muda nesta versão.

## Régua de atraso

`public.tarefas_escalar_atrasos()` roda de segunda a sexta às 8h45 e só publica `tarefa.escalada` se houver destino
ativo para o tipo em `evento_destinos`. Quem avisa a pessoa é o destino: antes de contar com o aviso, confira que
alguém recebe e entrega esse tipo (hoje ele não tem contrato no registro de eventos).

| Marco (dias úteis) | `escalar_para` |
|---|---|
| 2 antes | `responsavel` |
| no dia, +1 | `responsavel_coordenador` |
| +2, +3, +10, +15, +30 | `coordenador_direcao` |

Um aviso por marco e por prazo. Fora do expediente (8h–18h) só o urgente sai.

## O que ainda depende de outra entrega

| Regra | Falta |
|---|---|
| R-01 e R-24 (fora do Finance) | alçada pela soma do dia: só o contexto do Finance calcula (ações do motor: E476) |
| R-01 e R-24 | a tarefa em "Futuras / aguardando gatilho" não muda de coluna sozinha quando a parcela é liberada |
| R-04 | robô do quadro que fecha a tarefa de quem passou o lead; escalada ao coordenador (E476) |
| R-05 | alerta de 4 h sem designer à coordenação (E476) |
| R-14, R-32 | regra de logística ainda espera o dono |

Aprovação de férias, empréstimo e alçada com pausa não são linhas desta semente (E476).

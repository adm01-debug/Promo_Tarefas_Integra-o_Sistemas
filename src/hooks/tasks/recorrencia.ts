/**
 * Recorrência no formato do Champions (RB-002, peça 5).
 *
 * Origem: `Promo_Champions_V2.1` — `task_assignments.recurrence_rule` (texto
 * `daily | weekly | monthly`) e `parent_recurrence_id` (id comum às ocorrências da
 * série), `taskConsoleHelpers.ts` (`RECURRENCE_LABELS`). O Champions só guarda a regra; quem gera a próxima ocorrência é esta função.
 * O prazo por regra conta em horas úteis por jornada (expediente + feriados do
 * DP): diária = 1 jornada; semanal = 4 jornadas (40h úteis a partir do prazo);
 * mensal = mês de calendário ajustado a dia útil, mantendo a hora original.
 * Não há ficha do cargo no kit; o chamador pode passar o expediente em `expediente`.
 */
import {
  ajustarParaJanela,
  diaNoFuso,
  ehDiaUtil,
  EXPEDIENTE_PADRAO,
  horasDoDiaUtil,
  instanteNoFuso,
  msDoDiaNoFuso,
  somarHorasUteis,
  type Expediente,
  type FeriadoEntrada,
} from './horasUteis';
import type { WorkItemEquipe } from './workItemExtra.types';

export type RecurrenceRule = 'daily' | 'weekly' | 'monthly';

export const RECURRENCE_LABELS: Record<RecurrenceRule, string> = {
  daily: 'Diária',
  weekly: 'Semanal',
  monthly: 'Mensal',
};

export function ehRegraValida(v: unknown): v is RecurrenceRule {
  return v === 'daily' || v === 'weekly' || v === 'monthly';
}

/** +1 mês de calendário; dia 31 em mês curto vira o último dia do mês. */
function somarMes(dia: string): string {
  const [a, m, d] = dia.split('-').map(Number);
  const ultimo = new Date(Date.UTC(a, m + 1, 0)).getUTCDate(); // último dia do mês seguinte
  return new Date(Date.UTC(a, m, Math.min(d, ultimo))).toISOString().slice(0, 10);
}

function msDaHora(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h * 60 + m) * 60_000;
}

function somarUmDia(dia: string): string {
  return new Date(new Date(`${dia}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
}

const MAX_DIAS_MES = 3_700;

export interface OpcoesRecorrencia {
  feriados?: readonly FeriadoEntrada[];
  fuso?: string;
  /** Expediente do cargo (jornada); padrão 08–18 em São Paulo. */
  expediente?: Expediente;
}

const JORNADAS_POR_REGRA: Record<'daily' | 'weekly', number> = { daily: 1, weekly: 4 };

/**
 * Próximo prazo da série.
 * Diária e semanal contam horas úteis (1 e 4 jornadas). Mensal cai no mesmo dia
 * do mês seguinte, ajustado a dia útil; dentro do expediente, mantém a hora do dia.
 */
export function proximoPrazoRecorrente(prazo: string, regra: RecurrenceRule, opcoes: OpcoesRecorrencia = {}): string {
  const expediente: Expediente = {
    ...EXPEDIENTE_PADRAO,
    ...opcoes.expediente,
    fuso: opcoes.fuso ?? opcoes.expediente?.fuso ?? EXPEDIENTE_PADRAO.fuso,
  };
  const fuso = expediente.fuso;
  if (regra === 'monthly') {
    const bruto = somarMes(diaNoFuso(prazo, fuso));
    const ms = msDoDiaNoFuso(prazo, fuso);
    if (ms >= msDaHora(expediente.inicio) && ms < msDaHora(expediente.fim)) {
      // mantém a hora original também quando o dia do mês cai em fim de semana/feriado
      let dia = bruto;
      for (let i = 0; i < MAX_DIAS_MES; i++) {
        if (ehDiaUtil(dia, opcoes.feriados)) return instanteNoFuso(dia, ms, fuso).toISOString();
        dia = somarUmDia(dia);
      }
      throw new RangeError('sem expediente em 10 anos');
    }
    const alvo = ajustarParaJanela(instanteNoFuso(bruto, ms, fuso), { feriados: opcoes.feriados, expediente });
    return alvo.toISOString();
  }
  const horas = JORNADAS_POR_REGRA[regra] * horasDoDiaUtil(expediente);
  return somarHorasUteis(prazo, horas, { feriados: opcoes.feriados, expediente }).toISOString();
}

/**
 * Chave idempotente da ocorrência (vai em `chave_idempotencia`): refazer não duplica.
 * Uma ocorrência por série, pessoa e período (regra 5 de E274): trocar o responsável
 * da série muda a chave, então cada ocupante recebe a sua.
 */
export function chaveDaOcorrencia(
  serieId: string,
  colaborador: string | null | undefined,
  prazo: string,
  fuso: string = EXPEDIENTE_PADRAO.fuso,
): string {
  return `recorrencia:${serieId}:${colaborador ?? 'sem-pessoa'}:${diaNoFuso(prazo, fuso)}`;
}

export interface ProximaOcorrencia {
  /** Campos do cartão novo (o hospedeiro grava; id, datas e posição são dele). */
  rascunho: Pick<WorkItemEquipe,
    'title' | 'description' | 'priority' | 'status' | 'assigned_to' | 'contact_id' | 'due_date' |
    'quadro_id' | 'coluna_id' | 'time_id' | 'sla_horas_uteis' | 'checklist' | 'recurrence_rule' | 'parent_recurrence_id'>;
  chave_idempotencia: string;
}

/**
 * Próxima ocorrência de uma tarefa recorrente concluída; `null` quando não há o
 * que gerar (sem regra, regra inválida, ainda aberta ou sem prazo-base).
 * A primeira tarefa da série vira a raiz: seu id é o `parent_recurrence_id`.
 */
export function proximaOcorrencia(tarefa: WorkItemEquipe, opcoes: OpcoesRecorrencia = {}): ProximaOcorrencia | null {
  if (!ehRegraValida(tarefa.recurrence_rule) || tarefa.status !== 'done' || !tarefa.due_date) return null;
  const serie = tarefa.parent_recurrence_id ?? tarefa.id;
  const prazo = proximoPrazoRecorrente(tarefa.due_date, tarefa.recurrence_rule, opcoes);
  return {
    chave_idempotencia: chaveDaOcorrencia(serie, tarefa.assigned_to, prazo, opcoes.fuso),
    rascunho: {
      title: tarefa.title,
      description: tarefa.description,
      priority: tarefa.priority,
      status: 'todo',
      assigned_to: tarefa.assigned_to,
      contact_id: tarefa.contact_id,
      due_date: prazo,
      quadro_id: tarefa.quadro_id ?? null,
      // a coluna da nova ocorrência é a do status `todo` do quadro (agruparPorColuna resolve)
      coluna_id: null,
      time_id: tarefa.time_id ?? null,
      sla_horas_uteis: tarefa.sla_horas_uteis ?? null,
      checklist: (tarefa.checklist ?? []).map((i) => ({ ...i, feito: false })),
      recurrence_rule: tarefa.recurrence_rule,
      parent_recurrence_id: serie,
    },
  };
}

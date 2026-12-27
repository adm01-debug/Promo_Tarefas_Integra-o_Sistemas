/**
 * HK-12 — o módulo de Tarefas conta prazo, "Amanhã 9h" e a fronteira de
 * hoje/atrasada no fuso do MÓDULO (`EXPEDIENTE_PADRAO.fuso`, America/Sao_Paulo),
 * o mesmo da SLA — e não no fuso do aparelho.
 *
 * Cada caso roda com o processo em São Paulo (o comportamento de antes não pode
 * mudar) e em Manaus, Tóquio e UTC (antes, cada um via um veredito diferente).
 * Os instantes são ISO em Z: não dependem do fuso de quem roda o teste.
 */
import { describe, it, expect } from 'vitest';
import {
  bucketByDue,
  dayGroupLabel,
  daySubtitle,
  dueLabel,
  groupAgendaDay,
  isOverdue,
  temHora,
  weekBuckets,
} from '../../hooks/tasks/workItemAggregates';
import { formatWorkItemDate, formatWorkItemFieldDate, formatWorkItemTime } from '../../hooks/tasks/workItemFormat';
import { tomorrowAtNine } from '../../hooks/tasks/useMyWorkItems';
import { duePresetISO, nextMondayAtNine, remindPresetISO } from '../../hooks/tasks/workItemPresets';
import { comporLocal, diaLocal, horaLocal } from '../../components/tasks/shared/localDateTime';
import { computeRemindAt } from '../../hooks/tasks/useWorkItemNotifications';
import { EXPEDIENTE_PADRAO } from '../../hooks/tasks/horasUteis';
import { FUSO_DO_MODULO, dataDoDiaNoModulo, inicioDoDiaNoModulo } from '../fusoDoModulo';
import type { WorkItem } from '../../hooks/tasks/workItem.types';

const FUSOS = ['America/Sao_Paulo', 'America/Manaus', 'Asia/Tokyo', 'UTC'] as const;

function withTimeZone<T>(timeZone: string, run: () => T): T {
  const oldTz = process.env.TZ;
  process.env.TZ = timeZone;
  try {
    return run();
  } finally {
    if (oldTz === undefined) delete process.env.TZ;
    else process.env.TZ = oldTz;
  }
}

/** Segunda, 19/10/2026, 15:00 em São Paulo. */
const AGORA_ISO = '2026-10-19T18:00:00.000Z';
/** Prazo de dia inteiro: 19/10 23:59 em São Paulo (22:59 em Manaus, 11:59 do dia 20 em Tóquio). */
const DIA_INTEIRO_19 = '2026-10-20T02:59:00.000Z';
/** Prazo de dia inteiro de 20/10 (amanhã) em São Paulo. */
const DIA_INTEIRO_20 = '2026-10-21T02:59:00.000Z';
/** 19/10 09:00 em São Paulo — prazo com hora marcada, já vencido às 15:00. */
const NOVE_H_19 = '2026-10-19T12:00:00.000Z';

function item(over: Partial<WorkItem>): WorkItem {
  return {
    id: over.id ?? 'x',
    title: 'Tarefa',
    description: null,
    status: 'todo',
    priority: 'medium',
    due_date: null,
    remind_at: null,
    notified_at: null,
    waiting_reason: null,
    position: 0,
    started_at: null,
    status_changed_at: AGORA_ISO,
    completed_at: null,
    contact_id: null,
    created_by: 'u1',
    assigned_to: 'u1',
    created_at: AGORA_ISO,
    updated_at: AGORA_ISO,
    contact: null,
    ...over,
  } as WorkItem;
}

describe('HK-12 — fuso único do módulo', () => {
  it('o fuso do módulo é o do expediente (SLA/horas úteis)', () => {
    expect(FUSO_DO_MODULO).toBe(EXPEDIENTE_PADRAO.fuso);
    expect(FUSO_DO_MODULO).toBe('America/Sao_Paulo');
  });

  for (const fuso of FUSOS) {
    describe(`processo em ${fuso}`, () => {
      it('23:59 de São Paulo é dia inteiro; 09:00 de SP é prazo com hora', () => {
        withTimeZone(fuso, () => {
          expect(temHora(DIA_INTEIRO_19)).toBe(false);
          expect(temHora('2026-10-19T03:00:00.000Z')).toBe(false); // 00:00 em SP
          expect(temHora(NOVE_H_19)).toBe(true);
        });
      });

      it('prazo de dia inteiro só vence quando o dia de SP termina', () => {
        withTimeZone(fuso, () => {
          const agora = new Date(AGORA_ISO);
          expect(isOverdue(DIA_INTEIRO_19, agora)).toBe(false);
          expect(isOverdue(NOVE_H_19, agora)).toBe(true);
          // 23:59:30 em SP: o prazo (23:59:00) ainda é "hoje" — em Manaus o
          // 22:59 local virava prazo com hora, vencido 1 h antes.
          expect(isOverdue(DIA_INTEIRO_19, new Date('2026-10-20T02:59:30.000Z'))).toBe(false);
          // 00:30 do dia 20 em SP: agora sim, atrasada.
          expect(isOverdue(DIA_INTEIRO_19, new Date('2026-10-20T03:30:00.000Z'))).toBe(true);
        });
      });

      it('Hoje / Amanhã / Próximas seguem o dia de SP', () => {
        withTimeZone(fuso, () => {
          const b = bucketByDue(
            [
              item({ id: 'hoje', due_date: DIA_INTEIRO_19 }),
              item({ id: 'amanha', due_date: DIA_INTEIRO_20 }),
              item({ id: 'vencida', due_date: NOVE_H_19 }),
              item({ id: 'depois', due_date: '2026-10-22T02:59:00.000Z' }),
            ],
            new Date(AGORA_ISO),
          );
          expect(b.today.map((i) => i.id)).toEqual(['hoje']);
          expect(b.tomorrow.map((i) => i.id)).toEqual(['amanha']);
          expect(b.overdue.map((i) => i.id)).toEqual(['vencida']);
          expect(b.upcoming.map((i) => i.id)).toEqual(['depois']);
        });
      });

      it('rótulos do prazo saem no dia de SP', () => {
        withTimeZone(fuso, () => {
          const agora = new Date(AGORA_ISO);
          expect(dueLabel(DIA_INTEIRO_19, agora)).toEqual({ label: 'Hoje', overdue: false });
          expect(dueLabel(DIA_INTEIRO_20, agora)).toEqual({ label: 'Amanha', overdue: false });
          expect(dueLabel('2026-10-23T02:59:00.000Z', agora).label).toBe('qui 22/10');
          expect(dayGroupLabel('2026-10-23T02:59:00.000Z', agora)).toBe('Qui 22/10');
          expect(dayGroupLabel('2026-10-28T02:59:00.000Z', agora)).toBe('Semana que vem');
          expect(daySubtitle(DIA_INTEIRO_19)).toBe('Segunda-feira, 19 de outubro');
          expect(formatWorkItemDate(NOVE_H_19, { now: agora })).toBe('Hoje, 09:00');
          expect(formatWorkItemDate(DIA_INTEIRO_20, { now: agora })).toBe('Amanhã, 23:59');
          expect(formatWorkItemDate('2026-10-13T15:00:00.000Z', { now: agora })).toBe('13 out., 12:00');
          expect(formatWorkItemFieldDate(DIA_INTEIRO_19, agora)).toBe('Hoje, 19/10');
          expect(formatWorkItemTime(DIA_INTEIRO_19)).toBe('23:59');
        });
      });

      it('"Amanhã 9h" e "Próx. seg 9h" são 9h de SP', () => {
        withTimeZone(fuso, () => {
          const agora = new Date(AGORA_ISO);
          expect(tomorrowAtNine(agora).toISOString()).toBe('2026-10-20T12:00:00.000Z');
          expect(computeRemindAt('tomorrow9', agora)).toBe('2026-10-20T12:00:00.000Z');
          expect(remindPresetISO('tomorrow9', agora)).toBe('2026-10-20T12:00:00.000Z');
          // Segunda 15:00 em SP (terça 03:00 em Tóquio): a PRÓXIMA segunda é 26/10.
          expect(nextMondayAtNine(agora).toISOString()).toBe('2026-10-26T12:00:00.000Z');
        });
      });

      it('presets de prazo gravam 23:59 de SP', () => {
        withTimeZone(fuso, () => {
          const agora = new Date(AGORA_ISO);
          expect(duePresetISO('today', agora)).toBe(DIA_INTEIRO_19);
          expect(duePresetISO('tomorrow', agora)).toBe(DIA_INTEIRO_20);
          expect(duePresetISO('nextWeek', agora)).toBe('2026-10-27T02:59:00.000Z');
        });
      });

      it('compor/ler dia+hora usa o relógio de SP', () => {
        withTimeZone(fuso, () => {
          expect(comporLocal('2026-10-19', '')).toBe(DIA_INTEIRO_19);
          expect(comporLocal('2026-10-19', '09:00')).toBe(NOVE_H_19);
          expect(diaLocal(DIA_INTEIRO_19)).toBe('2026-10-19');
          expect(horaLocal(DIA_INTEIRO_19)).toBe('23:59');
          expect(diaLocal(comporLocal('2026-10-19', '23:59'))).toBe('2026-10-19');
        });
      });

      it('fronteira do dia e faixa da Agenda no dia de SP', () => {
        withTimeZone(fuso, () => {
          const agora = new Date(AGORA_ISO);
          expect(inicioDoDiaNoModulo(agora).toISOString()).toBe('2026-10-19T03:00:00.000Z');
          expect(inicioDoDiaNoModulo(agora, 1).toISOString()).toBe('2026-10-20T03:00:00.000Z');

          const inicio = dataDoDiaNoModulo(agora);
          expect(inicio).not.toBeNull();
          const semana = weekBuckets(
            [
              item({ id: 'prazo', due_date: DIA_INTEIRO_19 }),
              // 19/10 22:30 em SP — dia 20 em Tóquio e em UTC.
              item({ id: 'alarme', remind_at: '2026-10-20T01:30:00.000Z' }),
            ],
            inicio as Date,
          );
          expect(semana[0].dueTasks.map((i) => i.id)).toEqual(['prazo']);
          expect(semana[0].reminders.map((i) => i.id)).toEqual(['alarme']);
          expect(semana[1].dueTasks).toEqual([]);
          expect(semana[1].reminders).toEqual([]);
          expect(groupAgendaDay(semana[0]).semHora.map((i) => i.id)).toEqual(['prazo']);
        });
      });
    });
  }
});

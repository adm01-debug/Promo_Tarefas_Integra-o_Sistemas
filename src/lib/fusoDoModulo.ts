/**
 * Fuso ÚNICO do módulo de Tarefas (HK-12).
 *
 * Prazo de dia inteiro (23:59), "Amanhã 9h", a fronteira de hoje/atrasada e a
 * hora exibida contam no MESMO fuso da régua de SLA e das horas úteis
 * (`EXPEDIENTE_PADRAO.fuso`, America/Sao_Paulo) — e não no fuso do navegador.
 * Antes, um colega em Manaus ou num notebook em UTC via o 23:59 de São Paulo
 * como 22:59 (prazo "com hora", vencendo 1 h antes) e o mesmo cartão saía
 * "Hoje" numa régua e "Atrasada" na outra.
 *
 * Funções puras via `Intl` (as de `horasUteis.ts`): nada de `getHours`/`setHours`,
 * que leem o fuso do aparelho. Para quem está em São Paulo o resultado é o mesmo
 * de antes.
 */
import { EXPEDIENTE_PADRAO, diaNoFuso, instanteNoFuso, msDoDiaNoFuso } from '../hooks/tasks/horasUteis';

/** O fuso do módulo — o mesmo do expediente (SLA, horas úteis). */
export const FUSO_DO_MODULO: string = EXPEDIENTE_PADRAO.fuso;

const MS_DIA = 86_400_000;

function paraData(value: string | Date | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const d = typeof value === 'string' ? new Date(value) : value;
  return Number.isNaN(d.getTime()) ? null : d;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Dia (`yyyy-MM-dd`) do instante no fuso do módulo; `null` para ausente/inválido. */
export function diaNoModulo(value: string | Date | null | undefined): string | null {
  const d = paraData(value);
  return d ? diaNoFuso(d, FUSO_DO_MODULO) : null;
}

/** Minutos desde a meia-noite do fuso do módulo; `null` para ausente/inválido. */
export function minutosNoModulo(value: string | Date | null | undefined): number | null {
  const d = paraData(value);
  return d ? Math.floor(msDoDiaNoFuso(d, FUSO_DO_MODULO) / 60_000) : null;
}

/** Hora `HH:mm` do instante no fuso do módulo; `null` para ausente/inválido. */
export function horaNoModulo(value: string | Date | null | undefined): string | null {
  const min = minutosNoModulo(value);
  return min === null ? null : `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
}

/** `yyyy-MM-dd` + `n` dias de CALENDÁRIO (aritmética em UTC, sem horas). */
export function somarDiasAoDia(dia: string, n: number): string {
  return new Date(Date.parse(`${dia}T00:00:00Z`) + n * MS_DIA).toISOString().slice(0, 10);
}

/** Dias de calendário de `de` até `ate` (negativo = `ate` é antes). */
export function diasEntreDias(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / MS_DIA);
}

/** Dia da semana (0 = domingo) de um `yyyy-MM-dd`. */
export function diaDaSemanaDoDia(dia: string): number {
  return new Date(`${dia}T00:00:00Z`).getUTCDay();
}

/**
 * `yyyy-MM-dd` + `HH:mm` no relógio do fuso do módulo → instante.
 * `null` para dia inexistente ou hora inválida.
 */
export function instanteNoModulo(dia: string, hora: string): Date | null {
  const md = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dia);
  const mh = /^(\d{1,2}):(\d{2})/.exec(hora.trim());
  if (!md || !mh) return null;
  if (somarDiasAoDia(dia, 0) !== dia) return null; // 2026-02-31 e afins
  const h = Number(mh[1]);
  const m = Number(mh[2]);
  if (h > 23 || m > 59) return null;
  return instanteNoFuso(dia, (h * 60 + m) * 60_000, FUSO_DO_MODULO);
}

/** 00:00 (no fuso do módulo) do dia de `value`, deslocado `deltaDias` dias de calendário. */
export function inicioDoDiaNoModulo(value: string | Date, deltaDias = 0): Date {
  const dia = diaNoModulo(value);
  if (dia === null) return new Date(NaN);
  return instanteNoFuso(somarDiasAoDia(dia, deltaDias), 0, FUSO_DO_MODULO);
}

/**
 * O dia do instante no fuso do módulo como `Date` na meia-noite do APARELHO.
 * Serve ao que trabalha com "dia de calendário" em `Date` local — `format` do
 * date-fns (dia da semana, dd/MM) e o `selected` do seletor de calendário —,
 * para mostrar o dia de São Paulo, e não o dia do aparelho.
 */
export function dataDoDiaNoModulo(value: string | Date | null | undefined): Date | null {
  const dia = diaNoModulo(value);
  if (dia === null) return null;
  const [y, m, d] = dia.split('-').map(Number);
  return new Date(y, m - 1, d);
}

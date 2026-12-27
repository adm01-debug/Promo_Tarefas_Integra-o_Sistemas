/**
 * Conversão data/hora do módulo de Tarefas (prazo e alarme).
 *
 * A tela trabalha com `yyyy-MM-dd` + `HH:mm` locais, mas `due_date`/`remind_at`
 * são `timestamptz` no banco. Compor a string sem offset deixava o Postgres
 * (sessão em UTC) ler o horário local como UTC — 3 h de deslocamento em
 * America/Sao_Paulo (R2-MOD-050). Criação (QuickAdd) e edição (WorkItemSheet)
 * passam por aqui, então as duas pontas têm o mesmo contrato.
 *
 * HK-12: dia e hora são os do fuso do MÓDULO (`FUSO_DO_MODULO`, America/Sao_Paulo),
 * não os do aparelho — o mesmo fuso em que a SLA e "Hoje/Atrasada" contam. O dia
 * clicado num seletor de calendário (um `Date` na meia-noite do aparelho) entra
 * por `localDayKey`, não por `diaLocal(d.toISOString())`.
 */
import { diaNoModulo, horaNoModulo, instanteNoModulo } from '../../../lib/fusoDoModulo';

/** `yyyy-MM-dd` de um ISO no fuso do módulo (HK-12: o mesmo da SLA, não o do aparelho). */
export function diaLocal(iso: string): string {
  return diaNoModulo(iso) ?? '';
}

/** `HH:mm` de um ISO no fuso do módulo. */
export function horaLocal(iso: string): string {
  return horaNoModulo(iso) ?? '';
}

/**
 * `dia` + `hora` no fuso do módulo → ISO; sem hora escolhida, o prazo vale o
 * dia inteiro (23:59 de São Paulo), a convenção do módulo. HK-12: antes era o
 * 23:59 do aparelho — em Manaus virava 00:59 de SP, um prazo "com hora".
 */
export function comporLocal(dia: string, hora: string): string {
  return (instanteNoModulo(dia, hora || '23:59') ?? new Date(NaN)).toISOString();
}

/**
 * Mesmo instante? Compara epoch, não o texto: o banco devolve
 * "2026-10-20T12:00:00+00:00" e o `toISOString()` do navegador devolve
 * "2026-10-20T12:00:00.000Z" — textos diferentes, mesmo instante.
 */
export function mesmoInstante(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return new Date(a).getTime() === new Date(b).getTime();
}

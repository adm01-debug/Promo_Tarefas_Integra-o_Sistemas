import { useMemo, useState } from 'react';
import { format, isWeekend } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { AlertCircle, ChevronDown, ChevronRight } from 'lucide-react';
import { weekBuckets, groupAgendaDay, agendaDayDots } from '../../../hooks/tasks/workItemAggregates';
import { WorkItemCard } from '../shared/WorkItemCard';
import { WorkItemCardSkeleton } from '../shared/WorkItemCardSkeleton';
import { QuickAdd } from '../shared/QuickAdd';
import type { WorkItemInput } from '../../../hooks/tasks/useMyWorkItems';
import type { WorkItem, WorkItemStatus } from '../../../hooks/tasks/workItem.types';
import type { WorkItemCardActions } from '../shared/cardActions';
import { comporLocal, horaLocal } from '../shared/localDateTime';
import { localDayKey } from '../../../lib/localDay';
import { dataDoDiaNoModulo } from '../../../lib/fusoDoModulo';

interface Props extends WorkItemCardActions {
  items: WorkItem[];
  overdue: WorkItem[];
  isLoading: boolean;
  /** Etapa 57: o QuickAdd da Agenda cria no dia selecionado. */
  onCreate: (input: WorkItemInput) => Promise<void>;
  // @types/react 18 do hospedeiro não tem `RefObject<T | null>` (o kit é compilado
  // com @types/react 19); o `useRef(null)` do TasksModule gera `RefObject<Input|null>`.
  quickAddRef?: React.RefObject<HTMLInputElement | null> | React.RefObject<HTMLInputElement>;
  onOpen: (item: WorkItem) => void;
  onToggleDone: (item: WorkItem) => void;
  onMoveTo: (item: WorkItem, to: WorkItemStatus) => void;
  onDelete: (item: WorkItem) => void;
}

/** Etapa 55: os grupos do dia, na ordem em que aparecem na tela. */
const GRUPOS = [
  { id: 'alarmes', titulo: 'Alarmes' },
  { id: 'prazos',  titulo: 'Prazos'  },
  { id: 'semHora', titulo: 'Sem hora' },
] as const;

/** Callbacks que o `WorkItemCard` recebe já fechados no item. */
type CallbacksDoCard = Pick<
  React.ComponentProps<typeof WorkItemCard>,
  'onOpen' | 'onToggleDone' | 'onMoveTo' | 'onDelete' | 'onOpenContact' | 'onRequestWaitingReason'
  | 'onComplete' | 'onReopen' | 'onSnooze' | 'onClearReminder' | 'onOpenReminder'
>;

/**
 * QLA-8: as closures de cada item são criadas uma vez e guardadas por objeto do
 * item (WeakMap), para o `React.memo` do `WorkItemCard` acertar enquanto o item
 * e os handlers do módulo (`useCallback`) não mudam. Mesmo hook da Lista; fica
 * local porque exportar hook de `.tsx` quebra o `react-refresh/only-export-components`.
 */
function useCallbacksPorItem(h: Omit<WorkItemCardActions, 'doingCount'> & Pick<Props, 'onOpen' | 'onToggleDone' | 'onMoveTo' | 'onDelete'>) {
  const { onOpen, onToggleDone, onMoveTo, onDelete, onOpenContact, onRequestWaitingReason, onComplete, onReopen, onSnooze, onClearReminder, onOpenReminder } = h;
  return useMemo(() => {
    const cache = new WeakMap<WorkItem, CallbacksDoCard>();
    return (item: WorkItem): CallbacksDoCard => {
      let cbs = cache.get(item);
      if (!cbs) {
        cbs = {
          onOpen: () => onOpen(item),
          onToggleDone: () => onToggleDone(item),
          onMoveTo: (to) => onMoveTo(item, to),
          onDelete: () => onDelete(item),
          onOpenContact: onOpenContact ? () => onOpenContact(item) : undefined,
          onRequestWaitingReason: onRequestWaitingReason ? () => onRequestWaitingReason(item) : undefined,
          onComplete: onComplete ? () => onComplete(item) : undefined,
          onReopen: onReopen ? () => onReopen(item) : undefined,
          onSnooze: onSnooze ? (minutes) => onSnooze(item, minutes) : undefined,
          onClearReminder: onClearReminder ? () => onClearReminder(item) : undefined,
          onOpenReminder: onOpenReminder ? () => onOpenReminder(item) : undefined,
        };
        cache.set(item, cbs);
      }
      return cbs;
    };
  }, [onOpen, onToggleDone, onMoveTo, onDelete, onOpenContact, onRequestWaitingReason, onComplete, onReopen, onSnooze, onClearReminder, onOpenReminder]);
}

export function TasksAgendaMode({
  items, overdue, isLoading, onCreate, quickAddRef, onOpen, onToggleDone, onMoveTo, onDelete,
  doingCount, onOpenContact, onRequestWaitingReason, onComplete, onReopen, onSnooze, onClearReminder, onOpenReminder,
}: Props) {
  const [selectedDay, setSelectedDay] = useState(0); // offset desde hoje
  // Etapa 55: o bloco "Atrasadas" nasce colapsado quando passa de 3.
  const [mostraAtrasadas, setMostraAtrasadas] = useState(overdue.length <= 3);
  // QLA-11: montada durante o carregamento (F5 com o modo salvo "agenda"), a
  // lista de atrasadas ainda é []; a regra "colapsado quando passa de 3" só é
  // decidida quando os dados chegam (ajuste no render, uma vez).
  const [atrasadasDecididas, setAtrasadasDecididas] = useState(!isLoading);
  if (!isLoading && !atrasadasDecididas) {
    setAtrasadasDecididas(true);
    setMostraAtrasadas(overdue.length <= 3);
  }
  const callbacksDe = useCallbacksPorItem({
    onOpen, onToggleDone, onMoveTo, onDelete,
    onOpenContact, onRequestWaitingReason, onComplete, onReopen, onSnooze, onClearReminder, onOpenReminder,
  });
  const now       = new Date();
  // HK-12: "hoje" da faixa é o dia no fuso do módulo (o da SLA), não o do aparelho.
  const startDate = dataDoDiaNoModulo(now) ?? new Date(now);
  const weeks     = weekBuckets(items, startDate);

  if (isLoading) {
    return <div className="w-full min-w-0 space-y-2">{Array.from({ length: 4 }).map((_, i) => <WorkItemCardSkeleton key={i} />)}</div>;
  }

  const dayData = weeks[selectedDay] ?? { reminders: [], dueTasks: [] };
  const grupos  = groupAgendaDay(dayData);
  const noDia   = new Set([...grupos.alarmes, ...grupos.prazos, ...grupos.semHora].map(i => i.id)).size;

  // Etapa 57: o dia selecionado vai pré-preenchido no QuickAdd (fim do dia, como
  // os chips "Hoje/Amanhã" já faziam). Fase F2 (auditoria): sem `key` — trocar de
  // dia reaplica o prazo por dentro do campo (ajuste no render) e o rascunho
  // digitado sobrevive à troca.
  const diaSelecionado = weeks[selectedDay]?.date ?? startDate;
  const dueDoDia = comporLocal(localDayKey(diaSelecionado) ?? '', '23:59');

  const cardProps = (item: WorkItem) => ({
    item,
    mode: 'agenda' as const,
    ...callbacksDe(item),
    contactName:  item.contact?.name ?? undefined,
    doingCount:   doingCount ?? 0,
  });

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      {/* Atrasadas (expansível; colapsado por padrão quando passa de 3) */}
      {overdue.length > 0 && (
        <div id="agenda-atrasadas" className="min-w-0 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2">
          <button
            type="button"
            onClick={() => setMostraAtrasadas(v => !v)}
            aria-expanded={mostraAtrasadas}
            aria-controls="agenda-atrasadas"
            className="flex w-full items-center gap-2 text-left"
          >
            <AlertCircle className="h-4 w-4 text-destructive" />
            <span className="text-[13px] font-semibold text-destructive">
              {overdue.length} atrasada{overdue.length === 1 ? '' : 's'}
            </span>
            <span className="ml-auto text-2xs text-muted-foreground">
              {mostraAtrasadas ? 'Ver menos' : 'Ver todas'}
            </span>
            {mostraAtrasadas
              ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
              : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
          </button>
          {mostraAtrasadas && (
            <div className="mt-2 space-y-1.5">
              {overdue.map(item => <WorkItemCard key={item.id} {...cardProps(item)} />)}
            </div>
          )}
        </div>
      )}

      {/* Faixa de 7 dias: até 3 pontos por tipo de compromisso (etapa 55) */}
      <div className="flex w-full min-w-0 gap-1.5 overflow-x-auto pb-1 snap-x">
        {weeks.map((w, i) => {
          const weekend = isWeekend(w.date);
          const active  = selectedDay === i;
          const atrasadasNoDia = i === 0 ? overdue.length : 0;
          const dots    = agendaDayDots(w, atrasadasNoDia);
          // QLA-9: os pontos são só cor (WCAG 1.4.1) e o aria-label substitui o
          // conteúdo — o nome leva a contagem do que os pontos indicam.
          const contagens = [
            plural(w.dueTasks.length, 'prazo', 'prazos'),
            plural(w.reminders.length, 'alarme', 'alarmes'),
            plural(atrasadasNoDia, 'em atraso', 'em atraso'),
          ].filter(Boolean).join(', ');
          const rotuloDia = format(w.date, "d 'de' MMMM", { locale: ptBR });
          return (
            <button
              key={i}
              type="button"
              onClick={() => setSelectedDay(i)}
              aria-label={contagens ? `${rotuloDia}: ${contagens}` : rotuloDia}
              // QLA-9: 'date' marca a data ATUAL (hoje); a seleção é aria-pressed.
              aria-pressed={active}
              aria-current={i === 0 ? 'date' : undefined}
              className={[
                'flex flex-col items-center gap-0.5 min-w-[64px] h-[64px] rounded-xl border px-2 py-1.5 snap-start transition-colors',
                active  ? 'border-primary bg-accent text-foreground' : '',
                weekend && !active ? 'bg-muted/30 text-muted-foreground' : '',
                !active && !weekend ? 'border-border/50 hover:border-primary/40 hover:bg-primary/5' : '',
              ].filter(Boolean).join(' ')}
            >
              <span className="text-2xs font-medium capitalize">
                {format(w.date, 'EEE', { locale: ptBR })}
              </span>
              <span className="text-xl font-bold tabular-nums leading-none">
                {format(w.date, 'd')}
              </span>
              <span className="flex h-1.5 items-center gap-0.5" data-testid="agenda-day-dots">
                {dots.map((cor, k) => <span key={k} className={`h-1.5 w-1.5 rounded-full ${cor}`} />)}
              </span>
            </button>
          );
        })}
      </div>

      {/* QuickAdd do dia selecionado (etapa 57) */}
      <QuickAdd
        ref={quickAddRef as React.RefObject<HTMLInputElement> | undefined}
        onAdd={onCreate}
        defaultStatus="todo"
        defaultDueDate={dueDoDia}
        placeholder={`Adicionar em ${format(diaSelecionado, 'dd/MM')}… (Enter para criar)`}
      />

      {/* Lista do dia selecionado, em 3 grupos */}
      <div className="min-w-0 space-y-3">
        {noDia === 0 && (
          <p className="text-center text-[13px] text-muted-foreground py-8">Nenhuma tarefa neste dia</p>
        )}
        {GRUPOS.map(g => {
          const lista = grupos[g.id];
          if (lista.length === 0) return null;
          return (
            <section key={g.id} aria-label={g.titulo} className="min-w-0 space-y-1.5">
              <h3 className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
                {g.titulo} ({lista.length})
              </h3>
              {lista.map(item => g.id === 'alarmes' ? (
                <div key={item.id} className="flex min-w-0 items-center gap-2">
                  <span className="w-14 shrink-0 text-xs tabular-nums text-muted-foreground">
                    {item.remind_at ? horaLocal(item.remind_at) : ''}
                  </span>
                  <div className="min-w-0 flex-1">
                    <WorkItemCard {...cardProps(item)} />
                  </div>
                </div>
              ) : (
                <WorkItemCard key={item.id} {...cardProps(item)} />
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

/** "1 prazo" / "3 prazos"; vazio quando é zero (o rótulo só cita o que existe). */
function plural(n: number, um: string, varios: string): string {
  if (n === 0) return '';
  return `${n} ${n === 1 ? um : varios}`;
}

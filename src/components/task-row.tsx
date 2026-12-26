'use client';

import { memo } from 'react';
import {
  BarChart3, Bell, CalendarDays, Check, CheckCircle2, ChevronDown, ChevronUp, Circle, FileText, Flag, Folder as FolderIcon, Hourglass, MoreHorizontal, PlayCircle, Tag, Timer,
} from 'lucide-react';
import type { AgendaTask } from '@/lib/types';
import { isDone, parseServerDate } from '@/lib/task-query';
import { lifeReminderLabel, type TaskBucket } from '@/lib/task-list';

const minutesLabel = (minutes: number) => (!Number.isFinite(minutes) || minutes <= 0 ? '' : minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} hr` : `${minutes} min`);

/** The badge on the right of a row: what state the task is in, or how important it is. */
function badgeFor(task: AgendaTask): { label: string; tone: string; Icon: typeof Flag } {
  if (isDone(task)) return { label: 'Done', tone: 'done', Icon: Check };
  if (task.status === 'IN_PROGRESS') return { label: 'In progress', tone: 'progress', Icon: PlayCircle };
  if (task.status === 'WAITING') return { label: 'Waiting', tone: 'waiting', Icon: Hourglass };
  if (task.critical || task.priority === 'CRITICAL') return { label: 'Critical', tone: 'high', Icon: Flag };
  const reminder = lifeReminderLabel(task.lifeReminderType);
  if (reminder) return { label: reminder, tone: 'reminder', Icon: Bell };
  if (task.priority === 'HIGH') return { label: 'High', tone: 'high', Icon: Flag };
  if (task.priority === 'LOW') return { label: 'Low', tone: 'low', Icon: Tag };
  return task.startAt ? { label: 'Planned', tone: 'planned', Icon: CalendarDays } : { label: 'Normal', tone: 'medium', Icon: BarChart3 };
}

// Building a formatter costs far more than using one, and every row needs two.
const formats = new Map<string, { day: Intl.DateTimeFormat; time: Intl.DateTimeFormat }>();
export function taskDates(timeZone: string) {
  let found = formats.get(timeZone);
  if (!found) {
    found = {
      day: new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' }),
      time: new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }),
    };
    formats.set(timeZone, found);
  }
  return found;
}

function subtitle(task: AgendaTask, bucket: TaskBucket, zone: string) {
  const { day, time } = taskDates(zone);
  if (isDone(task)) { const at = parseServerDate(task.completedAt ?? null); return at === null ? 'Completed' : `Completed ${day.format(at)}`; }
  const at = parseServerDate(task.startAt ?? task.dueAt);
  if (at === null) return minutesLabel(task.durationMin);
  const length = minutesLabel(task.durationMin);
  return `${bucket === 'today' || bucket === 'tomorrow' ? '' : `${day.format(at)} · `}${time.format(at)}${length ? ` · ${length}` : ''}`;
}

/** What a row can do. The functions must keep their identity (`useStableActions`) for rows to be skipped. */
export type TaskRowActions = {
  open: (id: string) => void;
  toggle: (task: AgendaTask) => void;
  start: (task: AgendaTask) => void;
  focus: (title: string) => void;
  menu: (id: string | null) => void;
  dragStart: (id: string, bucket: TaskBucket) => void;
  dragEnd: () => void;
  /** Whether the task being dragged may be dropped on this one, which is then marked as the target. */
  dragOver: (id: string, bucket: TaskBucket) => boolean;
  dragLeave: (id: string) => void;
  drop: (id: string, bucket: TaskBucket) => void;
  move: (id: string, bucket: TaskBucket, step: 1 | -1) => void;
};

export type TaskRowProps = {
  task: AgendaTask; bucket: TaskBucket; zone: string; actions: TaskRowActions;
  /** The account's time zone is known, so details can be opened. */
  ready: boolean; disabled: boolean; completing: boolean; menuOpen: boolean; focusRunning: boolean;
};

function RowMenu({ task, menuOpen, focusRunning, actions }: Pick<TaskRowProps, 'task' | 'menuOpen' | 'focusRunning' | 'actions'>) {
  const done = isDone(task);
  const choose = (action: () => void) => () => { actions.menu(null); action(); };
  return <div className="tk-menu">
    <button type="button" className="tk-more" aria-label={`More actions for ${task.title}`} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => actions.menu(menuOpen ? null : task.id)}><MoreHorizontal size={20} aria-hidden="true" /></button>
    {menuOpen && <div className="tk-menu-list" role="menu">
      <button type="button" role="menuitem" onClick={choose(() => actions.open(task.id))}><FileText size={17} aria-hidden="true" />Open details</button>
      {!done && <button type="button" role="menuitem" disabled={focusRunning} onClick={choose(() => actions.focus(task.title))}><Timer size={17} aria-hidden="true" />Focus on this</button>}
      {!done && task.status !== 'IN_PROGRESS' && <button type="button" role="menuitem" onClick={choose(() => actions.start(task))}><PlayCircle size={17} aria-hidden="true" />Start task</button>}
      <button type="button" role="menuitem" onClick={choose(() => actions.toggle(task))}>{done ? <Circle size={17} aria-hidden="true" /> : <CheckCircle2 size={17} aria-hidden="true" />}{done ? 'Mark incomplete' : 'Mark complete'}</button>
    </div>}
  </div>;
}

function Checkbox({ task, completing, disabled, actions }: Pick<TaskRowProps, 'task' | 'completing' | 'disabled' | 'actions'>) {
  const done = isDone(task);
  return <button type="button" className="tk-check" role="checkbox" aria-checked={done || completing} disabled={disabled} aria-label={`${done ? 'Restore' : 'Complete'} ${task.title}`} onClick={() => actions.toggle(task)}>{(done || completing) && <Check size={14} strokeWidth={3} aria-hidden="true" />}</button>;
}

export const TaskCard = memo(function TaskCard({ task, bucket, zone, ready, disabled, completing, menuOpen, focusRunning, actions }: TaskRowProps) {
  const badge = badgeFor(task);
  return <li className={`tk-card-task ${isDone(task) ? 'is-done' : ''}`}>
    <div><Checkbox task={task} completing={completing} disabled={disabled} actions={actions} /><RowMenu task={task} menuOpen={menuOpen} focusRunning={focusRunning} actions={actions} /></div>
    <button type="button" className="tk-row-open" disabled={!ready} onClick={() => actions.open(task.id)}><span className="tk-row-title">{task.title}</span><span className="tk-row-sub">{subtitle(task, bucket, zone)}</span></button>
    <span className="tk-badge" data-tone={badge.tone}><badge.Icon size={14} aria-hidden="true" />{badge.label}</span>
  </li>;
});

export const TaskRow = memo(function TaskRow({ task, bucket, zone, ready, disabled, completing: saving, menuOpen, focusRunning, actions, folderName, movable, first, last, leaving, dropTarget }: TaskRowProps & {
  folderName?: string; movable: boolean; first: boolean; last: boolean; leaving: boolean; dropTarget: boolean;
}) {
  const done = isDone(task);
  const completing = saving && !done;
  const badge = badgeFor(task);
  const detail = subtitle(task, bucket, zone);
  return <li className={`tk-row ${done || completing ? 'is-done' : ''} ${leaving ? 'is-leaving' : ''} ${dropTarget ? 'is-drop-target' : ''}`}
    draggable={movable}
    onDragStart={(event) => { event.dataTransfer.setData('text/plain', `nexdo-task:${task.id}`); event.dataTransfer.effectAllowed = 'move'; actions.dragStart(task.id, bucket); }}
    onDragEnd={() => actions.dragEnd()}
    onDragOver={(event) => { if (actions.dragOver(task.id, bucket)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } }}
    onDragLeave={() => actions.dragLeave(task.id)}
    onDrop={(event) => { event.preventDefault(); actions.drop(task.id, bucket); }}>
    <Checkbox task={task} completing={completing} disabled={disabled} actions={actions} />
    <button type="button" className="tk-row-open" aria-label={`${task.title}, ${detail}. Opens task details`} disabled={!ready} onClick={() => actions.open(task.id)}>
      <span className="tk-row-title">{task.title}</span>
      <span className="tk-row-sub">{task.startAt && !done && <CalendarDays size={13} aria-hidden="true" />}{detail}{folderName && <><span aria-hidden="true"> · </span><FolderIcon size={12} aria-hidden="true" />{folderName}</>}</span>
    </button>
    <span className="tk-badge" data-tone={badge.tone}><badge.Icon size={14} aria-hidden="true" />{badge.label}</span>
    {movable && <span className="nx-row-moves">
      <button type="button" aria-label={`Move ${task.title} up`} disabled={first} onClick={() => actions.move(task.id, bucket, -1)}><ChevronUp size={15} aria-hidden="true" /></button>
      <button type="button" aria-label={`Move ${task.title} down`} disabled={last} onClick={() => actions.move(task.id, bucket, 1)}><ChevronDown size={15} aria-hidden="true" /></button>
    </span>}
    <RowMenu task={task} menuOpen={menuOpen} focusRunning={focusRunning} actions={actions} />
  </li>;
});

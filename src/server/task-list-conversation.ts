import { formatTime } from '@/lib/time';
import type { AssistantTurn } from './assistant';
import { prisma } from './db';
import { getScheduleIntelligence } from './schedule-intelligence';

const pageSize = 3;
const listIntent = 'TODAY_TASKS_READ';
// Whole utterances only. A request to change a task must keep its normal approval flow.
const todayQuestions = [
  /^(?:do i have|are there)(?: any)? (?:open |pending )?tasks?(?: for)? today$/,
  /^(?:whats|what is) on my (?:task|to do) list(?: for)? today$/,
  /^(?:how many|what|which) (?:open |pending )?tasks?(?: (?:do )?i have| (?:i have|ive) got| have i got| are there| are on my list| are scheduled| are left)?(?: for)? today$/,
  /^(?:what are|whatre|which are|list|show|read|tell)(?: me)?(?: all)?(?: my| the)? (?:open |pending )?tasks?(?: for)? today$/,
  /^(?:(?:list|read|show me) )?(?:my )?(?:tasks? (?:for )?today|todays tasks?)$/,
];
const listQuestions = [
  /^what (?:are|were) (?:those|these|they|the tasks|my tasks|the two|the names|(?:those|the) (?:two |2 )?tasks)$/,
  /^(?:list|name|read|repeat|show|tell)(?: me)?(?: all)? (?:them|those|both|the tasks|the names)(?: out| again| to me)?$/,
  /^(?:which ones|which tasks|tell me more|(?:what time|when) (?:are they|are those|is it)(?: scheduled| due)?)$/,
];
const more = /^(?:more|next|go on|keep going|continue|what else|(?:read|list|tell me|what are) the rest|next (?:ones|tasks|three))$/;
const ordinal = /^(?:what(?: time)? (?:is|was)|whats|when is|tell me about|read|repeat) (?:(?:my|the) )?(first|second|third|fourth|fifth|last)(?: one| task)?(?: due| scheduled| again)?$/;

export type ReadContext = { id: string; intent: string; payloadJson: string };

export async function previousRead(userId: string, id: string) {
  const read = await prisma.assistantAction.findFirst({
    where: { id, userId },
    select: { id: true, intent: true, payloadJson: true, executed: true, createdAt: true },
  });
  if (!read) return 'expired';
  // Other modules resolve their own context IDs and expiration rules.
  if (![listIntent, 'AGENT_READ', 'AGENT_CLARIFICATION'].includes(read.intent)) return null;
  if (!read.executed || read.createdAt.getTime() < Date.now() - 30 * 60_000) return 'expired';
  return read;
}

type ListContext = { day: string; taskIds: string[]; offset: number };

function reply(transcript: string, spoken: string, tasks: string[] = [], contextActionId?: string): AssistantTurn {
  return { transcript, spoken, contextActionId,
    intent: { intent: 'LIST_TODAY', confidence: 1, confirmationRequired: false, raw: transcript },
    visual: { summary: spoken, appointments: [], tasks, overdue: [], next: '', rangeLabel: 'Today’s tasks' } };
}

// A voice response needs the names in spoken, even when the visual list is collapsed.
// Keep the original order by ID, but recheck the owner's live tasks on every follow-up.
export async function taskListTurn(userId: string, transcript: string, prior: ReadContext | 'expired' | null): Promise<AssistantTurn | null> {
  const text = transcript.toLowerCase().replace(/[’']/g, '').replace(/[.,!?]/g, '').trim().replace(/\s+/g, ' ')
    .replace(/^(?:please |can you |could you |would you )+/, '').replace(/ please$/, '')
    .replace(/^tell me (?=how many )/, '');
  const fresh = todayQuestions.some(question => question.test(text));
  const position = ordinal.exec(text)?.[1];
  const next = more.test(text);
  if (!fresh && !position && !next && !listQuestions.some(q => q.test(text))) return null;
  if (prior === 'expired') {
    if (!fresh) return reply(transcript, 'I need a fresh list. Which tasks would you like to hear?');
    prior = null;
  }
  if (!fresh && prior?.intent !== listIntent) return null;

  const { today } = await getScheduleIntelligence(userId, new Date(), { scope: 'today' });
  const tasks = today.timeline.filter(item => item.kind === 'task');
  const saved: ListContext | null = !fresh && prior ? JSON.parse(prior.payloadJson) : null;
  if (saved && saved.day !== today.day) return reply(transcript, 'That list was for a different day. Ask me for today’s tasks.');
  const ids = saved?.taskIds ?? tasks.map(item => item.sourceId);
  if (!ids.length) return reply(transcript, 'You have no open tasks for today.');
  const byId = new Map(tasks.map(item => [item.sourceId, item]));
  const ordered = ids.map(id => byId.get(id));
  const line = (task: typeof tasks[number]) =>
    task.title + (task.deadlineOnly ? ', due at ' : ' at ') + formatTime(new Date(task.startAt), today.timeZone);
  const available = ordered.filter(task => task !== undefined).map(line);
  if (position) {
    const index = position === 'last' ? ids.length - 1 : ['first', 'second', 'third', 'fourth', 'fifth'].indexOf(position);
    const task = ordered[index];
    return reply(transcript, task ? line(task) + '.' : 'That task isn’t on the list anymore. Ask me for today’s tasks.', available, prior?.id);
  }
  if (available.length !== ids.length) return reply(transcript, 'That list has changed. Ask me for today’s tasks to refresh it.');
  const offset = next && saved ? saved.offset + pageSize : 0;
  if (offset >= ids.length) return reply(transcript, 'That’s the end of the list.', available, prior?.id);
  const page = available.slice(offset, offset + pageSize);
  const count = ids.length === 1 ? '1 open task' : ids.length + ' open tasks';
  const intro = saved ? '' : 'You have ' + count + ' for today. ';
  const prompt = offset + page.length < ids.length ? ' Say “more” to hear the rest.' : '';
  const spoken = intro + page.join('. ') + '.' + prompt;
  if (saved && offset === saved.offset) return reply(transcript, spoken, available, prior?.id);
  const read = await prisma.assistantAction.create({ data: {
    userId, intent: listIntent, executed: true, confirmation: 'NONE', createdAt: new Date(),
    payloadJson: JSON.stringify({ day: today.day, taskIds: ids, offset } satisfies ListContext),
  } });
  return reply(transcript, spoken, available, read.id);
}

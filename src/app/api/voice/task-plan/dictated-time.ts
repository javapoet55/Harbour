import { addDays, tzToday, ymd, zonedDateTime } from '@/lib/time';

const hours = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

function clock(text: string) {
  const match = /^(0?[1-9]|1[0-2]|[a-z]+)(?::([0-5]\d))?(?:\s+o['’]?clock)?(?:\s*([ap])\.?\s*m\.?|\s+(?:in the )?(morning|afternoon|evening))?$/i.exec(text);
  if (!match) return;
  const hour = Number(match[1]) || hours.indexOf(match[1].toLowerCase()) + 1;
  if (!hour) return;
  const part = match[4]?.toLowerCase();
  const meridiem = match[3]?.toLowerCase() ?? (part && (part === 'morning' ? 'a' : 'p'));
  return { hour, minutes: match[2] ?? '00', meridiem };
}

// Only bind a short time answer to an unambiguous single pending task.
// Questions, revisions, multiple tasks and durations still need the planner.
export function explicitTask(text: string, zone: string, now: Date, pending?: string) {
  const clean = (value: string) => value.trim().replace(/\s+/g, ' ').replace(/[.!]$/, '');
  const match = /^(?:(?:create|add) (?:a )?(?:test )?task to )?((?:buy|pick up|call|email|pay|collect|book|submit|send|order|return|check|read|write|study|practice|clean|wash|review|finish|prepare|water|walk) [\p{L}\p{N}][\p{L}\p{M}\p{N} '’-]{0,170}),? (today|tomorrow),? (?:at )?(.+)$/iu.exec(clean(pending ?? text));
  if (!match) return;
  const [, title, relative, spoken] = match;
  if (/\b(and|then|or|but|if|unless|except|instead|actually|not|don['’]t|never|today|tomorrow|yesterday|every|daily|weekly|monthly|hours?|minutes?|am|pm|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(title)) return;
  if (/\b(it|them|that|this|him|her|those|again|same|previous|last)\b/i.test(title)) return;
  const original = clock(spoken);
  if (!original) return;
  let { hour, minutes, meridiem } = original;
  if (pending) {
    if (meridiem) return;
    const answer = clean(text).replace(/,? please$/i, '');
    const resolved = clock(answer) ?? clock(spoken + ' ' + answer);
    if (!resolved?.meridiem) return;
    ({ hour, minutes, meridiem } = resolved);
  }
  if (!meridiem) {
    const label = minutes === '00' ? String(hour) : hour + ':' + minutes;
    return { action: 'clarify', title: '', scheduledAt: null, durationMin: 30,
      question: 'Did you mean ' + label + ' AM or ' + label + ' PM?' };
  }
  const date = ymd(addDays(tzToday(zone, now), relative.toLowerCase() === 'tomorrow' ? 1 : 0));
  const h = hour % 12 + (meridiem === 'p' ? 12 : 0);
  const time = String(h).padStart(2, '0') + ':' + minutes;
  try {
    const at = zonedDateTime(date, time, zone);
    return { action: 'create', title: title.trim(), scheduledAt: at.toISOString(), durationMin: 30, question: '' };
  } catch {
    // Nonexistent local clock on a spring-forward day.
    return { action: 'clarify', title: '', scheduledAt: null, durationMin: 30,
      question: 'That time doesn’t exist on this day. What time should I use?' };
  }
}

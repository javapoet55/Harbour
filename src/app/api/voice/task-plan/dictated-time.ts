import { addDays, tzToday, ymd, zonedDateTime } from '@/lib/time';

// A standalone imperative with a complete local date and clock needs no
// inference. Leave questions, revisions, multiple tasks and durations to AI.
export function explicitTask(text: string, zone: string, now: Date) {
  const match = /^(?:(?:create|add) (?:a )?(?:test )?task to )?((?:buy|pick up|call|email|pay|collect|book|submit|send|order|return|check|review|finish|prepare|water|walk) [\p{L}\p{N}][\p{L}\p{M}\p{N} '’-]{0,170}) (today|tomorrow) (?:at )?(0?[1-9]|1[0-2])(?::([0-5]\d))?\s*([ap])\.?m\.?$/iu.exec(text);
  if (!match) return;
  const [, title, relative, hour, minutes, meridiem] = match;
  if (/\b(and|then|or|but|if|unless|except|instead|actually|not|don't|never|today|tomorrow|yesterday|every|daily|weekly|monthly|hours?|minutes?|am|pm|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(title)) return;
  const date = ymd(addDays(tzToday(zone, now), relative.toLowerCase() === 'tomorrow' ? 1 : 0));
  const h = Number(hour) % 12 + (meridiem.toLowerCase() === 'p' ? 12 : 0);
  const time = String(h).padStart(2, '0') + ':' + (minutes ?? '00');
  try {
    const at = zonedDateTime(date, time, zone);
    return { action: 'create', title: title.trim(), scheduledAt: at.toISOString(), durationMin: 30, question: '' };
  } catch {
    // Nonexistent local clock on a spring-forward day.
    return { action: 'clarify', title: '', scheduledAt: null, durationMin: 30,
      question: 'That time doesn’t exist on this day. What time should I use?' };
  }
}

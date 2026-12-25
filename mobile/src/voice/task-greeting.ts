/** Speak to the owner locally; don't send their name to a speech provider. */
export function taskGreeting(name?: string | null) {
  const first = name?.trim().split(/\s+/u)[0] ?? '';
  const valid = first.length <= 40 && /^[\p{L}][\p{L}\p{M}’'-]*$/u.test(first);
  return 'Hi ' + (valid ? first : 'there') + '! What task would you like to add? Tell me the day and time if you have one.';
}
export type TaskVoicePlan = { action: 'finish' } |
  { action: 'clarify'; question: string; resetPending?: boolean } |
  { action: 'create' | 'correct'; title: string; scheduledAt: string | null; durationMin: number };
export function nextPending(prior: string | undefined, transcript: string, reset = false) {
  if (reset) return undefined;
  const combined = [prior, transcript].filter(Boolean).join(' ');
  return combined.length <= 1000 ? combined : undefined;
}

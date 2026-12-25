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

export type SavedVoiceTask = {id:string;title:string;startAt?:string|null;durationMin:number};
/** Bind correction exclusively to the last confirmed task; never accept a model-selected ID. */
export function taskToolRequest(plan: Extract<TaskVoicePlan,{action:'create'|'correct'}>, last: SavedVoiceTask|null, now=Date.now()) {
  const correction=plan.action==='correct';
  if(correction&&!last)return null;
  if(!plan.title.trim()||!Number.isInteger(plan.durationMin)||plan.durationMin<1||plan.durationMin>1440)return null;
  if(plan.scheduledAt && (!Number.isFinite(Date.parse(plan.scheduledAt))||Date.parse(plan.scheduledAt)<=now))return null;
  return {name:correction?'update_task':'create_task',arguments:{title:plan.title,durationMin:plan.durationMin,
    ...(plan.scheduledAt?{scheduledAt:plan.scheduledAt}:correction?{}:{scheduledAt:new Date(now+60000).toISOString()}),
    ...(correction?{taskId:last!.id}:{})}};
}

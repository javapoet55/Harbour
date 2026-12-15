import { createHash } from 'node:crypto';
import { zonedDateTime } from '@/lib/time';
import { z } from 'zod';
import { ExecuteError } from '@/server/execute-email/provider';
import { listInput } from '@/server/shopping/domain';

export const title = 'Weekly Grocery Shopping';
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export function requireAgent() {
  if (process.env.NEXDO_SHOPPING_AGENT_ENABLED !== 'true')
    throw new ExecuteError('Shopping List Agent is disabled.', 404);
}
const phone = z.string().regex(/^\+[1-9]\d{7,14}$/);
const contact = z.object({
  store: z.string().trim().min(1).max(100),
  email: z.email().optional(),
  sms: phone.optional(),
});
export const simulatedStore = 'Simulated Grocery Store';
export function simulationEnabled() {
  return (
    process.env.RAILWAY_ENVIRONMENT_NAME === 'Stage' && process.env.NEXDO_SHOPPING_SIMULATED_STORE === 'true'
  );
}
export function contacts(): z.infer<typeof contact>[] {
  if (simulationEnabled()) return [{ store: simulatedStore, email: 'pickup@simulated.invalid' }];
  try {
    const directory = z
      .array(contact.refine((c) => !!(c.email || c.sms)))
      .parse(JSON.parse(process.env.SHOPPING_AGENT_CONTACTS || '[]'));
    if (new Set(directory.map((c) => c.store)).size === directory.length) return directory;
  } catch {
    /* Configuration errors never include directory contents in logs. */
  }
  throw new ExecuteError('The verified store directory needs configuration.', 503);
}
export function smsAvailable() {
  return Boolean(
    process.env.TWILIO_ACCOUNT_SID &&
    process.env.TWILIO_AUTH_TOKEN &&
    phone.safeParse(process.env.TWILIO_FROM_NUMBER).success,
  );
}
export const scheduleInput = z
  .object({
    date: listInput.shape.date,
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    timeZone: listInput.shape.timeZone,
    recurrence: z.enum(['once', 'weekly']),
    count: z.number().int().min(1).max(12),
    groceries: z.string().trim().min(1).max(4000),
  })
  .refine((v) => v.recurrence === 'weekly' || v.count === 1);
export function occurrences(input: z.infer<typeof scheduleInput>) {
  const date = new Date(input.date + 'T12:00:00Z');
  return Array.from({ length: input.count }, () => {
    const day = date.toISOString().slice(0, 10);
    const start = zonedDateTime(day, input.time, input.timeZone);
    date.setUTCDate(date.getUTCDate() + 7);
    return { day, start };
  });
}
export const selection = z.object({
  listId: z.string().max(100),
  store: z.string().max(100),
  provider: z.enum(['gmail', 'outlook', 'sms', 'simulation']),
  connectionKey: z.string().max(100),
});
export const approval = selection.extend({
  approved: z.literal(true),
  token: z.string().regex(/^[a-f0-9]{64}$/),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
});
export const reply = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('confirm'),
    token: approval.shape.token,
    pickupAt: z.string().datetime({ offset: true }),
  }),
  z.object({ action: z.literal('ready'), token: approval.shape.token }),
]);

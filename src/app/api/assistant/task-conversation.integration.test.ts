import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { requireUser } from '@/server/auth';
import { prisma } from '@/server/db';
import { POST } from './route';

vi.mock('@/server/auth', () => ({ requireUser: vi.fn() }));
vi.mock('@/server/ai-quota', () => ({ takeAiQuota: vi.fn(), refundAiQuota: vi.fn() }));

const account = () => prisma.user.create({
  data: { email: randomUUID() + '@voice.test', name: 'Test', passwordHash: 'unused', timeZone: 'America/Los_Angeles' },
  include: { preference: true },
});
let owner: Awaited<ReturnType<typeof account>>;
let other: typeof owner;
const at = (hour: number) => new Date(Date.UTC(2026, 11, 28, hour + 8));
const create = (title: string, hour: number) => prisma.task.create({
  data: { userId: owner.id, title, startAt: at(hour), status: 'PLANNED' },
});
async function ask(transcript: string, contextActionId?: string) {
  const response = await POST(new Request('http://localhost/api/assistant', {
    method: 'POST', body: JSON.stringify({ transcript, contextActionId }),
  }));
  expect(response.status).toBe(200);
  return response.json();
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at(17)); // Already tomorrow in UTC.
  owner = await account();
  other = await account();
  vi.mocked(requireUser).mockResolvedValue(owner);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await prisma.user.deleteMany({ where: { id: { in: [owner.id, other.id] } } });
});

it('speaks both task names and keeps the same list across voice follow-ups', async () => {
  await create('Call Sam', 19);
  await prisma.task.createMany({ data: [
    { userId: owner.id, title: 'Send invoice', dueAt: at(13) },
    { userId: owner.id, title: 'Finished', startAt: at(14), status: 'COMPLETED' },
    { userId: owner.id, title: 'Deleted', startAt: at(15), deletedAt: at(16) },
    { userId: other.id, title: 'Private', startAt: at(16) },
  ] });
  await create('Tomorrow', 25);
  const first = await ask('How many tasks do I have for today?');
  expect(first.spoken).toMatch(/2 .*tasks.*Send invoice.*1:00.*Call Sam.*7:00/i);
  expect(first.spoken).not.toMatch(/Private|Finished|Deleted|Tomorrow/);
  expect(first.contextActionId).toBeTruthy();
  await create('New arrival', 11);
  const again = await ask('What are those?', first.contextActionId);
  expect(again.spoken).toMatch(/Send invoice.*Call Sam/);
  expect(again.spoken).not.toContain('New arrival');
  const second = await ask('What time is the second one?', again.contextActionId);
  expect(second.spoken).toMatch(/Call Sam.*7:00/);
  expect(second.spoken).not.toContain('Send invoice');
  expect(second.confirmation).toBeFalsy();
  const repeat = await ask('List them please', second.contextActionId);
  expect(repeat.spoken).toMatch(/Send invoice.*Call Sam/);
});

it('never discloses a removed task or a different user’s list', async () => {
  const task = await create('Check tire pressure', 9);
  const first = await ask('What are my tasks today?');
  expect(first.spoken).toContain(task.title);
  vi.mocked(requireUser).mockResolvedValue(other);
  expect((await ask('What are they?', first.contextActionId)).spoken).not.toContain(task.title);
  vi.mocked(requireUser).mockResolvedValue(owner);
  await prisma.task.update({ where: { id: task.id }, data: { deletedAt: at(17) } });
  expect((await ask('What are they?', first.contextActionId)).spoken).not.toContain(task.title);
  expect((await ask('List my tasks for today')).spoken).toMatch(/no open tasks/i);
});

it('continues a longer list without repeating the first page', async () => {
  for (let i = 1; i <= 5; i++) await create('Errand ' + i, 8 + i);
  const first = await ask('What tasks do I have today?');
  expect(first.spoken).toMatch(/5 .*tasks.*Errand 1.*Errand 3.*more/i);
  expect(first.spoken).not.toContain('Errand 4');
  const rest = await ask('Keep going', first.contextActionId);
  expect(rest.spoken).toMatch(/Errand 4.*Errand 5/);
  expect(rest.spoken).not.toContain('Errand 3');
  expect((await ask('Continue', rest.contextActionId)).spoken).toMatch(/end of/i);
});

it('keeps an open-ended task question tied to the correct answer even after another request', async () => {
  await create('Send estimate', 9);
  await create('Call office', 13);
  vi.stubEnv('OPENAI_API_KEY', 'test-only');
  const plan = {
    interpretation: 'Find work tasks.', response: 'You have 2 tasks for today.',
    response_sections: [{ title: 'Work tasks', items: ['Send estimate', 'Call office'] }],
    needs_clarification: false, clarification_question: null, actions: [], memory_updates: [],
  };
  const remote = vi.fn().mockImplementation(async () => Response.json({ output_text: JSON.stringify(plan) }));
  vi.stubGlobal('fetch', remote);
  const first = await ask('How many of my tasks are for work today?');
  expect(first.spoken).toContain('Send estimate');
  expect(first.spoken).toContain('Call office');
  expect(first.contextActionId).toBeTruthy();
  await ask('How many tasks do I have today?');
  plan.response = 'Send estimate and Call office.';
  const again = await ask('What are those?', first.contextActionId);
  expect(again.spoken).toBe(plan.response);
  expect(remote).toHaveBeenCalledTimes(2);
  const input = JSON.parse(remote.mock.calls[1][1].body).input;
  const context = JSON.parse(input.split('CURRENT USER CONTEXT:\n')[1]);
  expect(context.previousAnswer.response_sections).toEqual(plan.response_sections);
  expect(again.contextActionId).toBeTruthy();
});

it('keeps topic restrictions and never approves changes from a list reply', async () => {
  await create('Send estimate', 9);
  const first = await ask('Show me my tasks today');
  const blocked = await ask('Give me dating tips', first.contextActionId);
  expect(blocked.voiceEnabled).toBe(false);
  expect(blocked.contextActionId).toBeUndefined();
  const response = await ask('Delete task Send estimate', first.contextActionId);
  expect(response.confirmation?.actionId).toBeTruthy();
  expect(await prisma.task.count({ where: { userId: owner.id, deletedAt: null } })).toBe(1);
});

it('asks for a fresh list instead of guessing from expired context', async () => {
  await create('Send invoice', 12);
  const first = await ask('Do I have any tasks today?');
  expect(first.spoken).toContain('Send invoice');
  vi.advanceTimersByTime(31 * 60_000);
  const expired = await ask('What are those?', first.contextActionId);
  expect(expired.spoken).toContain('fresh list');
  expect(expired.spoken).not.toContain('Send invoice');
  expect(expired.contextActionId).toBeUndefined();
});

it.each([
  'HOW MANY TASKS I HAVE FOR TODAY',
  'How many tasks I have today?',
  'Can you tell me how many tasks I have for today, please?',
  'How many tasks do I have for today?',
  'How many tasks have I got today?',
  'How many tasks I’ve got for today?',
  'How many tasks are scheduled for today?',
])('reads both names and supports a follow-up for "%s" without a model call', async question => {
  await create('Check the mail', 9);
  await create('Pick up groceries', 18);
  const remote = vi.fn();
  vi.stubEnv('OPENAI_API_KEY', 'fake-key');
  vi.stubGlobal('fetch', remote);
  const first = await ask(question);
  expect(first.spoken).toMatch(/2 open tasks.*Check the mail.*Pick up groceries/);
  expect(first.contextActionId).toBeTruthy();
  const again = await ask('What are those?', first.contextActionId);
  expect(again.spoken).toMatch(/Check the mail.*Pick up groceries/);
  expect(remote).not.toHaveBeenCalled();
});

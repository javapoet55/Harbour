import { afterEach, expect, it, vi } from 'vitest';
import { generateAssistantPrompts } from './assistant-prompts';
import { prisma } from './db';
import { observedFetch } from './health/telemetry';
vi.mock('./db', () => ({ prisma: { task: { findMany: vi.fn() } } }));
vi.mock('./health/telemetry', () => ({ observedFetch: vi.fn() }));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

it('requests three contextual questions and scopes task access to the signed-in user', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'test-only');
  vi.mocked(prisma.task.findMany).mockResolvedValue([]);
  const prompts = ['Help me plan my tasks tomorrow.', 'Which tasks are due soon?', 'Find free time in my schedule.'];
  vi.mocked(observedFetch).mockResolvedValue(new Response(JSON.stringify({ output_text: JSON.stringify({ prompts }) })));
  expect(await generateAssistantPrompts('owner', 'America/Los_Angeles', { question: 'Show my tasks', answer: 'You have 3 tasks.', page: '/tasks' })).toEqual(prompts);
  expect(prisma.task.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'owner', deletedAt: null } }));
  const body = JSON.parse(vi.mocked(observedFetch).mock.calls[0][1]!.body as string);
  expect(body.text.format.schema.properties.prompts).toMatchObject({ minItems: 3, maxItems: 3 });
  expect(JSON.parse(body.input)).toMatchObject({ timeZone: 'America/Los_Angeles', answer: 'You have 3 tasks.', page: '/tasks' });
});

it('retains three prompts on provider failure or malformed JSON', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'test-only');
  vi.mocked(prisma.task.findMany).mockResolvedValue([]);
  vi.mocked(observedFetch).mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(new Response(JSON.stringify({ output_text: 'invalid' })));
  expect(await generateAssistantPrompts('owner', 'UTC', {})).toHaveLength(3);
  expect(await generateAssistantPrompts('owner', 'UTC', {})).toHaveLength(3);
});

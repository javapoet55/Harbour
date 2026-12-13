import { afterEach, expect, it, vi } from 'vitest';
import { POST } from './route';
import { requireUser } from '@/server/auth';
import { generateAssistantPrompts } from '@/server/assistant-prompts';
vi.mock('@/server/auth', () => ({ requireUser: vi.fn() }));
vi.mock('@/server/assistant-prompts', () => ({ generateAssistantPrompts: vi.fn() }));
afterEach(() => vi.resetAllMocks());
const request = (body: unknown) => new Request('http://localhost/api/assistant/prompts', { method: 'POST', body: JSON.stringify(body) });

it('requires sign-in before generating suggestions', async () => {
  vi.mocked(requireUser).mockRejectedValue(new Error('UNAUTHENTICATED'));
  expect((await POST(request({}))).status).toBe(401);
  expect(generateAssistantPrompts).not.toHaveBeenCalled();
});

it('validates context and returns uncached prompts for the authenticated account', async () => {
  vi.mocked(requireUser).mockResolvedValue({ id: 'owner', timeZone: 'UTC' } as Awaited<ReturnType<typeof requireUser>>);
  expect((await POST(request({ answer: 'x'.repeat(6001) }))).status).toBe(400);
  expect(generateAssistantPrompts).not.toHaveBeenCalled();
  vi.mocked(generateAssistantPrompts).mockResolvedValue(['a', 'b', 'c']);
  const response = await POST(request({ page: '/tasks', userId: 'someone-else' }));
  expect(generateAssistantPrompts).toHaveBeenCalledWith('owner', 'UTC', { page: '/tasks' });
  expect(await response.json()).toEqual({ prompts: ['a', 'b', 'c'] });
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
});

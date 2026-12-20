import { afterEach, expect, it, vi } from 'vitest';
import { POST } from './route';
import { requireUser } from '@/server/auth';
import { runConversationalAgent } from '@/server/conversational-agent';
vi.mock('@/server/ai-quota', () => ({ takeAiQuota: vi.fn(), refundAiQuota: vi.fn() })); // The daily quota has its own tests.
vi.mock('@/server/auth', () => ({ requireUser: vi.fn() }));
vi.mock('@/server/conversational-agent', () => ({ runConversationalAgent: vi.fn() }));
afterEach(() => vi.resetAllMocks());
const request = (body: unknown) => new Request('http://localhost/api/assistant', { method: 'POST', body: JSON.stringify(body) });
it('requires authentication before accessing context', async () => {
  vi.mocked(requireUser).mockRejectedValue(new Error('UNAUTHENTICATED'));
  expect((await POST(request({ transcript: 'What should I focus on today?' }))).status).toBe(401);
  expect(runConversationalAgent).not.toHaveBeenCalled();
});
it('validates untrusted transcript and mutually exclusive approval fields', async () => {
  vi.mocked(requireUser).mockResolvedValue({ id: 'owner' } as Awaited<ReturnType<typeof requireUser>>);
  for (const body of [{}, { transcript: 15 }, { transcript: 'a'.repeat(4001) }, { confirmActionId: 'a', rejectActionId: 'a' }]) expect((await POST(request(body))).status).toBe(400);
  expect(runConversationalAgent).not.toHaveBeenCalled();
});
it('returns owned results, voice preference and private cache headers', async () => {
  vi.mocked(requireUser).mockResolvedValue({ id: 'owner', preference: { voiceEnabled: false } } as Awaited<ReturnType<typeof requireUser>>);
  vi.mocked(runConversationalAgent).mockResolvedValue({
    spoken: 'Answer',
    visual: { summary: 'Answer', tasks: [], appointments: [], overdue: [], next: '', rangeLabel: 'Answer' },
    transcript: 'I have 45 minutes.',
    intent: { intent: 'UNKNOWN', confidence: 1, confirmationRequired: false, raw: 'I have 45 minutes.' },
  } as unknown as Awaited<ReturnType<typeof runConversationalAgent>>);
  const response = await POST(request({ transcript: 'I have 45 minutes.' }));
  expect(runConversationalAgent).toHaveBeenCalledWith('owner', 'I have 45 minutes.', undefined, undefined, undefined);
  expect(await response.json()).toMatchObject({ voiceEnabled: false, spoken: 'Answer' });
  expect(response.headers.get('Cache-Control')).toContain('no-store');
});
it('returns a recoverable 409 for stale schedule approval', async () => {
  vi.mocked(requireUser).mockResolvedValue({ id: 'owner' } as Awaited<ReturnType<typeof requireUser>>);
  vi.mocked(runConversationalAgent).mockRejectedValue(new Error('STALE_REPLAN'));
  expect((await POST(request({ confirmActionId: 'old' }))).status).toBe(409);
});

it('blocks unsafe policy input before running the assistant', async () => {
  vi.mocked(requireUser).mockResolvedValue({ id: 'owner', preference: { voiceEnabled: true } } as Awaited<ReturnType<typeof requireUser>>);
  vi.mocked(runConversationalAgent).mockResolvedValue({ spoken: 'ok' } as Awaited<ReturnType<typeof runConversationalAgent>>);

  const response = await POST(request({ transcript: 'Why is the sky blue?' }));
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(runConversationalAgent).not.toHaveBeenCalled();
  expect(body.spoken).toMatch(/Ask me about your tasks|I can’t help with that request/i);
});

it('lets a follow-up reach the assistant instead of refusing it as a general question', async () => {
  vi.mocked(requireUser).mockResolvedValue({ id: 'owner', preference: { voiceEnabled: true } } as Awaited<ReturnType<typeof requireUser>>);
  vi.mocked(runConversationalAgent).mockResolvedValue({
    spoken: 'A critical task was recommended because it is due today.',
    visual: { summary: 'Because it is due today.', tasks: [], appointments: [], overdue: [], next: '', rangeLabel: 'Answer' },
    transcript: 'Why?',
    intent: { intent: 'UNKNOWN', confidence: 1, confirmationRequired: false, raw: 'Why?' },
  } as unknown as Awaited<ReturnType<typeof runConversationalAgent>>);

  const response = await POST(request({ transcript: 'Why?', contextActionId: 'prior-turn' }));
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(runConversationalAgent).toHaveBeenCalledWith('owner', 'Why?', undefined, undefined, 'prior-turn');
  expect(body.spoken).toContain('A critical task');
});

it('still refuses a general question when no follow-up context is given', async () => {
  vi.mocked(requireUser).mockResolvedValue({ id: 'owner', preference: { voiceEnabled: true } } as Awaited<ReturnType<typeof requireUser>>);

  const response = await POST(request({ transcript: 'Why?' }));

  expect(response.status).toBe(200);
  expect(runConversationalAgent).not.toHaveBeenCalled();
  expect((await response.json()).spoken).toMatch(/Ask me about your tasks|I can’t help with that request/i);
});

it('reports another account’s follow-up as not found rather than refusing it', async () => {
  vi.mocked(requireUser).mockResolvedValue({ id: 'owner', preference: { voiceEnabled: true } } as Awaited<ReturnType<typeof requireUser>>);
  vi.mocked(runConversationalAgent).mockRejectedValue(new Error('NOT_FOUND'));

  const response = await POST(request({ transcript: 'Why?', contextActionId: 'someone-elses-turn' }));

  // The guard used to answer 200 here, hiding the ownership check behind a policy refusal.
  expect(response.status).toBe(404);
  expect(runConversationalAgent).toHaveBeenCalledWith('owner', 'Why?', undefined, undefined, 'someone-elses-turn');
});

it('sanitizes unsafe assistant output after model run', async () => {
  vi.mocked(requireUser).mockResolvedValue({ id: 'owner', preference: { voiceEnabled: true } } as Awaited<ReturnType<typeof requireUser>>);
  vi.mocked(runConversationalAgent).mockResolvedValue({
    spoken: 'Sky is blue because of Rayleigh scattering.',
    visual: {
      summary: 'Sky is blue because of scattering.',
      sections: [{ title: 'Answer', items: ['Why is the sky blue?'] }, { title: 'Actions', items: ['List tasks'] }],
      tasks: [],
      appointments: [],
      overdue: [],
      next: '',
      rangeLabel: 'Answer',
    },
    transcript: 'something',
    intent: { intent: 'UNKNOWN', confidence: 1, confirmationRequired: false, raw: 'something' },
  } as unknown as Awaited<ReturnType<typeof runConversationalAgent>>);

  const response = await POST(request({ transcript: 'What should I work on next?' }));
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body.spoken).toMatch(/Ask me about your tasks|I can’t help with that request|I can’t help with political|I can’t help with/);
  expect(body.visual.sections).toEqual([{ title: 'AI Response', items: [body.spoken] }]);
});

it('screens restricted follow-ups before running the agent', async () => {
  vi.mocked(requireUser).mockResolvedValue({ id: 'owner' } as Awaited<ReturnType<typeof requireUser>>);
  const response = await POST(request({transcript:'Write my dating profile', contextActionId:'prior-turn'}));
  expect((await response.json()).spoken).toContain('I can’t help');
  expect(runConversationalAgent).not.toHaveBeenCalled();
});

it.each(['Election advice', 'Dating tips', 'Sexual content', 'Violent attack', 'Why is the sky blue?'])(
  'drops approval, plan, context and automatic speech when the answer is blocked (%s)', async (text) => {
    vi.mocked(requireUser).mockResolvedValue({ id: 'owner', preference: { voiceEnabled: true } } as Awaited<ReturnType<typeof requireUser>>);
    vi.mocked(runConversationalAgent).mockResolvedValue({
      spoken: text, visual: { summary: text },
      confirmation: { actionId: 'qa-action', prompt: 'Approve this change?' },
      executive: { proposedScheduleChanges: [{ title: 'qa-move' }] },
      contextActionId: 'qa-context',
    } as unknown as Awaited<ReturnType<typeof runConversationalAgent>>);
    const response = await POST(request({ transcript: 'List my tasks' }));
    const body = await response.json();
    expect(body.spoken).toContain('I can’t help');
    expect(body.confirmation).toBeUndefined();
    expect(body.executive).toBeUndefined();
    expect(body.contextActionId).toBeUndefined();
    expect(body.voiceEnabled).toBe(false);
    expect(response.headers.get('cache-control')).toContain('no-store');
  },
);

it('keeps a valid task approval but suppresses restricted content in a nested plan', async () => {
  vi.mocked(requireUser).mockResolvedValue({ id: 'owner' } as Awaited<ReturnType<typeof requireUser>>);
  for (const title of ['QA review', 'Dating tips']) {
    const confirmation = { actionId: 'qa-action', prompt: 'Approve this change?' };
    const executive = { proposedScheduleChanges: [{ title }] };
    vi.mocked(runConversationalAgent).mockResolvedValue({
      spoken: 'Check this plan.', visual: { summary: 'A task change.' },
      confirmation, executive, contextActionId: 'qa-context',
    } as unknown as Awaited<ReturnType<typeof runConversationalAgent>>);
    const response = await POST(request({ transcript: 'Update my task' }));
    const body = await response.json();
    if (title === 'QA review') {
      expect(body).toMatchObject({ confirmation, executive, contextActionId: 'qa-context', voiceEnabled: true });
    } else {
      expect(body.confirmation).toBeUndefined();
      expect(body.executive).toBeUndefined();
      expect(body.voiceEnabled).toBe(false);
    }
  }
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prisma } from './db';
import { GET } from '@/app/api/execution-center/route';
import { GET as usage } from '@/app/api/execution-center/usage/route';

const auth = vi.hoisted(() => vi.fn());
vi.mock('@/server/auth', () => ({ requireUser: auth }));
const users: string[] = [];
const makeUser = async () => {
  const user = await prisma.user.create({ data: { email: crypto.randomUUID()+'@test.example', name: 'Test', passwordHash: 'fixture' } });
  users.push(user.id);
  return user.id;
};
let userId: string;
beforeEach(async () => {
  userId = await makeUser();
  auth.mockResolvedValue({ id: userId });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await prisma.aiApiReceipt.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } });
});
const get = (query = '') => GET(new Request('https://nexdo.test/api/execution-center?'+query));
const activity = async (query = '') => (await get('view=activity&'+query)).json();

it('keeps legacy results stable and restricts history, counts, and search to the owner', async () => {
  const other = await makeUser();
  for (const id of [userId,other]) {
    await prisma.assistantAction.create({ data: { userId: id, intent: 'AGENT_PLAN', payloadJson: 'private prompt', resultJson: 'private answer', confirmation: 'REQUIRED' } });
    await prisma.listenEpisode.create({ data: { userId: id, requestId: 'one', title: id === other ? 'Other owner' : '100% ready', language: 'English', format: 'solo', minutes: 2,
      parts: { create: { words: 'private transcript', speaker: 'A', page: 1, sequence: 0, ready: true } } } });
  }
  const response = await get('view=activity&userId='+other);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  const page = await response.json();
  expect(page.items).toHaveLength(2);
  expect(JSON.stringify(page)).not.toMatch(/private|Other owner/);
  expect(page.counts).toMatchObject({ completed: 1, approval: 1 });
  expect((await (await get()).json()).items).toHaveLength(0);
  expect((await activity('agent=listen&q=%25')).items).toMatchObject([{title:'100% ready', category:'completed'}]);
  expect((await activity('q=_')).items).toHaveLength(0);
  expect((await activity('category=approval')).items).toMatchObject([{agent:'assistant', category:'approval'}]);
  const first = await activity('limit=1');
  const second = await activity('limit=1&cursor='+first.nextCursor);
  expect([...first.items, ...second.items]).toEqual(page.items);
});

it('only exposes versioned controls for eligible research runs', async () => {
  vi.stubEnv('NEXDO_AGENT_ENABLED','true');
  const task = await prisma.task.create({data:{ userId, title:'Find a plumber', agentRun:{create:{
    service:'plumber', urgency:'flexible', slotsJson:'{}', stepsJson:'[]', targetAt:new Date(), version:4, status:'RUNNING',
  }}}});
  const read = async () => (await activity('agent=research')).items;
  expect(await read()).toMatchObject([{ control:{ version:4, actions:['pause','cancel'] } }]);
  await prisma.taskAgentRun.update({where:{taskId:task.id},data:{status:'FAILED',attempts:3}});
  expect((await read())[0].control.actions).toEqual(['cancel']);
  await prisma.task.update({where:{id:task.id},data:{deletedAt:new Date()}});
  expect(await read()).toEqual([]);
});

it('distinguishes incomplete audio and superseded proposals from successes', async () => {
  await prisma.assistantAction.create({ data:{userId, intent:'AGENT_PLAN', executed:true, confirmation:'SUPERSEDED', payloadJson:'{}'} });
  await prisma.listenEpisode.create({data:{userId, title:'Draft', requestId:'draft', language:'English', format:'solo', minutes:2, createdAt:new Date(Date.now()-7200000)}});
  expect((await activity()).counts).toMatchObject({attention:1,cancelled:1,completed:0});
});

it('summarizes only recent attributed usage and reports missing prices', async () => {
  const other = await makeUser();
  const row = { userId, feature:'test', operation:'test', inputTokens:4, outputTokens:2, status:200 };
  await prisma.aiApiReceipt.createMany({data:[row,{...row,costUsd:0.012},{...row,userId:other,costUsd:100},{...row,createdAt:new Date(0),costUsd:500}]});
  const response = await usage();
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await response.json()).toMatchObject({requests:2,priced:1,tokens:12,estimatedUsd:0.012});
});

it('rejects unsupported agents and oversize searches before querying history', async () => {
  for (const q of ['agent=invalid','q='+'x'.repeat(101),'view=private']) expect((await get(q)).status).toBe(400);
});

it('requires authentication on both read endpoints', async () => {
  auth.mockRejectedValue(new Error('UNAUTHENTICATED'));
  for (const response of [await get('view=activity'), await usage()]) {
    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  }
});

import { mkdtemp, readdir, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
import { quotaDay } from '@/server/ai-quota';
import { POST } from './route';

const auth = vi.hoisted(() => vi.fn());
const discover = vi.hoisted(() => vi.fn());
vi.mock('@/server/auth', () => ({ requireUser: auth }));
vi.mock('@/server/listen-discovery', () => ({ discoveryData: discover }));

const story = { id: 'a'.repeat(64), kind: 'article', title: 'New solar cells', category: 'tech' };
const send = (data: unknown = { id: story.id, consent: true }) => POST(new Request('https://app.nexdoapp.com/api/listen/artwork', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
}));
const provider = vi.fn();
let dir: string;
let user: { id: string; timeZone: string };
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'nexdo-art-test-'));
  vi.stubEnv('RAILWAY_VOLUME_MOUNT_PATH', dir);
  vi.stubEnv('OPENAI_API_KEY', 'test-only');
  vi.stubEnv('LISTEN_DAILY_USD', '14');
  vi.stubEnv('AI_DAILY_LIMIT', '10');
  user = await prisma.user.create({ data: { email: crypto.randomUUID() + '@example.test', name: 'Test', passwordHash: 'unused', timeZone: 'UTC' } });
  auth.mockResolvedValue(user);
  discover.mockResolvedValue({ feeds: [{ items: [story] }], saved: [] });
  const image = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'blue' } }).png().toBuffer();
  provider.mockReset().mockImplementation(async () => Response.json({data:[{b64_json:image.toString('base64')}]}));
  vi.stubGlobal('fetch', provider);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

it('requires a session, explicit consent, and a bounded ID-only body', async () => {
  auth.mockRejectedValueOnce(Error('UNAUTHENTICATED'));
  expect((await send()).status).toBe(401);
  for (const body of [{id:story.id}, {id:story.id, consent:false}, {id:story.id, consent:true, prompt:'custom'},
    {id:'../filename', consent:true}, {id:'x'.repeat(2048), consent:true}]) expect((await send(body)).status).toBe(400);
  expect(provider).not.toHaveBeenCalled();
});

it('returns a JPEG, coalesces concurrent requests, checks restrictions on hits and expires after seven days',async()=>{
  const [a,b] = await Promise.all([send(),send()]);
  expect(a.status).toBe(200);
  expect(b.status).toBe(200);
  expect(a.headers.get('content-type')).toBe('image/jpeg');
  expect(a.headers.get('cache-control')).toContain('private');
  expect(await sharp(Buffer.from(await a.arrayBuffer())).metadata()).toMatchObject({format:'jpeg',width:384,height:384});
  expect((await send()).status).toBe(200);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(provider.mock.calls[0][1].body).toContain(story.title);
  expect(provider.mock.calls[0][1].body).not.toContain(user.id);
  for(const flag of [{aiRestricted:true},{category:'india'},{title:'Election campaign'}]){
    discover.mockResolvedValueOnce({feeds:[],saved:[{...story,...flag}]});
    expect((await send()).status).toBe(422);
  }
  const folder=join(dir,'nexdo-story-art-v1');
  await utimes(join(folder,(await readdir(folder))[0]),new Date(0),new Date(0));
  expect((await send()).status).toBe(200);
  expect(provider).toHaveBeenCalledTimes(2);
  expect(await prisma.aiDailyUsage.findFirst({where:{userId:user.id,feature:'listen_artwork'}})).toMatchObject({count:2});
});

it('only resolves a daily mix clip for its owner and current local day',async()=>{
  discover.mockResolvedValue({feeds:[],saved:[]});
  expect((await send()).status).toBe(410);
  await prisma.dailyClip.create({data:{userId:user.id,day:quotaDay('UTC').day,slot:0,story:story.id,details:JSON.stringify(story)}});
  expect((await send()).status).toBe(200);
  auth.mockResolvedValueOnce({id:'someone-else',timeZone:'UTC'});
  expect((await send()).status).toBe(410);
  expect(provider).toHaveBeenCalledTimes(1);
});

it('refuses generation when the Listen budget is unavailable and refunds artwork quota',async()=>{
  vi.stubEnv('LISTEN_DAILY_USD','0');
  expect((await send()).status).toBe(429);
  expect(provider).not.toHaveBeenCalled();
  expect(await prisma.aiDailyUsage.findFirst({where:{userId:user.id}})).toMatchObject({count:0});
});

it('does not cache malformed provider images and refunds the failed attempt',async()=>{
  provider.mockResolvedValueOnce(Response.json({data:[{b64_json:'invalid'}]}));
  expect((await send()).status).toBe(502);
  expect((await send()).status).toBe(200);
  expect(await prisma.aiDailyUsage.findFirst({where:{userId:user.id}})).toMatchObject({count:1});
});

import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
import { POST } from '@/app/api/execute-email/route';
import { GET } from '@/app/api/execute-email/oauth/[provider]/callback/route';

const fetchProvider = vi.hoisted(() => vi.fn());
vi.mock('@/server/health/telemetry', () => ({ observedFetch: fetchProvider, healthRoute: (_name: string, handler: unknown) => handler }));
let user: { id: string; name: string };
vi.mock('@/server/auth', () => ({ requireUser: async () => user }));

async function post(body: object) {
  return POST(new Request('https://example.test/api/execute-email', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
}

async function start(provider: string, mobile = false) {
  vi.stubEnv('NEXDO_EXECUTE_EMAIL_ENABLED', 'true');
  vi.stubEnv('OPENAI_API_KEY', 'fixture');
  for (const suffix of ['CLIENT_ID', 'CLIENT_SECRET', 'REDIRECT_URI'])
    vi.stubEnv('EXECUTE_' + provider.toUpperCase() + '_' + suffix, 'fixture');
  user = await prisma.user.create({ data: { name: 'Alex', email: randomUUID() + '@example.test', passwordHash: 'fixture' } });
  const task = await prisma.task.create({data: {userId: user.id, title: 'Email John about the meeting'}});
  const res = await post({operation: 'connect', provider, web: mobile ? undefined : {task: task.id}});
  const state = new URL((await res.json()).url).searchParams.get('state')!;
  const cookie = res.headers.get('set-cookie')?.split(';')[0] || '';
  const callback = (header = cookie, query = 'code=test') => GET(new NextRequest(
    'https://example.test/api/execute-email/oauth/' + provider + '/callback?state=' + encodeURIComponent(state) + '&' + query,
    { headers: { cookie: header } }), { params: Promise.resolve({provider}) });
  return {callback, taskId: task.id, state, cookie, res};
}

function authorize() {
  fetchProvider.mockResolvedValueOnce(Response.json({access_token:'test', refresh_token:'refresh',
    scope:'https://www.googleapis.com/auth/gmail.send Mail.Send'}))
    .mockResolvedValueOnce(Response.json({email:'sender@example.test', email_verified:true, mail:'sender@example.test'}));
}

afterEach(async () => {
  fetchProvider.mockReset();
  vi.unstubAllEnvs();
  await prisma.user.delete({ where: { id: user.id } });
});

it.each(['gmail','outlook'])('connects %s on web, drafts, reviews and sends only once', async provider => {
  const {callback, taskId} = await start(provider);
  authorize();
  expect((await callback()).headers.get('location')).toBe('/execution-center/email?connection=connected&task=' + taskId);
  expect((await callback()).headers.get('location')).toContain('connection=error');
  const account = await prisma.executeEmailAccount.findFirstOrThrow({where:{userId:user.id}});
  expect(account.email).toBe('sender@example.test');
  const recipient = 'john@example.test';
  fetchProvider.mockResolvedValueOnce(Response.json({choices:[{message:{content:JSON.stringify({subject:'Meeting',body:'Hello John'})}}]}));
  const {draft} = await (await post({operation:'generate',input:{taskId,recipient,recipientName:'John'}})).json();
  expect(draft.status).toBe('READY');
  const input = {taskId,draftId:draft.id,revision:draft.revision,provider,connectionKey:account.connectionKey,
    sender:account.email,recipient,subject:draft.subject,body:'Reviewed text',approved:true};
  expect((await post({operation:'send',input:{...input,approved:false}})).status).toBe(400);
  expect(fetchProvider).toHaveBeenCalledTimes(3);
  fetchProvider.mockResolvedValueOnce(Response.json({access_token:'test'}))
    .mockResolvedValueOnce(provider === 'gmail' ? Response.json({id:'receipt'}) : new Response(null,{status:202}));
  expect((await (await post({operation:'send',input})).json()).draft.status).toBe('ACCEPTED');
  await post({operation:'send',input});
  expect(fetchProvider).toHaveBeenCalledTimes(5);
  expect((await post({operation:'disconnect',provider})).ok).toBe(true);
  expect(await prisma.executeEmailAccount.count({where:{userId:user.id}})).toBe(0);
});

it('rejects canceled, wrong-browser and different-user callbacks before exchanging codes', async () => {
  const {callback} = await start('gmail');
  expect((await callback(undefined,'error=access_denied')).headers.get('location')).toContain('connection=error');
  expect((await callback('')).headers.get('location')).toContain('connection=error');
  const owner = user;
  user = { ...owner, id:'other' };
  const result = await callback();
  user = owner;
  expect(result.headers.get('location')).toContain('connection=error');
  expect(fetchProvider).not.toHaveBeenCalled();
});

it('keeps the mobile ticket confirmation flow', async () => {
  const { callback } = await start('outlook', true);
  authorize();
  const location = new URL((await callback()).headers.get('location')!);
  expect(location.protocol).toBe('nexdo:');
  expect(location.searchParams.get('ticket')).toBeTruthy();
  expect(await prisma.executeEmailAccount.count({where:{userId:user.id}})).toBe(0);
});

it('shares only the registered Gmail client while isolating Execute consent and account storage', async () => {
  vi.stubEnv('EXECUTE_GMAIL_USE_MOMENTS','true');
  vi.stubEnv('MOMENTS_GOOGLE_CLIENT_ID','shared-client');
  vi.stubEnv('MOMENTS_GOOGLE_CLIENT_SECRET','fixture');
  const redirect = 'https://example.test/api/moments/email/callback';
  vi.stubEnv('MOMENTS_GOOGLE_REDIRECT_URI',redirect);
  const {GET: sharedCallback} = await import('@/app/api/moments/email/callback/route');
  const {cookie,state,res} = await start('gmail');
  expect(res.headers.get('set-cookie')).toContain('Path=/api/moments/email/callback');
  const run = (header: string) => sharedCallback(new NextRequest(redirect + '?code=test&state=' + encodeURIComponent(state),
    { headers: {cookie: header} }));
  expect((await run('')).headers.get('location')).toContain('connection=error');
  expect(fetchProvider).not.toHaveBeenCalled();
  authorize();
  expect((await run(cookie)).headers.get('location')).toContain('connection=connected');
  const params = fetchProvider.mock.calls[0][1].body;
  expect(params.get('client_id')).toBe('shared-client');
  expect(params.get('redirect_uri')).toBe(redirect);
  expect(await prisma.executeEmailAccount.count({where:{userId:user.id}})).toBe(1);
  expect(await prisma.momentEmailAccount.count({where:{userId:user.id}})).toBe(0);
});

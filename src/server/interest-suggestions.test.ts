import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/listen/profile/route';
import { allowedModelRequest } from './ai-preflight';

const m = vi.hoisted(() => ({
  auth: vi.fn(), fetch: vi.fn(), quota: vi.fn(), refund: vi.fn(), resolve4: vi.fn(),
}));
vi.mock('./auth', () => ({requireUser:m.auth}));
vi.mock('./health/telemetry', () => ({healthRoute: (_: string, fn: unknown) => fn, observedFetch: m.fetch}));
vi.mock('./ai-quota', () => ({takeAiQuota:m.quota, refundAiQuota:m.refund}));
vi.mock('node:dns/promises', () => ({Resolver: class { resolve4 = m.resolve4; }}));
const request = { action:'suggest', field:'websites', name:'Pro basketball' };
const send = (args: object = {}) => POST(new Request('https://nexdo.test/api/listen/profile', {
  method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({...request,...args}),
}));
function result(suggestions: unknown[]) {
  m.fetch.mockResolvedValueOnce(Response.json({status:'completed',output:[
    {type:'reasoning'}, {type:'message',content:[{type:'output_text',text:JSON.stringify({suggestions})}]},
  ]}));
}
beforeEach(()=>{
  vi.stubEnv('OPENAI_API_KEY','fixture');
  m.auth.mockResolvedValue({id:'member',timeZone:'UTC'});
  m.resolve4.mockImplementation(async(host: string)=>host==='private.org'?['10.0.0.1']:['1.1.1.1']);
});
afterEach(()=>{vi.unstubAllEnvs();vi.resetAllMocks();});
it('returns ten distinct public websites in order and submits only the interest name',async()=>{
  const domains = ['nba.com','espn.com',...Array.from({length:9},(_,i)=>'sports'+i+'.org')];
  result(['localhost','127.0.0.1','private.org','https://www.nba.com/','site.org/path', ...domains]);
  const res=await send();
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({suggestions:domains.slice(0,10)});
  expect(res.headers.get('Cache-Control')).toContain('no-store');
  const body=m.fetch.mock.calls[0][1].body;
  expect(allowedModelRequest('/v1/responses',body)).toBe(true);
  expect(JSON.parse(JSON.parse(body).input)).toEqual({interest:request.name});
  expect(JSON.parse(body).store).toBe(false);
  expect(m.quota).toHaveBeenCalledTimes(1);
  expect(m.refund).not.toHaveBeenCalled();
});
it('returns only usable keywords without resolving sites',async()=>{
  result(['NBA','nba',' Chicago   Bulls ','https://espn.com','Elections','a,b',null]);
  expect(await (await send({field:'keywords'})).json()).toEqual({suggestions:['NBA','Chicago Bulls']});
  expect(allowedModelRequest('/v1/responses',m.fetch.mock.calls[0][1].body)).toBe(true);
  expect(m.resolve4).not.toHaveBeenCalled();
});
it('rejects unauthenticated, restricted, malformed and extra input before provider calls',async()=>{
  m.auth.mockRejectedValueOnce(Error('UNAUTHENTICATED'));
  expect((await send()).status).toBe(401);
  for (const arg of [{name:' '},{name:'Elections'},{name:'espn.com'},{field:'other'},{profile:{}}])
    expect((await send(arg)).status).toBe(400);
  vi.stubEnv('OPENAI_API_KEY','');
  expect((await send()).status).toBe(503);
  expect(m.quota).not.toHaveBeenCalled();
  expect(m.fetch).not.toHaveBeenCalled();
});
it('honors quota failures and returns quota for empty or failed answers',async()=>{
  m.quota.mockRejectedValueOnce(Error('AI_QUOTA_UNAVAILABLE'));
  expect((await send()).status).toBe(503);
  expect(m.fetch).not.toHaveBeenCalled();
  result(['private.org']);
  m.fetch.mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(Response.json({status:'incomplete'}));
  for (let i=0;i<3;i++) expect((await send()).status).toBe(502);
  expect(m.refund).toHaveBeenCalledTimes(3);
});

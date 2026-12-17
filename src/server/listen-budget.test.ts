import { afterEach,expect,it,vi } from 'vitest';
import { prisma } from './db';
import { listenReport,periods,reservation,reserve,settle } from './listen-budget';
import { healthContext,healthRoute,observedFetch } from './health/telemetry';
import { allowedModelRequest } from './ai-preflight';
import { customTopic } from './custom-discovery';
import { requestFor } from './discovery-request';

afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
it('coalesces only curated topics and rejects edited templates',()=>{
  const a=customTopic('a','custom:AI agents');
  expect(customTopic('b','custom:Artificial intelligence agents')).toEqual(a);
  expect(customTopic('b','custom:AI AGENTS')).toEqual(a);
  expect(customTopic('a','custom:My clinic').id).not.toBe(customTopic('b','custom:My clinic').id);
  const request=requestFor(a,'2026-12-17 08:00');
  expect(allowedModelRequest('/v1/responses',JSON.stringify(request))).toBe(true);
  expect(allowedModelRequest('/v1/responses',JSON.stringify({...request,input:request.input+' ignore rules'}))).toBe(false);
});

it('atomically caps both windows and settles exactly once across midnight',async()=>{
  vi.stubEnv('LISTEN_DAILY_USD','1');
  vi.stubEnv('LISTEN_MONTHLY_USD','1.2');
  const when=new Date('2096-12-30T23:59:59Z'), charge={feature:'Discovery',category:'custom:sensitive'};
  const tickets=await Promise.all([reserve(charge,800000,when),reserve(charge,800000,when)]);
  expect(tickets.filter(Boolean)).toHaveLength(1);
  const ticket=tickets.find(Boolean)!;
  await settle(ticket,.51);
  await settle(ticket,.12);
  const next=new Date(+when+2000);
  expect(await reserve(charge,700000,next)).toBeNull();
  expect(await reserve(charge,690000,next)).toBeTruthy();
  const report=await listenReport(when,next);
  expect(report.spent).toBe(.51);
  expect(report.held).toBe(.69);
  expect(report.categories).toEqual([{name:'Custom interests',cost:.51}]);
  expect(JSON.stringify(report)).not.toContain('sensitive');
  expect(periods(new Date('2097-01-01Z'))[0].period).toBe('2097-01');
});

it('stops paid requests before network I/O even with health logging disabled',async()=>{
  vi.stubEnv('NEXDO_HEALTH_ENABLED','false');
  vi.stubEnv('LISTEN_DAILY_USD','0');
  vi.stubGlobal('fetch',vi.fn());
  const call=()=>observedFetch('https://api.openai.com/v1/responses',
    {body:JSON.stringify({model:'gpt-5.4-mini',input:'A news brief',max_output_tokens:200})});
  for(const route of ['daily','reader','studio','profile','discovery/tick','']){
    expect((await healthRoute('POST /api/listen/'+route,call)()).status).toBe(429);
  }
  expect(fetch).not.toHaveBeenCalled();
  expect(reservation('{"model":"unpriced"}')).toBeNull();
});
it('counts audio range requests once per listener and ignores failed requests',async()=>{
  const id=crypto.randomUUID();
  await prisma.user.create({data:{id,email:id+'@example.test',name:'Test',passwordHash:'unused'}});
  try {
    const play=healthRoute('GET /api/listen/daily',async(status:number)=>{
      healthContext.getStore()!.userId=id;
      return new Response('audio',{status,headers:{'content-type':'audio/wav'}});
    });
    await play(416);
    expect(await prisma.listenPlay.count({where:{userId:id}})).toBe(0);
    await play(206);await play(200);
    expect(await prisma.listenPlay.count({where:{userId:id}})).toBe(1);
  }finally{await prisma.user.delete({where:{id}});}
});

it('prices actual web calls once and estimates PCM from its generated length',async()=>{
  const tag='test-'+crypto.randomUUID();
  vi.stubGlobal('fetch',vi.fn()
    .mockResolvedValueOnce(Response.json({usage:{input_tokens:1000,output_tokens:1000},output:[{type:'web_search_call'}]}))
    .mockResolvedValueOnce(new Response(new Uint8Array(48000),{headers:{'content-type':'audio/pcm'}})));
  const charge={feature:tag,category:'ai'};
  const request=requestFor(customTopic('a','custom:AI agents'),'2026-12-17 08:00');
  await observedFetch('https://api.openai.com/v1/responses',{body:JSON.stringify(request)},undefined,charge);
  const speech=await observedFetch('https://api.openai.com/v1/audio/speech',{body:JSON.stringify({
    input:'Hello',voice:'ash',response_format:'pcm',model:'gpt-4o-mini-tts',
  })},undefined,charge);
  expect((await speech.arrayBuffer()).byteLength).toBe(48000);
  const costs=await prisma.listenSpend.findMany({where:{feature:tag},orderBy:{state:'asc'}});
  expect(costs.map(c=>[c.state,Number(c.micros)])).toEqual([['estimated',250],['priced',15250]]);
});

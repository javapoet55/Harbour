import { afterEach, expect, it, vi } from 'vitest';
import { prisma } from './db';
import { listenCostReport } from './listen-cost-report';
import { healthContext, observedFetch } from './health/telemetry';
const now=new Date(),start=new Date(+now-60000),end=new Date(+now+60000);
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
it('attributes script, speech, retries, customer totals and legacy episodes without inventing costs',async()=>{
 const a=await prisma.user.create({data:{name:'A',email:crypto.randomUUID()+'@example.test',passwordHash:'test'}});
 const b=await prisma.user.create({data:{name:'B',email:crypto.randomUUID()+'@example.test',passwordHash:'test'}});
 const key=crypto.randomUUID(),legacy=crypto.randomUUID(),deleted=crypto.randomUUID();
 try {
  const episode=await prisma.listenEpisode.create({data:{userId:a.id,requestId:key,title:'A podcast',language:'English',format:'Single narrator',minutes:2,createdAt:now,parts:{create:{sequence:0,speaker:'A',words:'private transcript',page:1,ready:true}}}});
  await prisma.listenEpisode.create({data:{userId:b.id,requestId:key,title:'B podcast',language:'English',format:'Single narrator',minutes:2,createdAt:now}});
  await prisma.listenEpisode.create({data:{userId:a.id,requestId:legacy,title:'Legacy',language:'English',format:'Single narrator',minutes:2,createdAt:now}});
  vi.stubEnv('NEXDO_HEALTH_ENABLED','false');vi.stubEnv('NEXDO_AI_PRICES_JSON','{}');
  vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json({usage:{input_tokens:100,output_tokens:20}})).mockResolvedValueOnce(new Response('data: '+JSON.stringify({type:'speech.audio.done',usage:{input_tokens:10,output_tokens:200}})+'\n\n',{headers:{'content-type':'text/event-stream'}})));
  await healthContext.run({traceId:'test',feature:'Listen',userId:a.id},async()=>{
    await observedFetch('https://api.openai.com/v1/responses',{body:JSON.stringify({model:'gpt-5.4-mini',input:'Study tips'})},key);
    await observedFetch('https://api.openai.com/v1/audio/speech',{body:JSON.stringify({model:'gpt-4o-mini-tts',input:'Study tips',stream_format:'sse'})},key);
  });
  // Streamed speech reports its usage at the very end, so nothing waits for that receipt.
  await vi.waitFor(async()=>expect(await prisma.aiApiReceipt.count({where:{listenRequestId:key}})).toBe(2));
  await prisma.aiApiReceipt.createMany({data:[
    {userId:a.id,listenRequestId:key,feature:'Listen',operation:'Speech generation',status:429,createdAt:now},
    {userId:b.id,listenRequestId:key,feature:'Listen',operation:'General AI',status:200,costUsd:1,createdAt:now},
    {userId:a.id,listenRequestId:deleted,feature:'Listen',operation:'Speech generation',status:200,costUsd:2,createdAt:now},
    {userId:a.id,listenRequestId:key,feature:'Listen',operation:'General AI',status:200,costUsd:99,createdAt:new Date(+start-1)},
    {userId:a.id,feature:'Listen',operation:'General AI',status:200,costUsd:3,createdAt:now},
  ]});
  const result=await listenCostReport(start,end);
  const row=result.rows.find(r=>r.episodeId===episode.id)!;
  expect(row.metrics).toMatchObject({requests:3,pricedRequests:2,inputTokens:110,outputTokens:20,audioTokens:200,scriptRequests:1,speechRequests:2});
  expect(row.metrics.scriptCostUsd).toBeCloseTo(.000165);
  expect(row.metrics.audioCostUsd).toBeCloseTo(.002406);
  expect(row.metrics.totalCostUsd).toBeCloseTo(.002571);
  expect(result.rows.find(r=>r.title==='Legacy')?.metrics.totalCostUsd).toBeNull();
  expect(result.rows.find(r=>r.title==='B podcast')?.metrics.totalCostUsd).toBe(1);
  expect(result.customers.find(r=>r.userId===a.id)?.metrics.totalCostUsd).toBeCloseTo(2.002571);
  expect(result.unattributed.costUsd).toBeGreaterThanOrEqual(3);
  expect(JSON.stringify(result)).not.toContain('private transcript');
  await prisma.listenEpisode.delete({where:{id:episode.id}});
  const removed=(await listenCostReport(start,end)).rows.find(r=>r.key===row.key);
  expect(removed).toMatchObject({title:null,episodeId:null,state:'not-saved'});
  expect(removed?.metrics.totalCostUsd).toBeCloseTo(.002571);
 }finally {
  await prisma.aiApiReceipt.deleteMany({where:{userId:{in:[a.id,b.id]}}});
  await prisma.user.deleteMany({where:{id:{in:[a.id,b.id]}}});
 }
});

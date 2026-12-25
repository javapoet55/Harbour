import { it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { prisma } from '@/server/db';
import { POST } from '@/app/api/realtime/tool/route';
const mock = vi.hoisted(() => ({ user: vi.fn(), write: vi.fn() }));
vi.mock('@/server/auth', () => ({requireUser:mock.user}));
vi.mock('@/providers/calendar', () => ({calendarProviderFor:async()=>({name:'google',upsert:mock.write})}));

it('replays the iOS Save anyway command after a conflict and verifies exact row counts', async () => {
  const [before,yes] = JSON.parse(readFileSync(process.env.CALENDAR_FIXTURE!, 'utf8'));
  expect(before.arguments.allowScheduleConflict).toBeUndefined();
  expect(yes).toEqual({...before, arguments:{...before.arguments, allowScheduleConflict:true}});
  const user = await prisma.user.create({ data: { email:'test168@example.test',name:'Test',passwordHash:'unused',timeZone:'UTC',preference:{create:{}} } });
  mock.user.mockResolvedValue(user);
  const userId = user.id;
  await prisma.calendarConnection.create({data:{userId,provider:'google',accountEmail:user.email,calendarId:'primary',calendarName:'Test',writeEnabled:true}});
  let creates=0;
  mock.write.mockImplementation(async w=>({externalId:w.externalId || 'test-' + (++creates)}));
  const {startAt,endAt,title}=before.arguments;
  const busy=await prisma.calendarEvent.create({data:{userId,title:'Existing booking',startAt:new Date(startAt),endAt:new Date(endAt),timeZone:'UTC'}});
  const count=()=>prisma.calendarEvent.count({where:{userId,title}});
  async function send(body:unknown) {
    const r=await POST(new Request('https://nexdo.test/api/realtime/tool',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}));
    return {status:r.status, result:await r.json()};
  }
  const conflict=await send(before);
  expect(conflict.result).toMatchObject({success:false,requiresConfirmation:true});
  expect(await count()).toBe(0);
  expect(creates).toBe(0);
  console.log('PASS: overlap detected, zero new rows before approval');
  const first=await send(yes);
  expect(first.result.success).toBe(true);
  expect(await count()).toBe(1);
  expect(creates).toBe(1);
  const retries=await Promise.all(Array.from({length:5},()=>send(yes)));
  for (const retry of retries) expect(retry).toMatchObject({status:200,result:{success:true,event:{id:first.result.event.id}}});
  expect(mock.write).toHaveBeenCalledTimes(1);
  expect(await count()).toBe(1);
  expect(creates).toBe(1);
  expect(await prisma.calendarEvent.count({where:{userId}})).toBe(2);
  expect(await prisma.calendarEvent.findUnique({where:{id:busy.id}})).toEqual(busy);
  console.log('PASS: initial approval plus five concurrent replays = one new PostgreSQL row, one mock provider creation, existing event unchanged');

  const parallel={...yes,sessionId:crypto.randomUUID(),callId:crypto.randomUUID(),arguments:{...yes.arguments,title:'Simultaneous first save'}};
  const race=await Promise.all(Array.from({length:4},()=>send(parallel)));
  const rows=await prisma.calendarEvent.count({where:{userId,title:parallel.arguments.title}});
  console.log('Concurrent first approval: rows',rows,'provider creates',creates-1,'HTTP statuses',race.map(r=>r.status));
  expect(rows).toBe(1);
  expect(creates).toBe(2);
  const winner=await prisma.calendarEvent.findFirstOrThrow({where:{userId,title:parallel.arguments.title}});
  for(const response of race) expect(response).toMatchObject({status:200,result:{success:true,event:{id:winner.id}}});
  expect(mock.write).toHaveBeenCalledTimes(2);
  for(let index=0;index<10;index++){
    const next={...yes,sessionId:crypto.randomUUID(),callId:crypto.randomUUID(),arguments:{...yes.arguments,title:'Stress '+index}};
    const responses=await Promise.all(Array.from({length:6},()=>send(next)));
    const saved=await prisma.calendarEvent.findMany({where:{userId,title:next.arguments.title}});
    expect(saved).toHaveLength(1);
    for(const response of responses) expect(response).toMatchObject({status:200,result:{success:true,event:{id:saved[0].id}}});
  }
  expect(creates).toBe(12);
  expect(mock.write).toHaveBeenCalledTimes(12);
  expect(await prisma.calendarEvent.count({where:{userId}})).toBe(13);
  expect(await prisma.calendarEvent.findUnique({where:{id:busy.id}})).toEqual(busy);
  console.log('PASS: 10 more rounds of 6 simultaneous approvals, 60 HTTP 200s, 10 new rows, 10 provider writes, event IDs matched.');
});

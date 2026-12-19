import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
import { POST } from '@/app/api/nutrition-calls/twiml/route';
import { twilioSignature } from './twilio';
import { dialCall, handleCallStatus, sessionForCall, executeTool } from './calls';

const dial = vi.hoisted(() => vi.fn());
vi.mock('./twilio', async original => ({ ...await original<typeof import('./twilio')>(), createTwilioCall: dial }));
const To = '+14155550123';
let id: string, userId: string, sid: string;
beforeEach(async () => {
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date('2026-12-16T20:00:00Z'));
  for (const [k,v] of Object.entries({NUTRITION_CALL_MODE:'keypad',NUTRITION_CALLS_ENABLED:'true',APP_URL:'https://app.example.com',
    TWILIO_ACCOUNT_SID:'AC1',TWILIO_AUTH_TOKEN:'test',TWILIO_VOICE_NUMBER:'+15550000000',VOICE_WORKER_SECRET:'',NUTRITION_CALL_WORKER_URL:''})) vi.stubEnv(k,v);
  userId = (await prisma.user.create({data:{email:crypto.randomUUID()+'@example.com',name:'Test',passwordHash:'x',timeZone:'UTC'}})).id;
  await prisma.nutritionCallSettings.create({data:{userId,enabled:true,phoneE164:To,phoneVerifiedAt:new Date(),consentAt:new Date(),timeZone:'UTC'}});
  id = (await prisma.nutritionCall.create({data:{userId,localDate:'2026-12-16',attempt:1,scheduledFor:new Date()}})).id;
  sid = 'CA'+id;
  dial.mockReset().mockResolvedValue({sid});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
async function callback(extra: Record<string,string>={}, valid=true) {
  const url = 'https://app.example.com/api/nutrition-calls/twiml?callId='+id;
  const params={AccountSid:'AC1',CallSid:sid,To,AnsweredBy:'human',...extra};
  const res=await POST(new Request(url,{method:'POST',body:new URLSearchParams(params),headers:{'x-twilio-signature':valid?twilioSignature('test',url,params):'invalid'}}));
  return res.text();
}
const read=()=>prisma.nutritionCall.findUniqueOrThrow({where:{id}});
it('requires explicit mode and active consent before dialing', async()=>{
  vi.stubEnv('NUTRITION_CALL_MODE','');
  expect((await dialCall(id)).status).toBe('not_configured');
  vi.stubEnv('NUTRITION_CALL_MODE','keypad');
  await prisma.nutritionCallSettings.update({where:{userId},data:{consentAt:null}});
  expect((await dialCall(id)).status).toBe('cancelled');
  expect(dial).not.toHaveBeenCalled();
});
it('authenticates both legs and accepts one keypad action without opening an audio stream',async()=>{
  await Promise.all([dialCall(id),dialCall(id)]);
  expect(dial).toHaveBeenCalledTimes(1);
  expect(await callback({},false)).not.toContain('Gather');
  expect(await callback({CallSid:'wrong'})).not.toContain('Gather');
  expect(await callback({To:'+14155550999'})).not.toContain('Gather');
  const prompt=await callback();
  expect(prompt).toContain('input="dtmf"');
  expect(prompt).not.toMatch(/Stream|Record|speech/);
  await expect(sessionForCall(id,sid)).rejects.toMatchObject({code:'CALLS_UNAVAILABLE'});
  expect(await executeTool(id,'finish_call',{confirmed:true})).toMatchObject({end:true,error:'call_not_active'});
  expect(await callback({Digits:'9'})).not.toContain('Say');
  expect(await callback({Digits:'1'})).toContain('Open NexDo');
  expect(await callback({Digits:'2'})).not.toContain('Say');
  await handleCallStatus(id,{CallSid:sid,CallStatus:'completed'});
  expect(await read()).toMatchObject({status:'COMPLETED',transcriptJson:null,backupTranscriptJson:null});
});
it('respects revocation and handles an unanswered prompt',async()=>{
  await dialCall(id);
  await callback();
  await prisma.nutritionCallSettings.update({where:{userId},data:{enabled:false}});
  expect(await callback({Digits:'1'})).not.toContain('Say');
  await handleCallStatus(id,{CallSid:sid,CallStatus:'completed'});
  expect(await read()).toMatchObject({status:'SKIPPED',endReason:'keypad_no_response'});
});
it('hangs up on voicemail without speaking',async()=>{
  await dialCall(id);
  expect(await callback({AnsweredBy:'machine_start'})).not.toContain('Say');
  expect((await read()).status).toBe('VOICEMAIL');
});
it('skips on 2 without creating food records',async()=>{
  await dialCall(id);
  await callback();
  expect(await callback({Digits:'2'})).toContain('skipped');
  expect((await read()).status).toBe('SKIPPED');
  expect(await prisma.foodLogEntry.count({where:{userId}})).toBe(0);
});
it('reads the daily observation once without speaking free-form food data',async()=>{
  await prisma.foodLogEntry.create({data:{userId,localDate:'2026-12-16',meal:'LUNCH',description:'private note',foodName:'private item',kcal:100,source:'MANUAL'}});
  await dialCall(id);
  await callback();
  const replies=await Promise.all([callback({Digits:'1'}),callback({Digits:'1'})]);
  expect(replies.filter(text=>text.includes('Log 2 more days'))).toHaveLength(1);
  expect(replies.join('')).not.toMatch(/private|Stream|Record/);
});

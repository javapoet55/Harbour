import { reservation, reserve, settle, type ListenCharge } from '../listen-budget';
import { allowedModelRequest } from '../ai-preflight';
import { blockedResponse } from '@/lib/prompt-policy';
import { recordApiReceipt, apiCostOperation } from '@/server/ai-api-costs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import { inc } from '@/lib/metrics';
import { prisma } from '@/server/db';
import { finishInBackground, retryWrite } from '@/server/background-write';

export const healthContext = new AsyncLocalStorage<{ traceId: string; feature: string; userId?: string; listen?: ListenCharge; capped?:boolean }>();
export const newTrace = () => randomBytes(16).toString('hex');
// Strict allowlisting: never persist exception messages, bodies, URLs, headers or user identifiers.
export function safeError(error: unknown) {
  const name = error instanceof Error ? error.name : '';
  return name === 'TimeoutError' || name === 'AbortError' ? 'TIMEOUT' : 'REQUEST_FAILED';
}
export const release = process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 12) || process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) || 'local';
export type Measurement = { kind: 'web' | 'api' | 'provider' | 'scheduler' | 'job'; service: string; operation: string; status: number; durationMs: number; model?: string; errorCode?: string; inputTokens?: number; outputTokens?: number; costUsd?: number };
let pending = 0;
/** Saves one measurement after the response. A slow or unavailable database never holds a request back. */
export async function recordEvent(event: Measurement | Promise<Measurement>) {
  if (process.env.NEXDO_HEALTH_ENABLED !== 'true') return;
  if (pending >= 50) { inc('health.dropped_events'); return; }
  pending++;
  inc('health.events');
  const context = healthContext.getStore();
  const id = randomUUID(), createdAt = new Date();
  await finishInBackground((async () => {
    try {
      const data = { ...await event, id, createdAt, traceId: context?.traceId ?? newTrace(), feature: context?.feature ?? 'background' };
      await retryWrite(() => prisma.healthEvent.create({ data }));
    } catch { inc('health.write_failures'); }
    finally { pending--; }
  })());
}
// All samples for one visible interval share a trace and one background write.
export async function recordWebSession(values: Record<string, number | undefined>) {
  if (process.env.NEXDO_HEALTH_ENABLED !== 'true' || pending >= 50) return;
  const traceId = newTrace(), createdAt = new Date();
  const data = Object.entries(values).flatMap(([operation, value]) => value === undefined ? [] : [{
    id: randomUUID(), createdAt, traceId, feature: 'Web', kind: 'web', service: release,
    operation, durationMs: value, status: 200,
  }]);
  pending++;
  await finishInBackground((async () => {
    try { await retryWrite(() => prisma.healthEvent.createMany({ data })); }
    catch { inc('health.write_failures'); }
    finally { pending--; }
  })());
}

export function featureFor(route: string) {
  if (route.includes('/execute-email')) return 'Email Execute';
  if(route.includes('/api/listen/reader')) return 'Listen Quick Brief';
  if (route.includes('/api/listen/discovery')) return 'Listen Discovery';
  if (route.includes('/api/listen')) return 'Listen';
  if (route.includes('realtime') || route.includes('voice') || route.includes('speech') || route.includes('transcribe')) return 'Voice';
  if (route.includes('shopping')) return 'Shopping List AI';
  if (route.includes('moments')) return 'Moments';
  if (route.includes('calendar') || route.includes('schedule-intelligence')) return 'Calendar intelligence';
  if (route.includes('tasks')) return 'Task creation';
  if (route.includes('brief')) return 'Daily Brief';
  if (route.includes('assistant') || route.includes('insights')) return 'Ask AI';
  if (route.includes('auth') || route.includes('/admin/session')) return 'Authentication';
  return 'Other';
}
export function healthRoute<A extends unknown[]>(operation: string, handler: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    const traceId = newTrace(); // Do not trust arbitrary caller-supplied correlation identifiers.
    const feature=featureFor(operation);
    const listen=feature.startsWith('Listen') ? {feature:operation.includes('/studio')?'Studio':
      operation.includes('/profile')?'Preferences':operation.includes('/reader')?'Quick Brief':
      operation.includes('/daily')?'Daily Mix':operation.includes('/discovery')?'Discovery':'Podcast'} : undefined;
    return healthContext.run({ traceId, feature, listen }, async () => {
      const start = performance.now();
      let status = 500;
      let errorCode: string | undefined;
      try {
        let response = await handler(...args);
        const context=healthContext.getStore();
        if(context?.capped && !response.ok) response=Response.json({error:'Listen AI budget reached. Saved recordings remain available.'},{status:429});
        if(listen && context?.userId && response.ok && response.headers.get('content-type')?.startsWith('audio/')){
          const userId=context.userId, day=new Date().toISOString().slice(0,10);
          await finishInBackground(retryWrite(()=>prisma.listenPlay.upsert({where:{day_userId:{day,userId}},create:{day,userId},update:{}}))
            .catch(()=>inc('listen.play_write_failed')));
        }
        status = response.status;
        // Responses returned by fetch/redirect may have immutable headers.
        const headers = new Headers(response.headers); headers.set('X-Request-ID', traceId);
        return new Response(response.body, { status, statusText: response.statusText, headers });
      } catch (error) { errorCode = safeError(error); throw error; }
      finally { await recordEvent({ kind: 'api', service: 'API', model: release, operation, status, durationMs: performance.now() - start, errorCode }); }
    });
  };
}
const hosts: Record<string, string> = {
  'api.nal.usda.gov': 'USDA FoodData Central', 'world.openfoodfacts.org': 'Open Food Facts',
  'api.openai.com': 'OpenAI', 'api.sendgrid.com': 'SendGrid', 'api.twilio.com': 'Twilio',
  'www.googleapis.com': 'Google Calendar', 'graph.microsoft.com': 'Microsoft Calendar', 'gmail.googleapis.com': 'Gmail',
  'oauth2.googleapis.com': 'Google OAuth', 'openidconnect.googleapis.com': 'Google OAuth', 'login.microsoftonline.com': 'Microsoft OAuth',
  'appleid.apple.com': 'Apple Authentication', 'analyticsdata.googleapis.com': 'Firebase Analytics',
};
export async function observedFetch(input: Parameters<typeof fetch>[0], init?: RequestInit, listenRequestId?: string, charge?:ListenCharge): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === 'api.openai.com' && !allowedModelRequest(url.pathname, init?.body)) {
    return blockedResponse();
  }
  if (url.hostname !== 'api.openai.com' || !apiCostOperation(url.pathname)) return observedHealthFetch(input, init);
  const context=healthContext.getStore();
  const billing=charge??context?.listen;
  let ticket;
  if (billing) {
    const amount=reservation(String(init?.body),url.pathname);
    ticket=amount===null?null:await reserve(billing,amount);
    if(!ticket){
      if(context)context.capped=true;
      return Response.json({error:'Listen budget unavailable'},{status:429});
    }
  }
  let response: Response | undefined;
  try { response = await observedHealthFetch(input, init); return response; }
  finally {
    // Reads its own copy of the response, taken before this returns.
    const receipt=recordApiReceipt(url.pathname, init, response, context?.feature ?? 'Background', context?.userId,
      context?.feature === 'Listen' && context.userId ? listenRequestId : undefined);
    // Only a budgeted request waits: it must settle its cost before the next one is allowed.
    // Streamed speech reports its usage at the very end, so nothing here may wait for it.
    const streaming=response?.headers.get('content-type')?.includes('text/event-stream');
    if(!ticket){ const saved=finishInBackground(receipt); if(!streaming) await saved; }
    const usd=ticket ? await receipt : undefined;
    if(ticket){
      try {
        if(usd!==undefined) await settle(ticket,usd);
        else if(response?.ok && url.pathname === '/v1/images/generations'){
          await settle(ticket,ticket.micros/1_000_000,true);
        } else if(response?.ok && url.pathname.endsWith('/audio/speech')){
          // Raw 24 kHz mono PCM has no token receipt. Charge generated length before trimming.
          const b=JSON.parse(String(init?.body));
          if(b.response_format==='pcm' && b.model==='gpt-4o-mini-tts'){
            const bytes=(await response.clone().arrayBuffer()).byteLength;
            if(bytes>0) await settle(ticket,bytes/48000/60*.015,true);
          }
        } else if(response && [400,401,403,422,429].includes(response.status)) await settle(ticket,0);
      } catch { inc('listen.settlement_failed'); } // Unknown outcomes stay reserved.
    }
  }
}
async function observedHealthFetch(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const service = hosts[url.hostname];
  if (!service || process.env.NEXDO_HEALTH_ENABLED !== 'true') return fetch(input, init);
  let model: string | undefined;
  if (service === 'OpenAI' && typeof init?.body === 'string') {
    try { const body = JSON.parse(init.body); const value = body.model ?? body.session?.model ?? body.session?.audio?.input?.transcription?.model; if (typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,79}$/.test(value)) model = value; } catch { /* No request content retained. */ }
  }
  if(service==='OpenAI' && init?.body instanceof FormData) {const value=init.body.get('model');if(typeof value==='string'&&/^[a-z0-9][a-z0-9._-]{0,79}$/.test(value))model=value;}
  const start = performance.now();
  let status = 0; let errorCode: string | undefined;
  let usage: ReturnType<typeof readUsage> | undefined;
  try { const response = await fetch(input, init); status = response.status;
    if(service === 'OpenAI' && response.ok && response.headers.get('content-type')?.includes('application/json') && !url.pathname.includes('images')) usage = readUsage(response, model);
    return response; }
  catch (error) { errorCode = safeError(error); throw error; }
  finally {
    const measured = { kind: 'provider' as const, service, operation: service === 'OpenAI' && url.pathname.includes('images') ? 'Image generation' : 'request', model, status, durationMs: performance.now() - start, errorCode };
    await recordEvent(usage ? usage.then((counts) => ({ ...measured, ...counts })) : measured);
  }
}
export async function measuredJob<T>(service: string, run: () => Promise<T>): Promise<T> {
  return healthContext.run({ traceId: newTrace(), feature: 'background' }, async () => {
    const start = performance.now(); let status = 200;
    try { return await run(); } catch (e) { status = 500; throw e; }
    finally { await recordEvent({ kind: 'scheduler', service, operation: 'tick', status, durationMs: performance.now() - start }); }
  });
}

// Read a bounded clone only to extract numeric usage. No body is persisted or logged.
async function readUsage(response:Response, model:string|undefined):Promise<{inputTokens?:number;outputTokens?:number;costUsd?:number}> {
 const reader=response.clone().body?.getReader(); if(!reader)return {};
 const timer=setTimeout(()=>{void reader.cancel().catch(()=>{});},1000);
 try {
  let text='';let bytes=0;const decoder=new TextDecoder();
  for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.length;if(bytes>262144)return {};text+=decoder.decode(part.value,{stream:true});}
  const raw=JSON.parse(text).usage;
  const input=raw?.input_tokens??raw?.prompt_tokens;const output=raw?.output_tokens??raw?.completion_tokens;
  if(!Number.isInteger(input)||input<0||!Number.isInteger(output)||output<0)return {};
  let costUsd:number|undefined;
  try {const rate=JSON.parse(process.env.NEXDO_AI_PRICES_JSON??'{}')[model??''];if(rate&&Number.isFinite(rate.input)&&rate.input>=0&&Number.isFinite(rate.output)&&rate.output>=0)costUsd=(input*rate.input+output*rate.output)/1000000;} catch {/* Unconfigured prices remain unknown. */}
  return {inputTokens:input,outputTokens:output,costUsd:costUsd!==undefined&&Number.isFinite(costUsd)?costUsd:undefined};
 } catch {return {};} finally {clearTimeout(timer);void reader.cancel().catch(()=>{});}
}

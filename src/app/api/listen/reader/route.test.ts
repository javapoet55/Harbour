import { beforeEach,afterEach,it,vi,expect } from 'vitest';
import { POST } from './route';
import { splitText } from '@/lib/use-reader';

const mocks=vi.hoisted(()=>({read:vi.fn(),fetch:vi.fn(),take:vi.fn(),refund:vi.fn(),data:vi.fn()}));
vi.mock('@/server/auth',()=>({requireUser:async()=>({id:'owner'})}));
vi.mock('@/server/health/telemetry',()=>({healthRoute:(_:string,handler:unknown)=>handler,observedFetch:mocks.fetch}));
vi.mock('@/server/listen-discovery',()=>({discoveryData:mocks.data}));
vi.mock('@/server/listen-article',()=>({fetchArticle:mocks.read,ArticleError:class extends Error{}}));
vi.mock('@/server/ai-quota',()=>({takeAiQuota:mocks.take,refundAiQuota:mocks.refund,AiQuotaError:class extends Error{},aiQuotaResponse:vi.fn()}));
vi.mock('@/lib/http',()=>({jsonError:()=>Response.json({error:'Unexpected'},{status:500})}));
const id='a'.repeat(64);
const call=(mode:string,extra={})=>POST(new Request('https://example.org/api/listen/reader',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,mode,...extra})}));
beforeEach(()=>{
  vi.stubEnv('OPENAI_API_KEY','fixture');
  mocks.data.mockResolvedValue({saved:[],feeds:[{items:[{id,kind:'article',url:'https://example.org/source'}]}]});
  mocks.read.mockResolvedValue({text:'Article text'});
});
afterEach(()=>{vi.unstubAllEnvs();vi.resetAllMocks();});
it('rejects arbitrary URLs and unavailable picks before fetching',async()=>{
  expect((await call('article',{url:'https://example.org'})).status).toBe(400);
  expect((await call('article',{id:'b'.repeat(64)})).status).toBe(404);
  expect(mocks.read).not.toHaveBeenCalled();
});
it('delivers text only without voice or GPT requests',async()=>{
  const res=await call('article');
  expect(await res.json()).toEqual({text:'Article text',owner:'owner'});
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.take).not.toHaveBeenCalled();
});
it('generates a brief with a separate allowance',async()=>{
  mocks.fetch.mockResolvedValue(Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'Brief'}]}]}));
  expect(await (await call('brief')).json()).toMatchObject({text:'Brief'});
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
  expect(mocks.take.mock.calls[0][1]).toBe('listen_brief');
});
it('refunds failed quick briefs',async()=>{
  mocks.fetch.mockResolvedValue(new Response(null,{status:503}));
  expect((await call('brief')).status).toBe(502);
  expect(mocks.refund).toHaveBeenCalledOnce();
});
it('preserves long multilingual content across speech sections',()=>{
  const text='உங்கள் செய்திகள். Hello! 🕒 '.repeat(300);
  const parts=splitText(text,210);
  expect(parts.every(p=>p.length<=210)).toBe(true);
  expect(parts.join('').replace(/\s/g,'')).toBe(text.replace(/\s/g,''));
});

it('keeps local reading available while refusing an AI brief of restricted text', async () => {
  mocks.read.mockResolvedValue({text:'Election results'});
  expect((await call('article')).status).toBe(200);
  expect((await call('brief')).status).toBe(422);
  expect(mocks.take).not.toHaveBeenCalled();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

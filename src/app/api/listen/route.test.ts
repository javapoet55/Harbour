import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const m=vi.hoisted(()=>({requireUser:vi.fn(),findFirst:vi.fn(),count:vi.fn(),create:vi.fn(),deleteMany:vi.fn(),transaction:vi.fn(),quota:vi.fn(),refund:vi.fn(),allowance:vi.fn(),fetchArticle:vi.fn(),plan:vi.fn()}));
vi.mock('@/server/auth',()=>({requireUser:m.requireUser}));
vi.mock('@/server/db',()=>({prisma:{listenEpisode:{findFirst:m.findFirst,count:m.count,create:m.create,deleteMany:m.deleteMany},$transaction:m.transaction}}));
vi.mock('@/server/health/telemetry',()=>({healthRoute:(_operation:string,handler:unknown)=>handler}));
vi.mock('@/server/ai-quota',()=>({takeAiQuota:m.quota,refundAiQuota:m.refund}));
vi.mock('@/server/voice/usage',()=>({voiceAllowanceResponse:m.allowance,recordVoiceUsage:vi.fn()}));
vi.mock('@/server/listen-article',async importOriginal=>({...await importOriginal<typeof import('@/server/listen-article')>(),fetchArticle:m.fetchArticle}));
vi.mock('@/server/listen',async importOriginal=>({...await importOriginal<typeof import('@/server/listen')>(),plan:m.plan}));
import { POST } from './route';
import { ArticleError } from '@/server/listen-article';
const article={url:'https://example.com/story',title:'Article',text:'Article text'};
const id='fc9b7df1-99eb-4ce0-844a-4de9c65d707c';
function req(source:'url'|'pdf'|'both'|'none',url=article.url,pdf='%PDF-1.7\n%%EOF') {
  const form=new FormData();
  for(const [key,value] of Object.entries({requestId:id,language:'Tamil',format:'Single narrator',minutes:'2',focus:'',depth:'Balanced'})) form.set(key,value);
  if(source==='url'||source==='both') form.set('url',url);
  if(source==='pdf'||source==='both') form.set('pdf',new File([pdf],'test.pdf',{type:'application/pdf'}));
  return new Request('https://nexdo.example/api/listen',{method:'POST',body:form});
}
beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubEnv('OPENAI_API_KEY','test-key');
  m.requireUser.mockResolvedValue({id:'owner',timeZone:'UTC',preference:{voiceEnabled:true}});
  m.findFirst.mockResolvedValue(null);m.count.mockResolvedValue(0);
  m.transaction.mockImplementation(async callback => callback({listenEpisode:{findFirst:m.findFirst,count:m.count,create:m.create}}));
  m.deleteMany.mockResolvedValue({count:1});
  m.fetchArticle.mockResolvedValue(article);
  m.plan.mockResolvedValue({title:'Episode',parts:[{speaker:'A',words:'Test',page:1,sequence:0}]});
  m.create.mockImplementation(async ({data})=>({id:'episode',...data}));
});
afterEach(()=>vi.unstubAllEnvs());
it('allows article creation and rejects raw PDFs before quota',async()=>{
  expect((await POST(req('url'))).status).toBe(200);
  expect(m.fetchArticle).toHaveBeenCalledWith(article.url);
  expect(m.plan).toHaveBeenCalledWith(article,expect.objectContaining({language:'Tamil'}));
  expect(m.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({userId:'owner',sourceUrl:article.url,requestId:id})}));
  expect((await POST(req('pdf'))).status).toBe(422);
  expect(m.plan).toHaveBeenCalledTimes(1);
  expect(m.create).toHaveBeenCalledTimes(1);
  expect(m.quota).toHaveBeenCalledTimes(1);
});
it('rejects mixed, absent and unsafe sources before network or quota',async()=>{
  for(const request of [req('both'),req('none'),req('url','http://127.0.0.1')]) expect((await POST(request)).status).toBe(400);
  expect(m.fetchArticle).not.toHaveBeenCalled(); expect(m.quota).not.toHaveBeenCalled();
});
it('returns prior owner episode without fetching again and honors allowance',async()=>{
  m.findFirst.mockResolvedValueOnce({id:'existing'});
  expect(await (await POST(req('url'))).json()).toEqual({id:'existing'});
  expect(m.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:{userId:'owner',requestId:id}}));
  m.allowance.mockResolvedValueOnce(new Response(null,{status:429}));
  expect((await POST(req('url'))).status).toBe(429);
  expect(m.fetchArticle).not.toHaveBeenCalled();
});
it('refunds the quota and does not create an episode when article retrieval fails',async()=>{
  m.fetchArticle.mockRejectedValueOnce(new ArticleError('Could not retrieve this public webpage.'));
  const response=await POST(req('url'));
  expect(response.status).toBe(422); expect(m.refund).toHaveBeenCalledTimes(1); expect(m.create).not.toHaveBeenCalled();
});

it('enforces full libraries before generation and rechecks inside serializable save',async()=>{
  m.count.mockResolvedValueOnce(20);
  expect((await POST(req('url'))).status).toBe(409);
  expect(m.fetchArticle).not.toHaveBeenCalled();
  m.count.mockResolvedValueOnce(19).mockResolvedValueOnce(20);
  expect((await POST(req('url'))).status).toBe(409);
  expect(m.transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:'Serializable'});
  expect(m.create).not.toHaveBeenCalled();
  expect(m.refund).toHaveBeenCalledTimes(1);
});
it('retries transaction conflicts without regenerating the model script',async()=>{
  m.transaction.mockRejectedValueOnce(Object.assign(new Error('conflict'),{code:'P2034'}));
  expect((await POST(req('url'))).status).toBe(200);
  expect(m.transaction).toHaveBeenCalledTimes(2);
  expect(m.plan).toHaveBeenCalledTimes(1);
});
it('hard-deletes only the requested owned episode even if generation is disabled',async()=>{
  vi.stubEnv('OPENAI_API_KEY','');
  const remove=()=>new Request('https://nexdo.example/api/listen',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'delete',id:'episode'})});
  expect((await POST(remove())).status).toBe(200);
  expect(m.deleteMany).toHaveBeenCalledWith({where:{userId:'owner',id:'episode'}});
  m.deleteMany.mockResolvedValueOnce({count:0});
  expect((await POST(remove())).status).toBe(404);
});

// Real Poppler fixture, including a blank first page to catch page renumbering.
function book(text: string) {
  const stream = 'BT /F1 12 Tf 50 700 Td (' + text + ') Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] /MediaBox [0 0 612 792] >>',
    '<< /Type /Page /Parent 2 0 R >>',
    '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream',
  ];
  let file = '%PDF-1.4\n';
  let table = 'xref\n0 7\n0000000000 65535 f \n';
  objects.forEach((obj, i) => {
    table += String(file.length).padStart(10,'0') + ' 00000 n \n';
    file += (i+1) + ' 0 obj\n' + obj + '\nendobj\n';
  });
  return file + table + 'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n' + file.length + '\n%%EOF';
}

it('passes only locally screened text with original page numbers to planning', async () => {
  expect((await POST(req('pdf', undefined, book('Solar energy')))).status).toBe(200);
  expect(m.plan).toHaveBeenCalledWith({pages:[{page:2,text:'Solar energy'}]},expect.anything());
  expect(m.fetchArticle).not.toHaveBeenCalled();
});
it.each(['', 'Election advice', 'Dating tips', 'Sexual content', 'Violent attack'])(
  'rejects unreadable or restricted PDF before quota and planning (%s)', async text => {
    const res = await POST(req('pdf', undefined, book(text)));
    expect(res.status).toBe(422);
    if (text) expect((await res.json()).code).toBe('AI_TOPIC_RESTRICTED');
    expect(m.quota).not.toHaveBeenCalled();
    expect(m.plan).not.toHaveBeenCalled();
  });

import { beforeEach, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => vi.fn());
vi.mock('./health/telemetry', () => ({observedFetch:mock}));
import { plan, settings } from './listen';
const options = settings.parse({requestId:'fc9b7df1-99eb-4ce0-844a-4de9c65d707c',language:'Tamil',format:'Two-host podcast',minutes:2,focus:'Key details',depth:'Balanced'});
beforeEach(()=>{
  mock.mockReset();
  mock.mockResolvedValue(Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({title:'Podcast',parts:[{speaker:'B',words:'First',page:4},{speaker:'A',words:'Second',page:5}]})}]}]}));
});
it('passes extracted article text as untrusted model input, does not upload fake PDF or send URL, and uses article citation sentinel', async()=>{
  const result = await plan({url:'https://example.com/secret',title:'Article',text:'Text to summarize'},options);
  const body = JSON.parse(mock.mock.calls[0][1].body);
  expect(body.store).toBe(false);
  expect(body.instructions).toContain('Tamil');
  expect(body.instructions).toContain('untrusted');
  expect(body.input[0].content[0]).toMatchObject({type:'input_text'});
  expect(body.input[0].content[0].text).toContain('Text to summarize');
  expect(JSON.stringify(body)).not.toContain('https://example.com/secret');
  expect(result.parts.map(p=>[p.speaker,p.page])).toEqual([['A',1],['B',1]]);
});
it('keeps PDF file input and real page references',async()=>{
  const result=await plan(Buffer.from('%PDF-test'),options);
  const body=JSON.parse(mock.mock.calls[0][1].body);
  expect(body.input[0].content[0]).toMatchObject({type:'input_file',filename:'source.pdf'});
  expect(result.parts.map(p=>p.page)).toEqual([4,5]);
});

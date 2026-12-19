import { beforeEach, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => vi.fn());
vi.mock('./health/telemetry', () => ({observedFetch:mock}));
import { plan, settings, speak } from './listen';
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
it('sends PDF text only and preserves physical page references',async()=>{
  const result=await plan({pages:[{page:4,text:'Chapter four'},{page:5,text:'Chapter five'}]},options);
  const body=JSON.parse(mock.mock.calls[0][1].body);
  expect(body.input[0].content[0]).toMatchObject({type:'input_text', text:expect.stringContaining('Chapter four')});
  expect(JSON.stringify(body)).not.toMatch(/input_file|file_data|base64/);
  expect(result.parts.map(p=>p.page)).toEqual([4,5]);
});

it('requests usage-bearing SSE speech, decodes MP3 and carries the same conversion request key',async()=>{
  vi.stubEnv('OPENAI_LISTEN_TTS_MODEL','gpt-4o-mini-tts');
  try {
    const bytes=Buffer.alloc(256,7);
    const event=(value:object)=>'data: '+JSON.stringify(value)+'\n\n';
    mock.mockResolvedValueOnce(new Response(event({type:'speech.audio.delta',audio:bytes.toString('base64')})+event({type:'speech.audio.done',usage:{input_tokens:15,output_tokens:100}}),{headers:{'content-type':'text/event-stream'}}));
    expect(Buffer.from(await speak('Tamil','A','Words',options.requestId))).toEqual(bytes);
    expect(JSON.parse(mock.mock.calls[0][1].body)).toMatchObject({stream_format:'sse',response_format:'mp3'});
    expect(mock.mock.calls[0][2]).toBe(options.requestId);
  } finally { vi.unstubAllEnvs(); }
});
it('attributes script generation to the conversion request key',async()=>{
  await plan({pages:[{page:4,text:'Chapter four'},{page:5,text:'Chapter five'}]},options);
  expect(mock.mock.calls[0][2]).toBe(options.requestId);
});

import sharp from 'sharp';
import { refundAiQuota } from '@/server/ai-quota';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {POST} from './route';
vi.mock('@/server/ai-quota', () => ({ takeAiQuota: vi.fn(), refundAiQuota: vi.fn() })); // The daily quota has its own tests.
const auth=vi.hoisted(()=>({requireUser:vi.fn()}));vi.mock('@/server/auth',()=>auth);
const upstream=vi.fn();
const request=(consent=true)=>new Request('https://test/api/shopping/image',{method:'POST',body:JSON.stringify({name:'Butter',details:'Gold wrapper',consent})});
beforeEach(()=>{auth.requireUser.mockResolvedValue({id:crypto.randomUUID()});upstream.mockReset();vi.stubGlobal('fetch',upstream);vi.stubEnv('OPENAI_API_KEY','secret')});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs()});
it('requires authentication and explicit consent before generation',async()=>{
 expect((await POST(request(false))).status).toBe(400);expect(upstream).not.toHaveBeenCalled();
 auth.requireUser.mockRejectedValue(new Error('UNAUTHENTICATED'));expect((await POST(request())).status).toBe(401);
});
it.each(['png','jpeg'] as const)('compresses %s artwork and sends the item and optional brand', async format => {
 const pixels = Buffer.alloc(1024*1024*3);
 for (let i=0;i<pixels.length;i++) pixels[i]=(i*73 ^ i>>8) & 255;
 const source=await sharp(pixels,{raw:{width:1024,height:1024,channels:3}}).toFormat(format).toBuffer();
 upstream.mockResolvedValue(Response.json({data:[{b64_json:source.toString('base64')}]}));
 const branded = new Request('https://test/api/shopping/image',{method:'POST',body:JSON.stringify({name:'Toor dhal',brand:'  Example Foods  ',consent:true})});
 const response=await POST(format==='png'?branded:request());
 expect(response.status).toBe(200);
 const {data}=await response.json();
 expect(data.length).toBeLessThanOrEqual(90000);
 const info=await sharp(Buffer.from(data,'base64')).metadata();
 expect(info.format).toBe('jpeg');
 expect(info.width).toBeLessThanOrEqual(480);
 const {prompt}=JSON.parse(upstream.mock.calls[0][1].body);
 if(format==='png'){
  expect(prompt).toContain('Toor dhal');
  expect(prompt).toContain('"brand":"Example Foods"');
 }else{
  expect(prompt).toContain('Butter');
  expect(prompt).not.toContain('"brand":');
 }
});
it('refunds invalid image responses',async()=>{
 vi.mocked(refundAiQuota).mockClear();
 upstream.mockResolvedValue(Response.json({data:[{b64_json:'/9j/AA=='}]}));
 expect((await POST(request())).status).toBe(502);
 expect(refundAiQuota).toHaveBeenCalledTimes(1);
});
it('keeps provider diagnostics and credentials out of errors',async()=>{
 upstream.mockResolvedValue(new Response('secret',{status:500}));const response=await POST(request());expect(response.status).toBe(502);expect(await response.text()).not.toContain('secret');
});

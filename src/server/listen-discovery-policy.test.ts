import { expect,it } from 'vitest';
import { risingLinks,curate,canonicalUrl } from './listen-discovery-policy';
import { filterPicks,pickLabels,topics } from '@/lib/listen-discovery';
const url='https://open.spotify.com/episode/abcdef';
const item={url,title:'AI news',publisher:'Example',language:'English',publishedAt:'2026-12-15'};
const now=new Date('2026-12-15T05:00Z');
it('allows only cited direct links and collapses tracking variants',()=>{
  expect(curate([item],[],topics[0],now)).toEqual([]);
  expect(curate([item,{...item,url:url+'?utm_source=test'}],[url],topics[0],now)).toMatchObject([{kind:'audio',url}]);
});
it('rejects invalid dates, stale episodes, future episodes and unsafe hosts',()=>{
  for(const publishedAt of ['2026-12-01','2026-12-16','2026-12-99'])
    expect(curate([{...item,publishedAt}],[url],topics[0],now)).toEqual([]);
  for(const invalid of ['http://open.spotify.com/episode/a','https://open.spotify.com.example.com/episode/a','https://user@open.spotify.com/episode/a','javascript:alert(1)'])
    expect(canonicalUrl(invalid,topics[0].domains)).toBeNull();
});
it('caps editions and labels video separately',()=>{
  const rows=Array.from({length:12},(_,i)=>({...item,url:'https://www.youtube.com/watch?v='+i}));
  const picks=curate(rows,rows.map(r=>r.url),topics[0],now);
  expect(picks).toHaveLength(10);
  expect(picks[0].kind).toBe('video');
});

import { afterEach,vi } from 'vitest';
import { refreshDiscovery, requestFor } from './listen-discovery';
const fixtures=vi.hoisted(()=>({fetch:vi.fn(),findMany:vi.fn(),create:vi.fn(),update:vi.fn()}));
vi.mock('./health/telemetry',()=>({observedFetch:fixtures.fetch}));
vi.mock('./db',()=>({prisma:{listenDiscoveryRun:fixtures,listenDiscoveryLaunch:{deleteMany:vi.fn()}}}));
afterEach(()=>{vi.unstubAllEnvs();vi.resetAllMocks();});
function production(){
  vi.stubEnv('OPENAI_API_KEY','fixture');
  vi.stubEnv('NEXDO_LISTEN_DISCOVERY_ENABLED','true');
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID','ae671585-c210-4f49-b8f8-9047e9f38182');
}
it('skips paid work on a duplicate claim',async()=>{
  production();
  fixtures.findMany.mockResolvedValue([]);
  fixtures.create.mockRejectedValue({code:'P2002'});
  expect(await refreshDiscovery()).toEqual({status:'claimed'});
  expect(fixtures.fetch).not.toHaveBeenCalled();
});
it('does not issue a request after all 12 topics have been claimed',async()=>{
  production();
  fixtures.findMany.mockResolvedValue(topics.map(t=>({category:t.id,status:'FAILED'})));
  expect(await refreshDiscovery()).toEqual({status:'done'});
  expect(fixtures.fetch).not.toHaveBeenCalled();
});
it('stores source-backed picks and caps provider calls',async()=>{
  production();
  fixtures.findMany.mockResolvedValue([]);
  fixtures.create.mockResolvedValue({id:'claim'});
  fixtures.fetch.mockResolvedValue(Response.json({usage:{input_tokens:200,output_tokens:30},output:[
    {type:'web_search_call',action:{sources:[{url}]}},
    {type:'message',content:[{text:JSON.stringify({items:[{...item,publishedAt:new Date().toISOString().slice(0,10)}]})}]}
  ]}));
  expect(requestFor(topics[0],'2026-12-15')).toMatchObject({max_tool_calls:2,store:false});
  expect(await refreshDiscovery()).toEqual({status:'SUCCESS',count:1});
  expect(fixtures.fetch).toHaveBeenCalledTimes(1);
  expect(fixtures.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({searchCalls:1,inputTokens:200,outputTokens:30})}));
});

it('compares unique opens, excludes old activity and ranks growth',()=>{
  const rows=(itemId:string,hours:number,users:string)=>users.split('').map(userId=>({
    itemId,userId,createdAt:new Date(now.getTime()-hours*3600000)
  }));
  expect(risingLinks([...rows('a',1,'abc'),...rows('a',8,'ab'),...rows('b',2,'aaa'),
    ...rows('c',4,'abc'),...rows('d',1,'abcd'),...rows('d',14,'abc')],now.getTime())).toEqual(['d','c']);
});
it('keeps saved links across topics and does not reorder the original feed',()=>{
  const audio=curate([item],[url],topics[0],now)[0];
  const article={...audio,id:'article',kind:'article' as const,publishedAt:'2026-12-16'};
  const video={...audio,id:'video',kind:'video' as const};
  const picks=[audio,video,article];
  expect(filterPicks('Latest',picks,[],[])[0]).toEqual(article);
  expect(filterPicks('Listen Only',picks,[],[])).toEqual([audio,video]);
  expect(filterPicks('Trending',picks,[],['article','video'])).toEqual([article,video]);
  expect(filterPicks('Saved',[],[audio],[])).toEqual([audio]);
  expect(filterPicks('For You',picks,[],[])).toEqual([audio,video,article]);
});
it('gates badge claims, expires breaking and only selects one editorial pick',()=>{
  const original='https://openai.com/index/announcement';
  const picks=curate([{...item,official:true,durationMinutes:8,quality:4},
    {...item,url:original,official:true,quality:5,durationMinutes:99,significant:true}],[url,original],topics[0],now);
  expect(pickLabels(picks[0],[picks[0].id])).toEqual(['🔥 Trending','🎧 Audio','🕒 8 min']);
  expect(pickLabels(picks[1],[],'2026-12-15')).toEqual(['⚡ Breaking','✓ Official','⭐ Editor’s Pick']);
  expect(pickLabels(picks[1],[],'2026-12-16')).not.toContain('⚡ Breaking');
});

import {beforeEach,afterEach,expect,it,vi} from 'vitest';
let youtubePicks: typeof import('./youtube-picks').youtubePicks;
beforeEach(async()=>{vi.resetModules(); ({youtubePicks}=await import('./youtube-picks'));});
import {topics} from '@/lib/listen-discovery';

afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.useRealTimers();});
function row(n:number, hours:number, views=100000, likes=5000){
  return {id:String(n).padStart(11,'0'),snippet:{defaultAudioLanguage:'en-US',defaultLanguage:'en',title:'New products',channelTitle:'Technology',publishedAt:new Date(Date.now()-hours*3600000).toISOString(),liveBroadcastContent:'none'},
    status:{privacyStatus:'public',uploadStatus:'processed'},statistics:{viewCount:String(views),likeCount:String(likes)}};
}
function mock(rows:ReturnType<typeof row>[]){
  vi.stubEnv('YOUTUBE_API_KEY','test-secret');
  const fn=vi.fn(async(url:URL,options:RequestInit)=>{
    expect(url.href).not.toContain('test-secret');
    expect(options.headers).toMatchObject({'X-Goog-Api-Key':'test-secret'});
    return Response.json({items:url.pathname.endsWith('/search')?rows.map(v=>({id:{videoId:v.id}})):rows});
  });
  vi.stubGlobal('fetch',fn);
  return fn;
}
it('prioritizes recent public videos with likes and reuses the expanded results',async()=>{
  vi.useFakeTimers();
  const hidden=row(7,1); hidden.statistics.likeCount='';
  const priv=row(8,1);priv.status.privacyStatus='private';
  const fn=mock([row(1,72),row(2,1,10000,6000),row(3,73),row(4,-1),row(5,1,9999),row(6,1,1000000,499),hidden,priv,row(1,72)]);
  const load=()=>youtubePicks('tech');
  const [a,b]=await Promise.all([load(),load()]);
  expect(a).toEqual(b);
  expect(a.videos.map(v=>v.likes)).toEqual([6000,5000,5000]);
  const params=fn.mock.calls[0][0].searchParams;
  expect(params.get('q')).toBe('Technology');
  expect(params.get('order')).toBe('viewCount');
  expect(params.get('publishedAfter')).toBe(new Date(Date.now()-72*3600000).toISOString());
  vi.advanceTimersByTime(1000);
  expect((await load()).videos).toEqual(a.videos);
  expect(fn).toHaveBeenCalledTimes(10);
});
it('supports every topic and custom categories without sending a user ID',async()=>{
  const fn=mock([]);
  for(const t of topics) expect((await youtubePicks(t.id)).status).toBe('ready');
  await youtubePicks('custom:Pro basketball');
  expect(fn.mock.calls.at(-1)?.[0].searchParams.get('q')).toBe('Pro basketball');
  expect(fn.mock.calls).toHaveLength((topics.length+1)*5);
  for (const [url] of fn.mock.calls) expect(url.searchParams.get('relevanceLanguage')).toBe('en');
  await expect(youtubePicks('bad')).rejects.toThrow();
});
it('distinguishes configuration and upstream failures from empty results',async()=>{
  const fn=mock([]);
  vi.stubEnv('YOUTUBE_API_KEY','');
  expect((await youtubePicks('ai')).status).toBe('disabled');
  expect(fn).not.toHaveBeenCalled();
  vi.stubEnv('YOUTUBE_API_KEY','test-secret');
  fn.mockResolvedValueOnce(new Response(null,{status:403}));
  expect((await youtubePicks('ai')).status).toBe('unavailable');
});
it.each([['business','business earnings'],['startups','startup founder']])('keeps viral skits out of %s',async(category,query)=>{
  const skit=row(1,1,5000000,150000);
  skit.snippet.title='Business lessons #ComedyShorts';
  const analysis=row(2,10);
  analysis.snippet.title='Startup founder discusses business growth';
  const unrelated=row(3,2,600000,33000);
  unrelated.snippet.title='The future of food is scary!';
  const fn=mock(category==='business' ? [unrelated,skit,analysis] : [skit,analysis]);
  const result=await youtubePicks(category);
  expect(result.videos.map(v=>v.id)).toEqual([analysis.id]);
  const params=fn.mock.calls[0][0].searchParams;
  expect(params.get('q')).toContain(query);
  expect(params.get('order')).toBe('relevance');
});
it('requires English audio and rejects missing, unknown or conflicting language metadata',async()=>{
  const rows = ['en','en-GB','EN-us','hi','es','ta','und','','eng','enough','en','en'].map((language,i)=>{
    const v=row(i,2);
    v.snippet.defaultAudioLanguage=language;
    return v;
  });
  Reflect.deleteProperty(rows[10].snippet,'defaultAudioLanguage');
  Object.assign(rows[11].snippet,{defaultLanguage:'es'});
  const fn=mock(rows);
  expect((await youtubePicks('custom:Robotics')).videos.map(v=>v.id)).toEqual(rows.slice(0,3).map(v=>v.id));
  expect(fn.mock.calls[1][0].searchParams.get('fields')).toContain('defaultAudioLanguage');
});
it('rejects Hindi titles even with English metadata, missing text tags and mixed scripts', async()=>{
  const rows = ['SEBI सबको खुश कर दिया','News आज','AI news in Hindi','World Wants to Fight...Jab Kalki Aaenge','Missing language','US stocks rebound'].map((title,i)=>{
    const v=row(i,4);
    v.snippet.title=title;
    return v;
  });
  Reflect.deleteProperty(rows[4].snippet,'defaultLanguage');
  mock(rows);
  expect((await youtubePicks('markets')).videos.map(v=>v.title)).toEqual(['US stocks rebound']);
});
it('stops at 10 qualifying recent results without older lookups',async()=>{
  const fn=mock(Array.from({length:12},(_,i)=>row(i,1)));
  expect((await youtubePicks('sports')).videos).toHaveLength(10);
  expect(fn).toHaveBeenCalledTimes(2);
});
it('fills a custom topic with distinct older results only after counting eligible recent ones',async()=>{
  vi.useFakeTimers();
  const recent=Array.from({length:8},(_,i)=>row(i,12));
  const fn=mock([...recent,recent[0],row(9,96,500000,9999),row(10,240),row(11,800)]);
  const {videos}=await youtubePicks('custom:Pro basketball');
  expect(videos.map(v=>v.id)).toEqual([...recent.map(v=>v.id),row(9,96).id,row(10,240).id]);
  expect(fn).toHaveBeenCalledTimes(6);
  expect(fn.mock.calls[2][0].searchParams.get('publishedBefore')).toBe(fn.mock.calls[0][0].searchParams.get('publishedAfter'));
});
it('keeps available videos when the fallback hits quota and retries after five minutes',async()=>{
  vi.useFakeTimers();
  const fn=mock([row(1,12)]);
  const send=fn.getMockImplementation()!;
  fn.mockImplementationOnce(send).mockImplementationOnce(send).mockResolvedValueOnce(new Response(null,{status:403}));
  expect((await youtubePicks('science')).videos).toHaveLength(1);
  vi.advanceTimersByTime(301000);
  expect((await youtubePicks('science')).videos).toHaveLength(1);
  expect(fn.mock.calls.length).toBeGreaterThan(3);
});

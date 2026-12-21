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
import { discoveryWindow, refreshDiscovery, scheduledDiscovery, requestFor } from './listen-discovery';
const fixtures=vi.hoisted(()=>({count:vi.fn(),preferences:vi.fn(),fetch:vi.fn(),findMany:vi.fn(),findUnique:vi.fn(),updateMany:vi.fn(),create:vi.fn(),update:vi.fn()}));
vi.mock('./health/telemetry',()=>({observedFetch:fixtures.fetch}));
vi.mock('./db',()=>({prisma:{listenDiscoveryPreference:{findMany:fixtures.preferences},$transaction:(fn:(tx:unknown)=>unknown)=>fn({listenDiscoveryRun:fixtures}),listenDiscoveryRun:fixtures,listenDiscoveryLaunch:{deleteMany:vi.fn()}}}));
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.resetAllMocks();});
function production(){
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(null,{status:503})));
  vi.stubEnv('OPENAI_API_KEY','fixture');
  vi.stubEnv('NEXDO_LISTEN_DISCOVERY_ENABLED','true');
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID','ae671585-c210-4f49-b8f8-9047e9f38182');
}
it('allows only public RSS on Develop, even with an AI key',async()=>{
  production();
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID','87ef667d-83c1-4e44-b999-da36996d4cfd');
  fixtures.findMany.mockResolvedValue([]);
  fixtures.create.mockResolvedValue({id:'claim'});
  expect(await refreshDiscovery('ai')).toMatchObject({status:'EMPTY'});
  expect(fetch).toHaveBeenCalled();
  expect(fixtures.fetch).not.toHaveBeenCalled();
  expect(await refreshDiscovery('custom:cycling','member')).toEqual({status:'paused'});
  fixtures.findMany.mockResolvedValue(topics.map(t=>({category:t.id,status:'FAILED'})));
  expect(await scheduledDiscovery()).toEqual({status:'done'});
  expect(fixtures.preferences).not.toHaveBeenCalled();
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID','preview');
  expect(await refreshDiscovery('ai')).toEqual({status:'paused'});
});
it('does not schedule or manually refresh the retired category',async()=>{
  production();
  expect(topics.map(t=>t.id)).not.toContain('india');
  expect(validInterest('india')).toBe(false);
  fixtures.findMany.mockResolvedValue([]);
  expect(await refreshDiscovery('india')).toEqual({status:'done'});
  expect(fixtures.create).not.toHaveBeenCalled();
  expect(fixtures.fetch).not.toHaveBeenCalled();
});
it('skips paid work on a duplicate claim',async()=>{
  production();
  fixtures.findMany.mockResolvedValue([]);
  fixtures.create.mockRejectedValue({code:'P2002'});
  expect(await refreshDiscovery()).toEqual({status:'claimed'});
  expect(fixtures.fetch).not.toHaveBeenCalled();
});
it('does not issue a request after all active topics have been claimed',async()=>{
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
  expect(filterPicks('Trending',picks,[],['article','video'])).toEqual([article,video,audio]);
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

import { affinity, defaults, freshness, rank, rankingSchema, sameStory } from './listen-ranking';
import { attachStats } from './listen-youtube';
const sample={...item,kind:'audio' as const,id:'one',category:'ai'};
it('uses the exact freshness bands and expires cached recommendations after 72 hours',()=>{
  const at=Date.parse('2026-12-16T12:00Z');
  expect([0,6,12,24,48,72,72.01,96,168,-1].map(age=>freshness({
    publishedAt:'2026-12-16',publishedTime:new Date(at-age*3600000).toISOString()
  },at))).toEqual([100,95,90,70,45,45,0,0,0,0]);
  expect(rank([{...sample,publishedAt:'2026-12-12'}],defaults,at,[])).toEqual([]);
  expect(curate([{...item,publishedAt:'2026-12-11'}],[url],topics[0],now)).toEqual([]);
});
it('ranks first-party material, collapses similar coverage and enforces domain caps',()=>{
  const first={...sample,id:'a',title:'New satellite reaches Mars orbit',url:'https://nasa.gov/news/mars',official:true,kind:'article' as const};
  const duplicate={...sample,id:'b',title:'New satellite reaches Mars orbit today'};
  expect(sameStory(first,duplicate)).toBe(true);
  const list=[duplicate,first,...['one','two','three'].map(id=>({...sample,id,title:id}))];
  const result=rank(list,defaults,+now,[]);
  expect(result[0].id).toBe('a');
  expect(result.map(i=>i.id)).not.toContain('b');
  expect(result).toHaveLength(3);
  expect(rank(list,{...defaults,publisherLimit:1},+now,[])).toHaveLength(2);
  expect(rankingSchema.safeParse({...defaults,credibility:30}).success).toBe(false);
  expect(rankingSchema.safeParse({...defaults,publisherLimit:0}).success).toBe(false);
});
it('uses playback position and recent opens only with supplied account history',()=>{
  const history={saved:[],opened:new Set<string>(),played:[{title:'AI news',position:240,minutes:5,language:'English'}]};
  expect(affinity(sample,history)).toBeGreaterThan(affinity(sample));
  history.opened.add(sample.id);
  expect(affinity(sample,history)).toBeLessThan(affinity(sample));
});
it('batches public YouTube counts, caches them and tolerates outages',async()=>{
  vi.stubEnv('YOUTUBE_API_KEY','test');
  const send=vi.fn().mockResolvedValueOnce(Response.json({items:[{id:'abcdefghijk',statistics:{viewCount:'320',likeCount:'4'}}]})).mockRejectedValue(Error('offline'));
  vi.stubGlobal('fetch',send);
  try{
    const video={...sample,kind:'video' as const,url:'https://www.youtube.com/watch?v=abcdefghijk'};
    await attachStats([video]);
    await attachStats([video]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(video).toMatchObject({youtubeViews:'320',youtubeLikes:'4'});
    await expect(attachStats([{...video,url:'https://www.youtube.com/watch?v=xyzxyzxyzxy'}])).resolves.toBeUndefined();
  }finally{vi.unstubAllGlobals();}
});

import { dailyFeed } from './listen-discovery';
import { catalog } from '@/lib/listen-discovery';
it('keeps yesterday below today across midnight even when a previous pick scores higher',()=>{
  const at=Date.parse('2026-12-17T08:00:00Z');
  const pick=(id:string,time:string)=>({...sample,category:'markets',id,title:id,
    url:'https://'+id+'.com/story',publishedAt:time.slice(0,10),publishedTime:time});
  const older={...pick('wsj','2026-12-16T23:58:00Z'),significant:true,relevance:100};
  const today={...pick('bloomberg','2026-12-17T00:02:00Z'),relevance:80};
  const newest={...pick('reuters','2026-12-17T07:00:00Z'),relevance:1};
  const updated={...newest,kind:'article' as const,title:older.title,publishedTime:undefined};
  expect(rank([{...older,kind:'article' as const},updated],defaults,at,['wsj'],undefined,'daily')
    .map(i=>i.id)).toEqual(['reuters']);
  const runs=[{day:'2026-12-17',category:'markets',items:JSON.stringify([older,today,newest])}];
  for(const language of ['Any language','English']){
    const feed=dailyFeed('markets',runs,language,defaults,at,['wsj']);
    for(const rows of [feed.items,feed.views?.['For You']??feed.items,feed.views!.Latest!,feed.views!['Listen Only']!]){
      expect(rows.map(i=>i.id)).toEqual(['reuters','bloomberg','wsj']);
    }
    expect(feed.views!.Trending![0].id).toBe('wsj');
  }
});
it('combines editions, keeps the most recent day first and falls back without inventing trends',()=>{
  const at=Date.parse('2026-12-16T14:00Z');
  const row=(id:string,hours:number)=>({...sample,id,title:id,url:'https://reuters.com/news/'+id,
    publishedAt:new Date(at-hours*3600000).toISOString().slice(0,10),
    publishedTime:new Date(at-hours*3600000).toISOString()});
  const fresh={...row('fresh',2),kind:'article' as const,relevance:1};
  const older={...row('older',27),significant:true,relevance:100};
  const runs=[
    {day:'2026-12-16',category:'ai',items:JSON.stringify([fresh])},
    {day:'2026-12-15',category:'ai',items:JSON.stringify([older,fresh,row('expired',73)])},
    {day:'2026-12-15',category:'business',items:JSON.stringify([row('unrelated',20)])},
  ];
  const feed=dailyFeed('ai',runs,'Any language',defaults,at,[]);
  expect(feed.items.map(i=>i.id)).toEqual(['fresh','older']);
  expect(filterPicks('Trending',feed.items,[],[])).toEqual(feed.items);
  expect(pickLabels(feed.items[0],[])).not.toContain('🔥 Trending');
  expect(feed.views?.['Listen Only']?.map(i=>i.id)).toEqual(['older']);
  expect(feed.editionIds).toEqual(['fresh']);
});
it('selects latest, trending, podcasts and language before publisher caps',()=>{
  const article={...sample,id:'top',title:'Market earnings',significant:true,relevance:100,kind:'article' as const};
  const podcast={...sample,id:'audio',title:'Interview',relevance:2,publishedTime:'2026-12-15T04:00:00Z',language:'Tamil'};
  const runs=[{day:'2026-12-15',category:'ai',items:JSON.stringify([article,podcast])}];
  const feed=dailyFeed('ai',runs,'Any language',{...defaults,publisherLimit:1},+now,['audio']);
  expect(feed.items.map(i=>i.id)).toEqual(['top']);
  for(const view of ['Trending','Latest','Listen Only'] as const)
    expect(feed.views?.[view]?.map(i=>i.id)).toEqual(['audio']);
  expect(catalog(feed)).toHaveLength(2);
  const tamil=dailyFeed('ai',runs,'Tamil',{...defaults,publisherLimit:1},+now,[]);
  expect(tamil.views?.['For You']?.map(i=>i.id)).toEqual(['audio']);
});
it('manual refresh only claims the requested missing topic and never repeats a search within a window',async()=>{
  production();
  fixtures.findMany.mockResolvedValue([{category:'business',status:'SUCCESS'}]);
  expect(await refreshDiscovery('business')).toEqual({status:'done'});
  expect(fixtures.fetch).not.toHaveBeenCalled();
  fixtures.create.mockRejectedValue({code:'P2002'});
  expect(await refreshDiscovery('world')).toEqual({status:'claimed'});
  expect(fixtures.create).toHaveBeenCalledWith({data:{category:'world',day:expect.any(String),windowHour:expect.any(Number)}});
  expect(fixtures.fetch).not.toHaveBeenCalled();
});

it('uses four UTC windows and rolls over at midnight',()=>{
  for(const hour of [0,5,6,11,12,17,18,23]){
    const date=new Date(Date.UTC(2026,11,16,hour,59,59));
    expect(discoveryWindow(date)).toEqual({day:'2026-12-16',windowHour:hour-hour%6});
  }
  expect(discoveryWindow(new Date('2026-12-17T00:00:00Z'))).toEqual({day:'2026-12-17',windowHour:0});
});
it('schedules all active categories once per window even when manual refresh races the worker',async()=>{
  production();
  vi.useFakeTimers({toFake:['Date']});
  const claims=new Set<string>();
  fixtures.findMany.mockImplementation(({where})=>topics.filter(t=>claims.has(where.day+':'+where.windowHour+':'+t.id)).map(t=>({category:t.id})));
  fixtures.create.mockImplementation(({data})=>{
    const id=data.day+':'+data.windowHour+':'+data.category;
    if(claims.has(id))throw {code:'P2002'};
    claims.add(id);
    return {id};
  });
  fixtures.fetch.mockImplementation(async()=>Response.json({output:[]}));
  try{
    for(const hour of [0,6,12,18]){
      vi.setSystemTime(new Date(Date.UTC(2026,11,16,hour)));
      await Promise.all([refreshDiscovery(),refreshDiscovery(topics[0].id)]);
      for(let i=1;i<topics.length;i++)await refreshDiscovery();
      expect(await refreshDiscovery()).toEqual({status:'done'});
      expect(await refreshDiscovery('business')).toEqual({status:'done'});
      for(const t of topics)expect(claims.has('2026-12-16:'+hour+':'+t.id)).toBe(true);
    }
    expect(fixtures.fetch).toHaveBeenCalledTimes(4 * topics.length);
  }finally{vi.useRealTimers();}
});
it('keeps earlier stories from today, preferring updated metadata for repeated URLs',()=>{
  const runs=[{day:'2026-12-15',category:'ai',windowHour:6,completedAt:new Date('2026-12-15T06:10Z'),
    items:JSON.stringify([{...sample,title:'Updated title'}])},
    {day:'2026-12-15',category:'ai',windowHour:0,items:JSON.stringify([sample,{...sample,id:'two',title:'Other news'}])}];
  const feed=dailyFeed('ai',runs,'Any language',defaults,Date.parse('2026-12-15T09:00Z'),[]);
  expect(feed.editionIds).toEqual(['one','two']);
  expect(feed.items.find(i=>i.id==='one')?.title).toBe('Updated title');
  expect(feed.updatedAt).toBe('2026-12-15T06:10:00.000Z');
  expect(feed.windowHour).toBe(6);
});

it.each(['business','markets'])('searches and accepts fresh cited financial reporting for %s', id => {
  const topic=topics.find(t=>t.id===id)!;
  const request=requestFor(topic,'2026-12-15 05:00');
  for(const [host,path] of [['bloomberg.com','news/articles/2026-12-15/company'],['ft.com','content/company'],['nytimes.com','2026/12/15/business/company.html']]){
    expect(request.tools[0].filters.allowed_domains).toContain(host);
    expect(request.input).toContain(host);
    const article={...item,url:'https://www.'+host+'/'+path,publishedTime:'2026-12-15T04:00:00Z'};
    expect(curate([article],[article.url],topic,now)).toMatchObject([{url:article.url,kind:'article'}]);
    expect(curate([article],[],topic,now)).toEqual([]);
    expect(curate([{...article,publishedAt:'2026-12-12',publishedTime:'2026-12-12T04:59:59Z'}],[article.url],topic,now)).toEqual([]);
  }
  expect(request.tools[0].filters.allowed_domains).toContain('reuters.com');
  expect(requestFor(topics[0],'2026-12-15 05:00').input).not.toContain('bloomberg.com');
});

it.each(['world','tech'])('requests Google News and CNN World for %s and rejects landing pages', id => {
  const topic=topics.find(t=>t.id===id)!;
  const request=requestFor(topic,'2026-12-15 05:00');
  expect(request.tools[0].filters.allowed_domains).toEqual(expect.arrayContaining(['news.google.com','cnn.com']));
  expect(request.input).toContain('Google News');
  expect(request.input).toContain('CNN World');
  for (const url of ['https://edition.cnn.com/2026/12/15/world/story','https://news.google.com/read/ABC-123?hl=en','https://news.google.com/rss/articles/ABC_123']){
    expect(curate([{...item,url}],[url],topic,now)).toMatchObject([{url,kind:'article'}]);
    expect(curate([{...item,url}],[],topic,now)).toEqual([]);
  }
  for (const url of ['https://news.google.com/topics/ABC','https://news.google.com/rss/search?q=world','https://www.cnn.com/world','https://news.google.com.example.org/read/ABC'])
    expect(curate([{...item,url}],[url],topic,now)).toEqual([]);
});

it.each(['ai','tech'])('checks all ten first-party AI publishers for %s', id=>{
  const topic=topics.find(t=>t.id===id)!;
  const request=requestFor(topic,'2026-12-15 05:00');
  const posts=['openai.com/index/release','www.anthropic.com/news/claude','deepmind.google/blog/gemini',
    'blog.google/products/search/feature','blogs.microsoft.com/blog/2026/12/15/copilot','blogs.nvidia.com/blog/chips',
    'huggingface.co/blog/models','github.blog/changelog/2026-12-15-copilot','ai.meta.com/blog/research',
    'aws.amazon.com/blogs/machine-learning/new-model'];
  for(const [i,post] of posts.entries()){
    const url='https://'+post,domain=new URL(url).hostname.replace(/^www\./,'');
    expect(request.tools[0].filters.allowed_domains).toContain(domain);
    expect(request.input).toContain((i<8?'P0 ':'P1 ')+domain);
    expect(curate([{...item,url,official:true}],[url],topic,now)).toMatchObject([{url,official:true}]);
  }
  for(const url of ['https://huggingface.co/someone/model','https://aws.amazon.com/blogs/machine-learning/','https://blog.google/technology/ai/'])
    expect(curate([{...item,url}],[url],topic,now)).toEqual([]);
  const p0={...sample,id:'primary',title:'Claude agent',category:id,kind:'article' as const,url:'https://'+posts[1]};
  const p1={...p0,id:'other',title:'Open model',url:'https://'+posts[8],publishedTime:'2026-12-15T04:00:00Z'};
  expect(rank([p1,p0],defaults,+now,[])[0].id).toBe('primary');
  expect(rank([p1,p0],defaults,+now,[],undefined,'latest')[0].id).toBe('other');
});

import { parseSupplement, supplement } from './listen-supplement';
import { publisher } from './listen-ranking';

function rss(domain:string,n:number,hours=1,subject='AI industry'){
  return '<item><title>'+subject+' update'+n+' report'+n+' - Publisher '+n+'</title><link>https://news.google.com/rss/articles/story'+n+'?oc=5</link>'+
    '<pubDate>'+new Date(+now-hours*3600000).toUTCString()+'</pubDate><source url="https://'+domain+'">Publisher '+n+'</source></item>';
}
it.each(topics.map(t=>t.id))('can deliver ten different publishers for %s, including sparse Trending',async category=>{
  const topic=topics.find(t=>t.id===category)!;
  const domains=topic.domains.filter(d=>!['aws.amazon.com','huggingface.co','youtube.com','podcasts.apple.com','open.spotify.com','news.google.com'].includes(d));
  const xml=domains.map((domain,i)=>rss(domain,i,1,topic.label)).join('');
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(xml)));
  const batch=await supplement(topic,[],now);
  expect(new Set(batch.map(publisher)).size).toBe(10);
  const trends=[batch[7].id,batch[2].id];
  const runs=[{day:'2026-12-15',category,items:JSON.stringify(batch)}];
  const feed=dailyFeed(category,runs,'Any language',defaults,+now,trends);
  expect(feed.items).toHaveLength(10);
  expect(feed.views?.Latest).toHaveLength(10);
  const picks=filterPicks('Trending',feed.views!.Trending!,[],trends);
  expect(picks).toHaveLength(10);
  expect(picks.slice(0,2).map(i=>i.id)).toEqual(trends);
  expect(pickLabels(picks[2],trends)).not.toContain('🔥 Trending');
  expect(feed.views?.['Listen Only']).toEqual([]);
  expect(dailyFeed(category,runs,'Tamil',defaults,+now,trends).views?.['For You']).toEqual([]);
  await supplement(topic,batch,now);
  expect(fetch).toHaveBeenCalledTimes(2*Math.ceil(domains.length/5));
});
it('ignores expired, future, unapproved, forged and duplicate supplemental results',async()=>{
  const xml=rss('wired.com',1,73)+rss('wired.com',2,-1)+rss('wired.com.fake.org',3)+
    rss('wired.com',4).replace('news.google.com','news.google.com.example.org')+rss('wired.com',5);
  expect(parseSupplement(xml,topics[0],now).map(i=>i.title)).toEqual(['AI industry update5 report5']);
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(xml)));
  expect(await supplement(topics[0],[],now)).toHaveLength(1);
});
it('fills ten from fewer publishers without repeating a story or losing distinct publishers',()=>{
  const rows=Array.from({length:12},(_,i)=>({...sample,id:String(i),title:'Story '+i,kind:'article' as const,
    url:'https://'+(i<10?'wired.com':'theverge.com')+'/articles/'+i}));
  const feed=dailyFeed('ai',[{day:'2026-12-15',category:'ai',items:JSON.stringify([...rows,rows[0]])}],'Any language',defaults,+now,[]);
  expect(new Set(feed.items.map(i=>i.id)).size).toBe(10);
  expect(new Set(feed.items.map(publisher)).size).toBe(2);
});

it('repairs an existing sparse window without another paid search',async()=>{
  production();
  const topic=topics.find(t=>t.id==='business')!;
  const xml=topic.domains.slice(0,12).map((d,i)=>rss(d,i).replace(new Date(+now-3600000).toUTCString(),new Date(Date.now()-60000).toUTCString())).join('');
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(xml)));
  fixtures.findMany.mockResolvedValue([{id:'slot',category:'business',status:'SUCCESS',itemCount:1}]);
  fixtures.findUnique.mockResolvedValue({items:JSON.stringify([sample])});
  fixtures.updateMany.mockResolvedValue({count:1});
  expect(await refreshDiscovery('business')).toEqual({status:'SUCCESS',count:11});
  expect(await refreshDiscovery('business')).toEqual({status:'done'});
  expect(fixtures.fetch).not.toHaveBeenCalled();
  expect(fixtures.findUnique).toHaveBeenCalledTimes(1);
  expect(fixtures.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({itemCount:11})}));
});

it('replaces a full older edition with current picks without another paid call', async()=>{
  production();
  vi.useFakeTimers({toFake:['Date']});
  try {
    vi.setSystemTime(now);
    const topic=topics[0];
    const outlets=topic.domains.filter(d=>!['aws.amazon.com','huggingface.co'].includes(d));
    const old=parseSupplement(outlets.slice(0,10).map((domain,i)=>rss(domain,i,18)).join(''),topic,now);
    expect(old).toHaveLength(10);
    const xml=outlets.slice(0,10).map((domain,i)=>rss(domain,i+100)).join('');
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(xml)));
    fixtures.findMany.mockResolvedValue([{id:'full',category:'ai',status:'SUCCESS',itemCount:10,completedAt:new Date(+now-31*60000)}]);
    fixtures.findUnique.mockResolvedValue({items:JSON.stringify(old)});
    fixtures.updateMany.mockResolvedValue({count:1});
    expect(await refreshDiscovery('ai')).toEqual({status:'SUCCESS',count:10});
    const update=fixtures.updateMany.mock.calls[0][0];
    expect(update.where.items).toBe(JSON.stringify(old));
    expect(JSON.parse(update.data.items).map((i:typeof sample)=>i.publishedAt)).toEqual(Array(10).fill('2026-12-15'));
    expect(await refreshDiscovery('ai')).toEqual({status:'done'});
    expect(fixtures.fetch).not.toHaveBeenCalled();
    expect(fixtures.findUnique).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('keeps current reporting from a second story at the same outlet ahead of yesterday',()=>{
  const rows=Array.from({length:10},(_,n)=>({...sample,id:String(n),title:'Headline '+n,
    publishedAt:n<2?'2026-12-15':'2026-12-14',url:'https://'+(n<2?'wired':String(n))+'.com/post/'+n}));
  const result=rank([...rows,{...sample,title:'Other',publishedAt:'2026-12-14'}],defaults,+now,[],undefined,'daily',true);
  expect(result.slice(0,2).map(i=>i.publishedAt)).toEqual(['2026-12-15','2026-12-15']);
});

it('rejects unrelated AWS announcements, community pages and source indexes in AI RSS',()=>{
  const xml=rss('aws.amazon.com',1,1,'Amazon Aurora now supports savepoints')+
    rss('community.openai.com',2)+rss('techcrunch.com',3,1,'AI company profile')+
    rss('theverge.com',4,1,'AI agents gain new capabilities');
  expect(parseSupplement(xml,topics[0],now).map(i=>i.sourceDomain)).toEqual(['theverge.com']);
});

it.each([
  ['ai','huggingface.co','AI research hub – Datasets'],
  ['ai','aws.amazon.com','AI security tools marketplace listing'],
  ['world','reuters.com','Reuters | Breaking International News & Views'],
  ['education','chronicle.com','Ownership and Editorial Independence'],
  ['tech','brandstories.cnn.com','Global Challenges, Tech Solutions'],
  ['business','apnews.com','Approval for more homes in the West Bank'],
])('excludes irrelevant RSS results from %s even on approved domains',(category,domain,title)=>{
  const xml=rss(domain,1).replace('AI industry update1 report1',title);
  expect(parseSupplement(xml,topics.find(t=>t.id===category)!,now)).toEqual([]);
});

it('preserves the current edition and respects RSS throttling across categories', async()=>{
  vi.useFakeTimers({toFake:['Date']});
  try{
    vi.setSystemTime(now);
    const throttled=vi.fn(async()=>new Response(null,{status:429,headers:{'retry-after':'120'}}));
    vi.stubGlobal('fetch',throttled);
    expect(await supplement(topics[0],[sample],now)).toEqual([sample]);
    throttled.mockClear();
    vi.setSystemTime(+now+90000);
    expect(await supplement(topics[1],[],now)).toEqual([]);
    expect(throttled).not.toHaveBeenCalled();
    vi.setSystemTime(+now+121000);
    await supplement(topics[1],[],now);
    expect(throttled).toHaveBeenCalled();
  }finally{vi.useRealTimers();}
});

import {customTopic} from './custom-discovery';
import {interestError,normalizeLabel,validInterest} from '@/lib/custom-interests';

it('normalizes custom topics, rejects duplicates, restricted content and excess interests',()=>{
  expect(normalizeLabel('  Space   travel ')).toBe('Space travel');
  expect(validInterest('custom:Space travel')).toBe(true);
  expect(validInterest('custom:விண்வெளி')).toBe(true);
  for(const value of ['custom:', 'custom:Election results','custom:Business','custom:https://example.com', 'other', 'custom:'+'x'.repeat(61)])
    expect(validInterest(value)).toBe(false);
  expect(interestError('space Travel',['custom:Space travel'])).toBeTruthy();
  expect(interestError('Robotics',Array(5).fill('custom:Travel'))).toBeTruthy();
});

it('isolates private editions by account and applies the trusted news pipeline',()=>{
  const topic=customTopic('owner','custom:Space travel');
  expect(topic.id).not.toContain('Space');
  expect(topic.id).not.toEqual(customTopic('other','custom:Space travel').id);
  expect(topic.id).toEqual(customTopic('owner','custom:SPACE TRAVEL').id);
  expect(requestFor(topic,'2026-12-15').input).toContain('"Space travel"');
  expect(topic.domains.length).toBeLessThanOrEqual(100);
  const link='https://www.nasa.gov/news/launch';
  const pick={...item,title:'Space travel news',url:link};
  expect(curate([pick,pick],[link],topic,now)).toHaveLength(1);
  expect(curate([pick],[],topic,now)).toHaveLength(0);
  expect(curate([{...pick,publishedAt:'2026-12-10'}],[link],topic,now)).toHaveLength(0);
  expect(()=>customTopic('owner','custom:Election results')).toThrow();
});
it('does not pay twice for the same private interest in a six-hour window',async()=>{
  production();
  const topic=customTopic('owner','custom:Space travel');
  fixtures.findMany.mockResolvedValue([{category:topic.id,status:'SUCCESS',itemCount:5}]);
  expect(await refreshDiscovery('custom:Space travel','owner')).toEqual({status:'done'});
  expect(fixtures.fetch).not.toHaveBeenCalled();
});

it('refreshes saved custom interests after public categories using the same source and usage checks',async()=>{
  production();
  const label='custom:Space travel', topic=customTopic('owner',label);
  fixtures.findMany.mockResolvedValueOnce(topics.map(t=>({category:t.id,status:'SUCCESS',itemCount:10}))).mockResolvedValue([]);
  fixtures.preferences.mockResolvedValue([{userId:'owner',interests:JSON.stringify([label])}]);
  fixtures.count.mockResolvedValue(0);
  fixtures.create.mockResolvedValue({id:'private'});
  const link='https://www.nasa.gov/news/launch';
  fixtures.fetch.mockResolvedValue(Response.json({usage:{input_tokens:100,output_tokens:20},output:[
    {type:'web_search_call',action:{sources:[{url:link}]}},
    {type:'message',content:[{text:JSON.stringify({items:[{...item,url:link,title:'Space travel',publishedAt:new Date().toISOString().slice(0,10)}]})}]}
  ]}));
  expect(await scheduledDiscovery()).toEqual({status:'SUCCESS',count:1});
  expect(fixtures.create).toHaveBeenCalledWith({data:expect.objectContaining({category:topic.id})});
  expect(fixtures.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({inputTokens:100,searchCalls:1})}));
});
it('uses saved websites and keywords during the six-hour scheduled refresh',async()=>{
  production();
  const id='custom:Robotics', rule={id,urls:['https://nasa.gov/news'],keywords:['Rovers']};
  const topic=customTopic('member',id,rule);
  fixtures.findMany.mockResolvedValueOnce(topics.map(t=>({category:t.id,status:'SUCCESS',itemCount:10}))).mockResolvedValue([]);
  fixtures.preferences.mockResolvedValue([
    {userId:'obsolete',interests:JSON.stringify([id]),interestSources:'invalid'},
    {userId:'member',interests:JSON.stringify([id]),interestSources:JSON.stringify([rule])},
  ]);
  fixtures.count.mockResolvedValue(0);
  fixtures.create.mockResolvedValue({id:'worker'});
  fixtures.fetch.mockResolvedValue(Response.json({output:[{type:'message',content:[{text:'{"items":[]}'}]}]}));
  expect(await scheduledDiscovery()).toMatchObject({status:'EMPTY'});
  expect(fixtures.create).toHaveBeenCalledWith({data:expect.objectContaining({category:topic.id})});
  const request=JSON.parse(fixtures.fetch.mock.calls[0][1].body);
  expect(request.tools[0].filters.allowed_domains).toEqual(['nasa.gov']);
  expect(request.input).toContain('Rovers');
});
it('limits topic rotation to five paid custom searches per account and window',async()=>{
  production();
  fixtures.findMany.mockResolvedValue([]);
  fixtures.count.mockResolvedValue(5);
  expect(await refreshDiscovery('custom:Space travel','owner')).toEqual({status:'limit'});
  expect(fixtures.create).not.toHaveBeenCalled();
  expect(fixtures.fetch).not.toHaveBeenCalled();
});

it('uses a complete RSS edition without paid search',async()=>{
  production();
  vi.useFakeTimers({toFake:['Date']});
  try{
    vi.setSystemTime(+now+300000);
    const topic=topics.find(t=>t.id==='business')!;
    const xml=topic.domains.map((d,i)=>rss(d,i,1,'Business')).join('');
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(xml)));
    fixtures.findMany.mockResolvedValue([]);
    fixtures.create.mockResolvedValue({id:'rss'});
    expect(await refreshDiscovery(topic.id)).toMatchObject({status:'SUCCESS',count:10});
    expect(fixtures.fetch).not.toHaveBeenCalled();
    expect(fixtures.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({searchCalls:0,tokenCostUsd:0})}));
  }finally{vi.useRealTimers();}
});

import {isArticleListing} from './listen-supplement';
it('rejects listing pages from direct feeds, but keeps individual articles', () => {
  const listing = (title:string, path:string) => isArticleListing({kind:'article', title, url:'https://example.org'+path});
  expect(listing('Research articles', '/nature/research')).toBe(true);
  expect(listing('Stories by Michael Carroll', '/people/mc')).toBe(true);
  expect(listing('All about finance', '/authors/test/')).toBe(true);
  expect(listing('Research articles are changing', '/news/analysis')).toBe(false);
  expect(listing('A specific discovery', '/articles/new-study')).toBe(false);
});

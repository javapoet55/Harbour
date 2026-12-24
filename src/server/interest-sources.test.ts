import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/listen/discovery/route';
import { prisma } from './db';
import { sourceRules } from './interest-sources';
import { customTopic } from './custom-discovery';
import { allowedModelRequest } from './ai-preflight';
import { dailyFeed, requestFor } from './listen-discovery';
import { defaults } from './listen-ranking';
import { curate } from './listen-discovery-policy';
import { parseSupplement, supplement } from './listen-supplement';
import { topics } from '@/lib/listen-discovery';

const mock = vi.hoisted(() => ({ user: vi.fn(), search: vi.fn() }));
vi.mock('@/server/auth', () => ({ requireUser: mock.user }));
vi.mock('./health/telemetry', () => ({ healthRoute: (_: string, fn: unknown) => fn, observedFetch: mock.search }));
const owner = crypto.randomUUID(), other = crypto.randomUUID();
const id = 'custom:Space travel';
const rule = { id, urls: ['https://nasa.gov/news', 'https://youtube.com'], keywords: ['Artemis', 'Lunar lander'] };
const preferences = { action: 'interestSettings', interests: [...topics.map(t=>t.id), id],
  language: 'English', interestSources: [rule] };
const endpoint = 'https://nexdo.test/api/listen/discovery';
const post = (body: object) => POST(new Request(endpoint, {method:'POST',
  headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
const read = async () => (await GET(new Request(endpoint))).json();
const now = new Date();
const item = {url:'https://www.nasa.gov/news/artemis',title:'Artemis launch schedule announced',
  publisher:'NASA',language:'English',publishedAt:now.toISOString().slice(0,10)};
const video = {...item, url:'https://www.youtube.com/watch?v=abcdefghijk',title:'Lunar lander flight review'};
const topic = customTopic(owner, id, rule);
beforeAll(async()=>{
  for(const user of [owner,other])await prisma.user.create({data:{id:user,email:user+'@example.test',name:'Test',passwordHash:'unused'}});
  mock.user.mockResolvedValue({id:owner,timeZone:'UTC'});
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();mock.user.mockResolvedValue({id:owner,timeZone:'UTC'});});
afterAll(async()=>{
  await prisma.listenDiscoveryRun.deleteMany({where:{category:topic.id}});
  await prisma.user.deleteMany({where:{id:{in:[owner,other]}}});
});
it('normalizes sites and search phrases and isolates accounts and edited rules',()=>{
  expect(sourceRules.parse([{id,urls:['www.NASA.gov/news/'],keywords:[' Lunar   lander ']}]))
    .toEqual([{id,urls:['https://nasa.gov/news'],keywords:['Lunar lander']}]);
  expect(customTopic(other,id,rule).id).not.toBe(topic.id);
  expect(customTopic(owner,id,{...rule,keywords:['Mars']}).id).not.toBe(topic.id);
  expect(customTopic(owner,id,{...rule,urls:rule.urls.slice().reverse()}).id).toBe(topic.id);
  expect(customTopic(owner,'custom:Robotics',{...rule,id:'custom:Robotics'}).id).not.toContain('public:');
});
it.each(['file:///etc','http://127.1','https://[::1]','example.local','localhost','news.com:9000',
  'https://me:pass@site.org','site.org?token=value','site.org/#secret','news.com/../private','site.org/elections',
  'https://news.com/%2E%2e','javascript:hello','ftp://a.org'])('rejects inappropriate source %s',url=>{
  expect(sourceRules.safeParse([{id,urls:[url],keywords:[]}]).success).toBe(false);
});
it('screens query fields and protects the request template and tools',()=>{
  const stamp = '2026-12-20 14:00';
  const valid=(body:object)=>allowedModelRequest('/v1/responses',JSON.stringify(body));
  const payload=requestFor(topic,stamp);
  expect(valid(payload)).toBe(true);
  expect(valid(requestFor(customTopic(owner,id),stamp))).toBe(true);
  expect(valid({...payload,max_tool_calls:10})).toBe(false);
  expect(valid({...payload,input:payload.input+' unsafe'})).toBe(false);
  expect(valid({...payload,tools:[{type:'web_search'}]})).toBe(false);
  expect(valid(requestFor(customTopic(owner,id,{...rule,keywords:['Election campaign']}),stamp))).toBe(false);
  expect(payload.tools[0].filters.allowed_domains).toEqual(['nasa.gov','youtube.com']);
  expect(payload.input).not.toContain(owner);
});
it('accepts only recent cited links from the requested section matching a keyword',()=>{
  const rows=[item,video,item,{...item,url:'https://www.nasa.gov/newsroom/artemis'},
    {...item,url:'https://nasa.gov/news/other',title:'New solar observatory'},
    {...item,url:'https://nasa.gov/news/old',publishedAt:'2000-01-01'},
    {...item,url:'https://nasa.gov.unrelated.com/news/artemis'},
    {...item,url:'https://nasa.gov/news/not-cited'}];
  expect(curate(rows,rows.slice(0,-1).map(i=>i.url),topic,now).map(i=>i.kind)).toEqual(['video','article']);
});
it('keeps individual stories and rejects fantasy player-news lists, even in cached editions',()=>{
  const id='custom:Pro basketball';
  const sports=customTopic(owner,id,{id,urls:['https://espn.com'],keywords:['Bulls']});
  const story={...item,publisher:'ESPN',title:'Bulls win in overtime',url:'https://www.espn.com/nba/story/_/id/1234/bulls-win'};
  const listings=['playernews?leagueId=1','playernews/?leagueId=2'].map(path=>({
    ...story,url:'https://fantasy.espn.com/basketball/'+path
  }));
  const rows=[...listings,story];
  const result=curate(rows,rows.map(row=>row.url),sports,now);
  expect(result.map(row=>row.url)).toEqual([story.url]);
  const cached=rows.map((row,i)=>({...result[0],...row,id:String(i)}));
  const feed=dailyFeed(sports.id,[{category:sports.id,day:item.publishedAt,items:JSON.stringify(cached)}],
    'Any language',defaults,+now,[]);
  expect(feed.items.map(row=>row.url)).toEqual([story.url]);
  expect(feed.views?.Latest?.map(row=>row.url)).toEqual([story.url]);
});
it('applies keyword matching to RSS and keeps the media domains for keywords alone',()=>{
  const t=customTopic(owner,id,{...rule,urls:[]});
  expect(t.domains).toContain('youtube.com');
  const feed=(headline:string)=>'<item><title>'+headline+'</title><source url="https://www.nasa.gov">NASA</source><link>https://news.google.com/rss/articles/XYZ</link><pubDate>'+now.toUTCString()+'</pubDate></item>';
  expect(parseSupplement(feed('Lunar lander flies again')+feed('Space travel opens up tourism'),t,now)).toHaveLength(1);
});
it('limits website-only searches to the selected section and excludes its index', async()=>{
  const t=customTopic(owner,id,{id,urls:['https://nasa.gov/news'],keywords:[]});
  const rows=['https://nasa.gov/news','https://nasa.gov/news/','https://nasa.gov/newsroom/story',
    'https://science.nasa.gov/news/story','https://space.com/news/story'].map(url=>({...item,url}));
  expect(curate(rows,rows.map(r=>r.url),t,now).map(i=>i.url)).toEqual(['https://science.nasa.gov/news/story']);
  const fetchFeed=vi.fn();
  vi.stubGlobal('fetch',fetchFeed);
  expect(await supplement(t,[],now)).toEqual([]);
  expect(fetchFeed).not.toHaveBeenCalled();
});
it('scopes RSS queries to the subject, chosen site and keyword alternatives', async()=>{
  const t=customTopic(owner,id,{...rule,urls:['https://nasa.gov']});
  const fetchFeed=vi.fn(async(_url:URL)=>new Response('<rss/>'));
  vi.stubGlobal('fetch',fetchFeed);
  await supplement(t,[],now);
  expect(fetchFeed).toHaveBeenCalledTimes(1);
  const url=fetchFeed.mock.calls[0][0];
  expect(url.origin).toBe('https://news.google.com');
  expect(url.searchParams.get('q')).toBe('("Space travel" ("Artemis" OR "Lunar lander")) (site:nasa.gov) when:1d');
});
it('bounds custom slots separately and rejects duplicates, unrelated settings and restricted terms',async()=>{
  const labels=Array.from({length:6},(_,i)=>'custom:Topic '+i);
  for(const invalid of [
    {interests:labels}, {interests:[id,id]}, {interests:['ai']}, {interestSources:[rule,rule]},
    {interestSources:[{...rule,keywords:['elections']}]}, {interestSources:[{...rule,urls:['nasa.gov','www.nasa.gov']}]},
    {interestSources:[{...rule,keywords:['Space','space']}]}, {interestSources:[{...rule,keywords:labels.map((_,i)=>'word '+i).concat(labels.map((_,i)=>'term '+i))}]},
    {interestSources:[{...rule,urls:Array.from({length:11},(_,i)=>'site'+i+'.com')}]}
  ]) expect((await post({...preferences,...invalid})).status).toBe(400);
  const urls=Array.from({length:10},(_,i)=>'https://site'+i+'.com');
  expect((await post({...preferences,interestSources:[{...rule,urls}]})).status).toBe(200);
  expect((await read()).interestSources[0].urls).toEqual(urls);
  expect((await post({...preferences,interests:[...topics.map(t=>t.id),...labels.slice(0,5)],interestSources:[]})).status).toBe(200);
});
it('persists, refreshes, ranks, deduplicates and removes settings with old-client compatibility',async()=>{
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID','87ef667d-83c1-4e44-b999-da36996d4cfd');
  vi.stubEnv('OPENAI_API_KEY','fixture');
  vi.stubEnv('NEXDO_LISTEN_CUSTOM_SEARCH_DEV','true');
  vi.stubEnv('NEXDO_LISTEN_DISCOVERY_ENABLED','true');
  vi.stubEnv('YOUTUBE_API_KEY','');
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(null,{status:503})));
  const save={...preferences,interests:[id]};
  expect((await post(save)).status).toBe(200);
  expect((await read()).interestSources).toEqual([rule]);
  mock.search.mockResolvedValueOnce(Response.json({usage:{input_tokens:50,output_tokens:30},output:[
    {type:'web_search_call',action:{sources:[{url:item.url},{url:video.url}]}},
    {type:'message',content:[{text:JSON.stringify({items:[item,video,item]})}]}
  ]}));
  const refresh=()=>post({action:'refresh',category:id});
  expect(await (await refresh()).json()).toMatchObject({status:'SUCCESS',count:2});
  expect((await refresh()).status).toBe(200);
  expect(mock.search).toHaveBeenCalledTimes(1);
  expect(allowedModelRequest('/v1/responses',mock.search.mock.calls[0][1].body)).toBe(true);
  const feed=(await read()).feeds.find((row:{category:string})=>row.category===id);
  expect(feed.items).toHaveLength(2);
  expect(feed.views['Listen Only']).toMatchObject([{kind:'video'}]);
  mock.user.mockResolvedValue({id:other,timeZone:'UTC'});
  expect((await refresh()).status).toBe(400);
  expect((await read()).interestSources).toEqual([]);
  mock.user.mockResolvedValue({id:owner,timeZone:'UTC'});
  const legacy={action:'preferences',interests:['ai'],language:'Spanish'};
  expect((await post(legacy)).status).toBe(200);
  expect((await read()).interestSources).toEqual([rule]);
  await post({...save,interestSources:[{...rule,keywords:['Rovers']}]});
  expect((await read()).feeds.find((row:{category:string})=>row.category===id).items).toEqual([]);
  await post({...legacy,customEditor:true});
  expect((await read()).interestSources).toEqual([]);
});

it('retires India politics for new accounts, legacy accounts and older clients', async () => {
  mock.user.mockResolvedValue({id:other,timeZone:'UTC'});
  const defaults = ['ai','business','tech'];
  expect((await read()).interests).toEqual(defaults);
  await prisma.listenDiscoveryPreference.create({data:{
    userId:other,language:'English',interests:JSON.stringify(['india','sports',id]),
  }});
  const legacy = await read();
  expect(legacy.interests).toEqual(['sports',id]);
  expect(legacy.feeds.map((feed:{category:string})=>feed.category)).not.toContain('india');
  expect((await post({action:'refresh',category:'india'})).status).toBe(400);
  await prisma.listenDiscoveryPreference.update({where:{userId:other},data:{interests:'["india"]'}});
  expect((await read()).interests).toEqual(defaults);
  expect((await post({action:'preferences',interests:['india','tech'],language:'English'})).status).toBe(200);
  expect((await read()).interests).toEqual(['tech']);
});

it('uses only the signed-in owner’s saved rules for custom YouTube searches',async()=>{
  vi.stubEnv('YOUTUBE_API_KEY','mock-key');
  const search=vi.fn(async(url:URL)=>Response.json({items:[],kind:url.pathname}));
  vi.stubGlobal('fetch',search);
  expect((await post(preferences)).status).toBe(200);
  const request={action:'videos',category:id};
  const result=await (await post(request)).json();
  expect(result.selection).toMatchObject({keywords:2,websites:2});
  expect(search.mock.calls[0][0].searchParams.get('q')).toContain('Artemis|Lunar lander|nasa news');
  search.mockClear();
  mock.user.mockResolvedValue({id:other,timeZone:'UTC'});
  expect((await post(request)).status).toBe(400);
  expect(search).not.toHaveBeenCalled();
});

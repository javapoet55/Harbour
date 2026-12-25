import {beforeEach,afterEach,expect,it,vi} from 'vitest';
let youtubePicks: typeof import('./youtube-picks').youtubePicks;
beforeEach(async()=>{vi.resetModules(); ({youtubePicks}=await import('./youtube-picks'));});
import {topics} from '@/lib/listen-discovery';

afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.useRealTimers();});
function row(n:number, hours:number, views=100000, likes=5000){
  return {id:String(n).padStart(11,'0'),snippet:{defaultAudioLanguage:'en-US',defaultLanguage:'en',title:'New products',channelTitle:'Technology '+n,publishedAt:new Date(Date.now()-hours*3600000).toISOString(),liveBroadcastContent:'none'},
    status:{privacyStatus:'public',uploadStatus:'processed'},statistics:{viewCount:String(views),likeCount:String(likes)}};
}
function mock(rows:ReturnType<typeof row>[]){
  vi.stubEnv('YOUTUBE_API_KEY','test-secret');
  const fn=vi.fn(async(url:URL,options:RequestInit)=>{
    expect(url.href).not.toContain('test-secret');
    expect(options.headers).toMatchObject({'X-Goog-Api-Key':'test-secret'});
    return Response.json({items:url.pathname.endsWith('/search')?rows.map(v=>({id:{videoId:v.id}})):rows.map(v=>({...v,snippet:{channelId:'test-'+v.id,...v.snippet}}))});
  });
  vi.stubGlobal('fetch',fn);
  return fn;
}
it('prioritizes recent public videos with likes and reuses the expanded results',async()=>{
  vi.useFakeTimers();
  const hidden=row(7,1); hidden.statistics.likeCount='';
  const priv=row(8,1);priv.status.privacyStatus='private';
  const fn=mock([row(1,72),row(2,1,10000,6000),row(3,73),row(4,-1),row(5,1,9999),row(6,1,1000000,499),hidden,priv,row(1,72)]);
  const load=()=>youtubePicks('science');
  const [a,b]=await Promise.all([load(),load()]);
  expect(a).toEqual(b);
  expect(a.videos.map(v=>v.id)).toEqual([1,3,2].map(n=>row(n,1).id));
  const params=fn.mock.calls[0][0].searchParams;
  expect(params.get('q')).toBe('Science');
  expect(params.get('order')).toBe('viewCount');
  expect(params.get('publishedAfter')).toBe(new Date(Date.now()-72*3600000).toISOString());
  vi.advanceTimersByTime(1000);
  expect((await load()).videos).toEqual(a.videos);
  expect(fn.mock.calls.filter(([url])=>!url.pathname.endsWith('/channels'))).toHaveLength(10);
  expect(fn.mock.calls.some(([url])=>url.pathname.endsWith('/channels'))).toBe(true);
});
it('supports every topic and custom categories without sending a user ID',async()=>{
  const fn=mock([]);
  for(const t of topics.filter(t=>!['ai','tech'].includes(t.id))) expect((await youtubePicks(t.id)).status).toBe('ready');
  await youtubePicks('custom:Pro basketball');
  expect(fn.mock.calls.at(-1)?.[0].searchParams.get('q')).toBe('Pro basketball');
  const searches=fn.mock.calls.filter(([url])=>url.pathname.endsWith('/search'));
  expect(searches).toHaveLength((topics.length-1)*5 + 8); // Additional health queries
  for (const [url] of searches) expect(url.searchParams.get('relevanceLanguage')).toBe('en');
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
  expect(videos.map(v=>v.id)).toEqual([row(9,96).id,...recent.map(v=>v.id),row(10,240).id]);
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

const aiHosts = ['UCwAnu01qlnVg1Ai2AbtTMaA','UCC-lyoTfSrcJzA1ab3APAgw','UCR9j1jqqB5Rse69wjUnbYwA','UC_x36zCEGilGpB1m-V4gmjg','UCbo-KbSjJDG6JWQ_MTZ_rNA','UCui4jxDaMb53Gdh-AZUTPAg','UChpleBmo18P08aKCIgti38g',
  'UCcIXc5mJsHVYTZR1maL5l9w','UCHhYXsLBEVVnbvsq57n1MTQ','UCPGrgwfbkjTIgPoOh2q1BAg','UCMwVTLZIRRUyyVrkjDpn4pA','UCPsOEI7VUdlJ1k8LtyUQ51Q','UC2ojq-nuP8ceeHqiroeKhBA','UCPjNBjflYl0-HQtUvOx0Ibw','UCrWUuwQOvfBYi0JQzigbr_g'];
const financeHosts = ['UCV6KDgJskWaEckne5aPA0aQ','UC3F3zZFiRElw2GLwzndp05A','UCLe_q9axMaeTbjN0hy1Z9xA','UCGy7SkBjcIAgTiwkXEtPnYg','UCdlNK1xcy-Sn8liq7feNxWw','UCUvvj5lwue7PspotMDjk5UA',
  'UCFBpVaKCC0ajGps1vf0AgBg','UCQglaVhGOBI0BR5S6IJnQPg','UCBayuhgYpKNbhJxfExYkPfA','UCMSYZVlQmyG8_2MkIKzg0kw','UCbLhGKVY-bJPcawebgtNfbw','UCrTFPf6rq5OUSWb7ILW9trg','UCPa0bvFsR1mbBpk5mIPFGLA','UC3mjMoJuFnjYRBLon_6njbQ','UCoSw1rKMkCbwzKpkC0OjRKA'];
const entertainmentHosts = ['UCWOA1ZGywLbqmigxE4Qlvuw','UCz1GPotHecuLngiLuY739QQ','UCvC4D8onUfXzvjTOM-dBfEA','UCftwRNsjfRo08xYE31tkiyw','UCaWd5_7JhbQBe4dknZhsHJg','UCa6vGFO9ty8v5KZJXQxdhaw',
  'UCi8e0iOVk1fEOogdfu4YgfA','UC3sznuotAs2ohg_U__Jzj_Q','UCjmJDM5pRKbUlVIzDYYWb6g','UCq0OueAsdxH6b8nyAspwViw','UCQJWtTnAHhEG5w4uN0udnUQ','UC2iUwfYi_1FCGGqhOUNx-iA',
  'UCYUQQgogVeQY8cMQamhHJcg','UCdtXPiqI2cLorKaPrfpKc4g','UCiKGMZZmZXK-RpbKJGXgH3Q','UC5hX0jtOEAobccb2dvSnYbw','UCjDsbbzHgTrGc4Ff26TJtsA'];
function creatorsMock(rows:ReturnType<typeof row>[], hosts=aiHosts) {
  vi.stubEnv('YOUTUBE_API_KEY','test-secret');
  const channelIds = new Set<string>();
  const details:string[] = [];
  vi.stubGlobal('fetch',vi.fn(async(url:URL)=>{
    const p=url.searchParams;
    if(url.pathname.endsWith('/channels')){
      const ids=p.get('id')!.split(',');
      ids.forEach(id=>channelIds.add(id));
      return Response.json({items:ids.reverse().map(id=>({id,contentDetails:{relatedPlaylists:{uploads:id}}}))});
    }
    if(url.pathname.endsWith('/playlistItems')){
      const items=rows.filter((_,i)=>p.get('playlistId')===hosts[i%hosts.length])
        .map(v=>({contentDetails:{videoId:v.id,videoPublishedAt:v.snippet.publishedAt}}));
      return Response.json({items});
    }
    if(!url.pathname.endsWith('/videos')) throw Error('Unexpected discovery path');
    const ids=p.get('id')!.split(',');
    details.push(...ids);
    return Response.json({items:rows.map((v,i)=>({...v,snippet:{channelId:hosts[i%hosts.length],...v.snippet}}))
      .filter(v=>ids.includes(v.id))});
  }));
  return {channelIds,details};
}
it('shares all 25 creators across AI and tech, ranking recent uploads by views, not likes',async()=>{
  vi.useFakeTimers();
  const rows=Array.from({length:12},(_,i)=>row(i,72,10000+i,1200-i));
  const {channelIds,details}=creatorsMock([...rows,row(15,73,900000)]);
  const [ai,tech]=await Promise.all([youtubePicks('ai'),youtubePicks('tech')]);
  expect(ai).toEqual(tech);
  expect(channelIds.size).toBe(25);
  expect(channelIds.has('UCDSn4Ql7fuyjxsSNOws81iQ')).toBe(true);
  expect(details).toHaveLength(12);
  expect(ai.videos.map(v=>v.id)).toEqual(rows.slice(2).reverse().map(v=>v.id));
});
it('only fills vacant slots from older windows and rejects unrelated channels and non-English audio',async()=>{
  const rows=Array.from({length:9},(_,i)=>row(i,2,20000+i));
  const wrong=row(20,1,2000000);
  Object.assign(wrong.snippet,{channelId:'unlisted'});
  const hindi=row(21,1,3000000);
  hindi.snippet.defaultAudioLanguage='hi';
  const older=row(23,120,18000);
  creatorsMock([...rows,wrong,hindi,older,row(24,200,5000000),row(25,96,17000)]);
  const {videos}=await youtubePicks('tech');
  expect(videos.map(v=>v.id)).toEqual([...rows.reverse(),older].map(v=>v.id));
});

it('isolates Money & Finance from AI, taking only the ten most viewed recent eligible uploads',async()=>{
  vi.useFakeTimers();
  const rows=Array.from({length:14},(_,i)=>row(i,72,20000+i,9000-i));
  const {channelIds,details}=creatorsMock([...rows,row(20,73,900000)],financeHosts);
  const result=await youtubePicks('money');
  expect(channelIds.size).toBe(25);
  expect(channelIds.has('UC7eBNeDW1GQf2NJQ6G6gAxw')).toBe(true);
  expect(channelIds.has('UCwAnu01qlnVg1Ai2AbtTMaA')).toBe(false);
  expect(details).toHaveLength(14);
  expect(result.videos.map(v=>v.id)).toEqual(rows.slice(4).reverse().map(v=>v.id));
  expect((await youtubePicks('ai')).videos).toEqual([]);
  expect(await youtubePicks('money')).toEqual(result);
});
it('retains recent finance picks and expands only for the missing English slots',async()=>{
  const rows=Array.from({length:9},(_,i)=>row(i,1,50000+i));
  const foreign=row(15,1,999999);
  foreign.snippet.defaultAudioLanguage='hi';
  const older=row(16,96,100000);
  const {details}=creatorsMock([...rows,foreign,older,row(17,200,999999)],financeHosts);
  const result=await youtubePicks('money');
  expect(result.videos.map(v=>v.id)).toEqual([older,...rows.reverse()].map(v=>v.id));
  expect(details).not.toContain(row(17,200).id);
});

it('selects the most viewed ten English entertainment uploads from the requested lineup',async()=>{
  vi.useFakeTimers();
  const recent=Array.from({length:12},(_,i)=>row(i,72,100000+i,2000-i));
  const dubbed=row(13,1,999999);
  dubbed.snippet.defaultAudioLanguage='hi';
  const outsider=row(14,1,900000);
  Object.assign(outsider.snippet,{channelId:'UCwAnu01qlnVg1Ai2AbtTMaA'});
  const {channelIds,details}=creatorsMock([...recent,dubbed,outsider,row(15,73,999999)],entertainmentHosts);
  const result=await youtubePicks('entertainment');
  expect(channelIds).toEqual(new Set([
    'UCWOA1ZGywLbqmigxE4Qlvuw','UCaWd5_7JhbQBe4dknZhsHJg','UCvC4D8onUfXzvjTOM-dBfEA','UCa6vGFO9ty8v5KZJXQxdhaw','UCi8e0iOVk1fEOogdfu4YgfA',
    'UC3sznuotAs2ohg_U__Jzj_Q','UCjmJDM5pRKbUlVIzDYYWb6g','UCq0OueAsdxH6b8nyAspwViw','UCQJWtTnAHhEG5w4uN0udnUQ','UC2iUwfYi_1FCGGqhOUNx-iA',
    'UCYUQQgogVeQY8cMQamhHJcg','UCdtXPiqI2cLorKaPrfpKc4g','UCiKGMZZmZXK-RpbKJGXgH3Q','UCDiFRMQWpcp8_KD4vwIVicw','UCOpcACMWblDls9Z6GERVi1A',
    'UCjDsbbzHgTrGc4Ff26TJtsA','UCIsbLox_y9dCIMLd8tdC6qg','UCftwRNsjfRo08xYE31tkiyw','UCSJPFQdZwrOutnmSFYtbstA','UC7yRILFFJ2QZCykymr8LPwA',
    'UC7v3-2K1N84V67IF-WTRG-Q','UCCqEeDAUf4Mg0GgEN658tkA','UCq3hT5JPPKy87JGbDls_5BQ','UC5hX0jtOEAobccb2dvSnYbw','UCz1GPotHecuLngiLuY739QQ'
  ]));
  expect(details).toHaveLength(14);
  expect(result.videos.map(v=>v.id)).toEqual(recent.slice(2).reverse().map(v=>v.id));
  expect((await youtubePicks('money')).videos).toEqual([]);
});
it('only expands entertainment when needed and keeps all nine recent qualifiers',async()=>{
  const recent=Array.from({length:9},(_,i)=>row(i,10,20000+i));
  const older=row(10,96,80000);
  const {details}=creatorsMock([...recent,older,row(11,100,60000),row(12,200,999999)],entertainmentHosts);
  const result=await youtubePicks('entertainment');
  expect(result.videos.map(v=>v.id)).toEqual([older,...recent.reverse()].map(v=>v.id));
  expect(details).not.toContain(row(12,200).id);
});

it.each([9,12])('checks all 25 news channels, exhausting recent pages before fallback with %i recent picks',async n=>{
  vi.useFakeTimers();
  vi.stubEnv('YOUTUBE_API_KEY','test-secret');
  const bbc='UC16niRr50-MSBwiO3YDb3RA', france='UCQfwfsi5VrQ8yKZ-UWmAEFg';
  const recent=Array.from({length:n},(_,i)=>row(i,72,50000+i,3000-i));
  const older=row(20,96,40000), foreign=row(21,1,999999), outsider=row(22,1,999998);
  foreign.snippet.defaultAudioLanguage='hi';
  const all=[...recent,older,foreign,outsider];
  const publishers = new Map<string,string>();
  const channels=new Set<string>(), fetched=new Set<string>();
  vi.stubGlobal('fetch',vi.fn(async(url:URL)=>{
    const params=url.searchParams;
    if(url.pathname.endsWith('/channels')){
      const ids=params.get('id')!.split(',');
      const others=ids.filter(id=>id!==bbc && id!==france);
      recent.forEach((v,i)=>publishers.set(v.id,i===n-1?bbc:others[i]));
      publishers.set(older.id,others[n]);
      return Response.json({items:ids.reverse().map(id=>({id,contentDetails:{relatedPlaylists:{uploads:id}}}))});
    }
    if(url.pathname.endsWith('/playlistItems')){
      const id=params.get('playlistId')!;
      channels.add(id);
      const page=params.get('pageToken');
      const rows=id===bbc&&!page?[]:id===france?[foreign,outsider]:all.filter(v=>publishers.get(v.id)===id);
      return Response.json({nextPageToken:id===bbc&&!page?'next':undefined,
        items:rows.map(v=>({contentDetails:{videoId:v.id,videoPublishedAt:v.snippet.publishedAt}}))});
    }
    const ids=params.get('id')!.split(',');
    ids.forEach(id=>fetched.add(id));
    return Response.json({items:all.filter(v=>ids.includes(v.id)).map(v=>({...v,
      snippet:{...v.snippet,channelId:v===outsider?'other':v===foreign?france:publishers.get(v.id)}}))});
  }));
  const result=await youtubePicks('news');
  expect(channels.size).toBe(25);
  expect(channels.has(france)).toBe(true);
  expect(fetched.has(older.id)).toBe(n<10);
  expect(result.videos.map(v=>v.id)).toEqual([...recent.reverse(),older].slice(0,10).map(v=>v.id));
});

it('shows the latest eligible Caleb Hammer upload even if older ones have more views',async()=>{
  const old=row(1,30,788480), latest=row(2,24,545171), dubbed=row(3,2,999999);
  dubbed.snippet.defaultAudioLanguage='hi';
  const archive=row(4,80,3000000);
  for(const v of [old,latest,dubbed,archive]) v.snippet.channelTitle='Caleb Hammer';
  creatorsMock([old,latest,dubbed,archive],['UCLe_q9axMaeTbjN0hy1Z9xA']);
  expect((await youtubePicks('money')).videos.map(v=>v.id)).toEqual([latest.id]);
});
it('fills ten distinct publishers after deduplication without repeating a channel in fallback',async()=>{
  const rows=Array.from({length:9},(_,i)=>row(i,8,50000+i));
  const older=row(12,74,20000);
  creatorsMock([...rows,row(10,40,990000),row(11,73,999999),older],
    [...financeHosts.slice(0,9),financeHosts[0],financeHosts[1],financeHosts[9]]);
  const {videos}=await youtubePicks('money');
  expect(videos.map(v=>v.id)).toEqual([...rows.reverse(),older].map(v=>v.id));
});
it('keeps a single newest upload for matching creator names or IDs in custom searches',async()=>{
  const rows=[row(1,24),row(2,2),row(3,8),row(4,96)];
  rows[0].snippet.channelTitle='NEWS  room';
  rows[1].snippet.channelTitle='News Room';
  for(const v of rows.slice(1)) Object.assign(v.snippet,{channelId:'channel'});
  mock(rows);
  expect((await youtubePicks('custom:Robotics')).videos.map(v=>v.id)).toEqual([rows[1].id]);
});

it('checks a second search page for missing creators before going older',async()=>{
  const rows=Array.from({length:11},(_,i)=>row(i,i===9?2:20));
  rows.forEach((v,i)=>Object.assign(v.snippet,{channelId:'channel'+(i===9?0:i)}));
  const fn=mock(rows);
  const send=fn.getMockImplementation()!;
  fn.mockImplementation(async(url,options)=>{
    if(!url.pathname.endsWith('/search')) return send(url,options);
    const second=url.searchParams.get('pageToken')==='second';
    return Response.json({nextPageToken:second?undefined:'second',
      items:(second?rows.slice(9):rows.slice(0,9)).map(v=>({id:{videoId:v.id}}))});
  });
  const result=await youtubePicks('sports');
  expect(result.selection).toEqual({eligible:11,channels:10,latest:10,complete:true});
  expect(result.videos.some(v=>v.id===rows[0].id)).toBe(false);
  expect(fn).toHaveBeenCalledTimes(4);
});

it('uses saved keywords and website sections and isolates same-name custom feeds',async()=>{
  const fn=mock(Array.from({length:10},(_,i)=>{
    const v=row(i,2);
    v.snippet.title='NBA basketball highlights';
    return v;
  }));
  const id='custom:Pro basketball';
  const rule={id,keywords:['Chicago Bulls','NBA'],urls:['https://espn.com/nba','https://nba.com']};
  await youtubePicks(id,rule);
  await youtubePicks(id,rule);
  await youtubePicks(id,{...rule,keywords:['Warriors']});
  await youtubePicks(id,{...rule,urls:['https://cbssports.com']});
  const queries=fn.mock.calls.filter(([u])=>u.pathname.endsWith('/search')).map(([u])=>u.searchParams.get('q'));
  expect(queries).toEqual(['Pro basketball Chicago Bulls|NBA|espn nba|nba','Pro basketball Warriors|espn nba|nba','Pro basketball Chicago Bulls|NBA|cbssports']);
  for(const [u] of fn.mock.calls) expect(u.hostname).toBe('www.googleapis.com');
});

it('recovers an unavailable uploads playlist using only that creator and rechecks ownership',async()=>{
  const rows=[row(1,1),row(2,2)];
  creatorsMock(rows);
  const fn=vi.mocked(fetch);
  const original=fn.getMockImplementation()!;
  const host=aiHosts[0];
  fn.mockImplementation(async(input,opts)=>{
    const url=new URL(String(input));
    if(url.searchParams.get('playlistId')===host) return new Response(null,{status:404});
    if(url.pathname.endsWith('/search')){
      expect(url.searchParams.get('channelId')).toBe(host);
      expect(url.searchParams.get('order')).toBe('date');
      return Response.json({items:rows.map(v=>({id:{videoId:v.id},snippet:v.snippet}))});
    }
    return original(input,opts);
  });
  const result=await youtubePicks('ai');
  expect(result.selection?.complete).toBe(true);
  expect(result.videos.map(v=>v.id)).toContain(rows[0].id);
});

it.each(['health','custom:Pro basketball'])('finds ten recent channels before widening %s',async id=>{
  const health=id==='health';
  const rows=Array.from({length:13},(_,i)=>{
    const v=row(i,i===10?1:24);
    v.snippet.title=health?'Nutrition and healthy habits':'NBA highlights';
    Object.assign(v.snippet,{channelId:'c'+(i===10?0:i)});
    return v;
  });
  rows[11].snippet.defaultAudioLanguage='hi';
  rows[12].snippet.title='Funny animal compilation';
  const fn=mock(rows);
  const send=fn.getMockImplementation()!;
  fn.mockImplementation(async(url,options)=>{
    if(!url.pathname.endsWith('/search')) return send(url,options);
    const extra=url.searchParams.get('q')===(health?'nutrition health':'NBA');
    return Response.json({items:(extra?rows.slice(1):[rows[0]]).map(v=>({id:{videoId:v.id}}))});
  });
  const result=await youtubePicks(id,{id,keywords:['NBA'],urls:['https://espn.com/nba']});
  expect(result.selection).toMatchObject({channels:10,latest:10,complete:true});
  expect(result.videos.map(v=>v.id).sort()).toEqual(rows.slice(1,11).map(v=>v.id));
  expect(fn.mock.calls).toHaveLength(4);
  for(const [u] of fn.mock.calls) expect(u.searchParams.has('publishedBefore')).toBe(false);
});

it.each(['health','custom:Pro basketball','custom:Hoops','markets','world','business','sports','education','science','leadership','startups'])('keeps unique %s uploads in age order when search is rate limited',async id=>{
  vi.stubEnv('YOUTUBE_API_KEY','test');
  const rows=Array.from({length:12},(_,i)=>{
    const v=row(i,i>=9?100:2);
    v.snippet.title=id==='health'?'Nutrition tips':id.startsWith('custom:')?'NBA highlights':'Startup founder shares business leadership skills';
    if(i===9) v.snippet.defaultAudioLanguage='hi';
    return v;
  });
  let hosts:string[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:URL)=>{
    const p=url.searchParams;
    if(url.pathname.endsWith('/search')) return new Response(null,{status:429});
    if(url.pathname.endsWith('/channels')){
      hosts=p.get('id')!.split(',');
      return Response.json({items:hosts.map(id=>({id,contentDetails:{relatedPlaylists:{uploads:id}}}))});
    }
    if(url.pathname.endsWith('/playlistItems')){
      const v=rows[hosts.indexOf(p.get('playlistId')!)];
      return Response.json({items:v?[{contentDetails:{videoId:v.id,videoPublishedAt:v.snippet.publishedAt}}]:[]});
    }
    return Response.json({items:rows.map((v,i)=>({...v,snippet:{...v.snippet,channelId:hosts[i]}}))});
  }));
  const result=await youtubePicks(id,{id,keywords:['NBA'],urls:[]});
  expect(result.selection).toMatchObject({channels:10,latest:10});
  expect(result.videos.slice(0,9).every(v=>rows.slice(0,9).some(r=>r.id===v.id))).toBe(true);
  expect(result.videos[9].id).not.toBe(rows[9].id);
});

it('requires a channel ID and ranks the newest custom picks by views even when likes disagree',async()=>{
  const rows=[row(1,48,950000),row(2,2,20000,9000),row(3,6,200000,800),row(4,1,990000)];
  Object.assign(rows[0].snippet,{channelId:'test-'+rows[1].id});
  Object.assign(rows[3].snippet,{channelId:' '});
  mock(rows);
  const result=await youtubePicks('custom:Robotics');
  expect(result.videos.map(v=>v.id)).toEqual([rows[2].id,rows[1].id]);
  expect(result.selection).toMatchObject({channels:2,latest:2});
});

it('recovers a transient video detail failure without repeating search',async()=>{
  const rows=Array.from({length:10},(_,i)=>row(i,2));
  const fn=mock(rows);
  const send=fn.getMockImplementation()!;
  fn.mockImplementationOnce(send).mockResolvedValueOnce(new Response(null,{status:503}));
  const result=await youtubePicks('world');
  expect(result.selection).toMatchObject({channels:10,latest:10,complete:true});
  expect(fn.mock.calls.map(([url])=>url.pathname.split('/').pop())).toEqual(['search','videos','videos']);
});

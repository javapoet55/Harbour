import { readSources } from './interest-sources';
import { customLimit, isCustom, validInterest, followedInterests } from '@/lib/custom-interests';
import { customTopic, ownerPrefix } from './custom-discovery';
import { eligibleSupplement, rssPaused, supplement } from './listen-supplement';
import { blockedInput } from '@/lib/prompt-policy';
import {readProfile} from './radio-profile';
import { publisher, rank, settings, type History, type Ranking } from './listen-ranking';
import { attachStats } from './listen-youtube';
import { prisma } from './db';
import { observedFetch } from './health/telemetry';
import { numericUsage, estimateApiCost } from './ai-api-costs';
import { topics, type DiscoveryFeed, type DiscoveryItem, type DiscoveryData, type InterestSources } from '@/lib/listen-discovery';
import { curate, dayKey, previousDay, isConflict } from './listen-discovery-policy';
import { editionItems, risingNow } from './listen-editions';

// Runs arrive newest first. A sparse edition must not erase still-current coverage.
export function dailyFeed(category:string,runs:{day:string;category:string;items:string|DiscoveryItem[];completedAt?:Date|null;windowHour?:number}[],language:string,
  weights:Ranking,now:number,trending:string[],history?:History):DiscoveryFeed {
  const editions=runs.filter(r=>r.category===category);
  const day=editions[0]?.day??null;
  // Shared editions are read only: ranking, statistics and restrictions are written to these copies.
  const batches=editions.map(r=>typeof r.items==='string'?JSON.parse(r.items) as DiscoveryItem[]:r.items.map(item=>({...item})));
  const seen=new Set<string>();
  const candidates=batches.flat().filter(item=>{
    if(!eligibleSupplement(item)||seen.has(item.id))return false;
    seen.add(item.id);
    if (category === 'india' || (item.aiRestricted ?? blockedInput(item.title))) item.aiRestricted = true;
    else delete item.aiRestricted;
    return true;
  });
  const ranked=(rows:DiscoveryItem[],order:'daily'|'latest'|'trending'='daily')=>
    rank(rows,weights,now,trending,history,order,rows.length>=10);
  // Radio can use a different language. Filter daily picks before applying diversity and top ten.
  const items=ranked(candidates);
  const matches=language==='Any language'?candidates:candidates.filter(i=>i.language===language);
  const picks=matches===candidates?items:ranked(matches);
  const rising=matches.some(i=>trending.includes(i.id))?ranked(matches,'trending'):[];
  return {category,day,status:day===dayKey(new Date(now))?'Today':'Earlier',items,
    updatedAt:editions[0]?.completedAt?.toISOString(),windowHour:editions[0]?.windowHour,
    editionIds:[...new Set(batches.flatMap((batch,i)=>editions[i].day===day?batch.map(item=>item.id):[]))],
    views:{
      ...(matches===candidates?{}:{'For You':picks}),
      Latest:ranked(matches,'latest'),
      'Listen Only':ranked(matches.filter(i=>i.kind!=='article')),
      ...(rising.length?{Trending:rising}:{}),
    }};
}

const production = 'ae671585-c210-4f49-b8f8-9047e9f38182';
const develop = '87ef667d-83c1-4e44-b999-da36996d4cfd';

export async function discoveryData(userId:string,includeStats=false):Promise<DiscoveryData> {
  const now=Date.now();
  const consent=await prisma.userPreference.findUnique({where:{userId},select:{personalizationEnabled:true,personalizationConsentAt:true}});
  const since=consent?.personalizationEnabled?consent.personalizationConsentAt:null;
  const prefs=await prisma.listenDiscoveryPreference.findUnique({where:{userId}});
  const interests:string[]=followedInterests(prefs?.interests);
  const interestSources=readSources(prefs?.interestSources).filter(r=>interests.includes(r.id));
  const choices=[...topics.map(t=>({id:t.id,category:t.id})),...interests.filter(isCustom).map(id=>({id,category:customTopic(userId,id,interestSources.find(r=>r.id===id)).id}))];
  // Bootstrap the first public topic on Develop even if the worker hasn't ticked yet.
  // The existing per-topic DB claim deduplicates concurrent opens across instances.
  if(includeStats && process.env.RAILWAY_ENVIRONMENT_ID===develop){
    const first=interests.find(id=>!isCustom(id));
    if(first)await refreshDiscovery(first);
  }
  const [saved,runs,trending,config,played,personalOpens]=await Promise.all([
    prisma.listenDiscoverySaved.findMany({where:{userId},orderBy:{createdAt:'desc'}}),
    prisma.listenDiscoveryRun.findMany({where:{category:{in:choices.map(t=>t.category)},day:{gte:previousDay(3)},status:'SUCCESS'},orderBy:[{day:'desc'},{windowHour:'desc'}],select:{id:true,day:true,windowHour:true,completedAt:true,category:true}}).then(editionItems),
    risingNow(now),
    prisma.listenRanking.findUnique({where:{id:'global'}}),
    since?prisma.listenEpisode.findMany({where:{userId,createdAt:{gte:since},position:{gt:0}},select:{position:true,title:true,language:true,minutes:true}}):[],
    since?prisma.listenDiscoveryLaunch.findMany({where:{userId,createdAt:{gte:new Date(Math.max(+since,now-30*86400000))}},select:{itemId:true}}):[]
  ]);
  const weights=settings(config?.config);
  const history=since?{played,opened:new Set(personalOpens.map(o=>o.itemId)),
    saved:saved.filter(s=>s.createdAt>=since).map(s=>JSON.parse(s.item) as DiscoveryItem)}:undefined;
  const feeds=choices.map(({id,category})=>{
    const feed=dailyFeed(category,runs,prefs?.language??'Any language',weights,now,trending,history);
    feed.category=id;
    // Other topics still supply radio candidates, without extra tab-specific payloads.
    if(!interests.includes(id))delete feed.views;
    return feed;
  });
  if(includeStats)await attachStats(feeds.flatMap(feed=>[...feed.items,...Object.values(feed.views??{}).flat()]));
  return {radioProfile:readProfile(prefs?.radioProfile),trending,feeds,interests,interestSources,
    language:prefs?.language??'Any language',saved:saved.map(s=>JSON.parse(s.item))};
}
export { requestFor } from './discovery-request';
import { model, requestFor } from './discovery-request';
type Output={type:string;action?:{sources?:{url:string}[]};content?:{text?:string;annotations?:{url?:string}[]}[]};
export function discoveryWindow(now:Date){
  return {day:dayKey(now),windowHour:Math.floor(now.getUTCHours()/6)*6};
}

// Check for new reporting within a previously claimed discovery window.
// Limit repairs to one per topic per 30 minutes per process. Database writes
// compare the original snapshot so concurrent workers cannot drop new picks.
const lastRssCheck=new Map<string,number>();
export async function refreshDiscovery(category?:string,userId?:string,filters?:InterestSources){
  const custom=category && isCustom(category) && userId ? customTopic(userId,category,filters) : undefined;
  const candidates=custom?[custom]:topics;
  if(custom)category=custom.id;
  const environment=process.env.RAILWAY_ENVIRONMENT_ID;
  const testSearch=environment===develop && !!custom && process.env.NEXDO_LISTEN_CUSTOM_SEARCH_DEV==='true';
  if(process.env.NEXDO_LISTEN_DISCOVERY_ENABLED==='false' ||
    (environment!==production && environment!==develop) ||
    (environment===develop && custom && !testSearch))return {status:'paused'};
  // Paid search on Develop is opt-in and limited to manual custom refreshes.
  const key=environment===production || testSearch ? process.env.OPENAI_API_KEY : undefined;
  const now=new Date(),slot=discoveryWindow(now),db=prisma.listenDiscoveryRun;
  const done=await db.findMany({where:{...slot,category:{in:candidates.map(t=>t.id)}},select:{category:true,id:true,status:true,completedAt:true}});
  // Sweep abandoned claims across window boundaries without retrying uncertain paid work.
  if(!category && now.getUTCMinutes()%10===0)
    await db.updateMany({where:{status:'RUNNING',createdAt:{lt:new Date(+now-600000)}},data:{status:'UNCERTAIN',completedAt:now}});
  const topic=candidates.find(t=>(!category||t.id===category)&&!done.some(row=>row.category===t.id));
  if(!topic){
    if(custom && done[0] && !['SUCCESS','EMPTY'].includes(done[0].status))return {status:done[0].status};
    if(rssPaused())return {status:'done'};
    // Ten items may all be old. Recheck every completed topic on a
    // rotating schedule, even when the original edition looked full.
    const checked=(r:typeof done[number])=>Math.max(r.completedAt?.getTime()??0,lastRssCheck.get(r.category)??0);
    const due=done.filter(row=>row.id&&(!category||row.category===category)&&
      (row.status==='SUCCESS'||row.status==='EMPTY')&&+now-checked(row)>=1800000)
      .sort((a,b)=>checked(a)-checked(b))[0];
    const target=candidates.find(t=>t.id===due?.category);
    if(!due||!target)return {status:'done'};
    lastRssCheck.set(target.id,+now);
    const prior=await db.findUnique({where:{id:due.id},select:{items:true}});
    if(!prior)return {status:'done'};
    const existing=JSON.parse(prior.items) as DiscoveryItem[];
    const filled=await supplement(target,existing,now).catch(()=>existing);
    if(filled.length && JSON.stringify(filled)!==prior.items){
      const updated=await db.updateMany({where:{id:due.id,items:prior.items,status:due.status},
        data:{items:JSON.stringify(filled),itemCount:filled.length,completedAt:new Date(),status:'SUCCESS'}});
      if(updated.count)return {status:'SUCCESS',count:filled.length};
    }
    return {status:'done'};
  }
  let id:string;
  try {
    if(custom && userId){
      // Keep delete/re-add cycles from bypassing the per-window search budget.
      const claim=await prisma.$transaction(async tx=>{
        const owner=ownerPrefix(userId);
        const count=await tx.listenDiscoveryRun.count({where:{...slot,OR:[{category:{startsWith:owner}},{claimedBy:owner}]}});
        if(count>=customLimit)return null;
        return tx.listenDiscoveryRun.create({data:{...slot,category:topic.id,
          ...(topic.id.startsWith('custom:public:')?{claimedBy:owner}:{})}});
      },{isolationLevel:'Serializable'});
      if(!claim)return {status:'limit'};
      id=claim.id;
    }else ({id}=await db.create({data:{...slot,category:topic.id}}));
  }
  catch(e){if(isConflict(e,'P2002'))return {status:'claimed'};throw e;}
  let status='UNCERTAIN',items:DiscoveryItem[]=[];
  const rss=await supplement(topic,[],now).catch(()=>[]);
  const enough=new Set(rss.filter(i=>i.kind==='article').map(publisher)).size>=10;
  const free={inputTokens:0,outputTokens:0,searchCalls:0,searchCostUsd:0,tokenCostUsd:0};
  let receipt={};
  if((enough && !custom) || !key) {
    receipt=free;
    status=rss.length?'SUCCESS':'EMPTY';
  } else try {
    const res=await observedFetch('https://api.openai.com/v1/responses',{
      method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
      signal:AbortSignal.timeout(45000),body:JSON.stringify(requestFor(topic,now.toISOString().slice(0,16).replace('T',' ')))
    },undefined,{feature:'Discovery',category:topic.id});
    if([422,429].includes(res.status))receipt=free;
    status='FAILED';
    const body=await res.json();
    if(res.ok && Array.isArray(body.output)){
      const output:Output[]=body.output,usage=numericUsage(body);
      const searchCalls=output.filter(o=>o.type==='web_search_call').length;
      receipt={inputTokens:usage.inputTokens,outputTokens:usage.outputTokens,searchCalls,searchCostUsd:searchCalls*.01,
        tokenCostUsd:estimateApiCost(model,'General AI',usage)?.costUsd};
      const messages=output.flatMap(o=>o.content??[]);
      const sources=output.flatMap(o=>o.action?.sources?.map(s=>s.url)??[]);
      for(const m of messages)for(const a of m.annotations??[])if(a.url)sources.push(a.url);
      const raw=messages.map(m=>m.text).join('').trim().replace(/^```(?:json)?\s*|\s*```$/g,'');
      items=curate(JSON.parse(raw).items,sources,topic,new Date(),20);
      status=items.length?'SUCCESS':'EMPTY';
    }
  } catch { /* Preserve an unknown outcome. Never retry the paid request for this six-hour window. */ }
  // Reuse the slot claim so refresh taps never cause extra paid searches.
  const ids=new Set(items.map(i=>i.id));
  const combined=[...items,...rss.filter(i=>!ids.has(i.id))];
  if(combined.length)status='SUCCESS';
  items=combined;
  await db.update({where:{id},data:{...receipt,status,items:JSON.stringify(items),itemCount:items.length,completedAt:new Date()}});
  if(slot.windowHour===0&&topic.id===topics[0].id)await prisma.listenDiscoveryLaunch.deleteMany({where:{createdAt:{lt:new Date(Date.now()-90*86400000)}}});
  return {status,count:items.length};
}

// The existing worker calls this endpoint repeatedly. Keep the public
// editions first, then take one outstanding private search per tick.
export async function scheduledDiscovery(){
  const result=await refreshDiscovery();
  if(result.status!=='done'||process.env.RAILWAY_ENVIRONMENT_ID!==production)return result;
  const slot=discoveryWindow(new Date());
  const prefs=await prisma.listenDiscoveryPreference.findMany({
    where:{interests:{contains:'"custom:'}},select:{userId:true,interests:true,interestSources:true}
  });
  if(!prefs.length)return result;
  const runs=await prisma.listenDiscoveryRun.findMany({where:{...slot,category:{startsWith:'custom:'}},select:{category:true,claimedBy:true}});
  const claimed=new Set(runs.map(r=>r.category));
  const counts=new Map<string,number>();
  for(const {category,claimedBy} of runs){
    const key=claimedBy??category.slice(0,category.lastIndexOf(':')+1);
    counts.set(key,(counts.get(key)??0)+1);
  }
  for(const pref of prefs){
    if((counts.get(ownerPrefix(pref.userId))??0)>=customLimit)continue;
    // Skip obsolete or malformed settings without widening the search or blocking other accounts.
    let ids:string[], rules:InterestSources[];
    try {
      ids=JSON.parse(pref.interests);
      if(!Array.isArray(ids)||!ids.every(id=>typeof id==='string'))continue;
      rules=readSources(pref.interestSources);
    } catch { continue; }
    for(const id of ids){
      const filters=rules.find(r=>r.id===id);
      if(isCustom(id)&&validInterest(id)&&!claimed.has(customTopic(pref.userId,id,filters).id))
        return refreshDiscovery(id,pref.userId,filters);
    }
  }
  return result;
}

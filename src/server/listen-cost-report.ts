import { prisma } from './db';

export type PodcastMetrics = {
  requests: number; pricedRequests: number; scriptPricedRequests: number; speechPricedRequests: number; scriptRequests: number; speechRequests: number;
  inputTokens: number|null; outputTokens: number|null; audioTokens: number|null;
  scriptCostUsd: number|null; audioCostUsd: number|null; totalCostUsd: number|null;
  inputTokenRequests: number; outputTokenRequests: number; audioTokenRequests: number;
};
export const emptyPodcastMetrics = (): PodcastMetrics => ({
  requests:0,pricedRequests:0,scriptPricedRequests:0,speechPricedRequests:0,scriptRequests:0,speechRequests:0,inputTokens:null,outputTokens:null,audioTokens:null,
  scriptCostUsd:null,audioCostUsd:null,totalCostUsd:null,inputTokenRequests:0,outputTokenRequests:0,audioTokenRequests:0,
});
const nullableSum = (a:number|null,b:number|null) => a===null && b===null ? null : (a??0)+(b??0);
export function addPodcastMetrics(a:PodcastMetrics,b:PodcastMetrics):PodcastMetrics {
  return {
    requests:a.requests+b.requests, pricedRequests:a.pricedRequests+b.pricedRequests,
    scriptPricedRequests:a.scriptPricedRequests+b.scriptPricedRequests,speechPricedRequests:a.speechPricedRequests+b.speechPricedRequests,
    scriptRequests:a.scriptRequests+b.scriptRequests,speechRequests:a.speechRequests+b.speechRequests,
    inputTokens:nullableSum(a.inputTokens,b.inputTokens),outputTokens:nullableSum(a.outputTokens,b.outputTokens),audioTokens:nullableSum(a.audioTokens,b.audioTokens),
    scriptCostUsd:nullableSum(a.scriptCostUsd,b.scriptCostUsd),audioCostUsd:nullableSum(a.audioCostUsd,b.audioCostUsd),
    totalCostUsd:nullableSum(a.totalCostUsd,b.totalCostUsd),inputTokenRequests:a.inputTokenRequests+b.inputTokenRequests,
    outputTokenRequests:a.outputTokenRequests+b.outputTokenRequests,audioTokenRequests:a.audioTokenRequests+b.audioTokenRequests,
  };
}
type Group = {operation:string;_count:{_all:number;costUsd:number;inputTokens:number;outputTokens:number;audioOutput:number};
  _sum:{costUsd:number|null;inputTokens:number|null;outputTokens:number|null;audioOutput:number|null}};
export function receiptMetrics(group:Group):PodcastMetrics {
  const script=group.operation==='General AI', speech=group.operation==='Speech generation';
  return {...emptyPodcastMetrics(),requests:group._count._all,pricedRequests:group._count.costUsd,
    scriptPricedRequests:script?group._count.costUsd:0,speechPricedRequests:speech?group._count.costUsd:0,
    scriptRequests:script?group._count._all:0,speechRequests:speech?group._count._all:0,
    inputTokens:group._sum.inputTokens,outputTokens:script?group._sum.outputTokens:null,audioTokens:speech?group._sum.audioOutput:null,
    inputTokenRequests:group._count.inputTokens,outputTokenRequests:script?group._count.outputTokens:0,audioTokenRequests:speech?group._count.audioOutput:0,
    scriptCostUsd:script?group._sum.costUsd:null,audioCostUsd:speech?group._sum.costUsd:null,totalCostUsd:group._sum.costUsd};
}
const key=(userId:string|null,requestId:string)=>JSON.stringify([userId,requestId]);
const episodeSelect={id:true,userId:true,requestId:true,title:true,createdAt:true,parts:{select:{ready:true}}} as const;
export async function listenCostReport(from:Date,to:Date) {
  const createdAt={gte:from,lte:to};
  // Costs follow receipt dates, independently of episode creation or library deletion.
  const [groups,created,unattributed]=await Promise.all([
    prisma.aiApiReceipt.groupBy({by:['userId','listenRequestId','operation'],where:{feature:'Listen',listenRequestId:{not:null},createdAt,operation:{in:['General AI','Speech generation']}},
      _count:{_all:true,costUsd:true,inputTokens:true,outputTokens:true,audioOutput:true},
      _sum:{costUsd:true,inputTokens:true,outputTokens:true,audioOutput:true},_min:{createdAt:true}}),
    prisma.listenEpisode.findMany({where:{createdAt},select:episodeSelect}),
    prisma.aiApiReceipt.aggregate({where:{feature:'Listen',listenRequestId:null,createdAt},_count:{_all:true,costUsd:true},_sum:{costUsd:true}}),
  ]);
  const episodes=new Map(created.map(e=>[key(e.userId,e.requestId),e]));
  const missing=[...new Set(groups.filter(g=>g.userId && g.listenRequestId && !episodes.has(key(g.userId,g.listenRequestId))).map(g=>g.listenRequestId!))];
  // Query bounded chunks to avoid exceeding the database parameter limit. Match by owner AND request ID.
  for(let i=0;i<missing.length;i+=400) {
    const found=await prisma.listenEpisode.findMany({where:{requestId:{in:missing.slice(i,i+400)}},select:episodeSelect});
    for(const e of found) episodes.set(key(e.userId,e.requestId),e);
  }
  const users=new Map<string,string>();
  const userIds=[...new Set([...groups.map(g=>g.userId),...created.map(e=>e.userId)].filter((x):x is string=>x!==null))];
  for(let i=0;i<userIds.length;i+=400) {
    const found=await prisma.user.findMany({where:{id:{in:userIds.slice(i,i+400)},deletedAt:null},select:{id:true,email:true}});
    for(const u of found) users.set(u.id,u.email);
  }
  const customer=(id:string|null)=>id?users.get(id)??'Deleted account':'Deleted or anonymous account';
  type Row={key:string;userId:string|null;customer:string;title:string|null;episodeId:string|null;createdAt:string;state:'complete'|'incomplete'|'not-saved';metrics:PodcastMetrics};
  const rows=new Map<string,Row>();
  function row(userId:string|null,requestId:string,date:Date) {
    const k=key(userId,requestId);
    const previous=rows.get(k);if(previous)return previous;
    const e=episodes.get(k);
    const entry:Row={key:k,userId,customer:customer(userId),title:e?.title??null,episodeId:e?.id??null,
      createdAt:(e?.createdAt??date).toISOString(),state:e?(e.parts.length>0&&e.parts.every(p=>p.ready)?'complete':'incomplete'):'not-saved',metrics:emptyPodcastMetrics()};
    rows.set(k,entry);return entry;
  }
  for(const e of created) row(e.userId,e.requestId,e.createdAt);
  for(const g of groups) {
    if(!g.listenRequestId)continue;
    const r=row(g.userId,g.listenRequestId,g._min.createdAt??from);
    r.metrics=addPodcastMetrics(r.metrics,receiptMetrics(g));
    if(!r.episodeId && g._min.createdAt && g._min.createdAt.toISOString()<r.createdAt)r.createdAt=g._min.createdAt.toISOString();
  }
  const list=[...rows.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.key.localeCompare(b.key));
  const customers=new Map<string|null,{userId:string|null;customer:string;episodes:number;untracked:number;metrics:PodcastMetrics}>();
  let totals=emptyPodcastMetrics();
  for(const r of list) {
    totals=addPodcastMetrics(totals,r.metrics);
    const u=customers.get(r.userId)??{userId:r.userId,customer:r.customer,episodes:0,untracked:0,metrics:emptyPodcastMetrics()};
    u.episodes++;if(!r.metrics.requests)u.untracked++;u.metrics=addPodcastMetrics(u.metrics,r.metrics);customers.set(r.userId,u);
  }
  return {rows:list,customers:[...customers.values()].sort((a,b)=>(b.metrics.totalCostUsd??-1)-(a.metrics.totalCostUsd??-1)||a.customer.localeCompare(b.customer)),
    totals,unattributed:{requests:unattributed._count._all,pricedRequests:unattributed._count.costUsd,costUsd:unattributed._sum.costUsd}};
}

import { prisma } from './db';
import { estimateApiCost } from './ai-api-costs';
import { topics } from '@/lib/listen-discovery';

export type ListenCharge = { feature: string; category?: string };
const micro = 1_000_000;
function limit(value: string | undefined, fallback: number) {
  const n = Number(value ?? fallback);
  return Number.isSafeInteger(Math.round(n * micro)) && n >= 0 ? Math.round(n * micro) : 0;
}
export function periods(now: Date) {
  const day = now.toISOString().slice(0, 10);
  return [
    { period: day.slice(0, 7), cap: limit(process.env.LISTEN_MONTHLY_USD, 400) },
    { period: day, cap: limit(process.env.LISTEN_DAILY_USD, 14) },
  ];
}

// Budget against conservative estimates before any paid I/O. Unknown prices fail closed.
export function reservation(body: string, path?: string) {
  const b = JSON.parse(body);
  if (path === '/v1/images/generations') {
    // Conservative budget hold, not a provider invoice. Only for one low-quality
    // square thumbnail with bounded text. Reject other sizes, models and counts.
    return ['gpt-image-2', 'gpt-image-2.6-flare'].includes(b.model) &&
      b.quality === 'low' && b.size === '1024x1024' && b.n === 1 &&
      typeof b.prompt === 'string' && Buffer.byteLength(b.prompt) <= 4096 ? 100_000 : null;
  }
  const speech = typeof b.voice === 'string';
  const search = b.tools?.some((t: {type:string}) => t.type === 'web_search');
  const inputTokens = Buffer.byteLength(body) + (search ? 128000 : 512);
  const outputTokens = speech ? Math.max(2400, inputTokens * 6) : b.max_output_tokens ?? 4096;
  const rate = estimateApiCost(b.model, speech ? 'Speech generation' : 'General AI',
    {inputTokens,outputTokens, ...(speech ? {characters:b.input?.length} : {})});
  if (!rate) return null;
  return Math.ceil(micro * (rate.costUsd + (search ? .01 * (b.max_tool_calls ?? 2) : 0)));
}

class Exhausted extends Error {}
export async function reserve(charge: ListenCharge, micros: number, now = new Date()) {
  const windows = periods(now);
  const category = topics.find(t=>t.id===charge.category)?.label ??
    (charge.category?.startsWith('custom:') ? 'Custom interests' : 'Other');
  try {
    return await prisma.$transaction(async tx=>{
      // Always acquire month before day. A failed second update rolls back both.
      for (const {period,cap} of windows) {
        await tx.listenBudget.upsert({where:{period},create:{period},update:{micros:{increment:0}}});
        const result = await tx.listenBudget.updateMany({
          where:{period,micros:{lte:cap-micros}},data:{micros:{increment:micros}},
        });
        if (!result.count) throw new Exhausted();
      }
      const row = await tx.listenSpend.create({data:{
        feature:charge.feature,category,createdAt:now,micros,state:'held',
      }});
      return {id:row.id,windows,micros};
    });
  } catch (e) {
    if (e instanceof Exhausted) return null;
    throw e;
  }
}
export async function settle(ticket: NonNullable<Awaited<ReturnType<typeof reserve>>>, usd:number, estimated=false) {
  if (!Number.isFinite(usd) || usd<0) return;
  const micros=Math.ceil(usd*micro);
  await prisma.$transaction(async tx=>{
    const changed=await tx.listenSpend.updateMany({where:{id:ticket.id,state:'held'},
      data:{micros,state:estimated?'estimated':'priced'}});
    if (!changed.count) return;
    for(const {period} of ticket.windows)
      await tx.listenBudget.update({where:{period},data:{micros:{increment:micros-ticket.micros}}});
  });
}

export async function listenReport(from:Date,to:Date) {
  const windows=periods(new Date());
  const [groups,people,meters]=await Promise.all([
    prisma.listenSpend.groupBy({by:['feature','category','state'],where:{createdAt:{gte:from,lte:to}},
      _sum:{micros:true},_count:{_all:true}}),
    prisma.listenPlay.groupBy({by:['userId'],where:{day:{gte:from.toISOString().slice(0,10),lte:to.toISOString().slice(0,10)}}}),
    prisma.listenBudget.findMany({where:{period:{in:windows.map(w=>w.period)}}}),
  ]);
  const features=new Map<string,number>(),categories=new Map<string,number>();
  let spent=0, held=0, estimates=0;
  for(const row of groups){
    const cost=Number(row._sum.micros)/micro;
    if(row.state==='held'){held+=cost;continue;}
    if(row.state==='estimated') estimates+=row._count._all;
    spent+=cost;
    features.set(row.feature,(features.get(row.feature)??0)+cost);
    categories.set(row.category,(categories.get(row.category)??0)+cost);
  }
  const rows=(map:Map<string,number>)=>Array.from(map,([name,cost])=>({name,cost})).sort((a,b)=>b.cost-a.cost);
  return {spent,held,estimates,listeners:people.length,features:rows(features),categories:rows(categories),
    budgets:windows.map(({period,cap})=>({period,limit:cap/micro,
      used:Number(meters.find(m=>m.period===period)?.micros??0)/micro}))};
}

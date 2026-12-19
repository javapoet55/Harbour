import { listenReport } from '@/server/listen-budget';
import { rankingSchema, settings } from '@/server/listen-ranking';
import { requireAdmin } from '@/server/admin-auth';
import { prisma } from '@/server/db';
import { adminApiFailure, adminJson, adminQueryRange, invalidRange } from '@/server/admin-api';
import { adminRangeEnd } from '@/lib/admin-date-range';
import { topics } from '@/lib/listen-discovery';
export const runtime = 'nodejs';
export async function GET(request: Request) {
  try {
    await requireAdmin();
    const range = adminQueryRange(request);
    if (!range) return invalidRange();
    const where = { createdAt: { gte: range.fromDate, lte: adminRangeEnd(range) } };
    const [spend,runs,opens,users,saves]=await Promise.all([
      listenReport(range.fromDate,adminRangeEnd(range)),
      prisma.listenDiscoveryRun.findMany({where,orderBy:[{day:'desc'},{windowHour:'desc'}],select:{category:true,day:true,status:true,itemCount:true,searchCalls:true,tokenCostUsd:true,searchCostUsd:true}}),
      prisma.listenDiscoveryLaunch.groupBy({where,by:['category'],_count:{_all:true}}),
      prisma.listenDiscoveryLaunch.groupBy({where,by:['userId']}),
      prisma.listenDiscoverySaved.count({where})
    ]);
    const rows=[...topics,{id:'custom',label:'Custom interests'}].map(t=>{
      const matches=(category:string)=>t.id==='custom'?category.startsWith('custom:'):category===t.id;
      const group=runs.filter(r=>matches(r.category));
      return {topic:t.label,day:group[0]?.day??'—',status:group[0]?.status??'—',
        items:group.reduce((n,r)=>n+r.itemCount,0),opens:opens.filter(o=>matches(o.category)).reduce((n,o)=>n+o._count._all,0),
        searches:group.reduce((n,r)=>n+(r.searchCalls??0),0),
        cost:group.reduce((n,r)=>n+(r.tokenCostUsd??0)+(r.searchCostUsd??0),0)};
    });
    const config=await prisma.listenRanking.findUnique({where:{id:'global'}});
    return adminJson({spend,ranking:settings(config?.config),youtube:!!process.env.YOUTUBE_API_KEY?.trim(),rows,users:users.length,saves,unknown:runs.filter(r=>r.tokenCostUsd===null||r.searchCostUsd===null).length});
  }catch(e){return adminApiFailure(e);}
}

export async function POST(request:Request){
  try{
    await requireAdmin();
    const parsed=rankingSchema.safeParse(await request.json().catch(()=>null));
    if(!parsed.success)return adminJson({error:'Use whole weights totaling 100 and a publisher limit of 1–10.'},400);
    const config=JSON.stringify(parsed.data);
    await prisma.listenRanking.upsert({where:{id:'global'},create:{id:'global',config},update:{config}});
    return adminJson({ok:true});
  }catch(e){return adminApiFailure(e);}
}

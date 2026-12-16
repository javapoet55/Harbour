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
    const [runs,opens,users,saves]=await Promise.all([
      prisma.listenDiscoveryRun.findMany({where,orderBy:{day:'desc'},select:{category:true,day:true,status:true,itemCount:true,searchCalls:true,tokenCostUsd:true,searchCostUsd:true}}),
      prisma.listenDiscoveryLaunch.groupBy({where,by:['category'],_count:{_all:true}}),
      prisma.listenDiscoveryLaunch.groupBy({where,by:['userId']}),
      prisma.listenDiscoverySaved.count({where})
    ]);
    const rows=topics.map(t=>{
      const group=runs.filter(r=>r.category===t.id);
      return {topic:t.label,day:group[0]?.day??'—',status:group[0]?.status??'—',
        items:group.reduce((n,r)=>n+r.itemCount,0),opens:opens.find(o=>o.category===t.id)?._count._all??0,
        searches:group.reduce((n,r)=>n+(r.searchCalls??0),0),
        cost:group.reduce((n,r)=>n+(r.tokenCostUsd??0)+(r.searchCostUsd??0),0)};
    });
    return adminJson({rows,users:users.length,saves,unknown:runs.filter(r=>r.tokenCostUsd===null||r.searchCostUsd===null).length});
  }catch(e){return adminApiFailure(e);}
}

import { quotaDay } from '@/server/ai-quota';
import { z } from 'zod';
import { requireUser } from '@/server/auth';
import { prisma } from '@/server/db';
import { healthRoute } from '@/server/health/telemetry';
import { jsonError } from '@/lib/http';
import { catalog } from '@/lib/listen-discovery';
import { discoveryData, refreshDiscovery } from '@/server/listen-discovery';
import { dayKey } from '@/server/listen-discovery-policy';
import { topics, discoveryLanguages } from '@/lib/listen-discovery';

const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
export const GET=healthRoute<[Request]>('GET /api/listen/discovery',async ()=>{
  try{const {id,timeZone}=await requireUser();
    const clips=await prisma.dailyClip.findMany({where:{userId:id,day:quotaDay(timeZone).day},orderBy:{slot:'asc'},select:{details:true}});
    const votes=await prisma.radioEntry.findMany({where:{userId:id,kind:'vote'},select:{key:true,value:true}});
    return reply({...await discoveryData(id,true),owner:id,dailyMix:clips.map(row=>JSON.parse(row.details)),votes:votes.map(row=>({key:row.key,...JSON.parse(row.value)}))});}catch(e){return jsonError(e);}
});
const action=z.union([
  z.object({action:z.literal('refresh'),category:z.string().refine(v=>topics.some(t=>t.id===v))}),
  z.object({action:z.literal('preferences'),interests:z.array(z.string().refine(v=>topics.some(t=>t.id===v))).min(1).max(topics.length),language:z.enum(discoveryLanguages)}),
  z.object({action:z.enum(['save','remove','launch']),id:z.string().regex(/^[a-f0-9]{64}$/)})
]);
export const POST=healthRoute('POST /api/listen/discovery',async(req:Request)=>{
  try {
    const {id:userId}=await requireUser();
    if(!req.headers.get('content-type')?.startsWith('application/json'))return reply({error:'JSON required'},415);
    const limit=2048, length = Number(req.headers.get('content-length'));
    if (length > limit) return reply({error:'Too large'},413);
    if (!req.body) return reply({error:'Missing request'},400);
    const reader = req.body.getReader();
    let size = 0;
    const chunks: Uint8Array[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        return reply({error:'Too large'},413);
      }
      chunks.push(value);
    }
    const body = new Response(Buffer.concat(chunks), {
      headers: { 'Content-Type': req.headers.get('content-type') || '' },
    });

    const a=action.safeParse(await body.json().catch(()=>null)).data;
    if(!a)return reply({error:'Invalid selection'},400);
    if(a.action==='refresh'){
      const prefs=await prisma.listenDiscoveryPreference.findUnique({where:{userId},select:{interests:true}});
      const followed:string[]=prefs?JSON.parse(prefs.interests):['ai','india','business','tech'];
      if(!followed.includes(a.category))return reply({error:'Choose a followed topic.'},400);
      // Same atomic six-hour topic claim as the worker. Repeated refreshes never repeat a paid search.
      return reply(await refreshDiscovery(a.category));
    }
    if(a.action==='preferences'){
      const data={interests:JSON.stringify(Array.from(new Set(a.interests))),language:a.language};
      await prisma.listenDiscoveryPreference.upsert({where:{userId},create:{userId,...data},update:data});
    }else{
      const itemId=a.id;
      if(a.action==='remove')await prisma.listenDiscoverySaved.deleteMany({where:{userId,itemId}});
      else {
        const data=await discoveryData(userId);
        const item=[...data.saved,...data.feeds.flatMap(catalog)].find(i=>i.id===itemId);
        if(!item)return reply({error:'Refresh to get the latest picks.'},404);
        if(a.action==='launch'){
          const key={userId,itemId,day:dayKey()};
          await prisma.listenDiscoveryLaunch.upsert({where:{userId_itemId_day:key},create:{...key,category:item.category},update:{}});
        }else{
          const ok=await prisma.$transaction(async tx=>{
            if(await tx.listenDiscoverySaved.count({where:{userId}})>=100)return false;
            await tx.listenDiscoverySaved.upsert({where:{userId_itemId:{userId,itemId}},create:{userId,itemId,item:JSON.stringify(item)},update:{}});
            return true;
          },{isolationLevel:'Serializable'});
          if(!ok)return reply({error:'Remove a saved link first. Limit 100.'},409);
        }
      }
    }
    return reply({ok:true});
  }catch(e){return jsonError(e);}
});

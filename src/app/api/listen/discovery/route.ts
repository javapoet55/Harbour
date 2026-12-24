import { bookmarkAction, videoBookmarks } from '@/server/video-bookmarks';
import { youtubePicks } from '@/server/youtube-picks';
import { readSources, sourceRules } from '@/server/interest-sources';
import { customLimit, isCustom, validInterest, followedInterests, withoutRetiredTopic } from '@/lib/custom-interests';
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
// Money & Finance is pinned in Daily Picks independently of radio subscriptions.
const dailyTopic = z.union([z.literal('money'),z.string().refine(validInterest)]);
const action=z.union([
  bookmarkAction,
  z.object({action:z.literal('videos'),category:z.union([z.enum(['entertainment','news']),dailyTopic])}),
  z.object({action:z.literal('refresh'),category:dailyTopic}),
  z.object({action:z.enum(['preferences','interestSettings']),interests:z.preprocess(withoutRetiredTopic,z.array(z.string().refine(validInterest)).min(1).max(topics.length+customLimit)),customEditor:z.boolean().optional(),interestSources:sourceRules.optional(),language:z.enum(discoveryLanguages)}),
  z.object({action:z.enum(['save','remove','launch']),id:z.string().regex(/^[a-f0-9]{64}$/)})
]);
export const POST=healthRoute('POST /api/listen/discovery',async(req:Request)=>{
  try {
    const {id:userId}=await requireUser();
    if(!req.headers.get('content-type')?.startsWith('application/json'))return reply({error:'JSON required'},415);
    const limit=32*1024, length = Number(req.headers.get('content-length'));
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
    if(!a)return reply({error:'Check your topics, public website addresses and keywords. Remove duplicates or restricted phrases.'},400);
    if (a.action === 'videoBookmarks') {
      if (a.owner !== userId) return reply({error:'Account changed. Refresh and try again.'},403);
      return reply(await videoBookmarks(userId, a));
    }
    if(a.action==='videos'){
      if(a.category==='money' || a.category==='entertainment' || a.category==='news')return reply(await youtubePicks(a.category));
      const prefs=await prisma.listenDiscoveryPreference.findUnique({where:{userId},select:{interests:true,interestSources:true}});
      if(!followedInterests(prefs?.interests).includes(a.category))return reply({error:'Choose a followed topic.'},400);
      const rule=isCustom(a.category) ? readSources(prefs?.interestSources).find(r=>r.id===a.category) : undefined;
      return reply(await youtubePicks(a.category,rule));
    }
    if(a.action==='refresh'){
      const prefs=await prisma.listenDiscoveryPreference.findUnique({where:{userId},select:{interests:true,interestSources:true}});
      const followed:string[]=followedInterests(prefs?.interests);
      if(a.category!=='money' && !followed.includes(a.category))return reply({error:'Choose a followed topic.'},400);
      // Same atomic six-hour topic claim as the worker. Repeated refreshes never repeat a paid search.
      const filters=readSources(prefs?.interestSources).find(r=>r.id===a.category);
      const result=await refreshDiscovery(a.category==='money'?'markets':a.category,userId,filters);
      if(result.status==='limit')return reply({error:'Five custom searches already ran this window. New topics will refresh next window.'},429);
      if(isCustom(a.category)&&['UNCERTAIN','FAILED','paused'].includes(result.status))
        return reply({error:'Search is temporarily unavailable. Your topic is saved.'},503);
      return reply(result);
    }
    if(a.action==='preferences' || a.action==='interestSettings'){
      const prior=await prisma.listenDiscoveryPreference.findUnique({where:{userId},select:{interests:true,interestSources:true}});
      const interests=[...a.interests];
      // Older app versions only submit built-in categories.
      if(a.action==='preferences'&&!a.customEditor&&!interests.some(isCustom)){
        if(prior)interests.push(...(JSON.parse(prior.interests) as string[]).filter(i=>isCustom(i)&&validInterest(i)));
      }
      if(interests.filter(isCustom).length>customLimit || new Set(interests.map(i=>i.toLowerCase())).size!==interests.length)
        return reply({error:'Choose unique topics and up to five custom interests.'},400);
      if(a.action==='interestSettings' && !a.interestSources)
        return reply({error:'Include the source settings for your interests.'},400);
      const rules=a.interestSources ?? readSources(prior?.interestSources).filter(r=>interests.includes(r.id));
      if(rules.some(r=>!interests.includes(r.id)))return reply({error:'Sources must belong to a followed custom interest.'},400);
      const data={interests:JSON.stringify(interests),language:a.language,
        interestSources:rules.length ? JSON.stringify(rules) : null};
      await prisma.listenDiscoveryPreference.upsert({where:{userId},create:{userId,...data},update:data});
    }else if ('id' in a){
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

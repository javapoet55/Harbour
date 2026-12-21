import { matchesKeywords, matchesSource } from './interest-sources';
import { subjects } from '@/lib/pick-art';
import type { SearchTopic } from './custom-discovery';
import { aiSource, freshness } from './listen-ranking';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { aiSources, type DiscoveryItem } from '@/lib/listen-discovery';
export const dayKey = (date = new Date()) => date.toISOString().slice(0,10);
export const previousDay = (days:number, now = new Date()) => dayKey(new Date(now.getTime()-days*86400000));
export function canonicalUrl(raw:string, domains:readonly string[]) {
  try {
    const url = new URL(raw);
    if(raw.length>2048 || url.protocol!=='https:' || url.username || url.password || url.port || !domains.some(d=>url.hostname===d || url.hostname.endsWith('.'+d))) return null;
    url.hash=''; for(const key of Array.from(url.searchParams.keys())) if(/^utm_|^fbclid$|^gclid$/i.test(key)) url.searchParams.delete(key);
    return url.href;
  } catch { return null; }
}
// ESPN uses the same rolling player feed for multiple headlines. Its leagueId
// changes the viewer's league and cannot identify an individual story.
export function isPlayerNewsFeed(url: URL) {
  return url.hostname === 'fantasy.espn.com' && /\/playernews\/?$/i.test(url.pathname);
}

// Missing or malformed enrichment should never discard a valid link.
const input = z.object({
  subject:z.enum(subjects).optional().catch(undefined),
  publishedTime:z.string().datetime().optional().catch(undefined),
  relevance:z.number().int().min(0).max(100).optional().catch(undefined),
  storyKey:z.string().trim().min(8).max(140).regex(/^[a-z0-9-]+$/).optional().catch(undefined),
  durationMinutes:z.number().int().min(1).max(1440).optional().catch(undefined),
  quality:z.number().int().min(1).max(5).optional().catch(undefined),
  significant:z.boolean().optional().catch(undefined),
  official:z.boolean().optional().catch(undefined),
  title:z.string().trim().min(1).max(240),publisher:z.string().trim().min(1).max(100),url:z.string(),language:z.enum(['English','Spanish','Tamil','Hindi','Other']),publishedAt:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)});
export function curate(raw:unknown, sources:string[], topic:SearchTopic, now=new Date(),limit=10):DiscoveryItem[] {
  if(!Array.isArray(raw)) return [];
  const allowed = new Set(sources.map(url=>canonicalUrl(url,topic.domains)));
  const seen=new Set<string>(); const result:DiscoveryItem[]=[];
  for(const value of raw.slice(0,40)) {
    const parsed=input.safeParse(value); if(!parsed.success) continue;
    const item=parsed.data,url=canonicalUrl(item.url,topic.domains);
    if(!url || !allowed.has(url) || seen.has(url) || item.publishedAt<previousDay(3,now) || item.publishedAt>dayKey(now)) continue;
    const date=new Date(item.publishedAt); if(!Number.isFinite(date.getTime()) || dayKey(date)!==item.publishedAt) continue;
    if(item.publishedTime?.slice(0,10)!==item.publishedAt)delete item.publishedTime;
    if(!freshness(item,now.getTime()))continue;
    const u=new URL(url); let kind:DiscoveryItem['kind']='article';
    if (topic.filters && (!matchesSource(u, topic.filters.urls) ||
        !matchesKeywords(item.title, topic.filters.keywords))) continue;
    if(u.hostname==='news.google.com' ||u.hostname.endsWith('.news.google.com')) {
      // Google News topic and section pages are not individual articles.
      if(u.hostname!=='news.google.com'||!/^\/(?:read|articles|rss\/articles)\/[\w-]+\/?$/.test(u.pathname)) continue;
    }
    else if(u.hostname==='open.spotify.com') {if(!/^\/episode\/[a-zA-Z0-9]+\/?$/.test(u.pathname)) continue; kind='audio';}
    else if(u.hostname==='podcasts.apple.com') {if(!u.searchParams.get('i')) continue; kind='audio';}
    else if(u.hostname==='youtube.com'||u.hostname.endsWith('.youtube.com')) {if(u.pathname!=='/watch'||!u.searchParams.get('v')) continue;kind='video';}
    else if(/\/(audio|podcasts?|episodes)\//i.test(u.pathname)) kind='audio';
    else if(u.pathname==='/' || (!topic.filters?.urls.length && u.pathname.split('/').filter(Boolean).length<2)) continue;
    if (isPlayerNewsFeed(u)) continue;
    const source=aiSource(topic.id,u);
    if((topic.id==='ai'||topic.id==='tech') && !source &&
       aiSources.some(s=>u.hostname===s.domain||u.hostname.endsWith('.'+s.domain)))continue;
    if(kind==='article') delete item.durationMinutes;
    // Platform pages and third-party reporting cannot confirm first-party authorship.
    item.official=!!item.official && (!!source || /^(www\.)?(nasa\.gov|nih\.gov|who\.int)$/.test(u.hostname));
    seen.add(url);result.push({...item,url,kind,category:topic.id,id:createHash('sha256').update(url).digest('hex')});
  }
  const edition=result.sort((a,b)=>Number(a.kind==='article')-Number(b.kind==='article')||b.publishedAt.localeCompare(a.publishedAt)).slice(0,limit);
  const best=edition.filter(i=>(i.quality??0)>=4)
    .sort((a,b)=>b.quality!-a.quality!||b.publishedAt.localeCompare(a.publishedAt))[0];
  if(best) best.editorPick=true;
  return edition;
}
export const isConflict=(e:unknown,code:string)=>typeof e==='object'&&e!==null&&'code' in e&&e.code===code;

// Compare distinct visitors in adjacent six-hour windows. Never send identities or counts to clients.
export function risingLinks(rows:{itemId:string;userId:string;createdAt:Date}[],now:number){
  const windows=new Map<string,{recent:Set<string>;prior:Set<string>}>();
  const period=6*3600000;
  for(const row of rows){
    const age=now-row.createdAt.getTime();
    if(age<0||age>=2*period) continue;
    const group=windows.get(row.itemId)??{recent:new Set<string>(),prior:new Set<string>()};
    (age<period?group.recent:group.prior).add(row.userId);
    windows.set(row.itemId,group);
  }
  return Array.from(windows,([id,w])=>({id,count:w.recent.size,growth:w.recent.size-w.prior.size}))
    .filter(r=>r.count>=3&&r.growth>=2)
    .sort((a,b)=>b.growth-a.growth||b.count-a.count||a.id.localeCompare(b.id))
    .map(row=>row.id);
}

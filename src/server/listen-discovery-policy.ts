import { createHash } from 'node:crypto';
import { z } from 'zod';
import { topics, type DiscoveryItem } from '@/lib/listen-discovery';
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
const input = z.object({title:z.string().trim().min(1).max(240),publisher:z.string().trim().min(1).max(100),url:z.string(),language:z.enum(['English','Spanish','Tamil','Hindi','Other']),publishedAt:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)});
export function curate(raw:unknown, sources:string[], topic:typeof topics[number], now=new Date()):DiscoveryItem[] {
  if(!Array.isArray(raw)) return [];
  const allowed = new Set(sources.map(url=>canonicalUrl(url,topic.domains)));
  const seen=new Set<string>(); const result:DiscoveryItem[]=[];
  for(const value of raw.slice(0,40)) {
    const parsed=input.safeParse(value); if(!parsed.success) continue;
    const item=parsed.data,url=canonicalUrl(item.url,topic.domains);
    if(!url || !allowed.has(url) || seen.has(url) || item.publishedAt<previousDay(7,now) || item.publishedAt>dayKey(now)) continue;
    const date=new Date(item.publishedAt); if(!Number.isFinite(date.getTime()) || dayKey(date)!==item.publishedAt) continue;
    const u=new URL(url); let kind:DiscoveryItem['kind']='article';
    if(u.hostname==='open.spotify.com') {if(!/^\/episode\/[a-zA-Z0-9]+\/?$/.test(u.pathname)) continue; kind='audio';}
    else if(u.hostname==='podcasts.apple.com') {if(!u.searchParams.get('i')) continue; kind='audio';}
    else if(u.hostname==='youtube.com'||u.hostname.endsWith('.youtube.com')) {if(u.pathname!=='/watch'||!u.searchParams.get('v')) continue;kind='video';}
    else if(/\/(audio|podcasts?|episodes)\//i.test(u.pathname)) kind='audio';
    else if(u.pathname==='/' || u.pathname.split('/').filter(Boolean).length<2) continue;
    seen.add(url);result.push({...item,url,kind,category:topic.id,id:createHash('sha256').update(url).digest('hex')});
  }
  return result.sort((a,b)=>Number(a.kind==='article')-Number(b.kind==='article')||b.publishedAt.localeCompare(a.publishedAt)).slice(0,10);
}
export const isConflict=(e:unknown,code:string)=>typeof e==='object'&&e!==null&&'code' in e&&e.code===code;

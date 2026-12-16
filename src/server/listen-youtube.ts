import { z } from 'zod';
import type { DiscoveryItem } from '@/lib/listen-discovery';

const count=z.string().regex(/^\d{1,18}$/).optional();
const response=z.object({items:z.array(z.object({
  id:z.string(),statistics:z.object({viewCount:count,likeCount:count})
}))});
type Stats={youtubeViews?:string;youtubeLikes?:string};
// One shared request per batch, with negative caching for unavailable or private videos.
const cache=new Map<string,{until:number;stats:Stats}>();
let pending:Promise<void>|undefined;
async function fetchStats(ids:string[],key:string){
  for(let start=0;start<ids.length;start+=50){
    const batch=ids.slice(start,start+50);
    const url=new URL('https://www.googleapis.com/youtube/v3/videos');
    url.searchParams.set('part','statistics');
    url.searchParams.set('id',batch.join(','));
    try {
      const res=await fetch(url,{headers:{'X-Goog-Api-Key':key},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(2000)});
      if(!res.ok)throw Error('Statistics unavailable');
      const {items}=response.parse(await res.json());
      for(const id of batch){
        const s=items.find(row=>row.id===id)?.statistics;
        cache.set(id,{until:Date.now()+3600000,stats:{youtubeViews:s?.viewCount,youtubeLikes:s?.likeCount}});
      }
    }catch{
      for(const id of batch)cache.set(id,{until:Date.now()+300000,stats:{}});
    }
  }
}
export async function attachStats(items:DiscoveryItem[]){
  const key=process.env.YOUTUBE_API_KEY?.trim();
  if(!key)return;
  const videos=items.flatMap(item=>{
    if(item.kind!=='video')return [];
    const id=new URL(item.url).searchParams.get('v');
    return id&&/^[\w-]{11}$/.test(id)?[{id,item}]:[];
  });
  for(const [id,entry] of cache)if(entry.until<=Date.now())cache.delete(id);
  const missing=Array.from(new Set(videos.map(v=>v.id).filter(id=>!cache.has(id))));
  if(missing.length){
    pending??=fetchStats(missing,key).finally(()=>{pending=undefined;});
    await pending;
  }
  for(const {id,item} of videos)Object.assign(item,cache.get(id)?.stats);
}

import { z } from 'zod';
import { aiSources, type DiscoveryItem as Pick } from '@/lib/listen-discovery';

const weight=z.number().int().min(0).max(100);
export const rankingSchema=z.object({
  credibility:weight,relevance:weight,freshness:weight,popularity:weight,
  significance:weight,audio:weight,personalization:weight,
  publisherLimit:z.number().int().min(1).max(10)
}).strict().refine(({publisherLimit,...rest})=>Object.values(rest).reduce((a,b)=>a+b,0)===100);
export type Ranking=z.infer<typeof rankingSchema>;
export const defaults:Ranking={credibility:25,relevance:20,freshness:15,popularity:15,significance:10,audio:10,personalization:5,publisherLimit:2};
export function settings(raw?:string){
  try{return rankingSchema.parse(JSON.parse(raw??''));}catch{return defaults;}
}

export function freshness(item:{publishedAt:string;publishedTime?:string},now:number,maxHours=72){
  const hours=(now-Date.parse(item.publishedTime??item.publishedAt))/3600000;
  if(!Number.isFinite(hours)||hours<0||hours>maxHours)return 0;
  return hours<6?100:hours<12?95:hours<24?90:hours<48?70:45;
}

const trusted=['reuters.com','apnews.com','bbc.com','nature.com','science.org','npr.org','wsj.com','ft.com','thehindu.com','indianexpress.com'];
export function publisher(item:Pick){
  const host=item.sourceDomain??new URL(item.url).hostname;
  if(host.endsWith('.co.uk'))return host.split('.').slice(-3).join('.');
  return host.split('.').slice(-2).join('.');
}
// Match publication paths, not the publisher name returned by search.
// Some indexes link to posts under a different path on the same host.
export function aiSource(category:string, url:URL){
  if(category!=='ai' && category!=='tech')return;
  const host=url.hostname.replace(/^www\./,'');
  const source=aiSources.find(s=>s.domain===host);
  if(!source)return;
  const paths:Record<string,string[]>={
    'openai.com':['/index/'],
    'blog.google':['/products/','/products-and-platforms/','/innovation/','/technology/','/company-news/'],
    'blogs.microsoft.com':['/blog/'],
    'blogs.nvidia.com':['/blog/'],
  };
  const prefixes=paths[host]??[];
  if(source.path!=='/')prefixes.push(source.path.replace(/\/$/,'')+'/');
  const path=url.pathname.replace(/\/+$/,'');
  if(path===source.path.replace(/\/$/,''))return;
  return prefixes.some(prefix=>path.startsWith(prefix)) ? source : undefined;
}
function credibility(item:Pick){
  const source=aiSource(item.category,new URL(item.url));
  if(source)return source.priority==='P0'?100:95;
  if(item.official)return 100;
  const host=publisher(item);
  if(['youtube.com','spotify.com','apple.com'].includes(host))return 45;
  return trusted.includes(host)?95:80;
}
function words(title:string){
  return new Set(title.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u)
    .filter(w=>w&&!['a','an','the','of','in','and','to','for','on','with'].includes(w)));
}
export function sameStory(a:Pick,b:Pick){
  if(a.id===b.id||a.storyKey&&a.storyKey===b.storyKey)return true;
  const x=words(a.title),y=words(b.title);
  if(!x.size||!y.size)return false;
  const overlap=Array.from(x).filter(w=>y.has(w)).length;
  return overlap===x.size&&overlap===y.size||overlap>=4&&overlap/(x.size+y.size-overlap)>=.7;
}
export type History={saved:Pick[];opened:Set<string>;played:{title:string;language:string;position:number;minutes:number}[]};
export function affinity(item:Pick,history?:History){
  if(!history)return 50;
  const tokens=words(item.title);
  let value=40;
  for(const episode of history.played){
    if(episode.position<15)continue;
    const depth=Math.min(1,episode.position/(60*Math.max(episode.minutes,1)));
    const related=Array.from(words(episode.title)).some(w=>w.length>=3&&tokens.has(w));
    value+=depth*((related?30:0)+(episode.language===item.language?5:0)+(item.kind==='audio'?10:0));
  }
  for(const s of history.saved){
    if(s.id===item.id)continue;
    if(publisher(s)===publisher(item))value+=8;
    if(s.kind===item.kind)value+=2;
  }
  return Math.max(0,Math.min(100,value)-(history.opened.has(item.id)?40:0));
}

export function rank(items:Pick[],config:Ranking,now:number,trending:string[],history?:History,order:'ranked'|'daily'|'latest'|'trending'|'weekly'='ranked',fill=false){
  const scored=items.flatMap(item=>{
    const fresh=freshness(item,now,order==='weekly'?168:72);
    if(!fresh)return [];
    const index=trending.indexOf(item.id);
    const score=credibility(item)*config.credibility+
      (item.relevance??(item.quality??3)*20)*config.relevance+
      fresh*config.freshness+(index<0?0:Math.max(60,100-index*4))*config.popularity+
      (item.significant?100:0)*config.significance+
      (item.kind==='audio'?100:item.kind==='video'?70:0)*config.audio+
      affinity(item,history)*config.personalization;
    const published=Date.parse(item.publishedTime??item.publishedAt);
    return [{item,score,fresh,published,index}];
  }).sort((a,b)=>{
    // Prefer the newer publication day before deduplication and the ten-pick cut.
    if(order==='daily' && a.item.publishedAt!==b.item.publishedAt)
      return b.item.publishedAt.localeCompare(a.item.publishedAt);
    if(order==='latest' && a.published!==b.published)return b.published-a.published;
    if(order==='trending' && a.index!==b.index)return (a.index<0?Infinity:a.index)-(b.index<0?Infinity:b.index);
    // Keep the configured score within each rolling 24-hour band.
    const band=(time:number)=>Math.floor((now-time)/86400000);
    if(order==='weekly')return Number(!!b.item.significant)-Number(!!a.item.significant)||b.score-a.score||b.published-a.published;
    return band(a.published)-band(b.published)||b.score-a.score||b.fresh-a.fresh||
      b.published-a.published||a.item.id.localeCompare(b.item.id);
  });
  const result:Pick[]=[],counts=new Map<string,number>();
  // Choose one story per publisher first, then allow repeat publishers.
  // Only relax the configured cap for a short daily feed. Keep the original
  // ranking order after selecting the most diverse eligible set.
  const positions=new Map(scored.map(({item},i)=>[item.id,i]));
  // Daily picks exhaust each day's publisher allowance before older
  // material gets a slot. Other views retain their own global ordering.
  const groups=order==='daily'
    ? Array.from(new Set(scored.map(r=>r.item.publishedAt)),day=>scored.filter(r=>r.item.publishedAt===day))
    : [scored];
  function take(rows:typeof scored,cap:number){
    for(const {item} of rows){
      if(result.length===10)return;
      const key=publisher(item),count=counts.get(key)??0;
      if(count>=cap||result.some(other=>sameStory(item,other)))continue;
      counts.set(key,count+1);
      result.push({...item,editorPick:false});
    }
  }
  for(const group of groups){
    take(group,1);
    take(group,config.publisherLimit);
  }
  if(fill&&result.length<10)take(scored,10);
  result.sort((a,b)=>positions.get(a.id)!-positions.get(b.id)!);
  const best=result.find(i=>(i.quality??0)>=4);
  if(best)best.editorPick=true;
  // Keep personalization for selection and ties. Display and play the selected
  // stories newest first, using the printed date when a time is unavailable.
  if(order==='daily')result.sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt)||
    Date.parse(b.publishedTime??b.publishedAt)-Date.parse(a.publishedTime??a.publishedAt));
  return result;
}

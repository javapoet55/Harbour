import type { SearchTopic } from './custom-discovery';
import { createHash } from 'node:crypto';
import { topics, type DiscoveryItem } from '@/lib/listen-discovery';
import { canonicalUrl } from './listen-discovery-policy';
import { freshness, publisher, sameStory } from './listen-ranking';

type Topic = typeof topics[number];
const queries:Record<Topic['id'],string>={
  ai:'"artificial intelligence" OR "AI models" OR "AI agents"', tech:'technology OR software OR hardware',
  india:'India politics OR parliament OR election', world:'international OR global OR diplomatic',
  business:'business OR companies OR earnings', markets:'stocks OR markets OR investing',
  health:'health OR wellness OR medicine', sports:'sports OR football OR basketball OR cricket',
  education:'education OR schools OR universities', science:'science OR research OR discovery',
  leadership:'"business leadership" OR management OR workplace', startups:'startup OR entrepreneurship OR founders',
};

function plain(text:string){
  const entities:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",'#39':"'"};
  return text.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/,'$1').replace(/&(amp|lt|gt|quot|apos|#39);/g,(_,key)=>entities[key]).trim();
}

// Read only the fixed Google News RSS fields. Never fetch URLs from the feed.
// The source domain is checked independently of the Google article link.
export function parseSupplement(xml:string,topic:SearchTopic,now:Date):DiscoveryItem[]{
  const result:DiscoveryItem[]=[];
  for(const chunk of xml.split('<item>',101).slice(1)){
    const end=chunk.indexOf('</item>');
    if(end<0)continue;
    const entry=chunk.slice(0,end);
    const source=entry.match(/<source url="([^"]+)">([^<]+)<\/source>/);
    if(!source)continue;
    const origin=canonicalUrl(plain(source[1]),topic.domains);
    if(!origin)continue;
    const sourceDomain=new URL(origin).hostname.replace(/^www\./,'');
    if(['news.google.com','youtube.com','podcasts.apple.com','open.spotify.com'].includes(sourceDomain))continue;
    const name=plain(source[2]);
    const title=plain(entry.match(/<title>([\s\S]*?)<\/title>/)?.[1]??'');
    const headline=title.endsWith(' - '+name)?title.slice(0,-name.length-3).trim():title;
    if(/^(?:latest news today|breaking news today|home page|news headlines)\b/i.test(headline))continue;
    if(!headline||headline.length>240||!name||name.length>100)continue;
    const url=canonicalUrl(plain(entry.match(/<link>([^<]+)<\/link>/)?.[1]??''),['news.google.com']);
    if(!url||!/^https:\/\/news\.google\.com\/rss\/articles\/[\w-]+(?:\?|$)/.test(url))continue;
    const date=new Date(entry.match(/<pubDate>([^<]+)<\/pubDate>/)?.[1]??'');
    if(!Number.isFinite(+date))continue;
    const publishedTime=date.toISOString(),publishedAt=publishedTime.slice(0,10);
    if(!freshness({publishedAt,publishedTime},+now))continue;
    result.push({id:createHash('sha256').update(url).digest('hex'),url,category:topic.id,
      title:headline,publisher:name,sourceDomain,publishedTime,publishedAt,kind:'article',language:'English'});
  }
  return result;
}

async function readFeed(topic:SearchTopic,domains:string[],now:Date,signal:AbortSignal){
  const url=new URL('https://news.google.com/rss/search');
  const subject=topic.id.startsWith('custom:')?JSON.stringify(topic.label):queries[topic.id as Topic['id']];
  const q='('+subject+') ('+domains.map(d=>'site:'+d).join(' OR ')+') when:3d';
  url.search=new URLSearchParams({q,hl:'en-US',gl:'US',ceid:'US:en'}).toString();
  const response=await fetch(url,{redirect:'error',signal,cache:'no-store'});
  if(!response.ok||!response.body)return [];
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];
  let size=0;
  for(;;){
    const {value,done}=await reader.read();
    if(done)break;
    size+=value.length;
    if(size>1_500_000){await reader.cancel();return [];}
    chunks.push(value);
  }
  return parseSupplement(Buffer.concat(chunks).toString('utf8'),topic,now);
}

export async function supplement(topic:SearchTopic,items:DiscoveryItem[],now:Date){
  const unique:DiscoveryItem[]=[];
  for(const item of items)if(!unique.some(other=>sameStory(item,other)))unique.push(item);
  const seen=new Set(unique.map(publisher));
  if(seen.size>=10)return items;
  const domains=topic.domains.filter(d=>!['news.google.com','youtube.com','open.spotify.com','podcasts.apple.com'].includes(d));
  const count=Math.max(2,Math.ceil(domains.length/18));
  const groups=Array.from({length:count},(_,group)=>domains.filter((_,i)=>i%count===group));
  const signal=AbortSignal.timeout(8500);
  const extra=(await Promise.all(groups.map(group=>readFeed(topic,group,now,signal).catch(()=>[]))))
    .flat().sort((a,b)=>Date.parse(b.publishedTime!)-Date.parse(a.publishedTime!));
  const combined=[...items];
  function append(rows:DiscoveryItem[],diverse:boolean){
    for(const item of rows){
      if(seen.size>=10||(!diverse&&unique.length>=10))break;
      const domain=publisher(item);
      if((diverse&&seen.has(domain))||unique.some(other=>sameStory(item,other)))continue;
      combined.push(item);
      unique.push(item);
      seen.add(domain);
    }
  }
  append(extra,true);
  if(seen.size<10&&!signal.aborted){
    // Search only unrepresented outlets so a prolific site cannot crowd out the rest.
    const missing=domains.filter(domain=>![...seen].some(key=>domain===key||domain.endsWith('.'+key)));
    if(missing.length){
      const more=await readFeed(topic,missing,now,signal).catch(()=>[]);
      append(more,true);
      extra.push(...more);
    }
  }
  append(extra,false);
  return combined;
}

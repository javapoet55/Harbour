import { matchesKeywords } from './interest-sources';
import type { SearchTopic } from './custom-discovery';
import { createHash } from 'node:crypto';
import { topics, type DiscoveryItem } from '@/lib/listen-discovery';
import { canonicalUrl, isPlayerNewsFeed } from './listen-discovery-policy';
import { defaults, freshness, rank } from './listen-ranking';

type Topic = typeof topics[number];
const queries:Record<Topic['id'],string>={
  ai:'AI OR OpenAI OR Anthropic OR ChatGPT OR Gemini OR "artificial intelligence"', tech:'technology OR software OR hardware',
  india:'India politics OR parliament OR election', world:'international OR global OR diplomatic',
  business:'business OR companies OR earnings', markets:'stocks OR markets OR investing',
  health:'health OR wellness OR medicine', sports:'sports OR football OR basketball OR cricket',
  education:'education OR schools OR universities', science:'science OR research OR discovery',
  leadership:'leadership OR workplace OR "team management" OR "employee engagement"', startups:'startup OR entrepreneurship OR founders',
};

// RSS search matches page text, sidebars and navigation. On broad sites
// require evidence in the headline before admitting a result to the feed.
const signals:Record<Topic['id'],RegExp>={
  ai:/\b(ai|artificial intelligence|machine learning|deep learning|llms?|openai|chatgpt|gpt|anthropic|claude|gemini|deepmind|deepseek|copilot|agentic|hugging face|neural network|language models?|generative models?|foundation models?|mistral|llama|bedrock)\b/i,
  india:/\b(politic\w*|parliament|lok sabha|rajya sabha|modi|bjp|rahul gandhi|congress|assembly|minister|elections?|polls?|government|cabinet|centre|vot\w*|opposition|party|pm|cm)\b/i,
  business:/\b(business|companies|company|industry|earnings|economy|trade|tariffs?|jobs?|inflation|sales|banks?|ceo|merger|profits?|retail|revenue|acqui\w+|deal|prices?|workers?|corporate)\b/i,
  tech:/\b(tech\w*|ai|software|apps?|hardware|chips?|cloud|cyber\w*|security|google|apple|microsoft|openai|meta|nvidia|amazon|android|iphone|laptops?|internet|robot\w*|smartphone\w*|data|quantum|devices?)\b/i,
  world:/\b(world|international|global|foreign|diploma\w*|nations?|border|treaty|summit|president|minister|military|sanctions?|peace|conflict|elections?|trade|embassy|united nations)\b/i,
  health:/\b(health\w*|wellness|medicine|medical|doctors?|hospital\w*|disease\w*|cancer|patients?|nutrition|sleep|drugs?|vaccines?|fitness|diet|virus|heart|brain|therapy|treatment\w*|exercise|diabetes)\b/i,
  sports:/\b(sports?|teams?|league|football|soccer|basketball|cricket|tennis|baseball|hockey|golf|nfl|nba|mlb|nhl|olympic\w*|world cup|playoffs?|champion\w*|athlete\w*|coach\w*)\b/i,
  education:/\b(educat\w*|schools?|universit\w*|college\w*|teachers?|students?|campus\w*|learning|classroom\w*|tuition|curriculum|literacy)\b/i,
  science:/\b(scien\w*|research\w*|discover\w*|studies|study|climate|earth|space|nasa|physics|quantum|biology|species|genetic\w*|astronom\w*|planet\w*|ocean\w*|fossil\w*)\b/i,
  leadership:/\b(lead\w*|manag\w*|workplace|executives?|ceos?|employees?|teams?|career\w*|boss\w*|at work|workforce|hiring|productivity|mentoring)\b/i,
  markets:/\b(stocks?|markets?|invest\w*|shares?|bonds?|yields?|futures|wall st\w*|nasdaq|dow|s&p|funds?|etfs?|trading|inflation|fed|rates?|gold|oil|bitcoin|crypto\w*|finance|insurers?|rally)\b/i,
  startups:/\b(startups?|start-ups?|entrepreneur\w*|founders?|venture\w*|seed|series [a-z]|funding|fundrais\w*|raises?|accelerator\w*|unicorns?|small business\w*|bootstrapp\w*)\b/i,
};
const specialist:Partial<Record<Topic['id'],string[]>>={
  sports:['espn.com','nba.com','nfl.com','mlb.com','nhl.com','skysports.com','sports.yahoo.com','si.com','olympics.com'],
  education:['edweek.org','insidehighered.com','highereddive.com','k12dive.com','chalkbeat.org','the74million.org','hechingerreport.org','edsurge.com','chronicle.com','edsource.org'],
  science:['nature.com','science.org','nasa.gov','esa.int','sciencedaily.com','space.com','livescience.com','newscientist.com','scientificamerican.com','phys.org','quantamagazine.org'],
  health:['who.int','nih.gov','health.harvard.edu','medicalnewstoday.com','healthline.com','statnews.com','medscape.com','mayoclinic.org','everydayhealth.com'],
  world:['france24.com','aljazeera.com','dw.com','euronews.com'],
};
// Google News hides the publisher path. Only direct, cited links can
// distinguish these publishers' blogs from marketplaces and model hubs.
const directOnly = (host:string) => /(^|\.)(aws\.amazon\.com|huggingface\.co)$/.test(host);
// Check direct RSS feeds as well as search supplements, including cached editions.
export function isArticleListing(item: Pick<DiscoveryItem, 'kind' | 'url' | 'title'>) {
  if (item.kind !== 'article') return false;
  if (/^(?:(?:research|latest|all|recent|featured|news) (?:articles|stories|posts)|articles|news|archives?|search results|author profile)(?:\s*[|:–—-].*)?$|^(?:stories|articles|posts) by .+/i.test(item.title.trim())) return true;
  try {
    const url = new URL(item.url);
    return isPlayerNewsFeed(url) || (!url.search && url.pathname === '/') ||
      /\/(?:authors?|contributors?|tags?|categories|category|topics?|archive|search|collections?)(?:\/[^/]+)?\/?$|\/(?:research-articles|articles|news|latest)\/?$/i.test(url.pathname);
  } catch { return true; }
}

export function eligibleSupplement(item:DiscoveryItem){
  if (isArticleListing(item)) return false;
  if(!item.sourceDomain)return true;
  if(directOnly(item.sourceDomain))return false;
  const category=item.category as Topic['id'];
  if(/^(?:help|community|support|forum|forums|academy|store|marketplace|jobs|careers|markets|brandstories|sponsored|advertorial|partners|advertising)\./i.test(item.sourceDomain) ||
    /help center|developer community|community forum|^OpenAI Academy$/i.test(item.publisher))return false;
  if(/^(?:platform|developers|docs|status)\./i.test(item.sourceDomain)||/^(?:OpenAI Platform|ChatGPT) .{0,50}settings$/i.test(item.title))return false;
  if(item.title.length<16 || /^[^\p{L}\p{N}]*-/u.test(item.title) ||
    /(?:latest news today|news headlines|home page|paper page -|company profile|game log|scores & fixtures|^marketwatch: stock market news|\/R E P E A T|· discussions| archives$|^director - |^breaking news today|^.{1,45} - custom ai models)/i.test(item.title))return false;
  if(category==='india'&&!/\b(india[n]?|delhi|lok sabha|rajya sabha|modi|bjp|gandhi|kerala|karnataka|maharashtra|tamil nadu|bengal|punjab|gujarat|uttar pradesh|rajasthan|bihar|telangana|assam)\b/i.test(item.title))return false;
  if(category==='leadership'&&/\b(asset|investment|capital|wealth|portfolio|fund) management\b/i.test(item.title))return false;
  // A publisher landing page can carry today's crawl date and topical words.
  if(/\|\s*(?:breaking|latest) (?:international |world |business )?news\b|^(?:ownership and editorial independence|editorial guidelines|about us|our editorial policies|privacy policy|terms of use|contact us)$/i.test(item.title))return false;
  // Private RSS items are matched against the label at ingestion, before the
  // query is discarded from the shared runs table.
  if(item.category.startsWith('custom:'))return true;
  const title=category==='business'?item.title.replace(/\bWest Bank\b/gi,''):item.title;
  return specialist[category]?.includes(item.sourceDomain)||signals[category]?.test(title)===true;
}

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
    if (topic.filters?.keywords.length) {
      if (!matchesKeywords(headline, topic.filters.keywords)) continue;
    } else if(topic.id.startsWith('custom:') && !headline.normalize('NFKC').toLowerCase().includes(topic.label.toLowerCase()))continue;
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
  return result.filter(eligibleSupplement);
}

// All searches share one RSS origin. Back off across categories if throttled.
let resumeAt=0;
async function readFeed(topic:SearchTopic,domains:string[],now:Date,signal:AbortSignal){
  const url=new URL('https://news.google.com/rss/search');
  const subject=topic.filters?.keywords.length ? JSON.stringify(topic.label)+' ('+
    topic.filters.keywords.map(k=>JSON.stringify(k)).join(' OR ')+')' :
    topic.id.startsWith('custom:')?JSON.stringify(topic.label):queries[topic.id as Topic['id']];
  const q='('+subject+') ('+domains.map(d=>'site:'+d).join(' OR ')+') when:1d';
  url.search=new URLSearchParams({q,hl:'en-US',gl:'US',ceid:'US:en'}).toString();
  const response=await fetch(url,{redirect:'error',signal,cache:'no-store'});
  if(response.status===429){
    const retry=response.headers.get('retry-after')?.trim();
    const delay=retry&&/^\d+$/.test(retry)?Number(retry)*1000:Date.parse(retry??'')-Date.now();
    resumeAt=Math.max(resumeAt,Date.now()+Math.max(60000,Number.isFinite(delay)?delay:300000));
  }
  if(!response.ok||!response.body){await response.body?.cancel();return [];}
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

export const rssPaused=()=>Date.now()<resumeAt;

export async function supplement(topic:SearchTopic,items:DiscoveryItem[],now:Date){
  // Google RSS hides the publisher path, so use direct citations for sections.
  if(rssPaused() || topic.filters?.urls.some(raw=>new URL(raw).pathname!=='/'))return items;
  const domains=topic.domains.filter(d=>!directOnly(d)&&!['news.google.com','youtube.com','open.spotify.com','podcasts.apple.com'].includes(d));
  // Large OR queries lose outlets to the 100-result RSS limit. Keep each
  // group small, with one shared deadline and no publisher URL fetches.
  const groups:string[][]=[];
  const size=topic.id.startsWith('custom:')?18:5;
  for(let i=0;i<domains.length;i+=size)groups.push(domains.slice(i,i+size));
  const signal=AbortSignal.timeout(8500);
  const extra=(await Promise.all(groups.map(group=>readFeed(topic,group,now,signal).catch(()=>[])))).flat();
  if(!extra.length)return items;
  const direct=items.filter(i=>!i.sourceDomain);
  const existing=items.filter(i=>i.sourceDomain&&eligibleSupplement(i));
  // Retain direct citations and media. Bound the rolling RSS pool even
  // across repeated same-window replacements. Never invent a new date.
  const unique=[...new Map([...existing,...extra].map(i=>[i.id,i])).values()];
  const selected=rank(unique,defaults,+now,[],undefined,'daily',true);
  return [...direct,...selected];
}

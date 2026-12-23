import { z } from 'zod';
import { topics } from '@/lib/listen-discovery';
import { isCustom, labelOf, validInterest } from '@/lib/custom-interests';
import { blockedInput } from '@/lib/prompt-policy';

const hour = 3600000;
const videoId = z.string().regex(/^[a-zA-Z0-9_-]{11}$/);
const count = z.string().regex(/^\d+$/).transform(Number).refine(Number.isSafeInteger);
const video = z.object({
  id: videoId,
  snippet: z.object({
    publishedAt: z.string().datetime(), title: z.string().trim().min(1),
    channelTitle: z.string().trim().min(1), liveBroadcastContent: z.literal('none')
  }),
  status: z.object({privacyStatus:z.literal('public'), uploadStatus:z.literal('processed')}),
  statistics: z.object({viewCount:count, likeCount:count})
});
type Pick = {id:string; title:string; channel:string; publishedAt:string; views:number; likes:number};
type Result = {status:'ready'|'disabled'|'unavailable'; videos:Pick[]};
const cache = new Map<string,{until:number; pending:Promise<Result>}>();
const languages: Record<string,string> = {English:'en',Spanish:'es',Tamil:'ta',Hindi:'hi'};

async function request(endpoint:string, params:Record<string,string>, key:string) {
  const url = new URL('https://www.googleapis.com/youtube/v3/' + endpoint);
  url.search = new URLSearchParams(params).toString();
  const res = await fetch(url, {headers:{'X-Goog-Api-Key':key}, redirect:'error',
    cache:'no-store', signal:AbortSignal.timeout(6000)});
  if (!res.ok) throw Error('Video discovery unavailable');
  return z.object({items:z.array(z.unknown()).max(50)}).parse(await res.json()).items;
}

// Generic business searches by views were dominated by unrelated viral skits.
const focusedQueries = new Map([
  ['business', 'business earnings|stock market|corporate news -comedy -moralstories -prank'],
  ['startups', 'startup founder -comedy -moralstories -prank']
]);

// Match business signals in supported languages before ranking by popularity.
const businessSignal = /\b(?:business(?:es)?|companies|company|corporate|brands?|economy|economic|earnings|revenue|profits?|mergers?|acquisitions?|stocks?|markets?|invest\w*|shares?|ceos?|ipos?|finance|financial|banking|inflation|tariffs?|startups?|negocios?|empresas?|mercados?|acciones|inversiones|finanzas|bolsa|cnbc|bloomberg|wsj)\b|economía|व्यापार|कारोबार|बाजार|बाज़ार|शेयर|निवेश|कंपनी|अर्थव्यवस्था|வணிக|பங்கு|சந்தை|முதலீடு|நிறுவன|பொருளாதார/iu;

async function search(query:string, language:string, key:string, category:string):Promise<Pick[]> {
  const results = await request('search', {
    part:'snippet', type:'video', order:focusedQueries.has(category) ? 'relevance' : 'viewCount', maxResults:'50', safeSearch:'strict',
    publishedAfter:new Date(Date.now()-72*hour).toISOString(), q:query, fields:'items(id/videoId)',
    ...(language ? {relevanceLanguage:language} : {})
  }, key);
  const ids = new Set<string>();
  for (const row of results) {
    const parsed = z.object({id:z.object({videoId})}).safeParse(row);
    if (parsed.success) ids.add(parsed.data.id.videoId);
  }
  if (!ids.size) return [];
  const rows = await request('videos', {part:'snippet,statistics,status',id:[...ids].join(','),
    fields:'items(id,snippet(title,channelTitle,publishedAt,liveBroadcastContent),statistics(viewCount,likeCount),status(privacyStatus,uploadStatus))'}, key);
  const picks:Pick[] = [];
  for (const row of rows) {
    const parsed = video.safeParse(row);
    if (!parsed.success) continue;
    const {id, snippet, statistics} = parsed.data;
    if (!ids.delete(id) || blockedInput(snippet.title) || blockedInput(snippet.channelTitle)) continue;
    if (category === 'business' && !businessSignal.test(snippet.title + ' ' + snippet.channelTitle)) continue;
    if (focusedQueries.has(category) && /#(?:comedy|moralstories|prank|skit|funny)/i.test(snippet.title)) continue;
    const age = Date.now() - Date.parse(snippet.publishedAt);
    if (age < 0 || age > 72*hour || statistics.viewCount < 10000 || statistics.likeCount < 500) continue;
    picks.push({id,title:snippet.title,channel:snippet.channelTitle,publishedAt:snippet.publishedAt,
      views:statistics.viewCount,likes:statistics.likeCount});
  }
  // Prefer the most liked qualifying videos within the topic search pool.
  return picks.sort((a,b)=>b.likes-a.likes || b.views-a.views || Date.parse(b.publishedAt)-Date.parse(a.publishedAt));
}

export async function youtubePicks(category:string, preference:string):Promise<Result> {
  if (!validInterest(category)) throw Error('Invalid topic');
  const key = process.env.YOUTUBE_API_KEY?.trim();
  if (!key) return {status:'disabled',videos:[]};
  const focused = focusedQueries.get(category);
  const query = focused ?? (isCustom(category) ? labelOf(category) : topics.find(t=>t.id===category)!.label);
  const lang = languages[preference] ?? '';
  const cacheKey = JSON.stringify([category,lang]);
  const now = Date.now();
  for (const [k,v] of cache) if (v.until <= now) cache.delete(k);
  let entry = cache.get(cacheKey);
  if (!entry) {
    // Bound cold searches and coalesce simultaneous requests per server instance.
    if (cache.size >= 100) return {status:'unavailable',videos:[]};
    const pending = search(query,lang,key,category).then((videos):Result=>({status:'ready',videos}))
      .catch(():Result=>{
        const current = cache.get(cacheKey);
        if (current) current.until = Date.now()+5*60000;
        return {status:'unavailable',videos:[]};
      });
    entry = {until:now+6*hour,pending};
    cache.set(cacheKey,entry);
  }
  const result = await entry.pending;
  const cutoff = Date.now()-72*hour;
  return {...result,videos:result.videos.filter(v=>Date.parse(v.publishedAt)>=cutoff).slice(0,10)};
}

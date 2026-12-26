import { backupChannels } from './youtube-backup-channels';
import { z } from 'zod';
import { topics, type InterestSources } from '@/lib/listen-discovery';
import { isCustom, labelOf, validInterest } from '@/lib/custom-interests';
import { blockedInput } from '@/lib/prompt-policy';

const hour = 3600000;
const videoId = z.string().regex(/^[a-zA-Z0-9_-]{11}$/);
const count = z.string().regex(/^\d+$/).transform(Number).refine(Number.isSafeInteger);
// Search language is a relevance hint. Require explicit English audio even for English titles.
const english = z.string().regex(/^en(?:-[a-z]{2}|-[0-9]{3})?$/i);
// A creator may mark a Hindi title as English. Inspect visible text as well as the tags.
function englishTitle(title:string) {
  const normalized = title.normalize('NFKC');
  return /[a-z]/i.test(normalized)
    && !/(?!\p{Script=Latin})\p{L}/u.test(normalized)
    && !/\b(?:hindi|hinglish|hindiDubbed|hindiNews|inTamil|en español|(?:jab|kya|kaise|kyun)\s+\w+\s+(?:hai|hain|aaenge|hoga|kare))\b/i.test(normalized);
}

const video = z.object({
  id: videoId,
  snippet: z.object({
    channelId:z.string().trim().min(1), defaultAudioLanguage: english, defaultLanguage: english,
    publishedAt: z.string().datetime(), title: z.string().trim().min(1),
    channelTitle: z.string().trim().min(1), liveBroadcastContent: z.literal('none')
  }),
  status: z.object({privacyStatus:z.literal('public'), uploadStatus:z.literal('processed')}),
  statistics: z.object({viewCount:count, likeCount:count})
});
type Candidate = Pick & {channelId:string};
type Pick = {id:string; title:string; channel:string; publishedAt:string; views:number; likes:number};
type Result = {status:'ready'|'disabled'|'unavailable'; videos:Pick[]; selection?:{eligible:number;channels:number;latest:number;complete:boolean;keywords?:number;websites?:number}};
const cache = new Map<string,{until:number; pending:Promise<Result>}>();

class SearchLimit extends Error {}
export { request as youtubeRequest };
async function request(endpoint:string, params:Record<string,string>, key:string) {
  const url = new URL('https://www.googleapis.com/youtube/v3/' + endpoint);
  url.search = new URLSearchParams(params).toString();
  const send = () => fetch(url, {headers:{'X-Goog-Api-Key':key}, redirect:'error',
    cache:'no-store', signal:AbortSignal.timeout(6000)});
  let res = await send().catch(error=>{
    if (endpoint!=='search' && (error?.name==='TimeoutError' || error instanceof TypeError)) return send();
    throw error;
  });
  if (endpoint!=='search' && (res.status>=500 || res.status===429)) {
    await new Promise(resolve=>setTimeout(resolve,250+Math.floor(Math.random()*250)));
    res=await send();
  }
  if (endpoint==='search' && (res.status===403 || res.status===429)) throw new SearchLimit();
  if (!res.ok) throw Error('Video discovery unavailable');
  return z.object({items:z.array(z.unknown()).max(50),nextPageToken:z.string().optional()}).parse(await res.json());
}

// Generic business searches by views were dominated by unrelated viral skits.
const focusedQueries = new Map([
  ['business', 'business earnings|stock market|corporate news -comedy -moralstories -prank'],
  ['startups', 'startup founder -comedy -moralstories -prank']
]);

// Match business signals before ranking by popularity.
const businessSignal = /\b(?:business(?:es)?|companies|company|corporate|brands?|economy|economic|earnings|revenue|profits?|mergers?|acquisitions?|stocks?|markets?|invest\w*|shares?|ceos?|ipos?|finance|financial|banking|inflation|tariffs?|startups?|cnbc|bloomberg|wsj)\b/iu;

async function search(query:string, key:string, category:string, now:number, minAge:number, maxAge:number, pageToken?:string, focused=false) {
  const results = await request('search', {
    part:'snippet', type:'video', order:focused || minAge || focusedQueries.has(category) ? 'relevance' : 'viewCount', maxResults:'50', safeSearch:'strict',
    ...(Number.isFinite(maxAge) ? {publishedAfter:new Date(now-maxAge*hour).toISOString()} : {}),
    ...(minAge ? {publishedBefore:new Date(now-minAge*hour).toISOString()} : {}),
    q:query, fields:'nextPageToken,items(id/videoId)', ...(pageToken ? {pageToken} : {}),
    relevanceLanguage:'en', regionCode:'US'
  }, key);
  const ids = new Set<string>();
  for (const row of results.items) {
    const parsed = z.object({id:z.object({videoId})}).safeParse(row);
    if (parsed.success) ids.add(parsed.data.id.videoId);
  }
  return {rows:ids.size ? await details(ids,key,category,now,minAge,maxAge) : [], next:results.nextPageToken};
}

async function details(ids:Set<string>, key:string, category:string, now:number, minAge:number, maxAge:number,
  owners?:Map<string,string>):Promise<Candidate[]> {
  const rows = await request('videos', {part:'snippet,statistics,status',id:[...ids].join(','),
    fields:'items(id,snippet(title,channelId,channelTitle,publishedAt,defaultAudioLanguage,defaultLanguage,liveBroadcastContent),statistics(viewCount,likeCount),status(privacyStatus,uploadStatus))'}, key);
  const picks:Candidate[] = [];
  for (const row of rows.items) {
    const parsed = video.safeParse(row);
    if (!parsed.success) continue;
    const {id, snippet, statistics} = parsed.data;
    if (owners && (!snippet.channelId || owners.get(id)!==snippet.channelId)) continue;
    if (!ids.delete(id) || !englishTitle(snippet.title) || blockedInput(snippet.title) || blockedInput(snippet.channelTitle)) continue;
    if (category === 'business' && !businessSignal.test(snippet.title + ' ' + snippet.channelTitle)) continue;
    if (focusedQueries.has(category) && /#(?:comedy|moralstories|prank|skit|funny)/i.test(snippet.title)) continue;
    const age = now - Date.parse(snippet.publishedAt);
    if (age < minAge*hour || age > maxAge*hour || statistics.viewCount < 10000 || statistics.likeCount < 500) continue;
    picks.push({id,channelId:snippet.channelId,title:snippet.title,channel:snippet.channelTitle,publishedAt:snippet.publishedAt,
      views:statistics.viewCount,likes:statistics.likeCount});
  }
  return picks;
}

// Stable IDs keep the selected creators when handles change.
const moneyCreators = [
  'UCV6KDgJskWaEckne5aPA0aQ', // GrahamStephan
  'UC7eBNeDW1GQf2NJQ6G6gAxw', // TheRamseyShow
  'UCLe_q9axMaeTbjN0hy1Z9xA', // CalebHammer
  'UCGy7SkBjcIAgTiwkXEtPnYg', // andreijikh
  'UCdlNK1xcy-Sn8liq7feNxWw', // grantcardone
  'UCigUBIf-zt_DA6xyOQtq2WA', // clearvaluetax9382
  'UCT3EznhW_CNFcfOlyDNTLLw', // MinorityMindset
  'UCoSw1rKMkCbwzKpkC0OjRKA', // ErikaKullberg
  'UC5fI3kxC-ewZ6ZXEYgznM7g', // codiesanchezct
  'UCUvvj5lwue7PspotMDjk5UA', // MeetKevin
  'UCFBpVaKCC0ajGps1vf0AgBg', // humphrey
  'UCQglaVhGOBI0BR5S6IJnQPg', // jungernaut
  'UCBayuhgYpKNbhJxfExYkPfA', // daytradewarrior
  'UCMSYZVlQmyG8_2MkIKzg0kw', // theicedcoffeehour
  'UCbLhGKVY-bJPcawebgtNfbw', // altcoindaily
  'UCL-QLzGmf468WAL1U-9g0qA', // craig_percoco
  'UCSPYNpQ2fHv9HJ-q6MIMaPw', // thefinancialdiet
  'UCtlAFoYl2aWb6pMiHCctQHA', // rickygutierrezz
  'UCTovmBbgOEgi4iXqSH3IxjQ', // patrickwieland
  'UCrTFPf6rq5OUSWb7ILW9trg', // ChrisSain
  'UCEc3bAbOtPEUIgpNkViF_PQ', // karltondennis
  'UCPa0bvFsR1mbBpk5mIPFGLA', // VincentChan
  'UCnMn36GT_H0X-w5_ckLtlgQ', // FinancialEducation
  'UC3mjMoJuFnjYRBLon_6njbQ', // RyanScribner
  'UC3F3zZFiRElw2GLwzndp05A', // GabeBult
];
const aiCreators = [
  'UCwAnu01qlnVg1Ai2AbtTMaA', // JeffSu
  'UCawZsQWqfGSbCI5yjkdVkTA', // matthew_berman
  'UCNJ1Ymd5yFuUPtn21xtRbbw', // aiexplained-official
  'UCC-lyoTfSrcJzA1ab3APAgw', // LangChain
  'UCR9j1jqqB5Rse69wjUnbYwA', // AllAboutAI
  'UC_x36zCEGilGpB1m-V4gmjg', // indydevdan
  'UCbo-KbSjJDG6JWQ_MTZ_rNA', // nicksaraev
  'UCui4jxDaMb53Gdh-AZUTPAg', // liamottley
  'UChpleBmo18P08aKCIgti38g', // mreflow
  'UCcIXc5mJsHVYTZR1maL5l9w', // Deeplearningai
  'UCHhYXsLBEVVnbvsq57n1MTQ', // aiadvantage
  'UCPGrgwfbkjTIgPoOh2q1BAg', // DavidOndrej
  'UCMwVTLZIRRUyyVrkjDpn4pA', // ColeMedin
  'UCPsOEI7VUdlJ1k8LtyUQ51Q', // AIJason
  'UC2ojq-nuP8ceeHqiroeKhBA', // nateherk
  'UCPjNBjflYl0-HQtUvOx0Ibw', // GregIsenberg
  'UCfQNB91qRP_5ILeu_S_bSkg', // AlexFinnOfficial
  'UCWZwfV3ICOt3uEPpW6hYK4g', // ai-foundations
  'UCbNIC-svDbtUOH2qsLnPQPg', // HostingerAcademy
  'UC4JX40jDee_tINbkjycV4Sg', // TechWithTim
  'UCSWj8mqQCcrcBlXPi4ThRDQ', // kodekloud
  'UCMcoud_ZW7cfxeIugBflSBw', // RileyBrownAI
  'UCrWUuwQOvfBYi0JQzigbr_g', // GodaGo
  'UC2WmuBuFq6gL08QYG-JjXKw', // intheworldofai
  'UCDSn4Ql7fuyjxsSNOws81iQ', // borntoDev
];
const entertainmentCreators = [
  'UCWOA1ZGywLbqmigxE4Qlvuw', // Netflix
  'UCaWd5_7JhbQBe4dknZhsHJg', // WatchMojo
  'UCvC4D8onUfXzvjTOM-dBfEA', // marvel
  'UCa6vGFO9ty8v5KZJXQxdhaw', // jimmykimmellive
  'UCi8e0iOVk1fEOogdfu4YgfA', // RottenTomatoesTRAILERS
  'UC3sznuotAs2ohg_U__Jzj_Q', // FilmTheory
  'UCjmJDM5pRKbUlVIzDYYWb6g', // warnerbros
  'UCq0OueAsdxH6b8nyAspwViw', // universalpictures
  'UCQJWtTnAHhEG5w4uN0udnUQ', // primevideo
  'UC2iUwfYi_1FCGGqhOUNx-iA', // ScreenRant
  'UCYUQQgogVeQY8cMQamhHJcg', // CinemaSins
  'UCdtXPiqI2cLorKaPrfpKc4g', // EntertainmentTonight
  'UCiKGMZZmZXK-RpbKJGXgH3Q', // AccessHollywood
  'UCDiFRMQWpcp8_KD4vwIVicw', // emergencyawesome
  'UCOpcACMWblDls9Z6GERVi1A', // ScreenJunkies
  'UCjDsbbzHgTrGc4Ff26TJtsA', // enews
  'UCIsbLox_y9dCIMLd8tdC6qg', // VanityFair
  'UCftwRNsjfRo08xYE31tkiyw', // WIRED
  'UCSJPFQdZwrOutnmSFYtbstA', // TheCriticalDrinker
  'UC7yRILFFJ2QZCykymr8LPwA', // NewRockstars
  'UC7v3-2K1N84V67IF-WTRG-Q', // JeremyJahns
  'UCCqEeDAUf4Mg0GgEN658tkA', // ChrisStuckmann
  'UCq3hT5JPPKy87JGbDls_5BQ', // heavyspoilers
  'UC5hX0jtOEAobccb2dvSnYbw', // Collider
  'UCz1GPotHecuLngiLuY739QQ', // RottenTomatoesTV
];
// Resolve all news uploads playlists in one request by stable YouTube channel ID.
const newsChannels = [
  'UC16niRr50-MSBwiO3YDb3RA', // BBC News
  'UCupvZG-5ko_eiXAupbDfxWw', // CNN
  'UCBi2mrWuNuyYy4gbM6fU18Q', // ABC News
  'UCn8zNIfYAQNdrFRrr8oibKw', // VICE
  'UCNye-wNBqNL5ZzHSJj3l8Bg', // Al Jazeera English
  'UCZFMm1mMw0F81Z37aaEzTUA', // NDTV
  'UCXIJgqnII2ZOINSWNOGFThA', // Fox News
  'UC9k-yiEpRHMNVOnOi_aQK8w', // Inside Edition
  'UCeY0bbntWzzVIaj2z3QigXg', // NBC News
  'UCYPvAwZP8pZhSMW8qs7cVCw', // India Today
  'UCef1-8eOpJgud7szVPlZQAQ', // CNN-News18
  'UC_gUM8rL-Lrg6O3adPW9K1g', // WION
  'UC7fWeaHhqgM4Ry-RMpM2YYw', // TRT World
  'UCaXkIU1QidjPwiAYu6GcHjg', // MS NOW
  'UCz8QaiQxApLq8sLNcszYyJw', // Firstpost
  'UCtFQDgA8J8_iiwc5-KoAQlg', // ANI News
  'UCHJuQZuzapBh-CuhRYxIZrg', // Insider
  'UCoMdktPbSTixAyNGwb-UYkQ', // Sky News
  'UCknLrEdhRCp1aegoMqRaCZg', // DW News
  'UC8p1vwvWtl6T73JiExfWs1g', // CBS News
  'UC1yBKRuGpC1tSM73A0ZjYjQ', // The Young Turks
  'UCHpw8xwDNhU9gdohEcJu4aA', // The Guardian
  'UCg40OxZ1GYh3u3jBntB6DLg', // Forbes Breaking News
  'UC83jt4dlz1Gjl58fzQrrKZg', // CNA Channel NewsAsia
  'UCQfwfsi5VrQ8yKZ-UWmAEFg', // France 24 English
];
const basketballChannels = [
  'UCWJ2lWNubArHWmf3FIHbfcQ', // NBA
  'UCVSSpcmZD2PwPBqb8yKQKBA', // NBAonESPN
  'UCFw3-5NBx1XJTaF0TPcK8iQ', // NBAonNBC
  'UCelJn8OI283lFpgqRHoj7sg', // NBAonPrime
  'UCB6qesFydFv5mMdQzKqC0cQ', // NBACanada
  'UCZkd1SsoIdSY-8FEvvwRyEw', // LockedOnNBA
  'UCvZi1jVVZ2yq0k5kkjzmuGw', // chicagobulls
  'UCeYc_OjHs3QNxIjti2whKzg', // warriors
  'UC8CSt-oVqy8pUAoKSApTxQw', // Lakers
  'UCMfT9dr6xC_RIWoA9hI0meQ', // Celtics
  'UCpXdQhy6kb5CTD8hKlmOL3w', // OKCThunder
  'UC3HPbvB6f58X_7SMIp6OPYw', // ThinkingBasketball
  'UCw8h_jH2gB20wcZTJiaQNCA', // HoopsTonight
  'UCoDfZzwJNFJ2lVgF41tUX0A', // GoldenHoopsProduction
  'UCJ3u2OkwClq8-dxDVDa2fBg', // HoopReports
  'UC3L9XPe0_FGfRG-CMGtBvFg', // JxmyHighroller
  'UCqQo7ewe87aYAe7ub5UqXMw', // Houseofhighlights
  'UC9-OpMMVoNP5o10_Iyq7Ndw', // BleacherReport
  'UCiWLfSweyRNmLpgEHekhoAg', // espn
  'UCja8sZ2T4ylIqjggA1Zuukg', // CBSSports
  'UCi9ACGG8NptsQhaMyezITEw', // YahooSports
  'UCPAt6z5uX_c5Eo_cSNROzYw', // SportsIllustrated
  'UCatlyoGLwmdnidMJZTJnSbg', // TheScore
  'UCWre6ryuk_CnWwx4uZCKuAw', // SportingNews
  'UCrKucnER_1PdAw7Fc-4-nrA', // SportsCenter
  'UCCl9GMgbh3IbMwyMcU3YLjA', // TheAthletic
  'UCqZQlzSHbVJrwrn5XvzrzcA', // NBCSports
];
const wellnessChannels = [
  'UCHCZnC9akNA9pBP7aJGNKdg', // Doctorly
  'UCfQgsKhHjSyRLOp9mnffqVg', // RenaissancePeriodization
  'UCnxmUrGMtpQT844Yd_l7Zyg', // DrDrayzday
  'UC0QHWhjbe5fGJEPz3sVb6nw', // DoctorMike
  'UC2D2CMWXMOVWx7giW1n3LIg', // HubermanLab
  'UC8fQzKHIhSoZeSq3bwQx4mw', // MayoClinic
  'UCddn8dUxYdgJz3Qr5mjADtA', // NutritionFactsOrg
  'UCxyiSz4m161Z6frOsFxJpgw', // ClevelandClinic
  'UC8kGsMa0LygSX9nkBcBH1Sg', // PeterAttiaMD
  'UC07-dOwgza1IguKA86jqxNA', // WHO
  'UCATNzbTbfeoMhNonZGZmrhA', // JohnsHopkinsMedicine
  'UCzaH06jOrwGOgzbXwS_ga_w', // WebMD
  'UC3JhfsgFPLSLNEROQCdj-GQ', // Headspace
  'UCFKE7WVJfvaHW5q283SxchA', // YogaWithAdriene
  'UCkJEpR7JmS36tajD34Gp4VA', // Psych2go
  'UCL2QpphEeZFYwk6-WXD6hpA', // DrTraceyMarks
  'UCpuqYFKLkcEryEieomiAv3Q', // TherapyinaNutshell
  'UCERm5yFZ1SptUEU4wZ2vJvw', // JeremyEthier
  'UCeJFgNahi--FKs0oJyeRDEw', // HybridCalisthenics
  'UCyPYQTT20IgzVw92LDvtClw', // SquatUniversity
  'UC68TLK0mAEzUyHx5x5k-S1Q', // JeffNippard
  'UCiP6wD_tYlYLYh3agzbByWQ', // FitnessBlender
  'UCe0TLA0EsQbE-MjuHXevj2A', // ATHLEANX
  'UCov2EYNc8kokXIhqSTRGDyA', // DrKaranRajan
  'UC9HQXWbt14wTdr_Tzc8ZE0A', // DoctorYoun
  'UCWF8SqJVNlx-ctXbLswcTcA', // FoundMyFitness
  'UCS-gN7Jui5cJIAMOF7yoqPw', // ThomasDeLauer
  'UCmTe0LsfEbpkDpgrxKAWbRA', // BobandBrad
  'UCosmc75v-B2Dk7GWyEyFFMw', // NutritionMadeSimple
  'UCgRBRE1DUP2w7HTH9j_L4OQ', // MedlifeCrisis
  'UCMSsLqxqvZsNXi0Z-VjN89A', // DoctorMikeHansen
  'UCdZmX-f3TDaRhnhM4KLM4SQ', // DoctorER
  'UCoaI5is-bILT3XVctKl5hpA', // TheBentist
  'UC2A6IJQ6AZaK_f_r24his6g', // DrSermedMezher
  'UCZUUZFex6AaIU4QTopFudYA', // growwithjo
  'UCpQ34afVgk8cRQBjSJ1xuJQ', // MadFit
  'UCiPW7OlzTfQjR_vLlkYPZCg', // DrCellini
  'UC-_aWEhUBpH86D1VR0OhVrw', // MedicalCentric
  'UCG-iSMVtWbbwDDXgXXypARQ', // MedCram
  'UCPyMN8DzkFl2__xnTEiGZ1w', // RegisteredNurseRN
  'UCtK6jT1J2qSkjrJN5dqTNRA', // DoctorHoeflinger
  'UC6QYFutt9cluQ3uSM963_KQ', // NinjaNerdOfficial
  'UCl8TEoIOnMq_5ntJOYMq-Zg', // DrJulie
  'UCkq9D1zjzszGX8Q-kI_hFCA', // DrAlexGeorge
  'UCREeA-1pswf4RTeYIKdAoBg', // DrWilliamLi
];
const creatorGroups = {news:newsChannels, ai:aiCreators, money:moneyCreators, entertainment:entertainmentCreators};
function isCreatorTopic(id:string):id is keyof typeof creatorGroups {
  return Object.hasOwn(creatorGroups,id);
}
const channel = z.object({id:z.string().min(1),contentDetails:z.object({
  relatedPlaylists:z.object({uploads:z.string().min(1)})
})});
const upload = z.object({contentDetails:z.object({videoId,videoPublishedAt:z.string().datetime()})});
const windows = [72, 7*24, 30*24, 365*24, Infinity];
const byViews = (a:Pick,b:Pick)=>b.views-a.views || b.likes-a.likes || b.publishedAt.localeCompare(a.publishedAt);

// Select the newest eligible upload before comparing popularity. Reserve both
// publisher names and channel IDs across all age windows for this category.
function creatorName(v:Candidate) {
  return v.channel.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
}
function addCreators(selected:Candidate[], batch:Candidate[], rank:(a:Pick,b:Pick)=>number) {
  const ids = new Set<string>(), channels = new Set<string>(), names = new Set<string>();
  function reserve(v:Candidate) {
    const name = creatorName(v);
    if (ids.has(v.id) || names.has(name) || (v.channelId && channels.has(v.channelId))) return false;
    ids.add(v.id);
    names.add(name);
    if (v.channelId) channels.add(v.channelId);
    return true;
  }
  selected.forEach(reserve);
  const latest = batch.sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt) || rank(a,b))
    .filter(reserve);
  selected.push(...latest.sort(rank).slice(0,10-selected.length));
}

// Independently check the final feed against every eligible candidate seen in this refresh.
function ready(selected:Candidate[], pool:Candidate[], complete:boolean):Result {
  const latest = selected.filter(v=>!pool.some(other=>
    (creatorName(other)===creatorName(v) || (v.channelId && other.channelId===v.channelId))
    && Date.parse(other.publishedAt)>Date.parse(v.publishedAt))).length;
  const channels = new Set(selected.map(v=>v.channelId).filter(Boolean)).size;
  const selection = {eligible:pool.length,channels,latest,complete};
  return {selection,status:'ready',videos:selected.map(({id,title,channel,publishedAt,views,likes})=>
    ({id,title,channel,publishedAt,views,likes}))};
}

// Use actual uploads rather than matching channel names in free-text search.
const uploadGroups = {...creatorGroups,...backupChannels,basketball:basketballChannels,wellness:wellnessChannels};
async function creatorPicks(key:string, now:number, topic:keyof typeof uploadGroups,
  pool:Candidate[]=[], signal?:RegExp, requestKey:string=topic):Promise<Result> {
  const creators = uploadGroups[topic];
  const owners = new Map<string,string>();
  const published = new Map<string,number>();
  let failed = false;
  let loaded = 0;
  let fallbackRequests = 0;
  const cursor = {token:'',pages:0,oldest:Infinity};
  const feeds = creators.map(id=>({id,playlistId:'',...cursor}));
  {
    const result = await request('channels',{part:'contentDetails',id:creators.join(','),maxResults:'50',
      fields:'items(id,contentDetails/relatedPlaylists/uploads)'},key);
    const playlists = new Map<string,string>();
    for (const row of result.items) {
      const source = channel.safeParse(row);
      if (source.success) playlists.set(source.data.id,source.data.contentDetails.relatedPlaylists.uploads);
    }
    if (signal && !playlists.size) throw Error('No topic playlists available');
    for (const feed of feeds) {
      feed.playlistId = playlists.get(feed.id) ?? '';

    }
  }
  const pageLimit = topic==='news' ? 12 : signal ? 1 : 4;
  const selected:Candidate[] = [];
  for (const maxAge of windows) {
    const cutoff = now-maxAge*hour;
    for (let i=0; i<feeds.length; i+=8) {
      await Promise.all(feeds.slice(i,i+8).map(async feed=>{
        if (feed.pages && !feed.token) return;
        try {
          // Bound quota even for very large archives or repeated page tokens.
          while (feed.pages<pageLimit && feed.oldest>=cutoff) {
            let page;
            if (feed.playlistId) {
              try {
                page = await request('playlistItems',{part:'contentDetails',playlistId:feed.playlistId,
                  maxResults:'50',fields:'nextPageToken,items(contentDetails(videoId,videoPublishedAt))',
                  ...(feed.token ? {pageToken:feed.token} : {})},key);
              } catch (error) {
                if (feed.pages) throw error;
                feed.playlistId = '';
              }
            }
            if (!page) {
              // Some channels have no public uploads playlist. Keep the same
              // channel ID and verify ownership again in videos.list.
              if (++fallbackRequests>3) throw Error('Channel search budget reached');
              const searchPage = await request('search',{part:'snippet',type:'video',channelId:feed.id,
                order:'date',maxResults:'50',safeSearch:'strict',relevanceLanguage:'en',
                fields:'nextPageToken,items(id/videoId,snippet/publishedAt)',
                ...(feed.token ? {pageToken:feed.token} : {})},key);
              page = {nextPageToken:searchPage.nextPageToken,items:searchPage.items.map(row=>{
                const item=z.object({id:z.object({videoId}),snippet:z.object({publishedAt:z.string().datetime()})}).parse(row);
                return {contentDetails:{videoId:item.id.videoId,videoPublishedAt:item.snippet.publishedAt}};
              })};
            }
            loaded++;
            feed.pages++;
            for (const item of page.items) {
              const parsed = upload.safeParse(item);
              if (!parsed.success) continue;
              const {videoId:id,videoPublishedAt} = parsed.data.contentDetails;
              const time = Date.parse(videoPublishedAt);
              feed.oldest = Math.min(feed.oldest,time);
              if (!owners.has(id)) {
                owners.set(id,feed.id);
                published.set(id,time);
              }
            }
            feed.token = page.nextPageToken ?? '';
            if (!feed.token) break;
          }
        } catch {
          failed = true;
          feed.pages = pageLimit;
          feed.token = '';
        }
      }));
    }
    if (!loaded) throw Error('No creator playlists available');
    const ids = [...published].filter(([,time])=>time>=cutoff && time<=now).map(([id])=>id);
    const batch:Candidate[] = [];
    let detailsFailed = false;
    // High-volume news channels need several statistics batches per window.
    const concurrency = topic==='news' || signal ? 6 : 1;
    for (let i=0; i<ids.length && !detailsFailed; i+=50*concurrency) {
      const requests:Promise<Candidate[]>[] = [];
      for (let j=i; j<Math.min(ids.length,i+50*concurrency); j+=50) {
        const chunk = ids.slice(j,j+50);
        for (const id of chunk) published.delete(id);
        requests.push(details(new Set(chunk),key,topic,now,0,maxAge,owners));
      }
      for (const result of await Promise.allSettled(requests)) {
        if (result.status==='fulfilled') batch.push(...result.value.filter(v=>!signal || signal.test(v.title+' '+v.channel)));
        else detailsFailed = failed = true;
      }
    }
    pool.push(...batch);
    addCreators(selected,batch,byViews);
    if (selected.length===10 || detailsFailed) break;
  }
  if (failed) {
    const entry = cache.get(requestKey);
    if (entry) entry.until = Date.now()+5*60000;
    if (!selected.length) return {status:'unavailable',videos:[]};
  }
  return ready(selected.sort(byViews),pool,!failed);
}

// Search YouTube using public publisher names and section terms. Never
// retrieve the supplied sites or forward raw URLs, query strings or user IDs.
function customQueries(category:string, rule?:InterestSources) {
  const label = labelOf(category);
  if (!rule || rule.id!==category) return [label];
  const publishers = rule.urls.map(raw=>{
    const {hostname,pathname} = new URL(raw);
    const brand = hostname.replace(/^www\./,'').split('.')[0];
    const section = pathname.replace(/[^a-zA-Z0-9]+/g,' ').trim().slice(0,40);
    return [brand,section].filter(Boolean).join(' ');
  });
  const terms = [...new Set([...rule.keywords,...publishers])];
  const queries:string[] = [];
  let group = '';
  for (const term of terms) {
    if (group && group.length + term.length > 180) {
      queries.push(label+' '+group);
      group = '';
    }
    group += (group ? '|' : '') + term;
  }
  if (group) queries.push(label+' '+group);
  return queries.length ? queries : [label];
}

// A broad view-count search often exhausts its first pages on unrelated
// Shorts. Try narrower searches inside the current band before going older.
function searchPlan(category:string, rule?:InterestSources) {
  // Only use the topic's own publishers when search is sparse or unavailable.
  if (Object.hasOwn(backupChannels,category)) {
    const uploads=category as keyof typeof backupChannels;
    const signal = uploads==='business' ? businessSignal
      : uploads==='startups' ? /\b(?:entrepreneur\w*|start[ -]?ups?|founders?|business\w*|companies|company|invest\w*|venture|sales|marketing|customers?|profits?|revenue|pitch\w*|funding|raise[ds]?|build\w*|launch\w*|scale|scaling|ceos?|saas|y combinator|techcrunch|starter story|hormozi|my first million)\b/i
      : uploads==='leadership' ? /\b(?:lead\w*|manag\w*|coach\w*|teams?|success\w*|habit\w*|communicat\w*|influence|decision\w*|confidence|discipline|mindset|motivat\w*|trust|resilience|career\w*|skills?|goals?|productiv\w*|culture|ceos?|mentors?|simon sinek|john maxwell|jocko|harvard business review)\b/i
      : /./;
    return {uploads,signal,extra:[]};
  }
  if (category==='markets') return {
    uploads:'money' as const,
    extra:[],
    signal:/\b(?:stocks?|markets?|finance|financial|invest\w*|econom\w*|inflation|fed|interest rates?|earnings|shares?|etfs?|bonds?|nasdaq|s&p|bitcoin|crypto\w*|real estate|mortgages?|banks?|recession|dividends?|tariffs?)\b/i
  };
  if (category==='health') return {
    uploads:'wellness' as const,
    extra:['nutrition health','fitness workout','sleep longevity','mental health'],
    signal:/\b(?:health\w*|wellness|wellbeing|doctor\w*|dr|medicine|medical|hospital|clinic|yoga|anatomy|calisthenics|therapy|skincare|mental health|hydration|running|mobility|lifting|nutri\w*|diet\w*|protein|fitness|exercise\w*|workouts?|sleep\w*|longevity|weight loss|fat loss|metaboli\w*|muscle\w*|cardio|strength training|stress|anxiety|blood pressure|blood sugar|diabetes|cholesterol|heart disease|gut microbiome|meditation)\b/i
  };
  if (isCustom(category) && rule?.id===category) {
    const league = rule.keywords.find(k=>/^nba$/i.test(k));
    if (league || /\b(?:nba|wnba|basketball)\b/i.test(labelOf(category)) || rule.urls.some(url=>{
      const u=new URL(url);
      return /(^|\.)nba\.com$/i.test(u.hostname) || /^\/nba(?:\/|$)/i.test(u.pathname);
    })) return {
      uploads:'basketball' as const,
      extra:['NBA','NBA highlights'],
      signal:/\b(?:nba\w*|wnba|basketball|hoops|lakers|celtics|chicago bulls|golden state warriors|lebron|steph curry|jokic|doncic|wembanyama)\b/i
    };
  }
}

// Search disjoint age bands, stopping as soon as ten distinct creators qualify.
async function collect(queries:string[], key:string, category:string, now:number, cacheKey:string, rule?:InterestSources):Promise<Result> {
  const picks:Candidate[] = [], pool:Candidate[] = [];
  const plan=searchPlan(category,rule);
  const focusSearch=!!plan && !Object.hasOwn(backupChannels,category);
  const uploads:Candidate[]=[];
  let searched=false;
  let blocked=false;
  let searchFailed=false;
  let uploadsComplete=false;
  let minAge = 0, complete = true;
  for (const maxAge of windows) {
    const batch=uploads.filter(v=>{
      const age=now-Date.parse(v.publishedAt);
      return age>=minAge*hour && age<=maxAge*hour;
    });
    const enough=()=>{
      const preview=[...picks];
      addCreators(preview,batch,byViews);
      return preview.length===10;
    };
    const queue=queries.map(query=>({query,token:undefined as string|undefined}));
    if (plan) {
      // Bound the extra search quota to four recent probes and one per older band.
      for (const query of plan.extra.slice(0,minAge ? 1 : 4)) queue.push({query,token:undefined});
    }
    for (const [index,{query,token}] of queue.entries()) {
      if (blocked || ((minAge || index>=queries.length) && enough())) break;
      try {
        const result=await search(query,key,category,now,minAge,maxAge,token,focusSearch);
        searched=true;
        batch.push(...result.rows.filter(v=>!focusSearch || plan.signal.test(v.title+' '+v.channel)));
        if (!token && result.next && (!plan || index<queries.length)) {
          queue.push({query,token:result.next});
        }
      } catch (error) {
        if (plan) {
          // Keep other searches and older bands available after an isolated error.
          searchFailed=true;
          if (error instanceof SearchLimit) blocked=true;
          continue;
        }
        if (!picks.length && !batch.length) throw error;
        const current = cache.get(cacheKey);
        if (current) current.until = Date.now()+5*60000;
        complete = false;
        break;
      }
    }
    if (!minAge && plan && !enough()) {
      // Search can run out of quota separately from uploads. Reuse the
      // channel ownership and language checks, and retain the age bands.
      try {
        const result=await creatorPicks(key,now,plan.uploads,uploads,plan.signal,cacheKey);
        uploadsComplete=result.selection?.complete===true;
        if (uploadsComplete) searched=true;
      } catch { /* Continue with the search results. */ }
      batch.push(...uploads.filter(v=>now-Date.parse(v.publishedAt)<=maxAge*hour));
    }
    const unique = [...new Map(batch.map(v=>[v.id,v])).values()];
    pool.push(...unique);
    addCreators(picks,unique,byViews);
    if (picks.length===10 || !complete) break;
    minAge = maxAge;
  }
  if (!searched && !picks.length) throw Error('No successful video lookup');
  if (plan && (picks.length<10 || (searchFailed && !uploadsComplete))) {
    const entry=cache.get(cacheKey);
    if (entry) entry.until=Date.now()+5*60000;
  }
  return ready(picks.sort(byViews),pool,complete && searched && (!searchFailed || (uploadsComplete && picks.length===10)));
}

export async function youtubePicks(category:string, rule?:InterestSources):Promise<Result> {
  if (!isCreatorTopic(category) && !validInterest(category)) throw Error('Invalid topic');
  const key = process.env.YOUTUBE_API_KEY?.trim();
  if (!key) return {status:'disabled',videos:[]};
  const queries = isCustom(category) ? customQueries(category,rule) : [];
  const cacheKey = isCustom(category) ? JSON.stringify([category,queries]) : category === 'tech' ? 'ai' : category;
  const now = Date.now();
  for (const [k,v] of cache) if (v.until <= now) cache.delete(k);
  let entry = cache.get(cacheKey);
  if (!entry) {
    // Bound cold searches and coalesce simultaneous requests per server instance.
    if (cache.size >= 100) return {status:'unavailable',videos:[]};
    const pending = (isCreatorTopic(cacheKey)
      ? creatorPicks(key,now,cacheKey)
      : collect(queries.length ? queries : [focusedQueries.get(category) ?? topics.find(t=>t.id===category)!.label],key,category,now,cacheKey,rule))
      .catch(():Result=>{
        const current = cache.get(cacheKey);
        if (current) current.until = Date.now()+5*60000;
        return {status:'unavailable',videos:[]};
      });
    entry = {until:now+6*hour,pending};
    cache.set(cacheKey,entry);
  }
  const result = await entry.pending;
  if (queries.length && rule?.id===category && result.selection) {
    return {...result,selection:{...result.selection,keywords:rule.keywords.length,websites:rule.urls.length}};
  }
  return result;
}

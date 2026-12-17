export const aiSources = [
  { domain:'openai.com', path:'/news/', priority:'P0', coverage:'OpenAI News: ChatGPT, Codex, models and agents' },
  { domain:'anthropic.com', path:'/news', priority:'P0', coverage:'Anthropic News: Claude, agents and safety' },
  { domain:'deepmind.google', path:'/blog/', priority:'P0', coverage:'Google DeepMind: Gemini, research and scientific AI' },
  { domain:'blog.google', path:'/technology/ai/', priority:'P0', coverage:'Google AI Blog: products and AI features' },
  { domain:'blogs.microsoft.com', path:'/ai/', priority:'P0', coverage:'Microsoft AI: Copilot and enterprise AI' },
  { domain:'blogs.nvidia.com', path:'/', priority:'P0', coverage:'NVIDIA Blog: AI hardware and infrastructure' },
  { domain:'huggingface.co', path:'/blog', priority:'P0', coverage:'Hugging Face: open-source AI and models' },
  { domain:'github.blog', path:'/changelog/', priority:'P0', coverage:'GitHub Changelog: Copilot and developer automation' },
  { domain:'ai.meta.com', path:'/blog/', priority:'P1', coverage:'Meta AI: open models and research' },
  { domain:'aws.amazon.com', path:'/blogs/machine-learning/', priority:'P1', coverage:'AWS Machine Learning: cloud AI and enterprise architecture' },
] as const;
const aiDomains = aiSources.map(source => source.domain);

export const topics = [
  {id:'ai',label:'Artificial intelligence',icon:'✦',domains:[...aiDomains,'theverge.com','technologyreview.com','techcrunch.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'india',label:'India politics',icon:'🇮🇳',domains:['indianexpress.com','thehindu.com','bbc.com','reuters.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'business',label:'Business',icon:'▥',domains:['wsj.com','ft.com','bloomberg.com','nytimes.com','reuters.com','cnbc.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'tech',label:'Technology',icon:'⌘',domains:[...aiDomains,'news.google.com','cnn.com','theverge.com','wired.com','techcrunch.com','arstechnica.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'world',label:'World news',icon:'🌐',domains:['news.google.com','cnn.com','bbc.com','reuters.com','apnews.com','npr.org','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'health',label:'Health & wellness',icon:'♥',domains:['who.int','nih.gov','npr.org','bbc.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'sports',label:'Sports',icon:'⚽',domains:['espn.com','bbc.com','reuters.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'education',label:'Education',icon:'▤',domains:['edweek.org','npr.org','bbc.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'science',label:'Science',icon:'⚗',domains:['nature.com','science.org','nasa.gov','npr.org','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'leadership',label:'Leadership',icon:'◎',domains:['hbr.org','mckinsey.com','ft.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'markets',label:'Markets & finance',icon:'↗',domains:['ft.com','bloomberg.com','nytimes.com','wsj.com','reuters.com','cnbc.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'startups',label:'Entrepreneurship',icon:'🚀',domains:['techcrunch.com','inc.com','hbr.org','youtube.com','podcasts.apple.com','open.spotify.com']},
] as const;
export const discoveryLanguages = ['Any language','English','Spanish','Tamil','Hindi'] as const;
export type DiscoveryItem = {aiRestricted?:boolean;id:string;category:string;title:string;publisher:string;url:string;kind:'audio'|'video'|'article';language:string;publishedAt:string;
  publishedTime?:string; storyKey?:string; relevance?:number; youtubeViews?:string; youtubeLikes?:string;
  durationMinutes?:number; official?:boolean; significant?:boolean; quality?:number; editorPick?:boolean;
};
export type DiscoveryFeed = {category:string;day:string|null;status:string;items:DiscoveryItem[];
  views?:Partial<Record<DiscoveryFilter,DiscoveryItem[]>>;
  editionIds?:string[];
  windowHour?:number;
  updatedAt?:string;
};
export function catalog(feed:DiscoveryFeed) {
  const rows=[...feed.items,...Object.values(feed.views??{}).flat()];
  return [...new Map(rows.map(item=>[item.id,item])).values()];
}
export type DiscoveryData = {dailyMix?:DiscoveryItem[];votes?:import('./radio-plan').Vote[];radioProfile?:import('./radio-plan').Profile;owner?:string;trending?:string[];interests:string[];language:string;feeds:DiscoveryFeed[];saved:DiscoveryItem[]};
export type ListenTab = 'Discover'|'My Library'|'Create';
export const listenTabs: ListenTab[] = ['Discover','My Library','Create'];
export const openLabel = (item:DiscoveryItem) => item.kind==='audio'?'Open podcast':item.kind==='video'?'Open video':'Read article';

export function browseSources(topic:string,language:string){
  const query=encodeURIComponent(topic+' news podcast'+(language==='Any language'?'':' '+language));
  return [{name:'Search Spotify',url:'https://open.spotify.com/search/'+query},
    {name:'Search YouTube',url:'https://www.youtube.com/results?search_query='+query}];
}

export const discoveryFilters = ['For You','Trending','Latest','Listen Only','Saved'] as const;
export type DiscoveryFilter = typeof discoveryFilters[number];

export function filterPicks(filter:DiscoveryFilter, items:DiscoveryItem[], saved:DiscoveryItem[], trending:string[]) {
  switch(filter) {
    case 'Saved': return saved;
    case 'Listen Only': return items.filter(i=>i.kind!=='article');
    case 'Latest': return [...items].sort((a,b)=>Date.parse(b.publishedTime??b.publishedAt)-Date.parse(a.publishedTime??a.publishedAt));
    case 'Trending': {
      const rank = new Map(trending.map((id,index)=>[id,index]));
      const rising=items.filter(i=>rank.has(i.id)).sort((a,b)=>rank.get(a.id)!-rank.get(b.id)!);
      return rising.length?rising:items;
    }
    default: return items;
  }
}

export function pickLabels(item:DiscoveryItem, trending:string[], today=new Date().toISOString().slice(0,10)) {
  const labels:string[]=[];
  if(trending.includes(item.id)) labels.push('🔥 Trending');
  if(item.significant && item.publishedAt===today) labels.push('⚡ Breaking');
  if(item.kind==='audio') labels.push('🎧 Audio');
  if(item.official) labels.push('✓ Official');
  if(item.editorPick) labels.push('⭐ Editor’s Pick');
  if(item.kind!=='article' && item.durationMinutes) labels.push('🕒 '+item.durationMinutes+' min');
  if(item.youtubeViews) labels.push('YouTube · '+Number(item.youtubeViews).toLocaleString()+' views');
  if(item.youtubeLikes) labels.push('YouTube · '+Number(item.youtubeLikes).toLocaleString()+' likes');
  return labels;
}

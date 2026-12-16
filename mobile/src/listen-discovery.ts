export const topics = [
  {id:'ai',label:'Artificial intelligence',icon:'✦',domains:['openai.com','theverge.com','technologyreview.com','techcrunch.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'india',label:'India politics',icon:'🇮🇳',domains:['indianexpress.com','thehindu.com','bbc.com','reuters.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'business',label:'Business',icon:'▥',domains:['wsj.com','ft.com','reuters.com','cnbc.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'tech',label:'Technology',icon:'⌘',domains:['theverge.com','wired.com','techcrunch.com','arstechnica.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'world',label:'World news',icon:'🌐',domains:['bbc.com','reuters.com','apnews.com','npr.org','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'health',label:'Health & wellness',icon:'♥',domains:['who.int','nih.gov','npr.org','bbc.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'sports',label:'Sports',icon:'⚽',domains:['espn.com','bbc.com','reuters.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'education',label:'Education',icon:'▤',domains:['edweek.org','npr.org','bbc.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'science',label:'Science',icon:'⚗',domains:['nature.com','science.org','nasa.gov','npr.org','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'leadership',label:'Leadership',icon:'◎',domains:['hbr.org','mckinsey.com','ft.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'markets',label:'Markets & finance',icon:'↗',domains:['ft.com','wsj.com','reuters.com','cnbc.com','youtube.com','podcasts.apple.com','open.spotify.com']},
  {id:'startups',label:'Entrepreneurship',icon:'🚀',domains:['techcrunch.com','inc.com','hbr.org','youtube.com','podcasts.apple.com','open.spotify.com']},
] as const;
export const discoveryLanguages = ['Any language','English','Spanish','Tamil','Hindi'] as const;
export type DiscoveryItem = {id:string;category:string;title:string;publisher:string;url:string;kind:'audio'|'video'|'article';language:string;publishedAt:string};
export type DiscoveryFeed = {category:string;day:string|null;status:string;items:DiscoveryItem[]};
export type DiscoveryData = {interests:string[];language:string;feeds:DiscoveryFeed[];saved:DiscoveryItem[]};
export type ListenTab = 'Discover'|'My Library'|'Create';
export const listenTabs: ListenTab[] = ['Discover','My Library','Create'];
export const openLabel = (item:DiscoveryItem) => item.kind==='audio'?'Open podcast':item.kind==='video'?'Open video':'Read article';

export function browseSources(topic:string,language:string){
  const query=encodeURIComponent(topic+' news podcast'+(language==='Any language'?'':' '+language));
  return [{name:'Search Spotify',url:'https://open.spotify.com/search/'+query},
    {name:'Search YouTube',url:'https://www.youtube.com/results?search_query='+query}];
}

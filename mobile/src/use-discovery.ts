import { isCustom, topicLabel, preferenceRequest } from './listen-custom-topics';
import { useEffect, useRef, useState } from 'react';
import { filterPicks, pickLabels, type DiscoveryFilter, topics, type DiscoveryData, type DiscoveryItem, type InterestSources } from './listen-discovery';
export function useDiscovery(load:()=>Promise<DiscoveryData>,post:(action:object)=>Promise<unknown>){
  const writing=useRef(false);
  const [filter,setFilter]=useState<DiscoveryFilter>('For You');
  const [data,setData]=useState<DiscoveryData>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [checking,setChecking]=useState(false),[checked,setChecked]=useState(false);
  const [selected,select]=useState(''),[editing,edit]=useState(false),[version,refresh]=useState(0);
  const [interests,setInterests]=useState<string[]>([]),[language,setLanguage]=useState('Any language');
  useEffect(()=>{
    let active=true;
    setError('');
    load().then(value=>{if(active){setData(value);setInterests(value.interests);setLanguage(value.language);}})
      .catch(()=>{if(active)setError('Could not load daily picks. Your podcast library is still available.');});
    return ()=>{active=false;};
  },[version,load]);
  async function change(action:object,apply:(current:DiscoveryData)=>DiscoveryData,reloadFeeds=false,refreshTopics:string[]=[]){
    if(writing.current||busy)return;
    writing.current=true;setBusy(true);setError('');
    try {
      await post(action);setData(current=>current&&apply(current));edit(false);
      if(refreshTopics.length){select(refreshTopics[0]);setFilter('For You');}
      for(const id of refreshTopics){
        await post({action:'refresh',category:id}).catch(()=>setError('Interests saved. Some articles are still updating; refresh later.'));
      }
      if(reloadFeeds)refresh(v=>v+1);
    }
    catch(e){setError(e instanceof Error?e.message:'Please try again.');}
    finally{writing.current=false;setBusy(false);}
  }
  const followed=[...topics.filter(t=>data?.interests.includes(t.id)), ...(data?.interests??[]).filter(isCustom).map(id=>({id,label:topicLabel(id)}))];
  const current=followed.find(t=>t.id===selected)??followed.find(t=>{
    const f=data?.feeds.find(row=>row.category===t.id);
    return (f?.views?.['For You']??f?.items)?.some(i=>data?.language==='Any language'||i.language===data?.language);
  })??followed[0];
  const feed=data?.feeds.find(f=>f.category===current?.id);
  const pool=feed?.views?.[filter]??feed?.views?.['For You']??feed?.items;
  const matches=pool?.filter(i=>data?.language==='Any language'||i.language===data?.language)??[];
  const trending=data?.trending??[];
  const items=filterPicks(filter,matches,data?.saved??[],trending);
  const trendCount=filter==='Trending'?items.filter(i=>trending.includes(i.id)).length:0;
  async function reload(library=false){
    if(checking||busy)return;
    setChecking(true);setChecked(false);setError('');
    try{
      const now=new Date();
      const stale=feed?.day!==now.toISOString().slice(0,10)||feed?.windowHour!==Math.floor(now.getUTCHours()/6)*6;
      const due=!feed?.updatedAt || now.getTime()-Date.parse(feed.updatedAt)>=30*60_000;
      if(!library&&current&&filter!=='Saved'&&(stale||due||items.length<10)){
        await post({action:'refresh',category:current.id}).catch(()=>setError('Could not check for a new edition. Showing available picks.'));
      }
      const next=await load();
      setData(next);setChecked(true);
      if(!editing){setInterests(next.interests);setLanguage(next.language);}
    }catch{setError('Could not refresh picks. Please retry.');}
    finally{setChecking(false);}
  }
  const edition=feed?.updatedAt?'Updated '+new Date(feed.updatedAt).toLocaleString(undefined,{
    month:'short',day:'numeric',hour:'numeric',minute:'2-digit'
  }):feed?.day?'Edition · '+feed.day+' UTC':'';
  const labels=(item:DiscoveryItem)=>pickLabels(item,trending);
  const status=checking?'Checking for new picks…':checked&&!error?'Checked for updates.':'';
  const fallbackNote=filter!=='Trending'||trendCount===items.length?'':trendCount
    ?'Trending first, followed by recent picks.':'No trends yet. Showing recent picks for '+current?.label+'.';
  const empty=filter==='Saved'?'Bookmark a pick to find it here.':
    filter==='Listen Only'?'No podcasts or videos match this topic and language.':
    feed?.items.length?'No matches. Try another language in Interests.':'No recent picks yet. Try another topic or come back later.';
  const saved=(item:DiscoveryItem)=>!!data?.saved.some(i=>i.id===item.id);
  return {filter,setFilter,labels,empty,data,error,busy:busy||checking,editing,edit,select,followed,current,feed,items,language,setLanguage,interests,saved,
    reload,status,fallbackNote,edition,
    toggle:(id:string)=>setInterests(ids=>ids.includes(id)?ids.filter(x=>x!==id):[...ids,id]),
    applySettings:(ids:string[],lang:string,sources:InterestSources[])=>{
      const rule = (set:InterestSources[], id:string) => set.find(r=>r.id===id && (r.urls.length||r.keywords.length));
      const changed=ids.filter(id=>isCustom(id)&&(!data?.interests.includes(id) ||
        JSON.stringify(rule(sources,id))!==JSON.stringify(rule(data?.interestSources??[],id))));
      return change(preferenceRequest(ids,lang,sources),s=>({...s,interests:ids,language:lang,interestSources:sources,feeds:s.feeds.map(f=>({...f,views:undefined}))}),true,changed);
    },
    apply:()=>change({action:'preferences',interests,language},s=>{
      return {...s,interests,language,feeds:s.feeds.map(f=>({...f,views:undefined}))};
    },true),
    save:(item:DiscoveryItem)=>change({action:saved(item)?'remove':'save',id:item.id},s=>({...s,saved:saved(item)?s.saved.filter(i=>i.id!==item.id):[item,...s.saved]})),
    track:(id:string)=>{void post({action:'launch',id}).catch(()=>{});}
  };
}

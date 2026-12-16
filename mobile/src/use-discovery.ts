import { useEffect, useState } from 'react';
import { filterPicks, pickLabels, type DiscoveryFilter, topics, type DiscoveryData, type DiscoveryItem } from './listen-discovery';
export function useDiscovery(load:()=>Promise<DiscoveryData>,post:(action:object)=>Promise<unknown>){
  const [filter,setFilter]=useState<DiscoveryFilter>('For You');
  const [data,setData]=useState<DiscoveryData>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [selected,select]=useState(''),[editing,edit]=useState(false),[version,refresh]=useState(0);
  const [interests,setInterests]=useState<string[]>([]),[language,setLanguage]=useState('Any language');
  useEffect(()=>{
    let active=true;
    setError('');
    load().then(value=>{if(active){setData(value);setInterests(value.interests);setLanguage(value.language);}})
      .catch(()=>{if(active)setError('Could not load daily picks. Your podcast library is still available.');});
    return ()=>{active=false;};
  },[version,load]);
  async function change(action:object,apply:(current:DiscoveryData)=>DiscoveryData){
    if(busy)return;
    setBusy(true);setError('');
    try { await post(action);setData(current=>current&&apply(current));edit(false); }
    catch(e){setError(e instanceof Error?e.message:'Please try again.');}
    finally{setBusy(false);}
  }
  const followed=topics.filter(t=>data?.interests.includes(t.id));
  const current=followed.find(t=>t.id===selected)??followed[0];
  const feed=data?.feeds.find(f=>f.category===current?.id);
  const matches=feed?.items.filter(i=>data?.language==='Any language'||i.language===data?.language)??[];
  const trending=data?.trending??[];
  const items=filterPicks(filter,matches,data?.saved??[],trending);
  const labels=(item:DiscoveryItem)=>pickLabels(item,trending);
  const empty=filter==='Saved'?'Bookmark a pick to find it here.':
    filter==='Trending'?'No picks are gaining momentum in this topic and language yet.':
    filter==='Listen Only'?'No podcasts or videos match this topic and language.':
    feed?.items.length?'No matches. Try another language in Interests.':'No recent picks yet. Try another topic or come back later.';
  const saved=(item:DiscoveryItem)=>!!data?.saved.some(i=>i.id===item.id);
  return {filter,setFilter,labels,empty,data,error,busy,editing,edit,select,followed,current,feed,items,language,setLanguage,interests,saved,
    reload:()=>refresh(v=>v+1),
    toggle:(id:string)=>setInterests(ids=>ids.includes(id)?ids.filter(x=>x!==id):[...ids,id]),
    apply:()=>change({action:'preferences',interests,language},s=>({...s,interests,language})),
    save:(item:DiscoveryItem)=>change({action:saved(item)?'remove':'save',id:item.id},s=>({...s,saved:saved(item)?s.saved.filter(i=>i.id!==item.id):[item,...s.saved]})),
    track:(id:string)=>{void post({action:'launch',id}).catch(()=>{});}
  };
}

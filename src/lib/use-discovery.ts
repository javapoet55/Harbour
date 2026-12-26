import { isCustom, labelOf } from './custom-interests';
import { useEffect, useRef, useState } from 'react';
import { filterPicks, pickLabels, type DiscoveryFilter, topics, type DiscoveryData, type DiscoveryItem } from './listen-discovery';
export function useDiscovery(load:()=>Promise<DiscoveryData>,post:(action:object)=>Promise<unknown>,libraryOnly=false){
  // Ignore reads overtaken by a newer request or a successful write.
  const revision=useRef(0);
  const [filter,setFilter]=useState<DiscoveryFilter>('For You');
  const [data,setData]=useState<DiscoveryData>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [checking,setChecking]=useState(false),[checked,setChecked]=useState(false);
  const [selected,select]=useState(''),[editing,edit]=useState(false),[version,refresh]=useState(0);
  const [interests,setInterests]=useState<string[]>([]),[language,setLanguage]=useState('Any language');
  useEffect(()=>{
    const read=++revision.current;
    let active=true;
    load().then(value=>{if(active&&read===revision.current){setError('');setData(value);setInterests(value.interests);setLanguage(value.language);}})
      .catch(()=>{if(active&&read===revision.current)setError('Could not load daily picks. Your podcast library is still available.');});
    return ()=>{active=false;};
  },[version,load]);
  async function change(action:object,apply:(current:DiscoveryData)=>DiscoveryData,reloadFeeds=false){
    if(busy)return;
    setBusy(true);setError('');
    try { await post(action);
      revision.current++;
      if(reloadFeeds){
        edit(false);
        const added=interests.find(id=>isCustom(id)&&!data?.interests.includes(id));
        if(added){select(added);setFilter('For You');}
      }
      setData(current=>current&&apply(current));if(reloadFeeds)refresh(v=>v+1); }
    catch(e){setError(e instanceof Error?e.message:'Please try again.');}
    finally{setBusy(false);}
  }
  const followed=[...topics.filter(t=>data?.interests.includes(t.id)),
    ...(data?.interests??[]).filter(isCustom).map(id=>({id,label:labelOf(id)}))];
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
    const read=++revision.current;
    setChecking(true);setChecked(false);setError('');
    try{
      const now=new Date();
      const stale=feed?.day!==now.toISOString().slice(0,10)||feed?.windowHour!==Math.floor(now.getUTCHours()/6)*6;
      const due=!feed?.updatedAt || now.getTime()-Date.parse(feed.updatedAt)>=30*60_000;
      if(!library&&current&&filter!=='Saved'&&(stale||due||items.length<10)){
        await post({action:'refresh',category:current.id}).catch(e=>{
          if(read===revision.current)setError(e instanceof Error?e.message:'Could not check for updates.');
        });
      }
      const next=await load();
      if(read!==revision.current)return;
      setData(next);setChecked(true);
      if(!editing){setInterests(next.interests);setLanguage(next.language);}
    }catch{if(read===revision.current)setError('Could not refresh picks. Please retry.');}
    finally{setChecking(false);}
  }
  // Only request a search after the server has persisted the user's selection.
  const [searching,setSearching]=useState('');
  const currentId=current?.id;
  const savedView=libraryOnly||filter==='Saved';
  const editionDay=feed?.day, hour=feed?.windowHour;
  useEffect(()=>{
    if(!currentId || !isCustom(currentId) || savedView)return;
    const now=new Date();
    if(editionDay===now.toISOString().slice(0,10)&&hour===Math.floor(now.getUTCHours()/6)*6)return;
    let live=true, polls=0;
    let timer:ReturnType<typeof setTimeout>;
    async function search(id:string){
      setSearching(id);
      try{
        const result=await post({action:'refresh',category:id}) as {status:string};
        if(!live)return;
        if(result.status==='RUNNING'||result.status==='claimed'){
          if(++polls>16)throw Error('Still searching. Refresh picks in a moment.');
          timer=setTimeout(()=>void search(id),4000);
          return;
        }

        const fresh=await load();
        // A background search only owns its feed, never bookmarks or preferences.
        const resultFeed=fresh.feeds.find(row=>row.category===id);
        if(live && resultFeed)setData(old=>{
          if(!old || old.owner!==fresh.owner || !old.interests.includes(id))return old;
          const previous=old.feeds.find(row=>row.category===id);
          if(previous?.updatedAt && (!resultFeed.updatedAt || previous.updatedAt>resultFeed.updatedAt))return old;
          return {...old,feeds:previous?old.feeds.map(row=>row.category===id?resultFeed:row):[...old.feeds,resultFeed]};
        });
      }catch(e){if(live)setError(e instanceof Error?e.message:'Unable to update picks.');}
      if(live)setSearching('');
    }
    timer=setTimeout(()=>void search(currentId),0);
    return ()=>{live=false;clearTimeout(timer);setSearching('');};
  },[currentId,editionDay,hour,savedView,post,load]);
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
  return {searching,filter,setFilter,labels,empty,data,error,busy:busy||checking,editing,edit,select,followed,current,feed,items,language,setLanguage,interests,saved,
    reload,status,fallbackNote,edition,
    toggle:(id:string)=>setInterests(ids=>ids.includes(id)?ids.filter(x=>x!==id):[...ids,id]),
    apply:(interestSources?:DiscoveryData['interestSources'])=>change({action:'preferences',interests,language,interestSources,customEditor:true},s=>{
      return {...s,interests,language,interestSources,feeds:s.feeds.map(f=>({...f,views:undefined}))};
    },true),
    save:(item:DiscoveryItem)=>change({action:saved(item)?'remove':'save',id:item.id},s=>({...s,saved:saved(item)?s.saved.filter(i=>i.id!==item.id):[item,...s.saved]})),
    track:(id:string)=>{void post({action:'launch',id}).catch(()=>{});}
  };
}

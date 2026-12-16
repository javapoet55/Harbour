import { useEffect, useRef, useState } from 'react';
import type { DiscoveryItem } from './listen-discovery';
export type Mode='article'|'brief';
export type Reading={item:DiscoveryItem;mode:Mode};
export type Source={text:string;owner:string};
export const endpoint='/api/listen/reader';
export const rates=[.75,1,1.25,1.5,2];
export const language=(item:DiscoveryItem)=>({English:'en',Tamil:'ta',Hindi:'hi',Spanish:'es'} as Record<string,string>)[item.language]??'';
export function splitText(text:string,limit:number){
  const chunks:string[]=[];
  let rest=text.trim();
  while(rest.length>limit){
    const part=rest.slice(0,limit);
    let end=Math.max(...['. ','! ','? ','। ','\n'].map(stop=>part.lastIndexOf(stop)))+1;
    if(end<limit/3)end=part.lastIndexOf(' ');
    if(end<1)end=limit;
    if(/[\uD800-\uDBFF]/.test(rest[end-1]))end--;
    chunks.push(rest.slice(0,end).trim());
    rest=rest.slice(end).trimStart();
  }
  if(rest)chunks.push(rest);
  return chunks;
}
export function useReader(load:(id:string,mode:Mode)=>Promise<Source>){
  const [active,setActive]=useState<Reading>(),[source,setSource]=useState<Source>(),[error,setError]=useState('');
  const [queue,setQueue]=useState<DiscoveryItem[]>([]);
  const pending=useRef(0),waiting=useRef<DiscoveryItem[]>([]);
  function update(list:DiscoveryItem[]){waiting.current=list;setQueue(list);}
  function toggle(item:DiscoveryItem){
    const rest=waiting.current.filter(i=>i.id!==item.id);
    update(rest.length===waiting.current.length?[...rest,item]:rest);
  }
  function close(){pending.current++;setSource(undefined);setActive(undefined);setError('');}
  function start(item:DiscoveryItem,mode:Mode){
    const request=++pending.current;
    update(waiting.current.filter(i=>i.id!==item.id));
    setSource(undefined);setError('');setActive({item,mode});
    load(item.id,mode).then(value=>{
      if(request===pending.current)setSource(value);
    }).catch(e=>{if(request===pending.current)setError(e instanceof Error?e.message:'Unable to read this article.');});
  }
  function next(){
    const first=waiting.current[0];
    if(first)start(first,'article');else close();
  }
  useEffect(()=>()=>{pending.current++;},[]);
  const key=active&&source?'nexdo-reader:'+source.owner+':'+active.item.id+':'+active.mode:'';
  return {active,source,error,queue,toggle,start,close,next,key};
}
export type Reader=ReturnType<typeof useReader>;

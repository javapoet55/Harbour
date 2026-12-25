import { useState } from 'react';
import { ListenVideoPicks } from './ListenVideoPicks';
import { ListenInterestEditor } from './ListenInterestEditor';
import {RadioCard} from './Radio';
import type { Reader } from './use-reader';
import { Alert, Linking, Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { getApi } from './api';
import { discoveryFilters, browseSources, openLabel, type DiscoveryData } from './listen-discovery';
import { useDiscovery } from './use-discovery';

const path='/api/listen/discovery';
const load=()=>getApi().get<DiscoveryData>(path);
const post=(body:object)=>getApi().post(path,body);
function Chip({label,active=false,press,disabled=false}:{label:string;active?:boolean;press:()=>void;disabled?:boolean}){
  return <Pressable accessibilityRole="button" accessibilityState={{selected:active,disabled}} disabled={disabled}
    onPress={press} style={[styles.chip,active&&{backgroundColor:'#5431c5'},disabled&&{opacity:.6}]}>
    <Text style={{fontWeight:'600',color:active?'white':'#35235e'}}>{label}</Text>
  </Pressable>;
}
export function Discovery({library=false,libraryVideos,radioOnly=false,seeLineup,reader,owner}:{library?:boolean;libraryVideos?:boolean;radioOnly?:boolean;seeLineup?:()=>void;reader:Reader;owner:string}){
  const s=useDiscovery(load,post),dark=useColorScheme()==='dark';
  const [videoTab,setVideos]=useState(false);
  const videos=libraryVideos??videoTab;
  const rows=library?s.data?.saved??[]:s.items;
  const color=dark?'#f6f3ff':'#251844';
  return <>
    {!library&&!videos&&s.data&&!s.editing&&<RadioCard key={s.data.owner} data={s.data} reader={reader} tune={()=>s.edit(true)} compact={!radioOnly} seeLineup={seeLineup}/>}
    <View style={[styles.panel,{backgroundColor:dark?'#17142b':'#fff'}]}>
    <Text style={[styles.heading,{color}]}>{radioOnly?'Radio preferences':library?'Saved for later':'Your daily picks'}</Text>
    <View style={styles.row}>
      {!library&&s.data&&<Chip label={s.editing?'Close':'Interests'} press={()=>s.edit(!s.editing)} disabled={s.busy}/>}
      {!videos&&!s.editing&&<Chip label="Refresh" press={()=>s.reload(library)} disabled={s.busy}/>}
    </View>
    {!!s.status&&<Text accessibilityLiveRegion="polite" style={{color}}>{s.status}</Text>}
    {!!s.error&&<Text accessibilityRole="alert" style={{color}}>{s.error}</Text>}
    {!s.data&&!s.error&&<Text style={{color}}>Loading picks…</Text>}
    {s.editing&&s.data&&<ListenInterestEditor data={s.data} busy={s.busy} color={color} apply={s.applySettings}/>}
    {!radioOnly&&libraryVideos===undefined&&!s.editing&&s.data&&<View style={styles.row}>
      <Chip label={library?'Saved picks':'Articles & audio'} active={!videos} press={()=>setVideos(false)}/>
      <Chip label={library?'Saved videos':'Videos'} active={videos} press={()=>setVideos(true)}/>
    </View>}
    {!radioOnly&&!s.editing&&videos&&s.data&&<ListenVideoPicks key={owner+':'+String(library)} owner={owner} interests={s.data.interests} savedOnly={library}/>}
    {!radioOnly&&!s.editing&&!videos&&<>
    {!library&&s.data&&<>
      <View style={styles.row}>{discoveryFilters.map(filter=><Chip key={filter} label={filter} active={s.filter===filter} press={()=>s.setFilter(filter)}/>)}</View>
      {s.filter!=='Saved'&&<><View style={styles.row}>{s.followed.map(t=><Chip key={t.id} label={t.label} active={s.current===t} press={()=>s.select(t.id)}/>)}</View>
      <Text style={{color}}>{s.edition?'Last 72 hours · '+s.edition+' · ':''}{s.data.language}</Text></>}
    </>}
    <Text style={{color}}>Listen Now uses a device voice. AI Quick Brief offers personalized OpenAI narration in three lengths.</Text>
    {!library&&!!s.fallbackNote&&<Text style={{color}}>{s.fallbackNote}</Text>}
    {s.data&&!rows.length&&<Text style={{color}}>{library?'Save a pick in Discover to find it here.':s.empty}</Text>}
    {!library&&s.filter!=='Saved'&&s.current&&s.data&&!rows.length&&<View style={styles.row}>
      {browseSources(s.current.label,s.data.language).map(source=><Chip key={source.name} label={source.name+' ↗'} press={()=>{void Linking.openURL(source.url).catch(()=>Alert.alert('Unable to open publisher'));}}/>)}
    </View>}
    {rows.map((item,i)=>{
      const hero=i===0&&!library;
      return <View key={item.id} style={[styles.panel,{backgroundColor:hero?'#32216d':dark?'#292342':'#f3efff'}]}>
        <Text style={{color:hero?'#e3deff':color}}>{item.publisher} · {item.publishedAt} · {item.language}</Text>
        {!!s.labels(item).length&&<View style={styles.row}>{s.labels(item).map(label=>
          <View key={label} style={{backgroundColor:'#ede9ff',paddingHorizontal:10,paddingVertical:5,borderRadius:16}}>
            <Text style={{color:'#37216e',fontWeight:'600',fontSize:13}}>{label}</Text>
          </View>)}</View>}
        <Text style={{fontSize:hero?22:18,fontWeight:'700',color:hero?'white':color}}>{item.title}</Text>
        <View style={styles.row}>
          {item.kind==='article'&&<>
            <Chip label="▶ Listen Now" active press={()=>reader.start(item,'article')}/>
            {!item.aiRestricted && item.category !== 'india' && <Chip label="✦ AI Quick Brief" press={()=>reader.start(item,'brief')}/>}
            <Chip label={reader.queue.some(i=>i.id===item.id)?'✓ Queued':'+ Queue'} press={()=>reader.toggle(item)}/>
          </>}
          <Chip label={(item.kind==='article'?'Original article':openLabel(item))+' ↗'} press={()=>{
            if(item.url.startsWith('https://'))void Linking.openURL(item.url).then(()=>s.track(item.id)).catch(()=>Alert.alert('Unable to open publisher'));
          }}/>
          <Chip label={s.saved(item)?'Remove':'Save'} active={s.saved(item)} disabled={s.busy} press={()=>s.save(item)}/>
        </View>
      </View>;
    })}
    </>}
  </View></>;
}
const styles=StyleSheet.create({
  panel:{padding:16,gap:14,borderRadius:22},
  heading:{fontWeight:'800',fontSize:25},
  row:{flexDirection:'row',flexWrap:'wrap',gap:8},
  chip:{minHeight:46,paddingHorizontal:13,justifyContent:'center',borderRadius:16,backgroundColor:'#e7e0ff'}
});

import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, AppState, Easing, View } from 'react-native';

/** Playback indicator, not a measured waveform. Paused and reduced-motion states are static. */
export function ListenWaveform({playing}: {playing: boolean}) {
  const phase = useRef(new Animated.Value(0)).current;
  const [reduce, setReduce] = useState(true);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  useEffect(()=>{
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value=>{if(live)setReduce(value);}).catch(()=>{});
    const motion=AccessibilityInfo.addEventListener('reduceMotionChanged',setReduce);
    const app=AppState.addEventListener('change',state=>setForeground(state==='active'));
    return ()=>{live=false;motion.remove();app.remove();};
  },[]);
  useEffect(()=>{
    phase.setValue(0);
    if(!playing || reduce || !foreground)return;
    const pulse=Animated.loop(Animated.sequence([
      Animated.timing(phase,{toValue:1,duration:620,easing:Easing.inOut(Easing.ease),useNativeDriver:true}),
      Animated.timing(phase,{toValue:0,duration:620,easing:Easing.inOut(Easing.ease),useNativeDriver:true}),
    ]));
    pulse.start();return ()=>pulse.stop();
  },[phase,playing,reduce,foreground]);
  return <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{width:'100%',height:50,alignItems:'center',justifyContent:'center',flexDirection:'row',gap:5}}>
    {Array.from({length:21},(_,i)=><Animated.View key={i} style={{width:4,height:10+28*Math.sin(Math.PI*(i+1)/22)**2,borderRadius:3,backgroundColor:i%2?'#a5f8df':'#c5aeff',transform:[{scaleY:phase.interpolate({inputRange:[0,1],outputRange:i%2?[.45,1]:[1,.45]})}]}}/>)}
  </View>;
}

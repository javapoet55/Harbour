// @vitest-environment jsdom
import { it, expect, vi, afterEach } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { ReaderPanel } from '@/app/listen/reader';
import { useReader } from './use-reader';
import type { DiscoveryItem } from './listen-discovery';

const item: DiscoveryItem = { id:'one', title:'Test', publisher:'Example', language:'English', category:'ai',
  kind:'article', publishedAt:'2026-12-18', url:'https://example.org/story' };
const text = 'The first passage should play in full.'.repeat(4) + ' ' + 'Another passage follows here. '.repeat(4);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([false,true])('requires a native start event before advancing (started=%s)',async started => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage',{getItem:()=>null,setItem:vi.fn()});
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('SpeechSynthesisUtterance',class { constructor(public text:string) {} });
  const postMessage = vi.fn(), terminate = vi.fn();
  vi.stubGlobal('Audio',class { pause = vi.fn(); });
  vi.stubGlobal('Worker',class { postMessage = postMessage; terminate = terminate; });
  const speak = vi.fn((utterance: SpeechSynthesisUtterance) => {
    if (started) utterance.onstart?.({} as SpeechSynthesisEvent);
    if (speak.mock.calls.length === 1) utterance.onend?.({} as SpeechSynthesisEvent);
  });
  vi.stubGlobal('speechSynthesis',{ getVoices:()=>[{localService:true,lang:'en-US',voiceURI:'native'}],
    addEventListener:vi.fn(),removeEventListener:vi.fn(),cancel:vi.fn(),speak });
  Element.prototype.scrollIntoView ??= vi.fn();
  const load = vi.fn(async()=>({owner:'test',text}));
  let reader: ReturnType<typeof useReader>;
  function App(){
    reader=useReader(load);
    return createElement(ReaderPanel,{reader});
  }
  const root=createRoot(document.createElement('div'));
  try {
    await act(async()=>root.render(createElement(App)));
    await act(async()=>reader.start(item,'article'));
    await act(async()=>{vi.advanceTimersByTime(1);});
    expect(load).toHaveBeenCalledTimes(1);
    if(started){
      expect(speak).toHaveBeenCalledTimes(2);
      expect(postMessage).not.toHaveBeenCalled();
    }else{
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({text:speak.mock.calls[0][0].text}));
      expect(speak).toHaveBeenCalledTimes(1);
    }
  } finally { await act(async()=>root.unmount()); }
  if(!started)expect(terminate).toHaveBeenCalledOnce();
});

import { expect,it } from 'vitest';
import { curate,canonicalUrl } from './listen-discovery-policy';
import { topics } from '@/lib/listen-discovery';
const url='https://open.spotify.com/episode/abcdef';
const item={url,title:'AI news',publisher:'Example',language:'English',publishedAt:'2026-12-15'};
const now=new Date('2026-12-15T05:00Z');
it('allows only cited direct links and collapses tracking variants',()=>{
  expect(curate([item],[],topics[0],now)).toEqual([]);
  expect(curate([item,{...item,url:url+'?utm_source=test'}],[url],topics[0],now)).toMatchObject([{kind:'audio',url}]);
});
it('rejects invalid dates, stale episodes, future episodes and unsafe hosts',()=>{
  for(const publishedAt of ['2026-12-01','2026-12-16','2026-12-99'])
    expect(curate([{...item,publishedAt}],[url],topics[0],now)).toEqual([]);
  for(const invalid of ['http://open.spotify.com/episode/a','https://open.spotify.com.example.com/episode/a','https://user@open.spotify.com/episode/a','javascript:alert(1)'])
    expect(canonicalUrl(invalid,topics[0].domains)).toBeNull();
});
it('caps editions and labels video separately',()=>{
  const rows=Array.from({length:12},(_,i)=>({...item,url:'https://www.youtube.com/watch?v='+i}));
  const picks=curate(rows,rows.map(r=>r.url),topics[0],now);
  expect(picks).toHaveLength(10);
  expect(picks[0].kind).toBe('video');
});

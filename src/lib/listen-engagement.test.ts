// @vitest-environment jsdom
import { it, expect, vi, afterEach } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { useDiscovery } from './use-discovery';
import { ReaderPanel } from '@/app/listen/reader';
import { useReader } from './use-reader';
import type { DiscoveryData, DiscoveryItem } from './listen-discovery';
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const item = (id: string): DiscoveryItem => ({
  id,
  publisher: 'News',
  publishedAt: '2026-12-01',
  url: 'https://example.org/' + id,
  kind: 'article',
  title: id,
  language: 'English',
  category: 'custom:Cars',
});
const a = item('a'),
  b = item('b'),
  c = item('c');
let root: ReturnType<typeof createRoot>;
const load = vi.fn(async (): Promise<DiscoveryData> => ({
  interests: ['custom:Cars'],
  feeds: [],
  saved: [],
  language: 'English',
  owner: 'me',
}));
const post = vi.fn(async () => ({ status: 'SUCCESS' }));
const audio = vi.fn(async () => ({ owner: 'me', audio: 'mock', text: 'Hi' }));
let d: ReturnType<typeof useDiscovery>, r: ReturnType<typeof useReader>;
async function mount(library = false, container?: HTMLElement) {
  function App() {
    d = useDiscovery(load, post, library);
    r = useReader(audio);
    return container ? createElement(ReaderPanel,{reader:r}) : null;
  }
  root = createRoot(container ?? document.createElement('div'));
  await act(async () => root.render(createElement(App)));
}
afterEach(async () => {
  await act(async () => root.unmount());
  vi.clearAllMocks();
});
it('library does not search', async () => {
  await mount(true);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(post).not.toHaveBeenCalled();
});
it('library Listen Now is local even when queued in Discover', async () => {
  await mount(true);
  await act(async () => r.toggle(a, 'me'));
  await act(async () => r.start(a, 'article'));
  expect(audio.mock.calls[0]).toEqual(['a', 'article']);
});
it('device queue leaves Discover lineup intact', async () => {
  await mount(true);
  await act(async () => r.toggle(c));
  await act(async () => r.playPicks('me', [a, b], 0, true));
  expect(r.station?.items).toEqual([a, b]);
  expect(r.queue).toEqual([c]);
});
it('adds to live playlist and plays exactly once', async () => {
  await mount(true);
  await act(async () => r.playPicks('me', [a], 0));
  await act(async () => r.toggle(c, 'me'));
  await act(async () => r.next());
  expect(r.active?.item.id).toBe('c');
  await act(async () => r.next());
  expect(r.active).toBeUndefined();
  expect(audio).toHaveBeenCalledTimes(2);
});
it('saving does not dismiss drafts', async () => {
  await mount();
  await act(async () => d.edit(true));
  await act(async () => d.save(a));
  expect(d.editing).toBe(true);
});
it('late refresh cannot erase bookmark', async () => {
  await mount(true);
  let finish!: (data: DiscoveryData) => void;
  load.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  let pending!: Promise<void>;
  await act(async () => {
    pending = d.reload(true);
  });
  await act(async () => d.save(a));
  await act(async () => {
    finish(await load());
    await pending;
  });
  expect(d.saved(a)).toBe(true);
});

it('keeps device and other owners out of auto-advance', async () => {
  await mount(true);
  await act(async () => {
    r.toggle(b);
    r.toggle(c, 'other');
  });
  await act(async () => r.playPicks('me', [a], 0, true));
  await act(async () => r.next());
  expect(r.active).toBeUndefined();
  expect(r.queue).toEqual([b, c]);
  expect(audio).toHaveBeenCalledTimes(1);
});
it('allows removing a pending addition after skipping ahead', async () => {
  await mount(true);
  await act(async () => r.playPicks('me', [a, b], 0));
  await act(async () => r.toggle(c, 'me'));
  expect(r.station?.items).toEqual([a, b, c]);
  await act(async () => r.jump(1));
  await act(async () => r.toggle(c, 'me'));
  expect(r.station?.items).toEqual([a, b]);
  await act(async () => r.next());
  expect(r.active).toBeUndefined();
});
it('retains the AI request when explicitly playing a queued Discover pick', async () => {
  await mount(true);
  await act(async () => r.toggle(a, 'me'));
  await act(async () => r.startQueued(a));
  expect(audio).toHaveBeenCalledWith('a', 'article', undefined, { pick: 'a' });
  expect(r.queue).toEqual([]);
});
it('still searches in Discover without losing a bookmark saved during the search', async () => {
  let finish!: (data: DiscoveryData) => void;
  const data = await load();
  load
    .mockResolvedValueOnce(data)
    .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  await mount();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(post).toHaveBeenCalledWith({ action: 'refresh', category: 'custom:Cars' });
  await act(async () => d.save(a));
  await act(async () =>
    finish({
      ...data,
      feeds: [{ category: 'custom:Cars', day: '2026-12-01', items: [b], status: 'SUCCESS' }],
    }),
  );
  expect(d.saved(a)).toBe(true);
  expect(d.items).toEqual([b]);
});

it('waits for the selected length and ignores late brief responses after closing', async () => {
  await mount();
  await act(async()=>r.start(a,'brief'));
  expect(audio).not.toHaveBeenCalled();
  let finish!:()=>void;
  audio.mockImplementationOnce(()=>new Promise(resolve=>{
    finish=()=>resolve({owner:'me',audio:'mock',text:'late'});
  }));
  await act(async()=>r.start(a,'brief',180));
  expect(audio).toHaveBeenCalledWith('a','brief',undefined,undefined,180,'coral');
  await act(async()=>r.close());
  await act(async()=>finish());
  expect(r.source).toBeUndefined();
  expect(r.active).toBeUndefined();
});

it('shows the transcript, suggested task and Q&A after web playback finishes',async()=>{
  const container=document.createElement('div');
  await mount(false,container);
  await act(async()=>r.start(a,'brief'));
  const oneMinute=Array.from(container.querySelectorAll('button')).find(b=>b.textContent==='1 min')!;
  audio.mockResolvedValueOnce({...{mp3:'YWJj',seconds:60,why:'A reason',task:'Compare costs',personal:true},owner:'me',audio:'',text:'Summary'});
  await act(async()=>oneMinute.click());
  expect(audio).toHaveBeenCalledWith(a.id,'brief',undefined,undefined,60,'coral');
  const player=container.querySelector('audio')!;
  expect(player.src).toMatch(/^data:audio\/mpeg/);
  await act(async()=>{player.dispatchEvent(new Event('ended'));});
  expect(container.textContent).toContain('Why this matters to you');
  expect(container.textContent).toContain('Compare costs');
  expect(container.textContent).toContain('Add to Tasks');
  expect(container.querySelector('[aria-label="Ask about this article"]')).toBeTruthy();
});

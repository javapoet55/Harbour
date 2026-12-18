import { slots, excerpt, type Lens } from './radio-plan';
import { useEffect, useRef, useState, useMemo } from 'react';
import type { DiscoveryItem } from './listen-discovery';
import { radioLead, type Station, type Format } from './listen-radio';
export type Mode = 'article' | 'brief';
export type Reading = { item: DiscoveryItem; mode: Format };
export type DailyRequest = { ids: string[]; index: number; lens?: Lens };
export type RecordingRequest = DailyRequest | { pick: string; station?: true };
export type Source = { fallback?: 'busy' | 'exhausted' | 'failed'; audio?: string; text: string; owner: string };
export const endpoint = '/api/listen/reader';
export const rates = [0.75, 1, 1.25, 1.5, 2];
export const language = (item: DiscoveryItem) =>
  (({ English: 'en', Tamil: 'ta', Hindi: 'hi', Spanish: 'es' }) as Record<string, string>)[item.language] ??
  '';
export function splitText(text: string, limit: number) {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const part = rest.slice(0, limit);
    let end = Math.max(...['. ', '! ', '? ', '। ', '\n'].map((stop) => part.lastIndexOf(stop))) + 1;
    if (end < limit / 3) end = part.lastIndexOf(' ');
    if (end < 1) end = limit;
    if (/[\uD800-\uDBFF]/.test(rest[end - 1])) end--;
    chunks.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}
export function useReader(
  load: (id: string, mode: Mode, lens?: Lens, daily?: RecordingRequest) => Promise<Source>,
) {
  const [active, setActive] = useState<Reading>(),
    [source, setSource] = useState<Source>(),
    [error, setError] = useState('');
  const [queue, setQueue] = useState<DiscoveryItem[]>([]);
  const [explore, setExplore] = useState(false);
  const [answer, setAnswer] = useState<{ text: string; language: string }>();
  const [station, onAir] = useState<Station>();
  const [notice, notify] = useState('');
  const [transport, setTransport] = useState<{ playing: boolean; toggle: () => void }>();
  const [rate, speed] = useState(1);
  const pending = useRef(0),
    waiting = useRef<DiscoveryItem[]>([]);
  const pickOwners = useRef(new Map<string, string>());
  const cache = useRef(new Map<string, Source>());
  const deadline = station?.budget?.end;
  useEffect(() => {
    if (!deadline) return;
    const timer = setTimeout(
      () => {
        pending.current++;
        cache.current.clear();
        setExplore(false);
        setAnswer(undefined);
        onAir(undefined);
        notify('');
        setError('');
        setSource(undefined);
        setActive(undefined);
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [deadline]);
  function leave() {
    setExplore(false);
    setAnswer(undefined);
    onAir(undefined);
    notify('');
    cache.current.clear();
  }
  function tuneIn(session: Station) {
    const { index, items, format, owner } = session,
      item = items[index];
    const request = ++pending.current;
    setExplore(false);
    setAnswer(undefined);
    session.remember(index);
    setSource(undefined);
    setError('');
    notify('');
    onAir(session);
    setActive({ item, mode: format });
    if (session.daily || session.channelId || session.mode === 'Playlist') {
      const recording: RecordingRequest = session.daily
        ? { ids: items.map((i) => i.id), index, lens: session.lens }
        // Personal stations use the owner's Discover catalog, including private custom topics.
        : session.channelId && !session.channelId.startsWith('personal:')
          ? { pick: item.id, station: true }
          : { pick: item.id };
      load(item.id, 'article', undefined, recording)
        .then((value) => {
          if (request !== pending.current) return;
          if (value.owner !== owner) throw Error('Refresh Listen to play your mix.');
          if (session.daily && value.fallback && !value.audio && value.text) {
            setActive({ item, mode: 'headline' });
            notify((value.fallback === 'busy' ? 'The recording is still being prepared.' :
              'Two-host audio is unavailable for this story.') + ' Reading the headline with your device voice.');
          } else if (!value.audio) throw Error('Podcast unavailable. Retry or skip this story.');
          session.onReady?.();
          setSource(value);
        })
        .catch((e) => {
          if (request === pending.current) setError(e instanceof Error ? e.message : 'Recording failed.');
        });
      return;
    }
    const cached = cache.current.get(item.id);
    if (format === 'headline' || cached) {
      setSource(cached ?? { owner, text: radioLead(item, index) });
      return;
    }
    load(item.id, format, format === 'brief' ? session.lens : undefined)
      .then((value) => {
        if (request !== pending.current) return;
        if (value.owner !== owner) {
          setError('Account changed. Reload Listen.');
          return;
        }
        const full = radioLead(item, index) + '. ' + value.text;
        const budget = session.budget;
        const source = {
          owner,
          text: budget
            ? excerpt(full, Math.min(budget.seconds[index], (budget.end - Date.now()) / 1000), rate)
            : full,
        };
        cache.current.set(item.id, source);
        setSource(source);
      })
      .catch((e) => {
        if (request !== pending.current) return;
        notify((e instanceof Error ? e.message : 'Story unavailable.') + ' Playing the headline only.');
        setActive({ item, mode: 'headline' });
        setSource({ owner, text: radioLead(item, index) });
      });
  }
  function broadcast(session: Station) {
    cache.current.clear();
    tuneIn(session);
  }
  function playPicks(owner: string, items: DiscoveryItem[], index: number, useQueue = false) {
    if (!owner || !items[index]) return;
    if (useQueue && waiting.current.length) {
      const first = items[index];
      const picks = waiting.current.filter((i) => pickOwners.current.get(i.id) === owner);
      items = [first, ...picks.filter((i) => i.id !== first.id)];
      index = 0;
      update(waiting.current.filter((i) => i.id !== first.id && !picks.includes(i)));
      for (const item of items) pickOwners.current.delete(item.id);
    }
    broadcast({ owner, items, index, mode: 'Playlist', format: 'article', remember: () => {} });
  }
  function jump(index: number) {
    if (station?.items[index]) tuneIn({ ...station, index });
  }
  function update(list: DiscoveryItem[]) {
    waiting.current = list;
    setQueue(list);
  }
  function toggle(item: DiscoveryItem, pickOwner?: string) {
    if (pickOwner && !waiting.current.some((i) => i.id === item.id))
      pickOwners.current.set(item.id, pickOwner);
    else pickOwners.current.delete(item.id);
    const rest = waiting.current.filter((i) => i.id !== item.id);
    update(rest.length === waiting.current.length ? [...rest, item] : rest);
  }
  function close() {
    leave();
    pending.current++;
    setSource(undefined);
    setActive(undefined);
    setError('');
  }
  function start(item: DiscoveryItem, mode: Mode) {
    const owner = pickOwners.current.get(item.id);
    if (mode === 'article' && owner) return playPicks(owner, [item], 0, true);
    pickOwners.current.delete(item.id);
    leave();
    const request = ++pending.current;
    update(waiting.current.filter((i) => i.id !== item.id));
    setSource(undefined);
    setError('');
    setActive({ item, mode });
    load(item.id, mode)
      .then((value) => {
        if (request === pending.current) setSource(value);
      })
      .catch((e) => {
        if (request === pending.current)
          setError(e instanceof Error ? e.message : 'Unable to read this article.');
      });
  }
  function next() {
    if (answer) {
      setAnswer(undefined);
      setExplore(true);
      return;
    }
    if (station) {
      if (station.budget) {
        const { budget, format, index } = station;
        const upcoming = slots(
          budget.pool.slice(index + 1),
          (budget.end - Date.now()) / 1000,
          format,
          rate,
          budget.minutes,
        ).slice(0, 29 - index);
        if (!upcoming.length) {
          close();
          return;
        }
        tuneIn({
          ...station,
          index: index + 1,
          items: [...station.items.slice(0, index + 1), ...upcoming.map((v) => v.item)],
          budget: {
            ...budget,
            seconds: [...budget.seconds.slice(0, index + 1), ...upcoming.map((v) => v.seconds)],
          },
        });
      } else if (station.index + 1 < station.items.length) jump(station.index + 1);
      else {
        station.remember(station.items.length);
        close();
      }
      return;
    }
    const first = waiting.current[0];
    if (first) start(first, 'article');
    else close();
  }
  useEffect(
    () => () => {
      pending.current++;
    },
    [],
  );
  const key =
    active && source
      ? (station?.budget ? 'nexdo-timed:' : station ? 'nexdo-radio:' : 'nexdo-reader:') +
        source.owner +
        ':' +
        active.item.id +
        ':' +
        active.mode
      : '';
  const nowReading = useMemo(
    () => (answer && active ? { ...active, item: { ...active.item, language: answer.language } } : active),
    [answer, active],
  );
  const nowSource = useMemo(
    () => (answer && source ? { ...source, audio: undefined, text: answer.text } : source),
    [answer, source],
  );
  return {
    station,
    transport,
    setTransport,
    explore,
    setExplore,
    answer,
    setAnswer,
    notice,
    broadcast,
    playPicks,
    jump,
    rate,
    speed,
    active: nowReading,
    source: nowSource,
    error,
    queue,
    toggle,
    start,
    close,
    next,
    key: answer ? key + ':insight' : key,
  };
}
export type Reader = ReturnType<typeof useReader>;

import { slots, excerpt, type Lens } from './radio-plan';
import { useEffect, useRef, useState, useMemo } from 'react';
import type { DiscoveryItem } from './listen-discovery';
import { radioLead, type Station, type Format } from './listen-radio';
export type Mode = 'article' | 'brief';
export type BriefVoice = 'coral' | 'ash';
export type BriefSeconds = 30 | 60 | 180;
export type Reading = { seconds?: BriefSeconds; item: DiscoveryItem; mode: Format };
export type DailyRequest = { ids: string[]; index: number; lens?: Lens };
export type Source = {
  seconds?: BriefSeconds;
  mp3?: string;
  why?: string;
  task?: string;
  personal?: boolean;
  voiceNotice?: string;
  audio?: string; text: string; owner: string };
export const endpoint = '/api/listen/reader';
export const rates = [0.75, 1, 1.25, 1.5, 2];
export const language = (item: DiscoveryItem) =>
  (({ English: 'en', Tamil: 'ta', Hindi: 'hi', Spanish: 'es' }) as Record<string, string>)[item.language] ?? '';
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
export function useReader(load: (id: string, mode: Mode, lens?: Lens, daily?: DailyRequest, seconds?: BriefSeconds, voice?: BriefVoice) => Promise<Source>) {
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
    if (session.daily) {
      load(item.id, 'article', undefined, { ids: items.map((i) => i.id), index, lens: session.lens })
        .then((value) => {
          if (request !== pending.current) return;
          if (!value.audio || value.owner !== owner) throw Error('Refresh Listen to play your mix.');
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
    const slot = session.budget?.seconds[index] ?? 60;
    const result = format === 'brief'
      ? load(item.id, format, session.lens, undefined, slot < 60 ? 30 : 60)
      : load(item.id, format, undefined);
    result
      .then((value) => {
        if (request !== pending.current) return;
        if (value.owner !== owner) {
          setError('Account changed. Reload Listen.');
          return;
        }
        if (format === 'brief' && value.seconds) {
          if (cache.current.size >= 3) cache.current.clear();
          cache.current.set(item.id, value);
          setSource(value);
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
  function jump(index: number) {
    if (station?.items[index]) tuneIn({ ...station, index });
  }
  function update(list: DiscoveryItem[]) {
    waiting.current = list;
    setQueue(list);
  }
  function toggle(item: DiscoveryItem) {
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
  function start(item: DiscoveryItem, mode: Mode, seconds?: BriefSeconds, focus?: string, voice: BriefVoice = 'coral') {
    leave();
    const request = ++pending.current;
    update(waiting.current.filter((i) => i.id !== item.id));
    setSource(undefined);
    setError('');
    setActive({ item, mode, seconds });
    // Choosing a length is explicit. Opening the picker must not use any quota.
    if (mode === 'brief' && !seconds) return;
    const lens = focus ? {focus,role:'',style:'',level:''} : undefined;
    const result = mode === 'brief' ? load(item.id, mode, lens, undefined, seconds, voice) : load(item.id, mode);
    result
      .then((value) => {
        if (request === pending.current) setSource(value);
      })
      .catch((e) => {
        if (request === pending.current) setError(e instanceof Error ? e.message : 'Unable to read this article.');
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
        active.mode + (source.seconds ? ':' + source.seconds : '')
      : '';
  const nowReading = useMemo(
    () => (answer && active ? { ...active, item: { ...active.item, language: answer.language } } : active),
    [answer, active],
  );
  const nowSource = useMemo(
    () => (answer && source ? { owner: source.owner, text: answer.text } : source),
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

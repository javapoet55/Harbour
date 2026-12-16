import { useEffect, useRef, useState } from 'react';
import type { DiscoveryItem } from './listen-discovery';
import { radioLead, type Station, type Format } from './listen-radio';
export type Mode = 'article' | 'brief';
export type Reading = { item: DiscoveryItem; mode: Format };
export type Source = { text: string; owner: string };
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
export function useReader(load: (id: string, mode: Mode) => Promise<Source>) {
  const [active, setActive] = useState<Reading>(),
    [source, setSource] = useState<Source>(),
    [error, setError] = useState('');
  const [queue, setQueue] = useState<DiscoveryItem[]>([]);
  const [station, onAir] = useState<Station>();
  const [notice, notify] = useState('');
  const [rate, speed] = useState(1);
  const pending = useRef(0),
    waiting = useRef<DiscoveryItem[]>([]);
  const cache = useRef(new Map<string, Source>());
  function leave() {
    onAir(undefined);
    notify('');
    cache.current.clear();
  }
  function tuneIn(session: Station) {
    const { index, items, format, owner } = session,
      item = items[index];
    const request = ++pending.current;
    session.remember(index);
    setSource(undefined);
    setError('');
    notify('');
    onAir(session);
    setActive({ item, mode: format });
    const cached = cache.current.get(item.id);
    if (format === 'headline' || cached) {
      setSource(cached ?? { owner, text: radioLead(item, index) });
      return;
    }
    load(item.id, format)
      .then((value) => {
        if (request !== pending.current) return;
        if (value.owner !== owner) {
          setError('Account changed. Reload Listen.');
          return;
        }
        const source = { owner, text: radioLead(item, index) + '. ' + value.text };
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
  function start(item: DiscoveryItem, mode: Mode) {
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
        if (request === pending.current) setError(e instanceof Error ? e.message : 'Unable to read this article.');
      });
  }
  function next() {
    if (station) {
      if (station.index + 1 < station.items.length) jump(station.index + 1);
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
      ? (station ? 'nexdo-radio:' : 'nexdo-reader:') + source.owner + ':' + active.item.id + ':' + active.mode
      : '';
  return {
    station,
    notice,
    broadcast,
    jump,
    rate,
    speed,
    active,
    source,
    error,
    queue,
    toggle,
    start,
    close,
    next,
    key,
  };
}
export type Reader = ReturnType<typeof useReader>;

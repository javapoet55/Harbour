import { useState, useEffect } from 'react';
import { defaults, editionFor, lineup, restore, type Format, type Preset } from './listen-radio';
import type { DiscoveryData } from './listen-discovery';
import type { Reader } from './use-reader';
type Store = { getItem: (k: string) => Promise<string | null>; setItem: (k: string, v: string) => Promise<void> };
export function useRadio(data: DiscoveryData, reader: Reader, store: Store) {
  const key = 'listen-radio:v1:' + data.owner;
  const [preset, set] = useState<Preset>();
  useEffect(() => {
    let live = true;
    store
      .getItem(key)
      .then((v) => {
        if (live) set(restore(v));
      })
      .catch(() => {
        if (live) set(defaults);
      });
    return () => {
      live = false;
    };
  }, [key, store]);
  const { count, format, edition, cursor } = preset ?? defaults;
  const items = lineup(data, count);
  const id = editionFor(items, format);
  const offset = id === edition && cursor <= items.length ? cursor : 0;
  const finished = items.length > 0 && offset === items.length;
  const day = items
    .map((i) => i.publishedAt)
    .sort()
    .at(-1);
  const label = finished ? 'Replay edition' : offset ? 'Resume radio' : 'Play my radio';
  function save(value: Preset) {
    set(value);
    void store.setItem(key, JSON.stringify(value)).catch(() => {});
  }
  function tune(n: number, f: Format) {
    if (n !== count || f !== format) save({ ...defaults, count: n, format: f });
  }
  function play(index = finished ? 0 : offset) {
    const owner = data.owner;
    if (!owner || !items[index]) return;
    reader.broadcast({
      owner,
      items,
      format,
      index,
      remember: (cursor) => save({ count, format, edition: id, cursor }),
    });
  }
  return { count, format, items, day, label, offset, finished, play, tune, ready: !!preset && !!data.owner };
}

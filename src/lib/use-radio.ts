import { useStudio, type Send } from './use-studio';
import { rankVotes, endTime, initial, personalized, slots, runtime, editionName } from './radio-plan';
import { useState, useEffect } from 'react';
import { defaults, editionFor, lineup, restore, type Format, type Preset } from './listen-radio';
import type { DiscoveryData } from './listen-discovery';
import type { Reader } from './use-reader';
type Store = { getItem: (k: string) => Promise<string | null>; setItem: (k: string, v: string) => Promise<void> };
export function useRadio(data: DiscoveryData, reader: Reader, store: Store, send: Send) {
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
  const studio = useStudio(data, send);
  const [locked, lock] = useState(data.dailyMix ?? []);
  const { profile, minutes, daily } = studio;
  const { edition, cursor } = preset ?? defaults;
  const count = studio.playback.count ?? profile?.count ?? preset?.count ?? defaults.count;
  const format = studio.playback.format ?? (minutes === profile?.minutes ? profile.format : undefined)
    ?? (minutes ? (minutes <= 2 ? 'headline' : 'article') : preset?.format ?? defaults.format);
  const ranked = profile ? personalized(data, profile) : undefined;
  const { mode, setMode } = studio;
  const [calendar, prioritize] = useState<string[]>([]);
  const [votes, vote] = useState(data.votes ?? []);
  const base = ranked
    ? ranked.map((v) => v.item)
    : lineup(data, minutes || votes.length || calendar.length ? 150 : count);
  const pool = rankVotes(base, votes, calendar).slice(0, profile?.limit || 30);
  const current = { ...(profile ?? initial(data)), minutes };
  const [clock] = useState(() => new Date().getHours());
  const title = daily
    ? 'Daily Mix'
    : mode === 'Everyday'
      ? clock < 12
        ? 'Your morning briefing'
        : 'Your playlist'
      : mode + ' mix';

  const plan = minutes ? slots(pool, minutes * 60, format, reader.rate, minutes) : [];
  const items = daily
    ? locked.length
      ? locked
      : pool.filter(item => !item.aiRestricted).slice(0, 5)
    : minutes
      ? plan.map((slot) => slot.item)
      : pool.slice(0, profile?.limit || count);
  const estimate = plan.reduce((sum, v) => sum + v.seconds, 0);
  const summary = minutes
    ? editionName(minutes) + ' · ~' + runtime(estimate) + ' of ' + minutes + ' min at ' + reader.rate + '×'
    : '';
  const id = daily ? 'daily:' + editionFor(items, 'headline') : editionFor(items, format);
  const offset = !minutes && id === edition && cursor <= items.length ? cursor : 0;
  const finished = items.length > 0 && offset === items.length;
  const day = items
    .map((i) => i.publishedAt)
    .sort()
    .at(-1);
  const label = daily
    ? finished
      ? 'Replay Daily Mix'
      : offset
        ? 'Resume Daily Mix'
        : 'Play Daily Mix'
    : finished
      ? 'Replay edition'
      : offset
        ? 'Resume radio'
        : 'Play my radio';
  function save(value: Preset) {
    set(value);
    void store.setItem(key, JSON.stringify(value)).catch(() => {});
  }
  function tune(n: number, f: Format) {
    studio.tune({ count: n, format: f });
    if (minutes) return;
    if (n !== count || f !== format) save({ ...defaults, count: n, format: f });
  }
  function play(index = finished ? 0 : offset) {
    const owner = data.owner;
    if (!owner || !items[index]) return;
    reader.broadcast({
      daily,
      onReady: () => lock(items),
      owner,
      items,
      format,
      index,
      mode,
      feedback: (v) => vote((old) => [v, ...old.filter((row) => row.key !== v.key)]),
      lens: profile
        ? { role: profile.role, level: profile.level, style: profile.style, focus: profile.focus }
        : undefined,
      budget: minutes ? { minutes, end: endTime(minutes), pool, seconds: plan.map((v) => v.seconds) } : undefined,
      remember: (cursor) => {
        if (!minutes) save({ count, format, edition: id, cursor });
      },
    });
  }
  return {
    locked: !!locked.length,
    studio,
    title,
    mode,
    setMode,
    current,
    calendar,
    prioritize,
    base,
    votes,
    vote,
    summary,
    plan,
    matched: ranked?.filter((v) => v.focus).length,
    count,
    format,
    items,
    day,
    label,
    offset,
    finished,
    play,
    tune,
    ready: !!preset && !!data.owner,
  };
}

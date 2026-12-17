import { useCallback, useEffect, useRef, useState } from 'react';
import {
  stations,
  stationPath,
  featuredId,
  stationSession,
  type StationData,
  type StationId,
  type Channel,
} from './listen-stations';
import type { Reader } from './use-reader';

export function useListenStations(
  reader: Reader,
  request: (url: string, write?: boolean) => Promise<unknown>,
) {
  const [data, setData] = useState<StationData>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [hour, setHour] = useState(() => new Date().getHours());
  const [expanded, setExpanded] = useState<StationId>();
  const generation = useRef(0);
  const last = useRef('');
  const writing = useRef(false);
  const refresh = useCallback(
    async (force = true) => {
      const now = new Date();
      setHour(now.getHours());
      const morning = new Date(+now).setHours(5, 0, 0, 0);
      const key = [morning, now.getTimezoneOffset(), now.getHours()].join(':');
      if (writing.current || (!force && key === last.current)) return;
      last.current = key;
      const id = ++generation.current;
      setBusy(true);
      setError('');
      try {
        const result = (await request(stationPath + '?morning=' + morning)) as StationData;
        if (generation.current === id) setData(result);
      } catch {
        if (generation.current === id) {
          setError('Could not load stations. Try again.');
          setData(undefined);
        }
      } finally {
        if (generation.current === id) setBusy(false);
      }
    },
    [request],
  );
  useEffect(() => {
    let mounted = true;
    void Promise.resolve().then(() => {
      if (mounted) void refresh();
    });
    const timer = setInterval(() => void refresh(false), 15000);
    return () => {
      clearInterval(timer);
      mounted = false;
    };
  }, [refresh]);
  async function bookmark(id: StationId) {
    if (!data || busy || writing.current) return;
    const add = !data.saved.includes(id);
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      await request(stationPath + '?id=' + id + '&saved=' + add, true);
      setData({ ...data, saved: add ? [...data.saved, id] : data.saved.filter((s) => s !== id) });
    } catch {
      setError('Could not update My Library. Try again.');
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  const featured = stations.find((c) => c.id === featuredId(hour))!;
  function play(channel: Channel) {
    if (!data) return;
    if (reader.station?.channelId === channel.id && reader.transport) {
      reader.transport.toggle();
      return;
    }
    const session = stationSession(channel, data, reader.rate, Date.now());
    if (session) {
      setExpanded(undefined);
      reader.broadcast(session);
    } else setExpanded((id) => (id === channel.id ? undefined : channel.id));
  }
  return { data, error, busy, refresh, featured, bookmark, play, expanded };
}

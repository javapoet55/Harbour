'use client';
import { useEffect } from 'react';
import {
  Sunrise,
  Zap,
  Bot,
  CodeXml,
  Building2,
  Rocket,
  Brain,
  Headphones,
  MoonStar,
  CalendarDays,
  Bookmark,
  Play,
  Pause,
  SkipForward,
  RefreshCw,
  ChevronDown,
} from 'lucide-react';
import { stations, duration, type Channel } from '@/lib/listen-stations';
import { useListenStations } from '@/lib/use-listen-stations';
import type { Reader } from '@/lib/use-reader';
import { PersonalStations } from './personal-stations';
import './stations.css';

const icons = {
  morning: Sunrise,
  breaking: Zap,
  agents: Bot,
  developer: CodeXml,
  enterprise: Building2,
  startup: Rocket,
  research: Brain,
  podcasts: Headphones,
  evening: MoonStar,
  weekly: CalendarDays,
};
async function request(path: string, write = false) {
  const result = await fetch(path, {
    method: write ? 'POST' : 'GET',
    cache: 'no-store',
    ...(write ? { headers: { 'Content-Type': 'application/json' }, body: '{}' } : {}),
  });
  if (!result.ok) throw Error();
  return result.json();
}
export function Stations({ reader, library = false }: { reader: Reader; library?: boolean }) {
  const { data, busy, error, featured, bookmark, play, expanded, refresh } = useListenStations(
    reader,
    request,
  );
  useEffect(() => {
    const resume = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener('visibilitychange', resume);
    return () => document.removeEventListener('visibilitychange', resume);
  }, [refresh]);
  const list = stations.filter((s) => (library ? data?.saved.includes(s.id) : s !== featured));
  function entry(channel: Channel, hero = false) {
    const { id, title, description, colors } = channel;
    const Icon = icons[id],
      saved = data?.saved.includes(id),
      items = data?.groups[id] ?? [];
    const background = 'linear-gradient(120deg,' + colors.join(',') + ')';
    const playing = reader.station?.channelId === id && reader.transport?.playing;
    const action = playing ? 'Pause' : id === 'podcasts' ? 'Episodes' : items.length ? 'Play' : 'View';
    function start() {
      play(channel);
      if (items.length && id !== 'podcasts')
        requestAnimationFrame(() =>
          document.querySelector('.nl .air-player')?.scrollIntoView({ block: 'nearest' }),
        );
    }
    return (
      <div key={id} className={hero ? 'station-feature' : 'station-entry'}>
        <div className="station-inner" style={hero ? { background } : undefined}>
          {hero && (
            <div aria-hidden className="station-sky">
              <span />
              <i />
              <b />
            </div>
          )}
          <button
            className="station-start"
            disabled={reader.station?.channelId === id && !reader.source && !reader.error}
            onClick={start}
            aria-label={action + ' ' + title + ' · ' + duration(channel)}
          >
            {hero ? (
              <span className="station-label">
                <Icon size={18} />
                Featured station
              </span>
            ) : (
              <span className="station-cover" style={{ background }}>
                <Icon size={25} />
              </span>
            )}
            <span className="station-copy">
              <strong>{title}</strong>
              <span>{description}</span>
            </span>
            <span className="station-duration">
              {hero && (
                <>
                  {playing ? (
                    <Pause size={15} fill="currentColor" />
                  ) : items.length ? (
                    <Play size={15} fill="currentColor" />
                  ) : (
                    <ChevronDown size={16} />
                  )}
                  {action} ·{' '}
                </>
              )}
              {duration(channel)}
            </span>
          </button>
          <button
            className="station-save"
            disabled={busy}
            aria-pressed={!!saved}
            aria-label={(saved ? 'Remove ' : 'Save ') + title}
            onClick={() => bookmark(id)}
          >
            <Bookmark size={19} fill={saved ? 'currentColor' : 'none'} />
          </button>
        </div>
        {expanded === id && (
          <div className="station-details" role="status">
            {items.length
              ? items.map((item) => (
                  <a href={item.url} target="_blank" rel="noopener noreferrer" key={item.id}>
                    {item.title} · {item.publisher} · {item.durationMinutes} min ↗
                  </a>
                ))
              : 'No matching stories yet. Check back after the next edition.'}
          </div>
        )}
      </div>
    );
  }
  return (
    <section className="station-page" aria-label={library ? 'Saved stations' : 'Listen stations'}>
      {data && (!library || list.some(s => s.id !== 'podcasts')) && <p className="station-disclosure">
        Coral and Ash are AI hosts. Playing a story sends article text to OpenAI and uses voice minutes.
      </p>}
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">Loading stations…</p>}
      {data && !library && <PersonalStations key={data.owner} owner={data.owner} reader={reader} />}
      {data && !library && entry(featured, true)}
      <div className="station-heading">
        <h2>{library ? 'Saved stations' : 'More stations'}</h2>
        <button aria-label="Refresh stations" disabled={busy} onClick={() => refresh()}>
          <RefreshCw size={17} />
        </button>
      </div>
      {library && data && !list.length && <p>Bookmark a station to find it here.</p>}
      {data && <div className="station-list">{list.map((channel) => entry(channel))}</div>}
    </section>
  );
}
export function StationBar({ reader }: { reader: Reader }) {
  const { station, transport } = reader;
  if (!station?.channelId || !transport) return null;
  return (
    <div className="station-bar">
      <button
        className="station-now"
        onClick={() => document.querySelector('.nl .air-player')?.scrollIntoView({ block: 'center' })}
      >
        <strong>{station.mode}</strong>
        <span>
          Story {station.index + 1} of {station.items.length}
        </span>
      </button>
      <button
        aria-label={transport.playing ? 'Pause station' : 'Resume station'}
        onClick={transport.toggle}
      >
        {transport.playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
      </button>
      <button
        aria-label={station.index + 1 === station.items.length ? 'Finish station' : 'Next story'}
        onClick={reader.next}
      >
        <SkipForward fill="currentColor" />
      </button>
    </div>
  );
}

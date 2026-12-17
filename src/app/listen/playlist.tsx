import { useEffect, useRef } from 'react';
import { AudioLines, Bookmark, Ellipsis, ExternalLink, Play, Sparkles } from 'lucide-react';
import { openLabel, type DiscoveryItem } from '@/lib/listen-discovery';
import type { useDiscovery } from '@/lib/use-discovery';
import type { Reader } from '@/lib/use-reader';

type Props = { state: ReturnType<typeof useDiscovery>; reader: Reader };

// One local sprite keeps browsing private, including for stories without artwork.
const art: Record<string, number[]> = {
  ai: [0, 13, 12, 14],
  india: [1],
  business: [2, 10, 9],
  tech: [3, 12, 14, 15, 0],
  world: [4],
  health: [5],
  sports: [6],
  education: [7],
  science: [8],
  leadership: [9],
  markets: [10, 2],
  startups: [11],
};
function thumbnail(item: DiscoveryItem) {
  const tiles = art[item.category] ?? [4];
  const tile = tiles[parseInt(item.id.slice(0, 6), 16) % tiles.length] ?? tiles[0];
  return ((tile % 4) * 100) / 3 + '% ' + (Math.floor(tile / 4) * 100) / 3 + '%';
}

function Options({ state: s, reader, item }: Props & { item: DiscoveryItem }) {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function dismiss(event: PointerEvent) {
      if (menu.current?.open && !menu.current.contains(event.target as Node)) menu.current.open = false;
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);
  const queued = reader.queue.some((i) => i.id === item.id);
  return (
    <details
      ref={menu}
      className="pick-options"
      name="story-options"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.currentTarget.open = false;
          e.currentTarget.querySelector('summary')?.focus();
        }
      }}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
      }}
    >
      <summary aria-label={'Options for ' + item.title}>
        <Ellipsis />
      </summary>
      <div
        onClick={(e) => {
          if ((e.target as Element).closest('button,a')) e.currentTarget.closest('details')!.open = false;
        }}
      >
        <small>
          {item.language} · {item.publishedAt}
        </small>
        {s.labels(item).map((label) => (
          <small key={label}>{label}</small>
        ))}
        {item.kind === 'article' && (
          <>
            <button onClick={() => reader.toggle(item)}>
              {queued ? 'Remove from queue' : 'Add to queue'}
            </button>
            <button onClick={() => reader.start(item, 'brief')}>
              <Sparkles size={16} />
              AI Quick Brief
            </button>
            <small>Quick Brief sends article text to OpenAI for summarization.</small>
          </>
        )}
        <a href={item.url} onClick={() => s.track(item.id)} target="_blank" rel="noopener noreferrer">
          {item.kind === 'article' ? 'Original article' : openLabel(item)} <ExternalLink size={16} />
        </a>
      </div>
    </details>
  );
}

export function Playlist({ state: s, reader }: Props) {
  const articles = s.items.filter((i) => i.kind === 'article');
  const owner = s.data?.owner;
  function play(index: number) {
    if (owner && articles[index])
      reader.broadcast({
        owner,
        items: articles,
        index,
        format: 'article',
        mode: 'Playlist',
        remember: () => {},
      });
  }
  if (!s.items.length) return null;
  return (
    <>
      <div className="pick-tools">
        {!!articles.length && (
          <button className="pick-all" disabled={!owner} onClick={() => play(0)}>
            <Play fill="currentColor" size={17} />
            Play all
          </button>
        )}
        <span>
          {articles.length || s.items.length}{' '}
          {articles.length === 1
            ? 'article'
            : articles.length
              ? 'articles'
              : s.items.length === 1
                ? 'link'
                : 'links'}
          {articles.length ? ' · Device voice' : ''}
        </span>
        <details>
          <summary>Feed info</summary>Last 72 hours · Up to 10 per topic · {s.data?.language}{' '}
          {s.filter !== 'Saved' && s.edition}
        </details>
      </div>
      <ol>
        {s.items.map((item, i) => {
          const active = reader.active?.item.id === item.id;
          const saved = s.saved(item);
          const content = (
            <>
              <span className="pick-num">{active ? <AudioLines size={21} /> : i + 1}</span>
              <span className="pick-thumb" aria-hidden style={{ backgroundPosition: thumbnail(item) }} />
              <span className="pick-copy">
                <small>
                  {item.publisher} · {item.publishedAt}{' '}
                  {item.durationMinutes ? ' · ' + item.durationMinutes + ' min' : ''}
                </small>
                <strong>{item.title}</strong>
                {item.kind !== 'article' && <small>{openLabel(item)} ↗</small>}
              </span>
            </>
          );
          return (
            <li key={item.id} aria-current={active || undefined}>
              {item.kind === 'article' ? (
                <button
                  className="pick-story"
                  aria-label={'Play ' + item.title}
                  onClick={() =>
                    owner && !reader.queue.length
                      ? play(articles.indexOf(item))
                      : reader.start(item, 'article')
                  }
                >
                  {content}
                </button>
              ) : (
                <a
                  className="pick-story"
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => s.track(item.id)}
                >
                  {content}
                </a>
              )}
              <button
                className="pick-save"
                aria-label={(saved ? 'Remove ' : 'Save ') + item.title}
                aria-pressed={saved}
                disabled={s.busy}
                onClick={() => s.save(item)}
              >
                <Bookmark size={19} fill={saved ? 'currentColor' : 'none'} />
              </button>
              <Options item={item} state={s} reader={reader} />
            </li>
          );
        })}
      </ol>
    </>
  );
}

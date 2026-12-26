'use client';
import { useEffect, useRef, useState } from 'react';
import { Bookmark, ExternalLink } from 'lucide-react';
import { topics } from '@/lib/listen-discovery';
import {
  accountVideos,
  bookmarkRequest,
  videoCategories,
  videoRequest,
  videoStatus,
  videoUrl,
  type ListenVideo,
  type VideoResult,
  type VideoBookmarks,
} from '../../../mobile/src/listen-video-picks';

async function post<T>(body: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/listen/discovery', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Please refresh and try again.');
  return result;
}

export function Videos({
  owner,
  interests,
  initial,
  library,
  live,
}: {
  owner: string;
  interests: string[];
  initial?: string;
  library: boolean;
  live: React.ReactNode;
}) {
  const categories = videoCategories(interests, topics);
  const [choice, select] = useState(initial);
  const category = categories.find((c) => c.id === choice)?.id ?? categories[0]?.id;
  const [savedOnly, setSavedOnly] = useState(library);
  const [version, refresh] = useState(0);
  const [feed, setFeed] = useState<{ key: string; result?: VideoResult; error?: string }>();
  const key = category + ':' + version;
  const [saved, setSaved] = useState<ListenVideo[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const sequence = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    async function sync() {
      if (lock.current) return;
      const id = ++sequence.current;
      try {
        const result = await post<VideoBookmarks>(bookmarkRequest(owner, 'list'), controller.signal);
        if (!controller.signal.aborted && id === sequence.current) {
          setSaved(accountVideos(owner, result));
          setError('');
        }
      } catch {
        if (!controller.signal.aborted && id === sequence.current)
          setError('Could not sync bookmarks. Refresh to retry.');
      }
    }
    void sync();
    window.addEventListener('focus', sync);
    return () => {
      controller.abort();
      window.removeEventListener('focus', sync);
    };
  }, [owner, version]);
  useEffect(() => {
    if (savedOnly || !category) return;
    const controller = new AbortController();
    post<VideoResult>(videoRequest(category), controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setFeed({ key, result });
      })
      .catch(() => {
        if (!controller.signal.aborted) setFeed({ key, error: 'Unable to load videos. Refresh to retry.' });
      });
    return () => controller.abort();
  }, [category, key, savedOnly]);
  async function toggle(video: ListenVideo, remove: boolean) {
    if (lock.current || !saved || error) return;
    lock.current = true;
    setBusy(true);
    const id = ++sequence.current;
    try {
      const result = await post<VideoBookmarks>(bookmarkRequest(owner, remove ? 'remove' : 'save', video));
      if (id === sequence.current) setSaved(accountVideos(owner, result));
    } catch {
      setError('Bookmark change unconfirmed. Refresh to sync.');
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  const page = feed?.key === key ? feed : undefined;
  const rows = savedOnly ? saved : page?.result?.videos;
  return (
    <section className="web-videos" aria-label={savedOnly ? 'Saved videos' : 'YouTube videos'}>
      <div className="nd-top">
        {!library && (
          <>
            <select
              aria-label="Video topic"
              disabled={savedOnly}
              value={category}
              onChange={(e) => select(e.target.value)}
            >
              {categories.map((c) => (
                <option value={c.id} key={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            <button aria-pressed={savedOnly} onClick={() => setSavedOnly(!savedOnly)}>
              {savedOnly ? 'All videos' : 'Saved videos'}
            </button>
          </>
        )}
        <button disabled={busy} onClick={() => refresh((v) => v + 1)}>
          Refresh videos
        </button>
      </div>
      {!savedOnly && category === 'markets' && live}
      {!savedOnly && (
        <p>
          Latest English upload per creator, ranked by views · Last 72 hours, expanding to 7 days when needed
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {!savedOnly && page?.error && <p role="alert">{page.error}</p>}
      {!savedOnly && page?.result && videoStatus(page.result) && (
        <p role="status">{videoStatus(page.result)}</p>
      )}
      {!rows && !(savedOnly ? error : page?.error) && <p role="status">Loading videos…</p>}
      {savedOnly && rows?.length === 0 && <p>Bookmark a video in Daily Picks to find it here.</p>}
      <div className="web-video-grid">
        {rows?.map((video) => {
          const marked = !!saved?.some((v) => v.id === video.id);
          return (
            <article key={video.id}>
              <small>
                {video.channel} · {new Date(video.publishedAt).toLocaleDateString()}
              </small>
              <h3>
                <a href={videoUrl(video.id)} target="_blank" rel="noopener noreferrer">
                  {video.title} <ExternalLink size={15} />
                </a>
              </h3>
              <div>
                <span>{video.views.toLocaleString()} views</span>
                <button
                  disabled={busy || !saved || !!error}
                  aria-label={(marked ? 'Remove bookmark for ' : 'Bookmark ') + video.title}
                  aria-pressed={marked}
                  onClick={() => toggle(video, marked)}
                >
                  <Bookmark size={17} fill={marked ? 'currentColor' : 'none'} />
                  {marked ? 'Saved' : 'Save'}
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

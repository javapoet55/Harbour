'use client';
import { memo, useEffect, useRef, useState } from 'react';
import {
  AudioLines,
  BookOpen,
  Brain,
  BriefcaseBusiness,
  Check,
  ChevronDown,
  Compass,
  CloudUpload,
  Download,
  FileText,
  Headphones,
  Link2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { Authed } from '@/components/authed';
import { formats, languages, pdfLimit, podcastLimit, type Episode } from '@/lib/listen';
import './listen.css';
import './playlist.css';
import { ReaderPanel, loadReading } from './reader';
import { useReader } from '@/lib/use-reader';
import { Stations, StationBar } from './stations';
import { Discovery } from './discovery';
import { listenTabs, type ListenTab } from '@/lib/listen-discovery';

async function api<T>(data?: FormData | object): Promise<T> {
  const res = await fetch(
    '/api/listen',
    data
      ? {
          method: 'POST',
          ...(data instanceof FormData
            ? { body: data }
            : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), keepalive: true }),
        }
      : { cache: 'no-store' },
  );
  const value = await res.json();
  if (!res.ok) throw new Error(value.error || 'Please sign in again.');
  return value;
}
const ready = (e: Episode) => e.parts.every((p) => p.ready);
const clock = (n: number) => Math.floor(n / 60) + ':' + String(Math.floor(n % 60)).padStart(2, '0');
const url = (id: string) => '/api/listen?audio=' + encodeURIComponent(id);
// Keep the original ribbon as the resting shape. Each pose bends both lobes
// around a moving crossing point, with the outer strands travelling furthest.
function strand(i: number, shift = 0, lift = 0, swell = 0) {
  const edge = (i - 21.5) / 21.5;
  return `M-50 ${170 + i * 2 + lift} C ${100 + shift} ${-220 + i * 12 + lift + edge * swell} ${240 + shift} ${580 - i * 14 - lift - edge * swell} 460 ${60 + i * 4 - lift}`;
}

const Wave = memo(function Wave({ cover = false, moving }: { cover?: boolean; moving?: boolean }) {
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const art = svg.current;
    if (!art || moving === undefined) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    function sync() {
      if (moving && !reduced.matches && !document.hidden) art?.unpauseAnimations();
      else art?.pauseAnimations();
    }
    sync();
    reduced.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      reduced.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [moving]);
  return (
    <svg
      ref={svg}
      className={cover ? 'nl-cover' : 'nl-wave'}
      aria-hidden="true"
      viewBox="0 0 400 320"
      preserveAspectRatio="xMidYMid slice"
    >
      {Array.from({ length: 44 }, (_, i) => (
        <path
          key={i}
          d={strand(i)}
          fill="none"
          stroke={`hsl(${183 + i * 2.5} 96% ${cover ? 75 : 63}%)`}
          opacity=".76"
          strokeWidth="1.6"
        >
          {moving !== undefined && (
            <animate
              attributeName="d"
              dur="7s"
              repeatCount="indefinite"
              calcMode="spline"
              keySplines="0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1"
              values={[
                strand(i),
                strand(i, 55, -27, -64),
                strand(i, 6, 16, 40),
                strand(i, -45, 36, -43),
                strand(i),
              ].join(';')}
            />
          )}
        </path>
      ))}
    </svg>
  );
});
const dismissedKey = 'nexdo.listen.playerDismissed';
function Player({ episode, onSave, onDismiss }: { episode: Episode; onDismiss: () => void; onSave: (position: number) => void }) {
  const ref = useRef<HTMLAudioElement>(null),
    dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [playing, setPlaying] = useState(false),
    [time, setTime] = useState(episode.position),
    [duration, setDuration] = useState(0),
    [speed, setSpeed] = useState(1),
    [error, setError] = useState('');
  const last = useRef(episode.position),
    initial = useRef(episode.position);
  function save(t: number) {
    last.current = t;
    onSave(t);
    void api({ action: 'progress', id: episode.id, position: t }).catch(() =>
      setError('Could not save your position.'),
    );
  }
  function dismiss() {
    const audio = ref.current!;
    audio.pause();
    // The queued pause event may never fire after the player unmounts.
    if (audio.readyState >= 1 && !audio.ended && audio.currentTime !== last.current) {
      save(audio.currentTime);
    }
    onDismiss();
  }
  function toggle() {
    const a = ref.current!;
    if (!a.paused) a.pause();
    else void a.play().catch(() => setError('Playback unavailable. Try downloading the MP3.'));
  }
  function skip(by: number) {
    const a = ref.current!;
    a.currentTime = Math.max(0, Math.min(a.duration || 0, a.currentTime + by));
  }
  useEffect(() => {
    const a = ref.current!;
    const store = () => {
      if (!a.paused) void api({ action: 'progress', id: episode.id, position: a.currentTime }).catch(() => {});
    };
    window.addEventListener('pagehide', store);
    const media = navigator.mediaSession;
    if (media && typeof MediaMetadata !== 'undefined') {
      media.metadata = new MediaMetadata({ title: episode.title, artist: 'NexDo Listen' });
      try {
        media.setActionHandler('seekbackward', () => skip(-15));
        media.setActionHandler('seekforward', () => skip(30));
      } catch {}
    }
    return () => {
      store();
      window.removeEventListener('pagehide', store);
      if (media) {
        media.metadata = null;
        try {
          media.setActionHandler('seekbackward', null);
          media.setActionHandler('seekforward', null);
        } catch {}
      }
    };
  }, [episode.id, episode.title]);
  const button = (
    <button className="nl-play" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>
      {playing ? <Pause /> : <Play fill="currentColor" />}
    </button>
  );
  const controls = (
    <div className="nl-controls">
      <button aria-label="Back 15 seconds" onClick={() => skip(-15)}>
        <RotateCcw />
        15
      </button>
      {button}
      <button aria-label="Forward 30 seconds" onClick={() => skip(30)}>
        <RotateCw />
        30
      </button>
    </div>
  );
  return (
    <section className="nl-player">
      <audio
        ref={ref}
        src={url(episode.id)}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const a = e.currentTarget;
          setDuration(a.duration);
          if (initial.current < a.duration) a.currentTime = initial.current;
        }}
        onPlay={() => {
          setPlaying(true);
          setError('');
        }}
        onPause={(e) => {
          setPlaying(false);
          save(e.currentTarget.ended ? 0 : e.currentTarget.currentTime);
        }}
        onEnded={() => {
          setPlaying(false);
          save(0);
          setTime(0);
        }}
        onError={() => { setPlaying(false); setError('Audio unavailable. Refresh the page.'); }}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime;
          setTime(t);
          if (Math.abs(t - last.current) >= 10) save(t);
        }}
      />
      <button className="nl-expand" onClick={() => { dialog.current?.showModal(); setExpanded(true); }}>
        <AudioLines />
        <span>
          <small>
            {playing ? 'NOW PLAYING' : 'OPEN PLAYER'} · {clock(time)}
          </small>
          <strong>{episode.title}</strong>
        </span>
      </button>
      {controls}
      <button type="button" className="nl-dismiss" aria-label="Close audio player" title="Close audio player" onClick={dismiss}>
        <X size={21} aria-hidden="true" />
      </button>
      {error && <p role="alert">{error}</p>}
      <dialog ref={dialog} className="nl-dark" onClose={() => setExpanded(false)}>
        <div className="nl-between">
          <button aria-label="Minimize player" onClick={() => dialog.current?.close()}>
            <ChevronDown />
          </button>
          <small>NOW LISTENING</small>
          <a aria-label="Download MP3" download={episode.title + '.mp3'} href={url(episode.id)}>
            <Download />
          </a>
        </div>
        <Wave cover moving={expanded && playing} />
        <h2>{episode.title}</h2>
        <p>
          {episode.language} · {episode.format} · AI voices
        </p>
        <input
          type="range"
          min={0}
          max={duration || 1}
          value={time}
          step=".1"
          aria-label="Playback position"
          onChange={(e) => {
            ref.current!.currentTime = +e.target.value;
            setTime(+e.target.value);
          }}
        />
        <div className="nl-between">
          <span>{clock(time)}</span>
          <span>{clock(duration)}</span>
        </div>
        {controls}
        <div className="nl-speeds">
          {[0.75, 1, 1.25, 1.5, 2].map((v) => (
            <button
              key={v}
              aria-pressed={v === speed}
              onClick={() => {
                setSpeed(v);
                ref.current!.playbackRate = v;
              }}
            >
              {v}×
            </button>
          ))}
        </div>
        <p>Set up before driving. Use hands-free media controls.</p>
        {error && <p role="alert">{error}</p>}
      </dialog>
    </section>
  );
}

export default function Listen() {
  const reader=useReader(loadReading);
  const [shelf,setShelf]=useState('Podcasts');
  const [tab,setTab]=useState<ListenTab|'My AI Radio'>('Discover');
  const input = useRef<HTMLInputElement>(null),
    modal = useRef<HTMLDialogElement>(null),
    request = useRef(''),
    paused = useRef(false);
  const [library, setLibrary] = useState<Episode[]>([]),
    [file, setFile] = useState<File>(),
    [webAddress, setWebAddress] = useState(''),
    [article, setArticle] = useState(''),
    [format, setFormat] = useState<(typeof formats)[number]>(formats[0]),
    [language, setLanguage] = useState<(typeof languages)[number]>('English'),
    [minutes, setMinutes] = useState(5),
    [busy, setBusy] = useState(''),
    [deleting, setDeleting] = useState(''),
    [error, setError] = useState(''),
    [active, setActive] = useState<string | null>(''),
    [loading, setLoading] = useState(true);
  // null means explicitly dismissed, '' allows the usual library fallback.
  const current = active === null ? undefined :
    library.find((e) => e.id === active) ?? library.find((e) => ready(e) && e.position > 0) ?? library.find(ready);
  function selectPlayer(id: string | null) {
    setActive(id);
    try {
      if (id === null) sessionStorage.setItem(dismissedKey, '1');
      else sessionStorage.removeItem(dismissedKey);
    } catch { /* Browser storage may be disabled. */ }
  }
  function report(err: unknown) {
    setError(err instanceof Error ? err.message : 'Please try again.');
  }
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restore a direct library link after hydration
    if (new URLSearchParams(window.location.search).get("tab") === "library") setTab("My Library");
    let live = true;
    try {
      if (sessionStorage.getItem(dismissedKey)) setActive(null);
    } catch { /* The in-memory state still works. */ }
    api<Episode[]>()
      .then((items) => {
        if (live) setLibrary(items);
      })
      .catch(report)
      .finally(() => setLoading(false));
    return () => {
      live = false;
      paused.current = true;
    };
  }, []);
  function choose(pdf?: File) {
    if (!pdf || busy || deleting || library.length >= podcastLimit) return;
    if (!pdf.name.toLowerCase().endsWith('.pdf') || !pdf.size || pdf.size > pdfLimit) {
      setError('Choose a PDF up to 4 MB.');
      return;
    }
    setError('');
    setFile(pdf);
    setArticle('');
    request.current = crypto.randomUUID();
    modal.current?.showModal();
  }
  function chooseArticle() {
    if (busy || deleting || loading || library.length >= podcastLimit) return;
    try {
      const value = new URL(webAddress.trim());
      if (!['http:', 'https:'].includes(value.protocol) || !value.hostname || value.username || value.password || webAddress.length > 2048) throw new Error();
      value.hash = '';
      setError('');
      setFile(undefined);
      setArticle(value.href);
      request.current = crypto.randomUUID();
      modal.current?.showModal();
    } catch { setError('Enter a valid public webpage URL, including https://.'); }
  }
  async function generate(source: FormData | Episode) {
    paused.current = false;
    setError('');
    setBusy(source instanceof FormData && source.has('url') ? 'Reading your article and writing the script…' : 'Preparing your podcast…');
    try {
      let episode = source instanceof FormData ? await api<Episode>(source) : source;
      for (;;) {
        const item = episode;
        setLibrary((old) => [item, ...old.filter((e) => e.id !== item.id)]);
        if (ready(item)) {
          if (!current) setActive(id => id === '' ? item.id : id);
          break;
        }
        if (paused.current) break;
        setBusy(
          'Keep this page open · Recording section ' +
            (item.parts.filter((p) => p.ready).length + 1) +
            ' of ' +
            item.parts.length +
            ' · ' +
            item.language,
        );
        episode = await api<Episode>({ action: 'next', id: item.id });
      }
    } catch (err) {
      report(err);
    } finally {
      setBusy('');
    }
  }
  async function remove(e: Episode) {
    if (busy || deleting || !confirm('Permanently delete “' + e.title + '”, its transcript and audio from NexDo? This cannot be undone.')) return;
    setDeleting(e.id);
    setError('');
    try {
      await api({ action: 'delete', id: e.id });
      setLibrary((items) => items.filter((x) => x.id !== e.id));
      setActive((id) => id === e.id ? '' : id);
    } catch (err) {
      report(err);
    } finally { setDeleting(''); }
  }
  return (
    <Authed>
      <div className="nl">
        <header>
          <span className="nl-logo">
            <Compass />
          </span>
          <div>
            <h1>NexDo Discover</h1>
            <p>Watch, Hear, and Personalize.</p>
          </div>
        </header>
        <nav className="nd-tabs" aria-label="Discover">
          {([listenTabs[0],'My AI Radio',...listenTabs.slice(1)] as const).map(t=><button key={t} aria-pressed={tab===t} onClick={()=>setTab(t)}>{t==='Discover'?'Daily Picks':t==='My Library'?'Library':t}</button>)}
        </nav>
        {tab==='My Library' && <div className="web-shelves" role="group" aria-label="Library collections">
          {['Podcasts','Stations & notes','Stories & videos'].map(name=><button key={name} aria-pressed={shelf===name} onClick={()=>setShelf(name)}>{name}{name==='Podcasts' && !loading ? ' · '+library.length : ''}</button>)}
          <button onClick={()=>setTab('Create')}>+ Create podcast</button>
        </div>}
        <div className={tab==='Discover' ? 'picks-layout' : undefined}>
          <ReaderPanel reader={reader}/>
          {(tab==='Stations'||(tab==='My Library'&&shelf==='Stations & notes')) && <Stations reader={reader} library={tab==='My Library'}/>}
          {(tab==='Discover'||tab==='My AI Radio') && <Discovery key={tab} radio={tab==='My AI Radio'} reader={reader}/>}
        </div>
        {tab==='Create' && <div className="nl-hero">
          <Wave />
          <div>
            <small>
              <Sparkles size={15} /> AI AUDIO STUDIO
            </small>
            <h2>
              Create a podcast
            </h2>
            <p>Choose a source, then customize the language and voices.</p>
          </div>
          <input
            hidden
            ref={input}
            type="file"
            accept=".pdf,application/pdf"
            onChange={(e) => {
              choose(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <div className="nl-sources">
          <button
            className="nl-drop" disabled={!!busy || !!deleting || loading || library.length >= podcastLimit}
            onClick={() => input.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (!e.currentTarget.disabled) choose(e.dataTransfer.files[0]);
            }}
          >
            <CloudUpload size={36} />
            <strong>Choose a PDF</strong>
            <span>Selectable text · 4 MB · 200 pages · 60,000 characters max</span>
          </button>
          <form className="nl-link-source" onSubmit={(e) => { e.preventDefault(); chooseArticle(); }}>
            <label htmlFor="listen-web-url"><Link2 size={20}/> Add a webpage or article</label>
            <div className="nl-link-input">
              <input id="listen-web-url" type="url" inputMode="url" autoCapitalize="none" autoComplete="url" placeholder="https://example.com/article" maxLength={2048} value={webAddress} onChange={e => setWebAddress(e.target.value)} disabled={!!busy || loading} required />
              <button disabled={!!busy || !!deleting || loading || library.length >= podcastLimit || !webAddress.trim()} type="submit">Continue</button>
            </div>
            <small>Public articles only. No sign-in or paywall.</small>
          </form>
          </div>
        </div>}
        {busy && (
          <div role="status" className="nl-status">
            <AudioLines />
            {busy}
            <button
              onClick={() => {
                paused.current = true;
                setBusy('Pausing after this section…');
              }}
            >
              Pause
            </button>
          </div>
        )}
        {error && (
          <p className="nl-error" role="alert">
            {error}
          </p>
        )}
        {((tab==='My Library'&&shelf==='Podcasts')||tab==='Create') && <>
        <div className="nl-heading">
          <h2>Your podcast library</h2>
          <span>{library.length} / {podcastLimit}</span>
        </div>
        {library.length >= podcastLimit && <p role="status">Library full. Delete a podcast before creating another.</p>}
        {loading ? (
          <p>Loading library…</p>
        ) : !library.length ? (
          <div className="nl-empty">
            <Headphones size={34} />
            <h3>Your first listen starts here</h3>
            <p>Choose two hosts or a solo voice. Download the MP3 before a drive or workout.</p>
          </div>
        ) : null}
        {library.map((e) => (
          <article key={e.id} className={e.id === current?.id ? 'nl-selected' : ''}>
            <div className="nl-row">
              <Wave cover />
              <div className="nl-info">
                <h3>{e.title}</h3>
                <p>
                  {e.language} · {e.format} ·{' '}
                  {ready(e)
                    ? e.position
                      ? 'Resume at ' + clock(e.position)
                      : 'Ready'
                    : e.parts.filter((p) => p.ready).length + ' / ' + e.parts.length + ' sections'}
                </p>
              </div>
              {ready(e) ? (
                <>
                  <a aria-label={'Download ' + e.title} href={url(e.id)} download={e.title + '.mp3'}>
                    <Download size={20} />
                  </a>
                  <button
                    className="nl-play"
                    aria-label={'Open ' + e.title}
                    onClick={() => {
                      reader.close();
                      selectPlayer(e.id);
                      window.requestAnimationFrame(() =>
                        document.querySelector<HTMLButtonElement>('.nl-expand')?.click(),
                      );
                    }}
                  >
                    <Play size={19} fill="currentColor" />
                  </button>
                </>
              ) : (
                <button disabled={!!busy || !!deleting} onClick={() => generate(e)}>
                  Resume
                </button>
              )}
              <button type="button" className="nl-delete" aria-label={'Delete ' + e.title} title="Permanently delete episode" disabled={!!busy || !!deleting} onClick={() => void remove(e)}><Trash2 size={20}/></button>
            </div>
            <details>
              <summary>Transcript &amp; sources</summary>
              {e.sourceUrl ? <p>AI-generated from this webpage. <a href={e.sourceUrl} target="_blank" rel="noreferrer noopener">Open original article <Link2 size={15}/></a></p> : <p>AI-generated. Verify page references against the PDF.</p>}
              {e.parts.map((p, i) => (
                <p key={i}>
                  <b>
                    {e.format === formats[0] ? 'Host ' + p.speaker : 'Narrator'}{e.sourceUrl ? ' · Article' : ' · p. ' + p.page}
                  </b>{' '}
                  {p.words}
                </p>
              ))}
            </details>
          </article>
        ))}
        </>}
        {tab==='My Library' && shelf==='Stories & videos' && <Discovery reader={reader} library />}
        {current && !reader.active && (
          <Player
            key={current.id}
            episode={current}
            onDismiss={() => selectPlayer(null)}
            onSave={(position) =>
              setLibrary((items) => items.map((e) => (e.id === current.id ? { ...e, position } : e)))
            }
          />
        )}
        <StationBar reader={reader}/>
        <dialog ref={modal} className="nl-create">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if ((!file && !article) || busy || deleting || library.length >= podcastLimit) return;
              const data = new FormData(e.currentTarget);
              data.set('requestId', request.current);
              if (file) data.set('pdf', file);
              else data.set('url', article);
              data.set('language', language);
              data.set('format', format);
              data.set('minutes', String(minutes));
              modal.current?.close();
              void generate(data);
            }}
          >
            <div className="nl-between">
              <h2>Create your podcast</h2>
              <button type="button" aria-label="Close" onClick={() => modal.current?.close()}>
                <X />
              </button>
            </div>
            <p>
              {article ? <Link2 size={16}/> : <FileText size={16}/>} {article || file?.name}
            </p>
            <fieldset>
              <legend>Listening language</legend>
              <div className="nl-grid">
                {languages.map((l, i) => (
                  <button type="button" key={l} aria-pressed={l === language} onClick={() => setLanguage(l)}>
                    {l}
                    {i > 0 && <span>{['', 'Español', 'தமிழ்', 'हिन्दी'][i]}</span>}
                    {language === l && <Check size={16} />}
                  </button>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend>Audio format</legend>
              <div className="nl-grid">
                {formats.map((f, i) => {
                  const Icon = [Users, BriefcaseBusiness, Brain, BookOpen][i];
                  return (
                    <button type="button" key={f} aria-pressed={f === format} onClick={() => setFormat(f)}>
                      <Icon size={19} />
                      {f}
                    </button>
                  );
                })}
              </div>
            </fieldset>
            <fieldset>
              <legend>Target duration</legend>
              <div className="nl-speeds">
                {[2, 5, 10].map((m) => (
                  <button type="button" key={m} aria-pressed={m === minutes} onClick={() => setMinutes(m)}>
                    {m} min
                  </button>
                ))}
              </div>
            </fieldset>
            <label>
              Level of detail
              <select name="depth" defaultValue="Balanced">
                <option>Simple</option>
                <option>Balanced</option>
                <option>Expert</option>
              </select>
            </label>
            <label>
              Focus (optional)
              <textarea name="focus" maxLength={300} placeholder="Key takeaways, business opportunities…" />
            </label>
            <p>
              {article ? 'NexDo fetches this public webpage and sends extracted text to OpenAI. NexDo saves the source URL, transcript and MP3, not the downloaded page.' : 'NexDo extracts and screens PDF text on the server. Only screened text goes to OpenAI for narration. Images are skipped. NexDo saves the transcript and MP3. The PDF is discarded after processing.'} Up to 3 episodes daily. Uses your voice minutes.
            </p>
            <button className="nl-submit" disabled={!!busy || !!deleting || library.length >= podcastLimit}>
              <Sparkles size={18} /> Generate podcast
            </button>
          </form>
        </dialog>
      </div>
    </Authed>
  );
}

import { Stations } from '@/lib/radio-actions';
import { StudioPanel, send } from './studio';
import { runtime } from '@/lib/radio-plan';
import { useState, type ReactNode } from 'react';
import { Radio, Play, SlidersHorizontal, Check, ChevronDown, SkipForward, SkipBack, X } from 'lucide-react';
import type { DiscoveryData } from '@/lib/listen-discovery';
import type { Reader } from '@/lib/use-reader';
import { counts, formats, styles, hints, topicName } from '@/lib/listen-radio';
import { useRadio } from '@/lib/use-radio';
const storage = {
  getItem: async (k: string) => localStorage.getItem(k),
  setItem: async (k: string, v: string) => localStorage.setItem(k, v),
};

function Signal() {
  return (
    <div className="air-art" aria-hidden="true">
      <div>
        {Array.from({ length: 29 }, (_, i) => (
          <i
            key={i}
            style={{ height: 12 + Math.sin((Math.PI * i) / 28) * (28 + 44 * Math.cos(i * 1.28) ** 2) + '%' }}
          />
        ))}
      </div>
    </div>
  );
}
export function RadioCard({ data, reader, tune }: { data: DiscoveryData; reader: Reader; tune: () => void }) {
  const s = useRadio(data, reader, storage, send),
    [open, setOpen] = useState(false),
    [settings, configure] = useState(false);
  const lang = s.studio.profile?.language ?? data.language;
  if (reader.station && reader.station.mode !== 'Playlist') return null;
  return (
    <section className="air air-compact" aria-label="My AI Radio">
      <div className="air-hero">
        <Signal />
        <small>
          <Radio size={17} /> MY AI RADIO
        </small>
        <h2>{s.title}</h2>
        {s.items.length && s.studio.daily ? (
          <p>Two AI hosts · Up to 10 min{s.mode !== 'Everyday' && ' · ' + s.mode}</p>
        ) : s.items.length ? (
          <p>
            {s.items.length} {s.items.length === 1 ? 'story' : 'stories'} ·{' '}
            {s.studio.minutes && s.format === 'article' ? 'Excerpts' : styles[s.format]} ·{' '}
            {lang === 'Any language' ? 'Original languages' : lang}
          </p>
        ) : (
          <p>No matching articles yet. Try more topics or another language.</p>
        )}
        <div className="air-row">
          {!!s.items.length && (
            <button className="air-main" disabled={!s.ready} onClick={() => s.play()}>
              <Play fill="currentColor" size={19} />
              {s.label}
            </button>
          )}
          <button className="air-tune" aria-expanded={settings} onClick={() => configure(!settings)}>
            <SlidersHorizontal size={17} /> {settings ? 'Done' : 'Customize'}
          </button>
          {!s.items.length && <button className="air-tune" onClick={tune}>Interests</button>}
        </div>
        {!s.studio.daily && s.format==='article' && <p className="air-usage">Eligible article text goes to OpenAI for narration and uses voice minutes.</p>}
        {s.studio.daily && !!s.items.length && <p className="air-usage">New mixes use voice minutes and send story text and preferences to OpenAI. Replays use saved audio.</p>}
      </div>
      <div className="air-body">
        {settings && <div className="air-settings" role="group" aria-label="Customize radio">
        <div className="air-row">
          <button aria-pressed={s.studio.daily} onClick={() => s.studio.setDaily(true)}>
            Daily Mix
          </button>
          <button aria-pressed={!s.studio.daily} onClick={() => s.studio.setDaily(false)}>
            Custom playlist
          </button>
          <button onClick={tune}>Interests</button>
        </div>
        {s.studio.daily && (
          <p>
            Coral and Ash host one daily briefing in American English.
            {s.locked && ' Today’s lineup is set. Changes apply tomorrow or in a custom playlist.'}
          </p>
        )}
        <StudioPanel s={s.studio} summary={s.summary} matched={s.matched} />
        <Stations s={s} />
        {!s.studio.daily && (
          <>
            <div className="air-row" role="group" aria-label="Radio format">
              {formats.map((f) => (
                <button key={f} aria-pressed={s.format === f} onClick={() => s.tune(s.count, f)}>
                  {s.studio.minutes && f === 'article' ? 'Excerpts' : styles[f]}
                </button>
              ))}
            </div>
            <p>
              {s.studio.minutes && s.format === 'article'
                ? 'Your device reads timed excerpts from available articles.'
                : hints[s.format]}
            </p>
            {!s.studio.minutes && !s.studio.profile?.limit && (
              <div className="air-row">
                <strong>Stories per mix</strong>
                {counts.map((n) => (
                  <button key={n} aria-pressed={s.count === n} onClick={() => s.tune(n, s.format)}>
                    {n}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        </div>}
        {s.items.length > 0 && (
          <>
            <button className="air-line" aria-expanded={open} onClick={() => setOpen(!open)}>
              <span>
                {s.finished ? 'Edition complete' : s.offset ? 'Continue with' : 'First up'} · {s.items.length} {s.items.length === 1 ? 'story' : 'stories'}
              </span>
              <ChevronDown size={18} style={{transform:open?'rotate(180deg)':undefined}} />
            </button>
            {s.items.map((item, i) =>
              !open && i !== (s.finished ? 0 : s.offset) ? null : (
                <button className="air-track" disabled={!s.ready} key={item.id} onClick={() => s.play(i)}>
                  <span>{i < s.offset ? <Check size={17} /> : String(i + 1).padStart(2, '0')}</span>
                  <span>
                    <small>
                      {topicName(item.category)} · {item.publisher} · {item.language}
                      {s.plan[i] ? ' · ~' + runtime(s.plan[i].seconds) : ''}
                    </small>
                    {item.title}
                  </span>
                  <Play size={16} />
                </button>
              ),
            )}
          </>
        )}
      </div>
    </section>
  );
}
export function RadioHeader({ reader: r }: { reader: Reader }) {
  const s = r.station!;
  return (
    <>
      <div className="air-row">
        <small>
          <Radio size={16} /> MY AI RADIO · {s.mode !== 'Everyday' ? s.mode + ' · ' : ''}
          {s.index + 1} / {s.items.length}
        </small>
        <button aria-label="Close radio" onClick={r.close}>
          <X />
        </button>
      </div>
      <div className="air-dots">
        {s.items.map((v, i) => (
          <i key={v.id} className={i <= s.index ? 'lit' : ''} />
        ))}
      </div>
      {s.budget && (
        <p>
          {s.budget.minutes} min · Ends by{' '}
          {new Date(s.budget.end).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        </p>
      )}
      {!!r.notice && <p role="status">{r.notice}</p>}
    </>
  );
}
export function RadioNav({ reader: r, children }: { reader: Reader; children?: ReactNode }) {
  const s = r.station!;
  return (
    <>
      <div className="air-transport">
        <button aria-label="Previous" disabled={!s.index} onClick={() => r.jump(s.index - 1)}>
          <SkipBack size={25} fill="currentColor" />
        </button>
        {children}
        <button
          aria-label={s.index === s.items.length - 1 ? 'Finish' : 'Next story'}
          onClick={s.budget && s.index === s.items.length - 1 ? r.close : r.next}
        >
          {s.index === s.items.length - 1 ? <Check size={28} /> : <SkipForward size={25} fill="currentColor" />}
        </button>
      </div>
      {s.items[s.index + 1] && <p className="air-next">Up next · {s.items[s.index + 1].title}</p>}
      {s.mode !== 'Driving' && (
        <details>
          <summary>{s.mode === 'Playlist' ? 'Playlist' : 'Station lineup'} · {s.items.length}</summary>
          {s.items.map((v, i) => (
            <button
              key={v.id}
              className="air-jump"
              aria-current={i === s.index}
              disabled={i === s.index}
              onClick={() => r.jump(i)}
            >
              {i + 1}. {v.title}
            </button>
          ))}
        </details>
      )}
    </>
  );
}

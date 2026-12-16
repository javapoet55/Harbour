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
  const s = useRadio(data, reader, storage),
    [open, setOpen] = useState(false);
  if (reader.station) return null;
  return (
    <section className="air" aria-label="My AI Radio">
      <div className="air-hero">
        <Signal />
        <small>
          <Radio size={17} /> MY AI RADIO
        </small>
        <h2>Your daily mix</h2>
        {s.items.length ? (
          <p>
            {s.items.length} {s.items.length === 1 ? 'story' : 'stories'} · {styles[s.format]} ·{' '}
            {data.language === 'Any language' ? 'Original languages' : data.language}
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
          <button className="air-tune" onClick={tune}>
            <SlidersHorizontal size={17} /> Interests
          </button>
        </div>
      </div>
      <div className="air-body">
        <div className="air-row" role="group" aria-label="Radio format">
          {formats.map((f) => (
            <button key={f} aria-pressed={s.format === f} onClick={() => s.tune(s.count, f)}>
              {styles[f]}
            </button>
          ))}
        </div>
        <p>{hints[s.format]}</p>
        <div className="air-row">
          <strong>Stories per mix</strong>
          {counts.map((n) => (
            <button key={n} aria-pressed={s.count === n} onClick={() => s.tune(n, s.format)}>
              {n}
            </button>
          ))}
        </div>
        {s.items.length > 0 && (
          <>
            <button className="air-line" aria-expanded={open} onClick={() => setOpen(!open)}>
              <span>
                {s.finished ? 'Edition complete' : s.offset ? 'Continue with' : 'First up'} · {s.day}
              </span>
              <ChevronDown size={18} />
            </button>
            {s.items.map((item, i) =>
              !open && i !== (s.finished ? 0 : s.offset) ? null : (
                <button className="air-track" disabled={!s.ready} key={item.id} onClick={() => s.play(i)}>
                  <span>{i < s.offset ? <Check size={17} /> : String(i + 1).padStart(2, '0')}</span>
                  <span>
                    <small>
                      {topicName(item.category)} · {item.publisher} · {item.language}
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
          <Radio size={16} /> MY AI RADIO · {s.index + 1} / {s.items.length}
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
        <button aria-label={s.index === s.items.length - 1 ? 'Finish' : 'Next story'} onClick={r.next}>
          {s.index === s.items.length - 1 ? <Check size={28} /> : <SkipForward size={25} fill="currentColor" />}
        </button>
      </div>
      {s.items[s.index + 1] && <p className="air-next">Up next · {s.items[s.index + 1].title}</p>}
      <details>
        <summary>Station lineup · {s.items.length}</summary>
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
    </>
  );
}

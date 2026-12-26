import { useEffect, useRef, useState } from 'react';
import { Mic, Clock3, Sparkles, X } from 'lucide-react';
import { isCustom, labelOf } from '@/lib/custom-interests';
import { topics, discoveryLanguages } from '@/lib/listen-discovery';
import { lengths, examples, fields, fieldKeys, routines, profilePath, schedule } from '@/lib/radio-plan';
import type { Studio } from '@/lib/use-studio';

export async function send(body: object) {
  const res = await fetch(profilePath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const value = await res.json();
  if (!res.ok) throw Error(value.error || 'Could not update your profile.');
  return value;
}
type Recognition = {
  start: () => void;
  abort: () => void;
  lang: string;
  onresult: (e: { results: { transcript: string }[][] }) => void;
  onend: () => void;
  onerror: () => void;
};
function Dictate({ s }: { s: Studio }) {
  const [live, set] = useState(false),
    [message, tell] = useState('');
  const active = useRef<Recognition | null>(null);
  useEffect(
    () => () => {
      const mic = active.current;
      active.current = null;
      mic?.abort();
    },
    [],
  );
  function start() {
    if (active.current) {
      active.current.abort();
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: new () => Recognition;
      webkitSpeechRecognition?: new () => Recognition;
    };
    const Engine = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Engine) {
      tell('Use keyboard dictation or type your request in this browser.');
      return;
    }
    try {
      const mic = new Engine();
      active.current = mic;
      mic.lang = navigator.language;
      mic.onresult = (e) => {
        if (active.current === mic) s.write((s.prompt + ' ' + e.results[0][0].transcript).trim().slice(0, 1200));
      };
      mic.onend = () => {
        if (active.current === mic) {
          active.current = null;
          set(false);
        }
      };
      mic.onerror = () => {
        if (active.current === mic) tell('Dictation stopped. Check microphone access or type instead.');
      };
      tell('');
      mic.start();
      set(true);
    } catch {
      active.current = null;
      set(false);
      tell('Use keyboard dictation or type instead.');
    }
  }
  return (
    <>
      <button onClick={start} disabled={s.busy}>
        <Mic size={16} />
        {live ? 'Stop' : 'Dictate'}
      </button>
      {message && <p role="status">{message}</p>}
    </>
  );
}
export function StudioPanel({ s, summary, matched, station = false, customTopics = [] }: { customTopics?: string[]; station?: boolean; s: Studio; summary: string; matched?: number }) {
  const p = s.draft;
  const custom = Number(s.custom),
    valid = Number.isInteger(custom) && custom > 0 && custom <= 60;
  return (
    <div className="mix-setup">
      {!station && <button className="mix-builder" disabled={s.busy} onClick={s.opened ? () => s.open(false) : s.edit}>
        <Sparkles size={18} />
        {s.opened ? 'Close editor' : s.profile ? 'Edit listening profile' : 'Tell NexDo what you want to hear'}
      </button>}
      {!station && s.profile && (
        <div className="mix-active">
          <strong>
            {s.once ? 'Just this time' : 'My profile'} ·{' '}
            {s.profile.focus || s.profile.topics.map((id) => isCustom(id) ? labelOf(id) : topics.find((t) => t.id === id)?.label).join(', ')}
          </strong>
          <p>
            {[
              s.profile.style,
              s.profile.limit ? 'Up to ' + s.profile.limit + ' stories' : '',
              s.once ? '' : schedule(s.profile, new Date()),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {s.profile.focus && matched === 0 && <p>No direct keyword matches. Showing related topics.</p>}
          {s.once && <button onClick={() => s.apply()}>End one-time mix</button>}
        </div>
      )}
      {s.opened && (
        <div className="mix-editor">
          <div className="air-row">
            <strong>What would you like to hear?</strong>
            {!station && <button aria-label="Cancel changes" disabled={s.busy} onClick={() => s.open(false)}>
              <X size={18} />
            </button>}
          </div>
          <div className="air-row">
            {examples.map((v, i) => (
              <button key={v} disabled={s.busy} onClick={() => s.write(v)}>
                {['Voice AI', 'Medical research', '18-minute catch-up'][i]}
              </button>
            ))}
          </div>
          <textarea
            aria-label="Listening instructions"
            disabled={s.busy}
            rows={4}
            value={s.prompt}
            maxLength={1200}
            placeholder={s.review ? 'Refine your mix, e.g. “Make it shorter and include India.”' : examples[2]}
            onChange={(e) => s.write(e.target.value)}
          />
          <p>
            Dictation uses your browser’s speech service. Preview and Save send typed instructions and your draft to OpenAI. Only
            saved settings persist across devices.
          </p>
          <div className="air-row">
            <Dictate s={s} />
            <button
              className="nd-primary"
              onClick={() => s.submit('preview')}
              disabled={!s.valid || !s.prompt.trim() || s.busy}
            >
              {s.busy ? 'Working…' : 'Preview with AI'}
            </button>
            {!s.review && <button onClick={() => s.show(true)}>Edit manually</button>}
          </div>
          {s.review && (
            <fieldset disabled={s.busy}>
              <legend>Review your mix</legend>
              <div className="air-row">
                {[...topics, ...customTopics.map(id => ({id, label: labelOf(id)}))].map((t) => (
                  <button
                    key={t.id}
                    aria-pressed={p.topics.includes(t.id)}
                    onClick={() =>
                      s.update({
                        topics: p.topics.includes(t.id)
                          ? p.topics.filter((id) => id !== t.id)
                          : [...p.topics, t.id],
                      })
                    }
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <p>Separate keywords, publishers and regions with commas. Exceptions apply to excluded stories.</p>
              <div className="mix-grid">
                {fieldKeys.map((k) => (
                  <label key={k}>
                    {fields[k]}
                    <input value={p[k]} maxLength={240} onChange={(e) => s.update({ [k]: e.target.value })} />
                  </label>
                ))}
                <label>
                  Listening language
                  <select value={p.language} onChange={(e) => s.update({ language: e.target.value })}>
                    {discoveryLanguages.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Minutes · blank for untimed
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={p.minutes || ''}
                    onChange={(e) => s.update({ minutes: +e.target.value })}
                  />
                </label>
                <label>
                  Story limit · blank for auto
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={p.limit || ''}
                    onChange={(e) => s.update({ limit: +e.target.value })}
                  />
                </label>
                {!station && <label>
                  Routine
                  <select value={p.routine} onChange={(e) => s.update({ routine: e.target.value })}>
                    {routines.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>}
                {!station && p.routine !== 'On demand' && (
                  <label>
                    Local time
                    <input type="time" value={p.time} onChange={(e) => s.update({ time: e.target.value })} />
                  </label>
                )}
              </div>
              <p>
                Language filters original articles. AI briefs use your role, level, focus and style.
                {!station && ' Save a routine, then add a recurring reminder if you want a notification.'}
              </p>
              {!station && <div className="air-row">
                <button className="nd-primary" disabled={!s.valid || !!s.prompt.trim()} onClick={() => s.apply({ ...p, mode: s.mode, daily: s.daily && !p.minutes })}>
                  Use once
                </button>
                {s.saved && (
                  <button
                    onClick={() => {
                      if (confirm('Clear your saved listening profile?')) void s.submit('clear');
                    }}
                  >
                    Clear profile
                  </button>
                )}
              </div>}
            </fieldset>
          )}
          {!s.valid && (
            <p role="alert">
              Select a topic, check the time and use whole numbers up to 60 minutes and 30 stories.
            </p>
          )}

        </div>
      )}
      {!station && !s.daily && <>
      <strong className="air-row">
        <Clock3 size={17} />{' '}
        Playlist length · Eligible articles use OpenAI voice minutes
      </strong>
      <div className="air-row mix-time">
        {lengths.map((n) => (
          <button
            key={n}
            aria-pressed={s.minutes === n}
            onClick={() => {
              s.change(n);
              s.input('');
            }}
          >
            {n} min
          </button>
        ))}
        <input
          aria-label="Custom minutes"
          type="number"
          min="1"
          max="60"
          placeholder="1–60"
          value={s.custom}
          onChange={(e) => s.input(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && valid) s.change(custom);
          }}
        />
        <button disabled={!valid} onClick={() => s.change(custom)}>
          Set time
        </button>
        {!!s.minutes && (
          <button
            onClick={() => {
              s.change(0);
              s.input('');
            }}
          >
            Untimed
          </button>
        )}
      </div>
      {summary && (
        <div className="mix-active" role="status">
          <strong>{summary}</strong>
          <p>
            Estimates adjust between stories. The timer starts on Play and includes pauses. Short mixes can end
            early.
          </p>
        </div>
      )}
      </>}
    </div>
  );
}

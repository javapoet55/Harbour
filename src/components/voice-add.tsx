'use client';
import { useContext, useEffect, useRef, useState } from 'react';
import { Mic } from 'lucide-react';
import { WebOwner } from './app-shell';
import { listenLocal } from '@/lib/local-voice';
import { approval, metered, planDraft, saveDraft, speakAI, voicePost, type Draft } from '@/lib/web-voice';
import { replacementTime } from '../../mobile/src/voice/calendarPlan';
import { endsConversation } from '../../mobile/src/voice/screened';

type Props = { calendar?: boolean; zone: string; onSaved: () => void };
export function VoiceAdd(props: Props) {
  const owner = useContext(WebOwner);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="web-mic" disabled={!owner} onClick={() => setOpen(true)}>
        <Mic size={17} /> Add by voice
      </button>
      {open && owner && <Composer {...props} key={owner} owner={owner} close={() => setOpen(false)} />}
    </>
  );
}

function Composer({
  owner,
  calendar = false,
  zone,
  onSaved,
  close,
}: Props & { owner: string; close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const active = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState('');
  const [words, setWords] = useState('');
  const [pending, remember] = useState('');
  const [draft, review] = useState<Draft>();
  const [notice, tell] = useState('');
  const [error, fail] = useState('');
  const format = (at: string) =>
    new Date(at).toLocaleString(undefined, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' });
  const type = calendar ? 'event' : 'task';
  const saving = phase === 'Saving';
  function stop() {
    active.current?.abort();
    active.current = null;
    setPhase('');
  }
  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    const hide = () => {
      if (document.hidden) stop();
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      active.current?.abort();
      el.close();
    };
  }, []);
  function reset() {
    review(undefined);
    remember('');
    setWords('');
    tell('');
    fail('');
  }
  async function run(mode: 'voice' | 'text' | 'save') {
    if (active.current) return;
    const control = new AbortController();
    active.current = control;
    const { signal } = control;
    const voice = mode === 'voice';
    fail('');
    let current = draft;
    let prior = pending;
    let again = false;
    function display(value?: Draft) {
      current = value;
      review(value);
    }
    async function reply(message: string, followUp = true) {
      tell(message);
      if (voice) {
        setPhase('Speaking');
        await speakAI(message, owner, signal)
          .then(() => {
            again = followUp && !signal.aborted;
          })
          .catch(() => {
            if (!signal.aborted) fail('Audio unavailable. Continue on screen.');
          });
      }
    }
    async function turn() {
      signal.throwIfAborted();
      let transcript = words.trim();
      if (voice) {
        setPhase('Listening');
        transcript = (await listenLocal(signal)).trim();
        signal.throwIfAborted();
        if (!transcript) throw Error('Please try speaking again or type below.');
        setWords(transcript);
      }
      if (mode !== 'save' && endsConversation(transcript)) {
        reset();
        return;
      }
      if (current && (mode === 'save' || approval(transcript, current))) {
        setWords('');
        setPhase('Saving');
        const result = await saveDraft(owner, current, signal);
        signal.throwIfAborted();
        setWords('');
        if (result.blocked) {
          display(result.blocked);
          return reply(
            result.blocked.conflict +
              ' ' +
              (result.blocked.options ?? [])
                .map((slot, i) => 'Option ' + (i + 1) + ', ' + format(slot.startAt) + '.')
                .join(' ') +
              (result.blocked.duplicate ? '' : ' Say save anyway, choose another time or cancel.'),
          );
        }
        reset();
        onSaved();
        return reply(result.message, false);
      }
      if (current && 'startAt' in current.item) {
        const item = replacementTime(current.item, current.options ?? [], transcript, zone);
        if (item) {
          display({ item, sessionId: current.sessionId, callId: crypto.randomUUID() });
          setWords('');
          return reply('Review the new time, ' + format(item.startAt) + '.');
        }
      }
      if (
        current &&
        /^(yes|no|confirm|save|save anyway|save it|do not save|don't save)[.!?]*$/i.test(transcript)
      )
        throw Error('Choose an available action below or give a different time.');
      const combined = [prior, transcript].filter(Boolean).join(' ');
      if (combined.length > 1000) throw Error('Start over with a shorter description.');
      setPhase('Preparing draft');
      const raw = await voicePost(
        '/api/voice/task-plan',
        owner,
        {
          consent: true,
          transcript,
          pending: prior || undefined,
          ...(calendar ? { scope: 'calendar' } : { realtime: true, last: current?.item }),
        },
        signal,
      );
      signal.throwIfAborted();
      const plan = planDraft(raw, calendar, Date.now(), current?.item);
      if (plan.action === 'finish') {
        reset();
        return;
      }
      setWords('');
      prior = combined;
      remember(combined);
      if (plan.action === 'clarify') {
        display(undefined);
        return reply(plan.question);
      }
      const item = plan.event;
      display({ item, callId: crypto.randomUUID(), sessionId: crypto.randomUUID() });
      const at = 'startAt' in item ? item.startAt : item.scheduledAt;
      return reply(
        'Review ' +
          item.title +
          (at ? ' for ' + format(at) : ' without a date') +
          '. Say save, give a correction or cancel.',
      );
    }
    try {
      setPhase(voice ? 'Starting microphone' : 'Preparing');
      if (voice)
        await metered(owner, control, async () => {
          do {
            again = false;
            await turn();
          } while (again && !signal.aborted);
        });
      else await turn();
    } catch (e) {
      if (active.current === control)
        fail(
          signal.aborted
            ? 'Voice session ended. Check your schedule before retrying.'
            : e instanceof Error
              ? e.message
              : 'Unable to confirm. Check your schedule.',
        );
    } finally {
      if (active.current === control) {
        active.current = null;
        setPhase('');
      }
    }
  }
  const item = draft?.item;
  return (
    <dialog
      className="web-voice"
      ref={modal}
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) close();
      }}
      aria-label={'Add ' + type + ' by voice'}
    >
      <header>
        <h2>Add {type} by voice</h2>
        <button disabled={saving} onClick={close}>
          Close
        </button>
      </header>
      <p>
        Speech is transcribed on this device. Record or Preview sends text to OpenAI for planning. Spoken
        replies use voice minutes. Recording resumes after questions until you save, cancel or press Stop.
      </p>
      {pending && !item && <blockquote>{pending}</blockquote>}
      {item && (
        <section>
          <strong>{item.title}</strong>
          <p>
            {'startAt' in item
              ? format(item.startAt) + ' – ' + format(item.endAt)
              : (item.scheduledAt ? format(item.scheduledAt) : 'Unscheduled') +
                ' · ' +
                item.durationMin +
                ' min'}{' '}
            · {zone}
          </p>
          {'location' in item && (
            <p>
              {item.location} {item.notes}
            </p>
          )}
          {draft?.conflict && <p role="alert">{draft.conflict}</p>}
          {draft?.options?.map((option, i) => (
            <button
              key={option.startAt}
              disabled={!!phase}
              onClick={() => {
                review({ sessionId: draft.sessionId, callId: crypto.randomUUID(), item: option });
                tell('Review the new time.');
                setWords('');
              }}
            >
              Option {i + 1} · {format(option.startAt)}
            </button>
          ))}
        </section>
      )}
      <p role="status">{phase || notice}</p>
      {error && <p role="alert">{error}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (words.trim()) void run('text');
        }}
      >
        <input
          className="harbor-input"
          aria-label="Request or correction"
          maxLength={1000}
          value={words}
          disabled={!!phase}
          onChange={(e) => setWords(e.target.value)}
          placeholder={
            draft
              ? 'Change the time or details…'
              : calendar
                ? 'Dentist Friday at 3 PM'
                : 'Shop for groceries tomorrow at noon'
          }
        />
        <div className="web-actions">
          {phase ? (
            <button type="button" disabled={saving} onClick={stop}>
              Stop
            </button>
          ) : (
            <button className="web-mic" type="button" onClick={() => run('voice')}>
              <Mic size={16} />
              Record
            </button>
          )}
          <button disabled={!words.trim() || !!phase}>Preview</button>
          <button type="button" disabled={!!phase} onClick={reset}>
            Start over
          </button>
        </div>
      </form>
      {draft && !draft.duplicate && (
        <button className="web-mic" disabled={!!phase || !!words.trim()} onClick={() => run('save')}>
          {draft.conflict ? 'Save anyway' : 'Save ' + type}
        </button>
      )}
    </dialog>
  );
}

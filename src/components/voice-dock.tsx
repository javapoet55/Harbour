'use client';

import { useEffect, useRef, useState } from 'react';
import { Mic, CalendarDays, ChevronRight, Sparkles } from 'lucide-react';
import { takeAssistantShortcut } from '@/lib/assistant-shortcut';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import type { ExecutiveRecommendation } from '@/lib/executive-contract';
import { normalizeSectionTitle, splitSectionItem } from '@/lib/assistant-sections';
import { DEFAULT_ASSISTANT_PROMPTS, normalizeAssistantPrompts } from '@/lib/assistant-prompts';
import { useFocusSession, formatFocus } from './focus-session';

type VoiceState = 'idle' | 'listening' | 'processing' | 'confirm' | 'error';

/** The microphone and its "Voice is …" status line are hidden on the web app for now; typing still works. Set to true to bring them back. */
const SHOW_MIC: boolean = false;

type Turn = {
  spoken: string;
  visual: { summary: string; appointments: string[]; tasks: string[]; overdue: string[]; next: string; rangeLabel: string; sections?: Array<{ title: string; items: string[] }> };
  confirmation?: { prompt: string; actionId: string } | null;
  executive?: ExecutiveRecommendation;
  contextActionId?: string;
};

function AnswerSections({ visual }: { visual: Turn['visual'] }) {
  return (
    <>
      <p className="voice-response-summary">{visual.summary}</p>
      <div className="voice-sections">
        {visual.sections?.map((section) => (
          <section key={section.title} className="voice-section">
            <h3>{normalizeSectionTitle(section.title)}</h3>
            <ul>
              {section.items.flatMap((item) => splitSectionItem(typeof item === 'string' ? item : String(item))).slice(0, 12).map((item, index) => (
                <li key={`${section.title}-${index}`}>{item}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}

export function VoiceDock() {
  const focus = useFocusSession();
  const pathname = usePathname();

  const [state, setState] = useState<VoiceState>('idle');
  const [text, setText] = useState('');
  const [turn, setTurn] = useState<Turn | null>(null);
  const [error, setError] = useState('');
  const [prompts, setPrompts] = useState(DEFAULT_ASSISTANT_PROMPTS);
  const recRef = useRef<SpeechRecognition | null>(null);
  const turnRequestRef = useRef(0);
  const contextActionRef = useRef<string | undefined>(undefined);
  const submitRef = useRef<((prompt: string) => Promise<void>) | null>(null);
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState<Array<{ question: string; answer: string; visual?: Turn['visual'] }>>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => () => {
    turnRequestRef.current++;
  }, []);

  useEffect(() => {
    const Ctor = typeof window !== 'undefined'
      ? (window.SpeechRecognition || window.webkitSpeechRecognition)
      : undefined;
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript ?? '';
      setText(transcript);
      void submitRef.current?.(transcript);
    };
    rec.onerror = () => {
      setState('error');
      setError('I could not hear that. Type the request instead.');
    };
    recRef.current = rec;
    // SpeechRecognition is created once; submit always reads the latest transcript argument.
  }, []);

  async function submit(transcript: string, confirmActionId?: string, rejectActionId?: string) {
    if (state === 'processing') return;
    if (!transcript.trim() && !confirmActionId && !rejectActionId) return;
    const requestId = ++turnRequestRef.current;
    setQuestion(transcript);
    setTurn(null);
    setText('');
    setState('processing');
    setError('');
    try {
      const res = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transcript, confirmActionId, rejectActionId, contextActionId: contextActionRef.current }),
      });
      const data = await res.json();
      if (requestId !== turnRequestRef.current) return;
      if (!res.ok) throw new Error(data.error || 'Assistant failed');
      setTurn(data);
      contextActionRef.current = data.contextActionId;
      setHistory((items) => [...items.slice(-5), { question: transcript, answer: data.spoken || data.visual.summary, visual: data.visual }]);
      setState(data.confirmation ? 'confirm' : 'idle');
      if (confirmActionId) window.dispatchEvent(new Event('harbor:tasks-updated'));
    } catch (err) {
      if (requestId !== turnRequestRef.current) return;
      setState('error');
      setError(err instanceof Error ? err.message : 'Something went wrong');
    }
  }

  useEffect(() => { submitRef.current = submit; });

  useEffect(() => {
    // Wait until the page has mounted so a shortcut runs exactly once in Strict Mode.
    const timer = window.setTimeout(() => {
      const shortcut = takeAssistantShortcut();
      if (shortcut?.prompt) {
        contextActionRef.current = shortcut.contextActionId;
        void submitRef.current?.(shortcut.prompt);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  function listen() {
    turnRequestRef.current++;
    setError('');
    setTurn(null);
    if (!recRef.current) {
      setError('This browser has no speech recognition. Type your request instead.');
      setState('error');
      return;
    }
    setState('listening');
    recRef.current.start();
  }

  useEffect(() => {
    if (state === 'processing' || state === 'listening') return;
    const controller = new AbortController();
    void fetch('/api/assistant/prompts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: pathname, question: question.slice(0, 4000), answer: (turn?.spoken || turn?.visual.summary || '').slice(0, 6000) }),
      signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) return;
      const data = await response.json();
      if (!controller.signal.aborted) setPrompts(normalizeAssistantPrompts(data.prompts));
    }).catch(() => { /* Keep three usable suggestions if refresh fails. */ });
    return () => controller.abort();
  }, [pathname, state, turn, question]);

  return (
    <section aria-label="Ask NexDo conversation">
      <div className="harbor-card p-3 sm:p-5">
        <div className="voice-composer flex items-center gap-2">
          {SHOW_MIC && <button
            type="button"
            className={cn('mic harbor-btn size-11 rounded-full p-0', state !== 'idle' && 'font-bold')}
            data-state={state}
            aria-label={`Microphone, ${state}`}
            onClick={listen}
          >
            <Mic className="size-5" />
          </button>}
          <form
            className="flex min-w-0 flex-1 gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void submit(text);
            }}
          >
            <input
              ref={inputRef} className="harbor-input min-w-0 flex-1"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={question ? 'Type a follow-up…' : 'Ask NexDo…'}
              aria-label="Text assistant"
            />
            <button type="submit" className="harbor-btn harbor-btn-brand shrink-0 whitespace-nowrap px-3" disabled={state === 'processing' || !text.trim()}>Ask NexDo</button>
          </form>
        </div>
        {SHOW_MIC && <p className="voice-desktop-status mt-2 hidden text-xs uppercase tracking-wide text-[var(--faint)] sm:block">Voice is {state.replace('-', ' ')}</p>}
        <nav className="voice-suggestions" aria-label="Suggested questions">
          {prompts.map((prompt) => <button key={prompt} type="button" disabled={state === 'processing'} onClick={() => void submit(prompt)}><Sparkles size={15} aria-hidden="true" /><span>{prompt}</span></button>)}
        </nav>
        <div className="voice-conversation">
        {<>{history.slice(0, turn ? -1 : undefined).map((item, index) => <div key={index} className="voice-history"><p className="voice-question">{item.question}</p>{item.visual?.sections?.length ? <details><summary className="voice-response-summary">Previous answer · {item.visual.summary}</summary><AnswerSections visual={item.visual} /></details> : <p className="voice-answer">{item.answer}</p>}</div>)}{question && <p className="voice-question">{question}</p>}</>}
        {state === 'processing' && <p role="status" className="p-3 text-sm text-[var(--muted)]">Nexdo is thinking…</p>}
        {state === 'listening' && <p role="status" className="p-3 text-sm text-[var(--muted)]">Listening…</p>}
        {error && <p role="alert" className="mt-2 text-sm text-[var(--danger)]">{error}</p>}
        {turn && (
          <div className="voice-response mt-3 rounded-xl bg-[var(--bg)] p-3 text-sm">
            <p className="voice-response-label font-semibold">{turn.visual.rangeLabel}</p>
            {turn.visual.sections?.length ? <AnswerSections visual={turn.visual} /> : <p className="voice-answer mt-1 whitespace-pre-wrap text-[var(--muted)]">{turn.spoken || turn.visual.summary}</p>}
            {turn.executive && <div className="nexdo-executive">
              {turn.executive.conversationalSummary !== turn.executive.summary && <p className="nexdo-executive-explanation">{turn.executive.conversationalSummary}</p>}
              {turn.executive.proposedScheduleChanges.length > 0 && <details open><summary>Review {turn.executive.proposedScheduleChanges.length} proposed changes</summary><div className="nexdo-plan-changes">{turn.executive.proposedScheduleChanges.map((move) => {
                const label = (iso: string | null) => iso ? new Intl.DateTimeFormat('en-US', { timeZone: turn.executive!.timeZone, weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso)) : 'Unscheduled';
                return <article key={move.taskId}><h3>{move.title}</h3><div><span>Before</span><p>{label(move.before)}</p></div><div><span>After</span><p>{label(move.after)} · {move.durationMin} min</p></div></article>;
              })}</div><p>Only the listed Nexdo task blocks will move. Calendar appointments stay unchanged.</p></details>}
              {turn.executive.recommendedActions.filter((action) => action.type === 'START_FOCUS').map((action) => <button key={action.taskId} type="button" disabled={focus.loading || focus.session?.taskId === action.taskId} className="harbor-btn harbor-btn-brand w-full" onClick={() => void focus.start(action.taskId!, turn.executive!.priorities.find((item) => item.taskId === action.taskId)?.title ?? 'Focus', action.durationMin, true)}>{focus.loading ? 'Starting…' : focus.session?.taskId === action.taskId ? 'Focus session started' : action.label}</button>)}
              {focus.session && <div className="nexdo-inline-focus"><strong>{focus.session.title} · {formatFocus(focus.seconds)}</strong><button className="harbor-btn" type="button" onClick={focus.toggle}>{focus.session.endsAt ? 'Pause' : 'Resume'}</button></div>}
              {focus.error && <p role="alert">{focus.error}</p>}
              <details><summary>How Nexdo decided</summary><ul>{turn.executive.assumptions.map((item) => <li key={item}>{item}</li>)}</ul></details>

            </div>}
            {turn.visual.tasks.length > 0 && (!turn.visual.sections?.length || turn.confirmation) && <ul className="voice-results">{turn.visual.tasks.map((item, index) => <li key={`${index}-${item}`}><span>{index + 1}</span><p>{item.replace(/^\d+\.\s*/, '')}</p></li>)}</ul>}
            {turn.confirmation && (
              <div className="mt-3 flex gap-2">
                <button type="button" className="harbor-btn harbor-btn-brand" onClick={() => void submit('yes', turn.confirmation?.actionId)}>Apply changes</button>
                <button type="button" className="harbor-btn" onClick={() => void submit('Keep my current plan', undefined, turn.confirmation?.actionId)}>Keep current plan</button>
              </div>
            )}
          </div>
        )}
        {turn && <Link href="/planner" className="voice-plan-link"><CalendarDays size={21} />Show my plan<ChevronRight size={18} /></Link>}
        </div>
      </div>
    </section>
  );
}

declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognition;
    webkitSpeechRecognition?: new () => SpeechRecognition;
  }
  interface SpeechRecognition extends EventTarget {
    abort(): void;
    lang: string;
    interimResults: boolean;
    start: () => void;
    onresult: ((event: SpeechRecognitionEvent) => void) | null;
    onerror: (() => void) | null;
  }
  interface SpeechRecognitionEvent {
    results: ArrayLike<ArrayLike<{ transcript: string }>>;
  }
}

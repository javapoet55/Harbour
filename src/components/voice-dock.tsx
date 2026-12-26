'use client';

import { useEffect, useRef, useState } from 'react';
import { useContext } from 'react';
import { WebOwner } from './app-shell';
import { metered, ownerHeaders, speakAI } from '@/lib/web-voice';
import { listenLocal } from '@/lib/local-voice';
import { converse, type Phase } from '../../mobile/src/voice/screened';
import { Square, Mic, CalendarDays, ChevronRight, Sparkles } from 'lucide-react';
import { takeAssistantShortcut } from '@/lib/assistant-shortcut';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import type { ExecutiveRecommendation } from '@/lib/executive-contract';
import { normalizeSectionTitle, splitSectionItem } from '@/lib/assistant-sections';
import { DEFAULT_ASSISTANT_PROMPTS, normalizeAssistantPrompts } from '@/lib/assistant-prompts';
import { useFocusSession, formatFocus } from './focus-session';

type VoiceState = 'idle' | 'processing' | 'confirm' | 'error';

type Turn = {
  voiceEnabled?: boolean;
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
  const owner = useContext(WebOwner);
  const focus = useFocusSession();
  const pathname = usePathname();

  const [state, setState] = useState<VoiceState>('idle');
  const [text, setText] = useState('');
  const [turn, setTurn] = useState<Turn | null>(null);
  const [error, setError] = useState('');
  const [prompts, setPrompts] = useState(DEFAULT_ASSISTANT_PROMPTS);
  const live = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<Phase | null>(null);
  const turnRequestRef = useRef(0);
  const contextActionRef = useRef<string | undefined>(undefined);
  const submitRef = useRef<((prompt: string) => Promise<Turn | undefined>) | null>(null);
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState<Array<{ question: string; answer: string; visual?: Turn['visual'] }>>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  function stopVoice() {
    live.current?.abort();
    live.current = null;
    setPhase(null);
    setState(current => current === 'processing' ? 'idle' : current);
  }

  useEffect(() => {
    const requests = turnRequestRef;
    function hide() {
      if (document.hidden && live.current) stopVoice();
    }
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      requests.current++;
      live.current?.abort();
      live.current = null;
    };
  }, []);

  // The answer is already on screen. The optional sentence under it arrives when it is ready, or not at all.
  async function explain(contextActionId: string, requestId: number) {
    try {
      const res = await fetch('/api/assistant/explanation', { method: 'POST', headers: ownerHeaders(owner), body: JSON.stringify({ contextActionId }) });
      const explanation = res.ok ? (await res.json()).explanation : null;
      if (typeof explanation !== 'string' || requestId !== turnRequestRef.current) return;
      setTurn((current) => current?.executive && current.contextActionId === contextActionId
        ? { ...current, executive: { ...current.executive, conversationalSummary: explanation } } : current);
    } catch { /* The answer stands without it. */ }
  }

  async function submit(transcript: string, confirmActionId?: string, rejectActionId?: string, signal?: AbortSignal): Promise<Turn | undefined> {
    if (!signal && state === 'processing') return;
    if (!signal && live.current) stopVoice();
    if (!transcript.trim() && !confirmActionId && !rejectActionId) return;
    const requestId = ++turnRequestRef.current;
    setQuestion(transcript);
    setTurn(null);
    setText('');
    setState('processing');
    setError('');
    try {
      const res = await fetch('/api/assistant', {
        method: 'POST', signal,
        headers: ownerHeaders(owner),
        body: JSON.stringify({ transcript, confirmActionId, rejectActionId, contextActionId: contextActionRef.current }),
      });
      const data = await res.json();
      if (signal?.aborted || requestId !== turnRequestRef.current) return;
      if (!res.ok) throw new Error(data.error || 'Assistant failed');
      setTurn(data);
      contextActionRef.current = data.contextActionId;
      setHistory((items) => [...items.slice(-5), { question: transcript, answer: data.spoken || data.visual.summary, visual: data.visual }]);
      setState(data.confirmation ? 'confirm' : 'idle');
      if (confirmActionId) window.dispatchEvent(new Event('harbor:tasks-updated'));
      if (data.executive && data.contextActionId) void explain(data.contextActionId, requestId);
      return data;
    } catch (err) {
      if (signal?.aborted || requestId !== turnRequestRef.current) return;
      if (transcript) setText(transcript);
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

  async function listen() {
    if (live.current) return stopVoice();
    const session = new AbortController();
    live.current = session;
    const { signal } = session;
    setError('');
    try {
      await metered(owner, session, () => converse(signal, {
        phase: setPhase,
        listen: () => listenLocal(signal),
        ask: words => submit(words, undefined, undefined, signal),
        speak: reply => speakAI(reply, owner, signal),
      }));
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : 'Voice unavailable. Type your request instead.');
    } finally {
      if (live.current === session) stopVoice();
    }
  }

  const answer = turn?.spoken || turn?.visual.summary || '';
  const processing = state === 'processing';
  useEffect(() => {
    if (processing) return;
    const controller = new AbortController();
    void fetch('/api/assistant/prompts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: pathname, question: question.slice(0, 4000), answer: answer.slice(0, 6000) }),
      signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) return;
      const data = await response.json();
      if (!controller.signal.aborted) setPrompts(normalizeAssistantPrompts(data.prompts));
    }).catch(() => { /* Keep three usable suggestions if refresh fails. */ });
    return () => controller.abort();
  }, [pathname, processing, answer, question]);

  return (
    <section aria-label="Ask NexDo conversation">
      <div className="harbor-card p-3 sm:p-5">
        <p className="text-sm mb-2">The microphone uses on-device transcription and OpenAI replies. Tap Stop to interrupt. Voice minutes apply.</p>
        <div className="voice-composer flex items-center gap-2">
          <button
            type="button"
            className={cn('mic harbor-btn size-11 rounded-full p-0', state !== 'idle' && 'font-bold')}
            data-state={state}
            aria-label={phase ? 'End conversation' : 'Start voice conversation'}
            disabled={!owner || !phase && (state === 'confirm' || state === 'processing')}
            onClick={listen}
          >
            {phase ? <Square className="size-4" /> : <Mic className="size-5" />}
          </button>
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
        <p role="status" className="mt-2 text-xs text-[var(--muted)]">
          {phase ? 'Voice is ' + phase + ' · Tap the square to stop' :
            'Voice uses on-device English recognition and listens again after each reply. NexDo receives text only.'}
        </p>
        <nav className="voice-suggestions" aria-label="Suggested questions">
          {prompts.map((prompt) => <button key={prompt} type="button" disabled={state === 'processing'} onClick={() => void submit(prompt)}><Sparkles size={15} aria-hidden="true" /><span>{prompt}</span></button>)}
        </nav>
        <div className="voice-conversation">
        {<>{history.slice(0, turn ? -1 : undefined).map((item, index) => <div key={index} className="voice-history"><p className="voice-question">{item.question}</p>{item.visual?.sections?.length ? <details><summary className="voice-response-summary">Previous answer · {item.visual.summary}</summary><AnswerSections visual={item.visual} /></details> : <p className="voice-answer">{item.answer}</p>}</div>)}{question && <p className="voice-question">{question}</p>}</>}
        {state === 'processing' && <p role="status" className="p-3 text-sm text-[var(--muted)]">Nexdo is thinking…</p>}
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

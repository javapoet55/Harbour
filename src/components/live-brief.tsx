'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Conversation } from '@nuancelabs/js-sdk';
import { AudioLines, Mic, MicOff, PhoneOff, Send, Square, X } from 'lucide-react';
import { browserZone, fixedZone, reconcileZone } from '@/lib/browser-zone';
import type { BriefFacts } from '@/server/live-brief';
import './live-brief.css';

type Config = { enabled: boolean; persona: string; owner: string; timeZone: string };
const endpoint = '/api/live-brief';
async function configuration(signal: AbortSignal): Promise<Config> {
  const res = await fetch(endpoint, { cache: 'no-store', signal });
  if (!res.ok) throw Error();
  return res.json();
}

export function LiveBrief() {
  const [config, setConfig] = useState<Config>();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    configuration(controller.signal)
      .then(setConfig)
      .catch(() => {});
    return () => controller.abort();
  }, []);
  if (!config?.enabled) return null;
  const name = config.persona.charAt(0).toUpperCase() + config.persona.slice(1);
  return (
    <>
      <button className="lb-launch" onClick={() => setOpen(true)}>
        <AudioLines size={28} />
        <span>
          <strong>Talk to {name}</strong>
          <small>Hear today’s brief and ask about your schedule</small>
        </span>
        <span>Start →</span>
      </button>
      {open && <LiveCall config={config} name={name} close={() => setOpen(false)} />}
    </>
  );
}

function LiveCall({ config, name, close }: { config: Config; name: string; close: () => void }) {
  const captions = useRef<HTMLParagraphElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const current = useRef<Conversation | null>(null);
  const abort = useRef<AbortController | null>(null);
  const last = useRef(0);
  const [length, setLength] = useState('standard');
  const [status, setStatus] = useState<'ready' | 'joining' | 'live'>('ready');
  const [message, setMessage] = useState('');
  const [caption, setCaption] = useState('');
  const [muted, setMuted] = useState(false);
  const [facts, setFacts] = useState<BriefFacts>();
  const [question, setQuestion] = useState('');

  useEffect(() => {
    const line = captions.current;
    if (line) line.scrollTop = line.scrollHeight;
  }, [caption]);

  const release = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
    const call = current.current;
    current.current = null;
    void call?.disconnect().catch(() => {});
  }, []);
  const finish = useCallback(
    (reason: string) => {
      release();
      setMessage(reason);
      setStatus('ready');
      setMuted(false);
      setFacts(undefined);
      setCaption('');
      setQuestion('');
    },
    [release],
  );
  useEffect(() => {
    dialog.current?.showModal();
    const hide = () => {
      if (document.hidden && abort.current) finish('Call ended when you left the page.');
    };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', release);
    const timer = setInterval(() => {
      if (abort.current && Date.now() - last.current > 90000) finish('Call ended after 90 seconds of inactivity.');
    }, 3000);
    return () => {
      release();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', release);
    };
  }, [finish, release]);

  async function start() {
    if (abort.current) return;
    const controller = new AbortController();
    abort.current = controller;
    const { signal } = controller;
    last.current = Date.now();
    setStatus('joining');
    setMessage('');
    try {
      const { createNuanceConversation } = await import('@nuancelabs/js-sdk');
      if (signal.aborted) return;
      const zone = fixedZone(config.owner) ?? browserZone();
      if (!zone) throw Error();
      const post = async (tool?: unknown) => {
        const response = await fetch(endpoint, {
          signal,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ owner: config.owner, timeZone: zone, consent: true, length, tool }),
        });
        const body = await response.json();
        if (!response.ok) {
          if ([401, 403, 409, 503].includes(response.status) || !tool) finish(body.error || 'Restart your brief.');
          throw Error();
        }
        return body;
      };
      let opening = '';
      const call = createNuanceConversation({
        mediaDevices: { cameraEnabled: false },
        maxSessionSeconds: 300,
        visitorId: false,
        token: async () => {
          const fresh = await configuration(signal);
          if (!fresh.enabled || fresh.owner !== config.owner || fresh.persona !== config.persona) throw Error();
          await reconcileZone({ id: fresh.owner, timeZone: fresh.timeZone }, zone, signal);
          const session = await post();
          signal.throwIfAborted();
          opening = session.opening;
          setFacts(session.facts);
          return session.token;
        },
      });
      current.current = call;
      const fail = () => {
        if (!signal.aborted) finish('Live video is unavailable. Check microphone access or use Ask NexDo.');
      };
      let greeted = false;
      call.onChange((event) => {
        if (signal.aborted) return;
        if (event.type === 'tracks-changed') {
          if (video.current) call.avatar.videoTrack?.attach(video.current);
          if (audio.current) call.avatar.audioTrack?.attach(audio.current);
        }
        if (event.type === 'avatar-presented' && !greeted) {
          greeted = true;
          setStatus('live');
          last.current = Date.now();
          void call
            .sendInterfaceEvent({ type: 'response.create', response: { instructions: opening } })
            .catch(fail);
        }
        if (event.type === 'media-failed') fail();
        if (event.type === 'session-ended') finish('Call ended.');
      });
      call.onInterfaceEvent((event) => {
        if (signal.aborted) return;
        if (event.type === 'session.input_transcript.delta' || event.type === 'session.output_transcript.delta')
          last.current = Date.now();
        if (event.type === 'session.input_transcript.delta') setCaption('');
        if (event.type === 'session.output_transcript.delta')
          setCaption((old) => (old + String(event.delta)).slice(-220));
        if (event.type === 'error' || event.type === 'response.failed')
          setMessage('I couldn’t check that. Please ask again.');
      });
      call.onToolCall(async (tool) => {
        if (signal.aborted) return;
        try {
          if ((fixedZone(config.owner) ?? browserZone()) !== zone) {
            finish('Your time zone changed. Restart your brief.');
            return;
          }
          const result = await post({ name: tool.name, arguments: tool.arguments });
          if (signal.aborted) return;
          setFacts(result);
          await call.sendToolResult(tool.callId, result);
        } catch {
          if (!signal.aborted)
            await call
              .sendToolResult(tool.callId, { error: { message: 'Schedule unavailable. Do not guess.' } })
              .catch(fail);
        }
      });
      await call.connect();
      if (signal.aborted) await call.disconnect();
    } catch {
      if (!signal.aborted) finish('Could not connect. Check your microphone and try again.');
    }
  }

  async function ask() {
    const call = current.current;
    const text = question.trim();
    if (!call || !text) return;
    last.current = Date.now();
    setCaption('');
    try {
      await call.sendInterfaceEvent({ type: 'session.output_audio.interrupt' });
      await call.sendInterfaceEvent({
        type: 'response.item.create',
        item: { type: 'message', role: 'user', content: text },
      });
      await call.sendInterfaceEvent({ type: 'response.create' });
      setQuestion('');
    } catch {
      setMessage('Could not send your question. Try again.');
    }
  }
  return (
    <dialog ref={dialog} className="lb-dialog" aria-label="Live daily brief" onCancel={close}>
      <div className="lb-head">
        <strong>{name} · AI assistant</strong>
        <button aria-label="Close" onClick={close}>
          <X />
        </button>
      </div>
      <video ref={video} autoPlay muted playsInline hidden={status === 'ready'} />
      <audio ref={audio} autoPlay />
      {status === 'ready' ? (
        <div className="lb-ready">
          <AudioLines size={42} />
          <h2>Your day, in conversation</h2>
          <p>Ask about tasks, conflicts or free time. {name} can read your schedule and can’t make changes.</p>
          <label>
            Brief length{' '}
            <select value={length} onChange={(e) => setLength(e.target.value)}>
              <option value="quick">Quick · 25 sec</option>
              <option value="standard">Standard · 50 sec</option>
              <option value="detailed">Detailed · 95 sec</option>
            </select>
          </label>
          <p>
            Starting shares your first name, microphone audio, typed questions and relevant task and calendar
            details with Nuance Labs for this call. Your camera stays off. Calls last up to five minutes.
          </p>
          <button className="lb-start" onClick={start}>
            Allow and start brief
          </button>
          <a href="/voice">Use Ask NexDo instead</a>
        </div>
      ) : (
        <>
          <p className="lb-caption" ref={captions}>
            {status === 'joining'
              ? 'Getting your brief ready…'
              : caption || 'You can interrupt or type a question.'}
          </p>
          {facts && (
            <div className="lb-facts">
              <small>
                {facts.heading} · {facts.timeZone}
              </small>
              {facts.warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
              <div>
                {facts.cards.map((card, i) => (
                  <details
                    key={i + card.title}
                    className={caption.toLowerCase().includes(card.title.toLowerCase()) ? 'lb-current' : ''}
                  >
                    <summary>
                      {card.title}
                      <small>{card.detail}</small>
                    </summary>
                    <small>
                      Checked {facts.localNow} · {facts.timeZone}
                    </small>
                  </details>
                ))}
              </div>
            </div>
          )}
          {status === 'live' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void ask();
              }}
            >
              <input
                aria-label="Ask a question"
                maxLength={450}
                placeholder="When am I free?"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
              />
              <button aria-label="Send">
                <Send />
              </button>
            </form>
          )}
          <div className="lb-actions">
            {status === 'live' && (
              <>
                <button
                  aria-label={muted ? 'Unmute' : 'Mute'}
                  onClick={async () => {
                    const user = current.current?.user;
                    if (!user) return;
                    try {
                      if (muted) await user.unmuteAudio();
                      else await user.muteAudio();
                      setMuted(user.isMuted);
                    } catch {
                      finish('Unable to change microphone state. Call ended.');
                    }
                  }}
                >
                  {muted ? <MicOff /> : <Mic />}
                </button>
                <button
                  aria-label="Interrupt"
                  onClick={() =>
                    void current.current
                      ?.sendInterfaceEvent({ type: 'session.output_audio.interrupt' })
                      .catch(() => finish('Call interrupted.'))
                  }
                >
                  <Square />
                </button>
                <button
                  onClick={() =>
                    void audio.current?.play().catch(() => setMessage('Allow audio in your browser.'))
                  }
                >
                  Play audio
                </button>
              </>
            )}
            <button className="lb-end" onClick={close}>
              <PhoneOff /> End
            </button>
          </div>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </dialog>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { Play, Pause } from 'lucide-react';
import { rates, type Reader } from '@/lib/use-reader';
import { RadioNav } from './radio';

function clock(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

export function PickAudio({ reader: r }: { reader: Reader }) {
  const ref = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [audible, setAudible] = useState(false);
  const [failed, fail] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const key = r.key + ':podcast:' + r.source!.audio;
  useEffect(() => {
    const audio = ref.current;
    return () => {
      audio?.pause();
    };
  }, []);
  const toggle = useCallback(() => {
    const audio = ref.current;
    if (!audio) return;
    if (!audio.paused) audio.pause();
    else void audio.play().catch(err => {
      if (err.name !== 'AbortError') fail(true);
    });
  }, []);
  const {setTransport} = r;
  const channel = r.station?.channelId;
  useEffect(() => {
    if (!channel) return;
    setTransport({playing,toggle});
    return () => setTransport(undefined);
  }, [channel, playing, toggle, setTransport]);
  function remember(seconds: number) {
    try {
      localStorage.setItem(key, String(Math.floor(seconds)));
    } catch {}
  }
  function stop() {
    setPlaying(false);
    setAudible(false);
  }
  return (
    <>
      <audio
        ref={ref}
        autoPlay
        src={r.source!.audio}
        data-playing={audible}
        onLoadedMetadata={(e) => {
          const a = e.currentTarget;
          a.playbackRate = r.rate;
          if (!Number.isFinite(a.duration)) return;
          setDuration(a.duration);
          try {
            const at = Number(localStorage.getItem(key));
            if (at > 0 && at < a.duration - 1) a.currentTime = at;
          } catch {}
        }}
        onTimeUpdate={(e) => {
          const a = e.currentTarget;
          setPosition(a.currentTime);
          if (!a.ended) remember(a.currentTime);
        }}
        onPlay={() => setPlaying(true)}
        onPlaying={() => setAudible(true)}
        onWaiting={() => setAudible(false)}
        onSeeking={() => setAudible(false)}
        onSeeked={(e) => setAudible(!e.currentTarget.paused && e.currentTarget.readyState >= 3)}
        onPause={stop}
        onError={() => {
          stop();
          fail(true);
        }}
        onEnded={() => {
          stop();
          remember(0);
          r.next();
        }}
      />
      <input
        aria-label="Podcast position"
        aria-valuetext={clock(position) + ' of ' + clock(duration)}
        type="range"
        min={0}
        max={duration}
        step={0.1}
        value={position}
        disabled={!duration}
        onChange={(e) => {
          if (ref.current) ref.current.currentTime = Number(e.target.value);
        }}
      />
      <div className="air-row">
        <small>
          {clock(position)} / {clock(duration)}
        </small>
        <select
          aria-label="Playback speed"
          value={r.rate}
          onChange={(e) => {
            const rate = Number(e.target.value);
            r.speed(rate);
            if (ref.current) ref.current.playbackRate = rate;
          }}
        >
          {rates.map((rate) => (
            <option key={rate} value={rate}>
              {rate}×
            </option>
          ))}
        </select>
      </div>
      <RadioNav reader={r}>
        <button
          className="air-pause"
          aria-label={playing ? 'Pause' : 'Play'}
          onClick={toggle}
        >
          {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
        </button>
      </RadioNav>
      {failed && <button onClick={() => r.jump(r.station!.index)}>Retry podcast</button>}
      <details>
        <summary>Podcast transcript</summary>
        <p style={{ whiteSpace: 'pre-line' }}>{r.source!.text}</p>
      </details>
    </>
  );
}

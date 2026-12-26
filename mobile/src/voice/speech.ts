import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import { Directory, File, Paths } from 'expo-file-system';

import { getApiUrl } from '../config';
import { useAppearance } from '../store/appearance';
import { ApiError, isApiError, voiceLimitError } from '../api/client';

/**
 * `VoicePlayback` (ios/App/VoicePlayback.swift:4-54) — the Read Loud path.
 *
 * WHAT SYNTHESISES THE SPEECH: neither `AVSpeechSynthesizer` nor the realtime model. Swift POSTs the
 * text to `/api/speech`, which answers with `audio/mpeg`, and plays that MP3 through `AVAudioPlayer`
 * (`AppModel.speechAudio(for:)`, ios/App/NexdoApp.swift:682-691). So this does the same: one request
 * per chunk, written to a temporary file, played by `expo-audio`.
 *
 * VOLUME: `player.volume = Float(AppVoice.volume)` (`:31`) — the plain 0…1 slider value, with NO ×3
 * gain. The gain belongs to the realtime track alone (`VoiceWebRTCTransport.swift:143`). Swift also
 * re-applies the volume to a PLAYING player when the slider moves (`:15-19`), which is reproduced by
 * the subscription below.
 */

const SPEECH_FAILED = 'Nexdo could not play the voice response.';

/** `AppModel.speechAudio(for:)` (NexdoApp.swift:682-691), which is not JSON, so it bypasses the client. */
export async function fetchSpeech(text: string, fetchImpl: typeof fetch = fetch): Promise<ArrayBuffer> {
  const response = await fetchImpl(`${getApiUrl()}/api/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({ text }),
    credentials: 'include',
  });
  if (!response.ok) {
    // 94da063: an exhausted month is refused before the provider is called; say so, as Swift's
    // `requestData` surfaces the server's message (APIClient.swift:85-87).
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      // Not JSON: the generic message below.
    }
    // 429 is an allowance that is used up (the month's minutes or the day's spoken replies): asking
    // again cannot succeed, so it is told apart from a failure worth another try.
    throw voiceLimitError(response.status, payload) ?? (response.status === 429 ? new ApiError({ status: 429, message: SPEECH_FAILED }) : new Error(SPEECH_FAILED));
  }
  const type = response.headers.get('content-type') ?? '';
  // `expectedMimeType: "audio/mpeg"` — a JSON error page must not be handed to the player.
  if (!type.includes('audio/')) throw new Error(SPEECH_FAILED);
  return response.arrayBuffer();
}

export type SpeechHandlers = {
  /** The request for this chunk is in flight (`preparingSpeech`). */
  onPreparing: (preparing: boolean) => void;
  /** `playback.isPlaying`. */
  onPlaying: (playing: boolean) => void;
  /** Every chunk has been spoken. */
  onFinished: () => void;
  /** `audioPlayerDidFinishPlaying(_:successfully: false)` or a failed request. */
  onError: (message: string) => void;
};

export type SpeechPlayback = { stop: () => void };

/**
 * How much of the playing chunk may be left when the next one is requested. Every chunk costs one of
 * the day's spoken replies, so a reply stopped before its last 20 seconds has not paid for the next one.
 */
export const PREFETCH_SECONDS = 20;

/**
 * A chunk that was requested ahead and never played, because its reply was stopped. Reading the same
 * reply again straight afterwards uses it instead of paying for it twice; any other reply drops it.
 */
let spare: { text: string; file: Promise<File> } | null = null;

/**
 * `stop()` (VoicePlayback.swift:43) plus `speakChunks` (AskNexdoView.swift:428-445).
 *
 * One chunk ahead: the next chunk is requested when 20 seconds or less of the playing one remain, so
 * the reply does not pause between chunks. Never more than one, and never once the reply has stopped.
 * A failure ahead of time says nothing: the chunk is asked for again when its turn comes, unless an
 * allowance ran out, in which case that answer is shown then without a second request.
 */
export function playSpeech(chunks: string[], handlers: SpeechHandlers, fetchImpl: typeof fetch = fetch): SpeechPlayback {
  let cancelled = false;
  let player: AudioPlayer | null = null;
  let playing: File | null = null;
  let unsubscribe: (() => void) | null = null;
  const ready = new Map<number, Promise<File>>();

  const left = spare;
  spare = null;
  if (left) {
    const index = chunks.indexOf(left.text);
    if (index >= 0) ready.set(index, left.file);
    else discard(left.file);
  }

  const release = () => {
    unsubscribe?.();
    unsubscribe = null;
    player?.remove();
    player = null;
    if (playing) remove(playing);
    playing = null;
  };

  const load = async (index: number) => writeChunk(await fetchSpeech(chunks[index], fetchImpl));

  const prefetch = (index: number) => {
    if (cancelled || index >= chunks.length || ready.has(index)) return;
    const file = load(index);
    file.catch(() => {}); // Reported when the chunk is needed, not before.
    ready.set(index, file);
  };

  /** The chunk whose turn it is: the one requested ahead, or a request now. */
  const take = async (index: number): Promise<File> => {
    const ahead = ready.get(index);
    if (!ahead) return load(index);
    ready.delete(index);
    try {
      return await ahead;
    } catch (cause) {
      if (cancelled || (isApiError(cause) && cause.status === 429)) throw cause;
      return load(index);
    }
  };

  const speak = async (index: number) => {
    if (cancelled) return;
    if (index >= chunks.length) {
      handlers.onPlaying(false);
      handlers.onFinished();
      return;
    }
    handlers.onPreparing(true);
    let file: File;
    try {
      file = await take(index);
      if (cancelled) return remove(file);
      // `session.setCategory(.playback, mode: .spokenAudio)` (VoicePlayback.swift:26).
      await setAudioModeAsync({ playsInSilentMode: true, shouldRouteThroughEarpiece: false });
      if (cancelled) return remove(file);
    } catch (cause) {
      if (cancelled) return;
      handlers.onPreparing(false);
      handlers.onError(cause instanceof Error ? cause.message : SPEECH_FAILED);
      return;
    }

    handlers.onPreparing(false);
    handlers.onPlaying(true);

    release();
    const next = createAudioPlayer(file);
    player = next;
    playing = file;
    next.volume = useAppearance.getState().voiceVolume;
    // "player?.volume = Float(AppVoice.volume)" on `volumeDidChange` (VoicePlayback.swift:15-19).
    unsubscribe = useAppearance.subscribe((state) => {
      if (player === next) next.volume = state.voiceVolume;
    });

    const listener = next.addListener('playbackStatusUpdate', (status) => {
      if (cancelled || player !== next) return;
      if (!status.didJustFinish) {
        // `duration` is 0 until the file is loaded.
        if (status.duration > 0 && status.duration - status.currentTime <= PREFETCH_SECONDS) prefetch(index + 1);
        return;
      }
      listener.remove();
      release();
      void speak(index + 1);
    });
    next.play();
  };

  void speak(0);

  return {
    stop: () => {
      if (!cancelled) {
        // At most one chunk is ahead of the one playing; the rest are leftovers of an earlier reading.
        for (const [index, file] of ready) keep(chunks[index], file);
        ready.clear();
      }
      cancelled = true;
      release();
      handlers.onPreparing(false);
      handlers.onPlaying(false);
    },
  };
}

function keep(text: string, file: Promise<File>): void {
  if (spare) discard(spare.file);
  spare = { text, file };
}

function discard(file: Promise<File>): void {
  file.then(remove, () => {});
}

function remove(file: File): void {
  try {
    if (file.exists) file.delete();
  } catch {
    // A cache file the system already cleared.
  }
}

let written = 0;

/**
 * `expo-audio` plays from a URI, so each chunk is written to the cache first. Every chunk has its own
 * name, because the next one is written while this one plays; each is deleted once it is done with,
 * and the first write of a launch clears what an earlier launch left behind.
 */
function writeChunk(audio: ArrayBuffer): File {
  const directory = new Directory(Paths.cache, 'speech');
  if (written === 0) {
    try {
      if (directory.exists) directory.delete();
    } catch {
      // Nothing left behind, or not removable: neither stops this reply.
    }
  }
  if (!directory.exists) directory.create({ intermediates: true });
  written += 1;
  const file = new File(directory, `chunk-${written}.mp3`);
  if (file.exists) file.delete();
  file.create();
  file.write(new Uint8Array(audio));
  return file;
}

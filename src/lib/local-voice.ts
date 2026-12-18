type Options = { langs: string[]; processLocally: true };
interface Recognition {
  processLocally?: boolean;
  lang: string;
  start(): void;
  abort(): void;
  onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onend: () => void;
  onerror: (e: { error: string }) => void;
}
type Engine = {
  new(): Recognition;
  available?(options: Options): Promise<string>;
  install?(options: Options): Promise<boolean>;
};
const unavailable = 'On-device English recognition is unavailable. Type your question instead.';

export async function listenLocal(signal: AbortSignal) {
  const browser = window as Window & { SpeechRecognition?: Engine; webkitSpeechRecognition?: Engine };
  const Engine = browser.SpeechRecognition || browser.webkitSpeechRecognition;
  if (!Engine) throw Error(unavailable);
  const rec = new Engine();
  if (!('processLocally' in rec)) throw Error(unavailable);
  rec.processLocally = true;
  rec.lang = 'en-US';
  const options: Options = { langs: [rec.lang], processLocally: true };
  if (Engine.available) {
    const status = await Engine.available(options);
    if (signal.aborted) return '';
    if (status !== 'available' && !(status === 'downloadable' && await Engine.install?.(options)))
      throw Error(unavailable);
  }
  if (signal.aborted) return '';
  return new Promise<string>((resolve, reject) => {
    let transcript = '';
    const stop = () => { resolve(''); rec.abort(); };
    signal.addEventListener('abort', stop, { once: true });
    rec.onresult = e => { transcript = e.results[0]?.[0]?.transcript.trim() || ''; };
    rec.onerror = e => {
      signal.removeEventListener('abort', stop);
      reject(Error(e.error === 'not-allowed' ? 'Allow microphone access to talk.' :
        e.error === 'language-not-supported' ? unavailable : 'No speech detected. Tap the microphone to retry.'));
    };
    rec.onend = () => {
      signal.removeEventListener('abort', stop);
      resolve(transcript);
    };
    rec.start();
  });
}

export function readReply(text: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const speech = new SpeechSynthesisUtterance(text);
    const stop = () => { resolve(); window.speechSynthesis.cancel(); };
    signal.addEventListener('abort', stop, { once: true });
    speech.onend = () => { signal.removeEventListener('abort', stop); resolve(); };
    speech.onerror = () => { signal.removeEventListener('abort', stop); reject(Error('Could not play the answer.')); };
    window.speechSynthesis.speak(speech);
  });
}

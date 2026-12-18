export type Phase = 'listening' | 'processing' | 'speaking';

export async function converse(signal: AbortSignal, io: {
  phase: (phase: Phase) => void;
  listen: () => Promise<string>;
  ask: (words: string) => Promise<{ spoken: string; voiceEnabled?: boolean; confirmation?: unknown } | undefined>;
  speak: (reply: string) => Promise<void>;
}) {
  while (!signal.aborted) {
    io.phase('listening');
    const words = (await io.listen()).trim();
    if (signal.aborted || !words || /^(stop listening|end conversation|that['’]s all)[.!]?$/i.test(words)) return;
    io.phase('processing');
    const response = await io.ask(words);
    if (signal.aborted || !response?.voiceEnabled || !response.spoken) return;
    io.phase('speaking');
    await io.speak(response.spoken);
    // A change always needs an explicit button tap.
    if (response.confirmation) return;
  }
}

export type Phase = 'listening' | 'processing' | 'speaking';

export function endsConversation(words: string) {
  return /^(stop listening|end conversation|that['’]s all(?: for now)?|i(?:['’]m| am) done(?: for now)?|good ?bye|cancel|never ?mind)[.!]?$/i.test(words.trim());
}

export async function converse(signal: AbortSignal, io: {
  phase: (phase: Phase) => void;
  listen: () => Promise<string>;
  ask: (words: string) => Promise<{ spoken: string; voiceEnabled?: boolean; confirmation?: unknown } | undefined>;
  speak: (reply: string) => Promise<void>;
}) {
  let misses = 0;
  while (!signal.aborted) {
    io.phase('listening');
    const words = (await io.listen()).trim();
    if (signal.aborted || endsConversation(words)) return;
    if (!words) {
      if (++misses >= 2) throw Error('I couldn’t hear the question. Try typing in Ask AI or restart the mic.');
      io.phase('speaking');
      await io.speak('Could you repeat your question?');
      continue;
    }
    misses = 0;
    if (/^(yes(?: please)?|apply(?: (?:the )?plan)?|confirm|approve|no|reject|keep (?:my |the )?current plan)[.!?]?$/i.test(words)) {
      throw Error('Review proposed changes on screen.');
    }
    io.phase('processing');
    const response = await io.ask(words);
    if (signal.aborted || !response?.voiceEnabled || !response.spoken) return;
    io.phase('speaking');
    await io.speak(response.spoken);
    // A change always needs an explicit button tap.
    if (response.confirmation) return;
  }
}

import { createHash } from 'node:crypto';
import { prisma } from '@/server/db';
import { VoiceModelRouter } from './configuration';

type Owner = { id: string; name: string };
type Audio = Uint8Array<ArrayBuffer>;
type Generated = { audio: Audio; transcript: string };

// Only exact, app-owned lines are ever reusable between accounts.
const common = new Set([
  'Saved. Anything else to add?',
  'Event saved. Anything else to add?',
  'Could you repeat your question?',
  'Could you repeat the event?',
  'Could you repeat the task?',
  'What time?',
  'Please finish your thought.',
  'Updated. Anything else to add?',
  'Anything else to add?',
  'You’re all set.',
  'Of course. What would you like to add?',
  'Could you repeat the full task?',
]);
const lifetime = 30 * 86400000;
const profile = VoiceModelRouter('quickVoiceTask') + ':marin:pcm24:v1';
const pending = new Map<string, Promise<Audio | undefined>>();

function welcome(name: string) {
  const first = name.trim().split(/\s+/, 1)[0];
  const usable = /^\p{L}[\p{L}\p{M}’'-]{0,39}$/u.test(first);
  return 'Hi ' + (usable ? first : 'there') + '! What task can I create for you? Please include the due date and time.';
}

function words(text: string) {
  return text.normalize('NFC').toLowerCase().replace(/[’']/g, '').replace(/[.,!?\s]+/g, ' ').trim();
}

// Only the 720 exact questions produced by explicitTask. The backreference
// requires the same clock on both sides, with no task or account details.
const timeQuestion = /^Did you mean ((?:1[0-2]|[1-9])(?::(?:0[1-9]|[1-5]\d))?) AM or \1 PM\?$/;

function numberWords(n: number): string {
  const small = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
    'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  if (n < 20) return small[n];
  const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty'];
  return tens[Math.floor(n / 10)] + (n % 10 ? ' ' + small[n % 10] : '');
}

// Realtime can transcribe the same clock in digits or words. Accept only
// equivalent readings of the requested time, in the original AM/PM order.
function matchesTimeQuestion(clock: string, transcript: string) {
  const [hour, minute = 0] = clock.split(':').map(Number);
  const spoken = numberWords(hour) + (minute ? (minute < 10 ? ' oh ' : ' ') + numberWords(minute) : '');
  const forms = new Set([clock, spoken]);
  if (!minute) forms.add(clock + ':00');
  const normalized = words(transcript).replace(/(\d)([ap])/g, '$1 $2').replace(/\b([ap]) m\b/g, '$1m').replace(/-/g, ' ');
  const parts = /^did you mean (.+) am or (.+) pm$/.exec(normalized);
  return !!parts && forms.has(parts[1]) && forms.has(parts[2]);
}

// Called only after authentication, screening, consent and monthly allowance checks.
export async function taskReplyAudio(owner: Owner, line: string, generate?: () => Promise<Generated>) {
  const clock = timeQuestion.exec(line)?.[1];
  const shared = !!clock || common.has(line);
  if (!shared && line !== welcome(owner.name)) return (await generate?.())?.audio;

  // One replaceable greeting per account. A rename or voice change invalidates it.
  const userId = shared ? null : owner.id;
  const id = shared ? 'phrase:' + line : 'welcome:' + owner.id;
  const version = createHash('sha256').update(JSON.stringify([profile, line])).digest('hex');
  const key = JSON.stringify([id, version]);
  const flight = pending.get(key);
  if (flight) return flight;

  async function load() {
    const hit = await prisma.taskVoiceClip.findFirst({
      where: { id, userId, version, expiresAt: { gt: new Date() } }, select: { audio: true },
    }).catch(() => null);
    if (hit) return new Uint8Array(hit.audio);
    if (!generate) return;
    const { audio, transcript } = await generate();
    // A deviating generation must never become a shared or long-lived reply.
    const matches = clock ? matchesTimeQuestion(clock, transcript) : words(transcript) === words(line);
    if (!matches) throw Error('Unexpected spoken line');
    if (audio.length && audio.length <= 512 * 1024) {
      const data = { audio, version, expiresAt: new Date(Date.now() + lifetime) };
      await prisma.taskVoiceClip.upsert({
        where: { id }, create: { id, userId, ...data }, update: data,
      }).catch(() => { /* A cache failure must not replay a paid turn or lose its audio. */ });
    }
    return audio;
  }

  const result = load().finally(() => pending.delete(key));
  pending.set(key, result);
  return result;
}

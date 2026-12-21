type Owner = { id: string; name: string };
type Entry = { line: string; audio: Uint8Array<ArrayBuffer>; expires: number };

// Keep only the fixed iOS welcome in process memory. Never cache arbitrary
// task titles, questions, or confirmations. Restarting also clears the cache
// on a deployment with a new voice or model.
function welcome(name: string) {
  const first = name.trim().split(/\s+/, 1)[0];
  const usable = /^\p{L}[\p{L}\p{M}’'-]{0,39}$/u.test(first);
  return 'Hi ' + (usable ? first : 'there') + '! What task can I create for you? Please include the due date and time.';
}

const greetings = new Map<string, Entry>();
const lifetime = 24 * 60 * 60 * 1000;
const maxEntries = 64;
const maxBytes = 512 * 1024;

export const taskGreetingCache = {
  get(user: Owner, line: string) {
    const entry = greetings.get(user.id);
    if (!entry) return;
    if (entry.expires <= Date.now() || entry.line !== welcome(user.name)) {
      greetings.delete(user.id);
      return;
    }
    if (entry.line === line) return entry.audio;
  },

  put(user: Owner, line: string, audio: Uint8Array<ArrayBuffer>) {
    if (!audio.length || audio.length > maxBytes || line !== welcome(user.name)) return;
    greetings.delete(user.id);
    if (greetings.size >= maxEntries) greetings.delete(greetings.keys().next().value!);
    greetings.set(user.id, { line, audio, expires: Date.now() + lifetime });
  },
};

// Serves a recording kept in the database, reading only the bytes asked for. A player opens with
// `bytes=0-`, takes what it needs and stops, so the body is read in pieces as the player consumes it:
// whatever it never takes is never read from the database.

const PIECE = 512 * 1024;
export type StoredPart = { size: number; read: (offset: number, length: number) => Promise<Uint8Array | null> };

export async function storedAudioResponse(req: Request, parts: StoredPart[], headers: Record<string, string>): Promise<Response> {
  const total = parts.reduce((sum, part) => sum + part.size, 0);
  const range = req.headers.get('range');
  let start = 0;
  let end = total - 1;
  if (range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    start = Number(match?.[1]);
    end = Math.min(Number(match?.[2] || total - 1), total - 1);
    if (!match || start > end) {
      const unavailable = new Headers({ 'Content-Range': 'bytes */' + total });
      if (headers['Cache-Control']) unavailable.set('Cache-Control', headers['Cache-Control']);
      return new Response(null, { status: 416, headers: unavailable });
    }
  }

  let at = start;
  const next = async () => {
    let base = 0;
    const part = parts.find((candidate) => { if (at < base + candidate.size) return true; base += candidate.size; return false; });
    if (!part || at > end) return null;
    const length = Math.min(PIECE, base + part.size - at, end - at + 1);
    const bytes = await part.read(at - base, length);
    if (bytes?.length !== length) throw new Error('STORED_AUDIO_CHANGED');
    at += length;
    return bytes;
  };
  // Read the first piece before answering, so an unavailable database is still an error response.
  let ready = total ? await next() : null;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const bytes = ready ?? await next();
      ready = null;
      if (bytes) controller.enqueue(bytes);
      if (!bytes || at > end) controller.close();
    },
  }, { highWaterMark: 0 });
  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      ...headers, 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1),
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${total}` } : {}),
    },
  });
}

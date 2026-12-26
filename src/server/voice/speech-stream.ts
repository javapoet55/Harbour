/** The MP3 inside the provider's speech response, piece by piece as it arrives. Throws if the speech is cut short. */
async function* speechChunks(response: Response): AsyncGenerator<Uint8Array<ArrayBuffer>, void> {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) { yield new Uint8Array(await response.arrayBuffer()); return; }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing speech stream');
  const decoder = new TextDecoder();
  let pending = '', size = 0, done = false;
  const event = (block: string) => {
    const data = block.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') return;
    const value = JSON.parse(data);
    if (value.type === 'error') throw new Error('Speech stream failed');
    if (value.type === 'speech.audio.done' || value.type === 'audio.done') done = true;
    if (value.type === 'speech.audio.delta' || value.type === 'audio.delta') {
      if (typeof value.audio !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value.audio)) throw new Error('Invalid speech audio');
      const chunk = new Uint8Array(Buffer.from(value.audio, 'base64')); size += chunk.length;
      if (size > 8 * 1024 * 1024) throw new Error('Speech response too large');
      return chunk;
    }
  };
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) break;
      pending += decoder.decode(part.value,{stream:true}).replace(/\r/g,'');
      if (pending.length > 12 * 1024 * 1024) throw new Error('Speech event too large');
      let end: number;
      while ((end = pending.indexOf('\n\n')) >= 0) { const chunk = event(pending.slice(0,end)); pending = pending.slice(end+2); if (chunk?.length) yield chunk; }
    }
    if (pending.trim()) { const chunk = event(pending); if (chunk?.length) yield chunk; }
    if (!done || !size) throw new Error('Incomplete speech response');
  } finally { void reader.cancel().catch(()=>{}); }
}

/** The whole MP3, for recordings that are stored. */
export async function speechAudio(response: Response): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of speechChunks(response)) chunks.push(chunk);
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * The MP3 as a stream, for replies played as they are spoken. Resolves once the first audio is here, so a
 * failure before then rejects and can still be answered as an error. A later failure breaks the stream off,
 * which clients see as a failed download, never as a shorter reply.
 */
export async function speechStream(response: Response): Promise<ReadableStream<Uint8Array>> {
  const chunks = speechChunks(response);
  let first: IteratorResult<Uint8Array, void> | null = await chunks.next();
  return new ReadableStream({
    async pull(controller) {
      const next = first ?? await chunks.next();
      first = null;
      if (next.done) controller.close(); else controller.enqueue(next.value);
    },
    async cancel() { await chunks.return(); },
  });
}

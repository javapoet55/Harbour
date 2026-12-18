import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('bundled English voice renders non-silent PCM locally and reuses the engine', async () => {
  const requests = [];
  const replies = [];
  globalThis.fetch = async path => {
    requests.push(path);
    assert.equal(path, '/listen-voice/flite-0.1.1.wasm');
    return new Response(await readFile('public' + path), { headers: { 'Content-Type': 'application/wasm' } });
  };
  globalThis.self = { postMessage: result => replies.push(result) };
  await import('../public/listen-voice/worker.js');
  for (const [id, text] of ['Here is the first section.', 'The next story is ready.'].entries()) {
    await self.onmessage({ data: { id, text } });
    const result = replies[id];
    assert.equal(result.id, id);
    assert.equal(result.error, undefined);
    const wav = Buffer.from(result.wave);
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    assert.equal(wav.readUInt16LE(34), 16);
    const samples = new Int16Array(result.wave.buffer, result.wave.byteOffset + 44, (wav.length - 44) / 2);
    assert.ok(samples.length > wav.readUInt32LE(24) / 2);
    assert.ok(samples.filter(n => Math.abs(n) > 200).length > 1000);
  }
  assert.equal(requests.length, 1);
});

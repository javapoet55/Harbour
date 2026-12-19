import { WASI, File, OpenFile, PreopenDirectory } from '@bjorn3/browser_wasi_shim';

// Only the engine is fetched. Speech is synthesized in memory on this device.
let engine;
self.onmessage = async ({ data: { id, text } }) => {
  try {
    if (typeof text !== 'string' || text.length > 256) throw Error('Invalid speech section');
    engine ??= WebAssembly.compileStreaming(fetch('/listen-voice/flite-0.1.1.wasm'));
    const wave = new File([]);
    const streams = Array.from({ length: 3 }, () => new OpenFile(new File([])));
    const wasi = new WASI(['flite', '-voice', 'slt', '-t', text, '-o', 'speech.wav'], [],
      [...streams, new PreopenDirectory('.', [['speech.wav', wave]])]);
    const instance = await WebAssembly.instantiate(await engine, { wasi_snapshot_preview1: wasi.wasiImport });
    if (wasi.start(instance) !== 0 || wave.data.length <= 44) throw Error('No speech');
    self.postMessage({ id, wave: wave.data }, [wave.data.buffer]);
  } catch {
    engine = undefined;
    self.postMessage({ id, error: true });
  }
};

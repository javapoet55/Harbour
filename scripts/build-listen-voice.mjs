import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

const dir = 'public/listen-voice';
await mkdir(dir, { recursive: true });
await build({
  entryPoints: ['scripts/listen-voice-worker.mjs'],
  outfile: dir + '/worker.js',
  bundle: true, platform: 'browser', minify: true,
});
await copyFile('node_modules/@echogarden/flite-wasi/flite.wasm', dir + '/flite-0.1.1.wasm');
await copyFile('node_modules/@echogarden/flite-wasi/COPYING', dir + '/flite-license.txt');
await copyFile('node_modules/@bjorn3/browser_wasi_shim/LICENSE-MIT', dir + '/wasi-license.txt');

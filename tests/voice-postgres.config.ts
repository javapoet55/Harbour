import { defineConfig } from 'vitest/config';
import path from 'node:path';

// The normal Vitest configuration intentionally provisions isolated SQLite.
// This additional CI run is restricted to the disposable loopback service.
const url = new URL(process.env.HARBOR_DATABASE_URL ?? 'file:///');
if (process.env.GITHUB_ACTIONS !== 'true' || url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' || url.pathname !== '/reminder_test') {
  throw new Error('Voice race checks require the disposable CI database.');
}
export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, '../src') } },
  test: { include: ['src/server/voice/phase3.integration.test.ts'], testTimeout: 20000 },
});

import { defineConfig } from 'vitest/config';
import path from 'node:path';
if (!/^postgresql:\/\/reminder_test:reminder_test@127\.0\.0\.1:\d+\/reminder_test\?connection_limit=6$/.test(process.env.HARBOR_DATABASE_URL || '')) throw Error('Disposable PostgreSQL only');
export default defineConfig({
  test: { environment:'node', testTimeout:30000, include:['verify-calendar-168.test.ts'] },
  resolve: { alias: { '@': path.resolve(__dirname,'src') } },
});

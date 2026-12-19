// Standalone because Vitest generates a SQLite client. Run after npm ci and
// db:migrate:deploy against the disposable service in reminder-postgres.yml.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const url = process.env.HARBOR_DATABASE_URL;
assert.match(url ?? '', /^postgresql:\/\/reminder_test:reminder_test@127\.0\.0\.1:\d+\/reminder_test\?connection_limit=1$/,
  'Only the local, single-connection PostgreSQL test service is allowed');
const require = createRequire(import.meta.url);
const { PrismaClient } = require('../src/generated/prisma');

async function worker() {
  // Keep the real scheduler, provider and subscription lookup. Replace only
  // the network transport and fail closed if another outbound path is used.
  const blocked = () => { throw new Error('Outbound delivery disabled'); };
  globalThis.fetch = http.request = https.request = blocked;
  const push = require('web-push');
  let requests = 0;
  push.setVapidDetails = () => {};
  push.sendNotification = async subscription => {
    requests++;
    assert.equal(subscription.endpoint, process.env.TEST_ENDPOINT);
    return { headers: { location: 'fixture-' + process.pid } };
  };
  require('tsx/cjs');
  const { prisma } = require('../src/server/db.ts');
  const { tickReminders } = require('../src/server/reminders.ts');
  const [session] = await prisma.$queryRaw`SELECT pg_backend_pid() AS pid`;
  process.on('message', async ({ userId, time }) => {
    requests = 0;
    try {
      const result = await tickReminders(new Date(time), { userId });
      process.send({ ...result, requests });
    } catch (error) {
      process.send({ error: error.message });
    }
  });
  process.send(session);
}

async function receive(child) {
  const [message] = await once(child, 'message', { signal: AbortSignal.timeout(30000) });
  assert.ok(!message.error, message.error);
  return message;
}

// Observe from a separate session so each poll sees fresh lock statistics.
// The coordinator holds the target row until BOTH scheduler processes are
// waiting to update it. Serial runs must never count as a successful race.
async function waitForClaims(observer, [a, b]) {
  for (let poll = 0; poll < 500; poll++) {
    const [row] = await observer.$queryRaw`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE pid IN (${a}, ${b}) AND wait_event_type = 'Lock'
        AND query LIKE '%UPDATE%"Reminder"%'`;
    if (row.waiting === 2) return;
    await delay(10);
  }
  assert.fail('Both PostgreSQL workers did not contend for the reminder');
}

async function verify() {
  const endpoint = 'https://push.invalid/' + crypto.randomUUID();
  const db = new PrismaClient();
  const observer = new PrismaClient();
  const children = [];
  let user;
  try {
    user = await db.user.create({ data: {
      email: crypto.randomUUID() + '@example.invalid', name: 'Fixture', passwordHash: 'unused',
      preference: { create: { pushEnabled: true, emailEnabled: false, smsEnabled: false } },
    } });
    const userId = user.id;
    const task = await db.task.create({ data: { userId, title: 'Fixture', status: 'PLANNED' } });
    await db.pushSubscription.create({ data: { userId, endpoint, p256dh: 'fixture', auth: 'fixture' } });

    const sessions = await Promise.all([1, 2].map(() => {
      const child = fork(new URL(import.meta.url), ['worker'], { env: {
        PATH: process.env.PATH, NODE_ENV: 'production', HARBOR_DATABASE_URL: url,
        VAPID_PUBLIC_KEY: 'fixture', VAPID_PRIVATE_KEY: 'fixture', TEST_ENDPOINT: endpoint,
      } });
      children.push(child);
      return receive(child);
    }));
    const pids = sessions.map(session => session.pid);
    assert.notEqual(pids[0], pids[1]);
    const tick = time => Promise.all(children.map(child => {
      const reply = receive(child);
      child.send({ userId, time });
      return reply;
    }));

    for (let i = 1; i <= 10; i++) {
      const time = Date.now();
      const reminder = await db.reminder.create({ data: {
        userId, taskId: task.id, fireAt: new Date(time), offsetLabel: 'test',
        channelPlan: 'push', idempotencyKey: crypto.randomUUID(),
      } });
      let pending;
      await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "Reminder" WHERE id = ${reminder.id} FOR UPDATE`;
        pending = tick(time);
        await Promise.race([
          waitForClaims(observer, pids),
          pending.then(() => assert.fail('Workers finished before the reminder lock was released')),
        ]);
      }, { timeout: 15000 });
      const results = await pending;
      assert.deepEqual(results.map(r => r.scanned), [1, 1]);
      assert.deepEqual(results.map(r => r.requests).sort(), [0, 1], 'Expected exactly one Web Push request');
      assert.deepEqual(results.map(r => r.processed).sort(), [0, 1]);
      const saved = await db.reminder.findUniqueOrThrow({ where: { id: reminder.id }, include: { attempts: true } });
      assert.equal(saved.status, 'DELIVERED');
      assert.deepEqual(saved.attempts.map(a => [a.channel, a.status]), [['push', 'SENT']]);
      const replay = await tick(time + 60000);
      assert.deepEqual(replay.map(r => r.requests), [0, 0]);
      console.log(`Round ${i}: two contenders, one push request, one saved attempt, zero repeat requests`);
    }
  } finally {
    for (const child of children) child.kill();
    try {
      if (user) await db.user.delete({ where: { id: user.id } });
    } finally {
      await Promise.all([db.$disconnect(), observer.$disconnect()]);
    }
  }
}

if (process.argv[2] === 'worker') await worker();
else await verify();

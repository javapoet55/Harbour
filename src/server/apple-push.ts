import { connect } from 'node:http2';
import { createHash, randomUUID } from 'node:crypto';
import { SignJWT, importPKCS8 } from 'jose';
import type { PushMessage } from '@/providers/types';

/** Only explicit reminders disclose a bounded title; never include notes, links, or raw owner IDs. */
export function appleAlertPayload(shopping: boolean, message?: PushMessage) {
  const target = message?.reminder;
  if (!shopping && message && target && ['task', 'event'].includes(target.kind) && /^[A-Za-z0-9_-]{1,128}$/.test(target.id)) {
    const title = message.title.replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, ' ').trim();
    const chars = Array.from(title);
    const brief = chars.length > 110 ? chars.slice(0, 109).join('') + '…' : title;
    return {
      aps: { alert: { title: target.kind === 'task' ? 'Task reminder' : 'Event reminder', body: brief || 'Open NexDo to review your reminder.' }, sound: 'default' },
      nexdoRemote: 'reminder', reminderKind: target.kind, reminderID: target.id,
      reminderOwner: createHash('sha256').update(message.userId).digest('hex'),
    };
  }
  return {
    aps: { alert: { title: 'NexDo', body: 'You have a new notification. Open NexDo to review it.' }, sound: 'default' },
    nexdoRemote: shopping ? 'shopping' : 'notification',
  };
}

export function applePlatform() {
  switch (process.env.RAILWAY_ENVIRONMENT_ID) {
    case '87ef667d-83c1-4e44-b999-da36996d4cfd': return 'apns-sandbox';
    case 'ae671585-c210-4f49-b8f8-9047e9f38182': return 'apns-production';
    default: return null;
  }
}

let cached: { kid: string; team: string; issued: number; bearer: Promise<string> } | undefined;
async function providerToken() {
  const kid = process.env.APNS_KEY_ID?.trim();
  const team = process.env.APNS_TEAM_ID?.trim();
  const pem = process.env.APNS_PRIVATE_KEY?.trim().replace(/\\n/g, '\n');
  if (!kid || !team || !pem) throw new Error('APNs unavailable');
  const issued = Math.floor(Date.now() / 1000);
  if (cached?.kid === kid && cached.team === team && issued - cached.issued < 2700) return cached.bearer;
  const bearer = importPKCS8(pem, 'ES256').then(key =>
    new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid }).setIssuer(team).setIssuedAt(issued).sign(key),
  );
  cached = { kid, team, issued, bearer };
  try { return await bearer; }
  catch { cached = undefined; throw new Error('APNs unavailable'); }
}

type Result = { accepted: string } | { status: number };
export async function sendApplePush(platform: string, token: string, shopping: boolean, message?: PushMessage): Promise<Result> {
  if (platform !== applePlatform() || !/^(?:[0-9a-f]{2}){16,256}$/.test(token)) return { status: 0 };
  const bearer = await providerToken();
  const origin = platform === 'apns-sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
  const topic = platform === 'apns-sandbox' ? 'com.pinslots.nexdo.preview' : 'com.pinslots.nexdo';
  const id = randomUUID();
  return new Promise(resolve => {
    const session = connect(origin);
    const finish = (status = 0) => {
      clearTimeout(timer);
      session.destroy();
      resolve(status === 200 ? { accepted: 'apns:' + id } : { status });
    };
    const timer = setTimeout(() => finish(), 8000);
    session.on('error', () => finish());
    session.once('close', () => finish());
    const request = session.request({
      ':method': 'POST', ':path': '/3/device/' + token,
      authorization: 'bearer ' + bearer,
      'apns-id': id, 'apns-topic': topic, 'apns-push-type': 'alert',
      'apns-priority': '10', 'apns-expiration': String(Math.floor(Date.now() / 1000) + 900),
      'content-type': 'application/json',
    });
    request.on('error', () => finish());
    request.once('response', headers => finish(headers[':status']));
    request.end(JSON.stringify(appleAlertPayload(shopping, message)));
  });
}


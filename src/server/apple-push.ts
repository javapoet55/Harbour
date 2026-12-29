import { connect } from 'node:http2';
import { isPinnedSandboxToken } from './apple-push-route';
import { randomUUID } from 'node:crypto';
import { SignJWT, importPKCS8 } from 'jose';

export function applePlatform() {
  switch (process.env.RAILWAY_ENVIRONMENT_ID) {
    case '87ef667d-83c1-4e44-b999-da36996d4cfd': return 'apns-sandbox';
    case 'ae671585-c210-4f49-b8f8-9047e9f38182': return 'apns-production';
    default: return null;
  }
}

const byRoute = new Map<boolean, { kid: string; team: string; issued: number; bearer: Promise<string> }>();
async function providerToken(pinned: boolean) {
  const cached = byRoute.get(pinned);
  const kid = (pinned ? process.env.NEXDO_SANDBOX_KEY_ID : process.env.APNS_KEY_ID)?.trim();
  const team = process.env.APNS_TEAM_ID?.trim();
  const pem = (pinned ? process.env.NEXDO_SANDBOX_PRIVATE_KEY : process.env.APNS_PRIVATE_KEY)?.trim().replace(/\\n/g, '\n');
  if (!kid || !team || !pem) throw new Error('APNs unavailable');
  const issued = Math.floor(Date.now() / 1000);
  if (cached?.kid === kid && cached.team === team && issued - cached.issued < 2700) return cached.bearer;
  const bearer = importPKCS8(pem, 'ES256').then(key =>
    new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid }).setIssuer(team).setIssuedAt(issued).sign(key),
  );
  byRoute.set(pinned, { kid, team, issued, bearer });
  try { return await bearer; }
  catch { byRoute.delete(pinned); throw new Error('APNs unavailable'); }
}

type Result = { accepted: string } | { status: number };
export async function sendApplePush(platform: string, token: string, shopping: boolean): Promise<Result> {
  if (platform !== applePlatform() || !/^(?:[0-9a-f]{2}){16,256}$/.test(token)) return { status: 0 };
  const pinned = isPinnedSandboxToken(platform, token);
  const bearer = await providerToken(pinned);
  const sandbox = platform === 'apns-sandbox' || pinned;
  const origin = sandbox ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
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
      'apns-id': id, 'apns-topic': 'com.pinslots.nexdo', 'apns-push-type': 'alert',
      'apns-priority': '10', 'apns-expiration': String(Math.floor(Date.now() / 1000) + 900),
      'content-type': 'application/json',
    });
    request.on('error', () => finish());
    request.once('response', headers => finish(headers[':status']));
    request.end(JSON.stringify({
      aps: { alert: { title: 'NexDo', body: 'You have a new notification. Open NexDo to review it.' }, sound: 'default' },
      nexdoRemote: shopping ? 'shopping' : 'notification',
    }));
  });
}

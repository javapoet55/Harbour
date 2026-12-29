import { createHash } from 'node:crypto';

export function isPinnedSandboxToken(platform: string, token: string) {
  // A locally development-signed Release uses the regular NexDo bundle but gets
  // a sandbox APNs token. Only an operator-pinned token may use this exception.
  // Never forward other failed production requests to the sandbox.
  const pin = process.env.NEXDO_SANDBOX_TOKEN_SHA256;
  return platform === 'apns-production'
    && !!pin && createHash('sha256').update(token).digest('hex') === pin;
}

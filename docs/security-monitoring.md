# Security monitoring

How Nexdo notices bad actors, and what an administrator can do about them. Everything is in the admin app under **Security**; the code is in `src/server/security/` and `admin/src/app/(portal)/security/`. For what protects a signed-in browser in the first place (cookies, CSRF, CSP, sessions), see [security.md](security.md).

## What is recorded

One table, `SecurityEvent`, written by the code that makes each decision. It is only ever added to; rows older than `SECURITY_EVENT_RETENTION_DAYS` (default 90, between 7 and 730) are deleted by the alert tick.

| Event | Written by |
| --- | --- |
| Sign-in: success, wrong password, unverified, suspended, reset required | `POST /api/auth/login` |
| Sign in with Apple: success, failure | `POST /api/auth/apple` |
| Account created, bot check failed, email rejected | `POST /api/auth/register`, `verifyBot` |
| Email verified, wrong verification code | `POST /api/auth/verify-email` |
| Password reset requested, asked for an unknown address, completed, wrong code | `POST /api/auth/password-reset/*` |
| Password changed, wrong current password, signed out everywhere | the matching auth routes |
| Too many attempts (every sign-in, sign-up and code limit) | `consumeLimit` in `src/server/signup/abuse.ts` |
| Blocked address or email domain | `src/server/security/blocks.ts` |
| Cross-site write refused | `src/middleware.ts`, through `POST /api/internal/security/cross-site-report` |
| Request answered 401 or 403 | `healthRoute` in `src/server/health/telemetry.ts` (every route wrapped with it) |
| Content Security Policy violation | `POST /api/security/csp-report` (web app), `POST /api/admin/security/csp-report` (admin app) |
| Daily AI limit reached | `takeAiQuota` |
| Admin signed in, wrong admin code, code requested for a non-admin address, admin sign-in limited | `src/server/admin-api-session.ts` |

Events that can repeat without limit (refused requests, limit hits, policy reports, 401s) are folded: one row per address and subject per time window, with a `count`. They wait in memory for up to five seconds before being written, so a flood costs a handful of writes, and at most 1,000 distinct keys are held at once.

To record something new, call `recordSecurityEvent` from `src/server/security/events.ts` and add its type to `SECURITY_EVENT_TYPES`. It never throws and never fails the request it observes.

### What a row holds, and what it never holds

- **Address.** A keyed hash (`ipRef`), so "everything this address did" and "block this address" work, and a masked hint for people (`203.0.113.x`, or the first 48 bits of an IPv6 address). The full address is stored in the hint only when `SECURITY_EVENTS_FULL_IP=true`. IPv6 addresses are grouped by /64, as the sign-in limits already do.
- **Account.** The user id when the account exists, and a keyed hash of the email address (`accountRef`) always, so attempts on an address with no account still group together. The address itself is never stored.
- **Device.** A short label such as `Chrome · Windows` or `iOS app`. Never the user agent.
- **Never:** passwords, codes, tokens, session ids, request bodies, query strings.

The address is read only from `AUTH_TRUSTED_IP_HEADER`, the header the hosting edge overwrites (already required by the sign-in limits). Without it events are still recorded, with the address unknown. Hashes are keyed with `SIGNUP_ABUSE_SECRET` (the secret that stays the same when the session secret is rotated), and with `HARBOR_SESSION_SECRET` only where that is not set. Changing the key in use starts new references: older rows stop grouping with new ones and existing address blocks stop matching, so re-create any blocks you still need.

`UserSession` now also records where each session started (`ipRef`, `ipHint`, `device`). Sessions from before this change show "Not recorded".

## The admin screens

| Page | What it answers |
| --- | --- |
| Security → Overview | The last 24 hours against the week before, open alerts, the addresses and accounts with the most failed sign-ins, addresses shared by three or more accounts |
| Security → Events | Every event, filtered by type, result, period, account or address |
| Security → Blocklist | What is blocked, by whom and why; add and remove blocks |
| Security → Cost & usage | The accounts using the most AI spend, AI uses, phone calls and emailed codes, with outliers marked |
| Security → Admin audit | What administrators did and looked at |
| Users → a user → Security | Status, where they are signed in, recent events, and the three actions below |

Backend endpoints are under `/api/admin/security/*`; the response shapes are in `admin/src/contract/security.ts` and checked against the real handlers in `src/app/api/admin/contract.integration.test.ts`.

### Actions on an account

- **Sign out everywhere.** Ends every session (the same as the customer's own button).
- **Require password reset.** Ends every session and refuses sign-in (`403 PASSWORD_RESET_REQUIRED`) until the password is reset with an emailed code. Sign in with Apple is not affected.
- **Suspend.** Ends every session and refuses every way of signing in (`403 ACCOUNT_SUSPENDED`) until lifted. Needs a reason. Nothing is deleted. Administrators (addresses in `NEXDO_ADMIN_EMAILS`) cannot be suspended, so one admin session cannot lock the others out.

Suspension is told only to someone who gives the right password; a wrong password gets the usual answer.

**Not covered yet:** suspension stops sign-in and every signed-in request, which is how AI is used and how new reminders and calls are created. Reminders, emails and phone calls the account had already scheduled still go out. If that matters for an account, delete its scheduled items or the account.

### The blocklist

- A blocked **address** cannot sign in, sign up, verify, reset a password or use an existing session (it is treated as signed out).
- A blocked **email domain** cannot create accounts. Existing accounts are untouched.
- Blocks are read from a 30-second in-memory copy, so a new block reaches every server instance within 30 seconds and costs no query per request. If the list cannot be read, nothing is blocked.
- An administrator cannot block the address they are using.
- Addresses are shared by offices, schools and phone carriers. Prefer short blocks.

Blocking does not stop a flood: the request still reaches the app. That needs a network-level filter in front of the service (Cloudflare or similar).

### The audit trail

Every action above, every block, every alert that is handled and every view of a user's security panel is written to `HealthAudit` with the administrator's id (`ADMIN_SECURITY_*`, `ADMIN_VIEW_USER_SECURITY`), next to the existing admin sign-in rows. Database triggers refuse updates and deletes on that table, in Postgres and SQLite.

Any administrator can take these actions. They are not limited to `NEXDO_HEALTH_OPERATOR_IDS`.

## Alerts

`evaluateSecurityAlerts` (`src/server/security/alerts.ts`) runs from `/api/internal/health-tick` and also within a minute of any event being written, at most once a minute per server instance. Each rule raises one alert per subject per hour (per day for the last two).

| Rule | Fires when |
| --- | --- |
| `account_bruteforce` | 8 failed sign-ins on one account in 15 minutes |
| `password_spray` | One address fails to sign in to 5 different accounts in 15 minutes |
| `signup_burst` | 4 accounts created from one address in an hour |
| `bot_check_burst` | 10 failed sign-up bot checks in 15 minutes |
| `reset_probe` | One address asks to reset 5 addresses that have no account in 15 minutes |
| `admin_probe` | 3 failed or unauthorised admin sign-in attempts from one address in 15 minutes |
| `cross_site_burst` | 20 cross-site writes refused in 15 minutes |
| `csp_burst` | 30 policy violations in 15 minutes |
| `unauthorized_burst` | One address sends 100 requests without a valid session in 15 minutes |
| `admin_new_device` | An admin signs in from a device or address not seen for them in 30 days (not their first sign-in on record) |
| `ai_cost_spike` | One account's AI spend passes `SECURITY_ALERT_AI_COST_USD` (default 5) in a UTC day |

Alerts appear on the Security overview and are emailed through the existing SendGrid setup to `SECURITY_ALERT_EMAILS` (comma-separated). When that is unset they go to the administrators in `NEXDO_ADMIN_EMAILS`; set it to `off` to send nothing. The email names no customer and links to `ADMIN_APP_URL/security`.

Thresholds are constants in `SECURITY_ALERT_RULES`. Change them there.

## Settings

| Variable | Service | Default | Purpose |
| --- | --- | --- | --- |
| `AUTH_TRUSTED_IP_HEADER` | backend | none | Header the edge sets with the visitor's address. Already used by the sign-in limits; without it addresses are unknown |
| `SECURITY_EVENT_RETENTION_DAYS` | backend | 90 | How long events are kept |
| `SECURITY_EVENTS_FULL_IP` | backend | off | `true` stores full addresses in place of masked ones |
| `SECURITY_ALERT_EMAILS` | backend | administrators | Who is emailed; `off` for nobody |
| `SECURITY_ALERT_AI_COST_USD` | backend | 5 | Daily AI spend by one account that raises an alert |
| `ADMIN_TRUSTED_IP_HEADER` | admin app | `x-real-ip` | Header the admin app reads its visitor's address from |

No new variable is required to turn this on.

## How a refused cross-site write is recorded

The middleware runs where the database is not available. It answers 403 itself, exactly as before, then sends one small request to its own server on the local interface (`http://127.0.0.1:$PORT/api/internal/security/cross-site-report`), carrying a token derived from `HARBOR_SESSION_SECRET`. The route accepts only that token. If the report cannot be delivered the refusal is unaffected; only the log entry is lost.

## The admin app's visitor address

`admin/src/server/request.ts` used to take the first `X-Forwarded-For` entry, which is whatever the caller typed, so the admin sign-in limits could be dodged by sending a different value each time. It now reads `ADMIN_TRUSTED_IP_HEADER` (default `X-Real-IP`, which Railway's edge sets) and falls back to the forwarded chain only when that header is absent. Confirm on Railway that `X-Real-IP` is overwritten by the edge and cannot be supplied by the caller.

## Testing

- `src/server/security/security.integration.test.ts`: recording, folding, sign-in, suspension, forced reset, the blocklist, alerts, the admin reads, policy reports, cross-site reports.
- `src/app/api/admin/contract.integration.test.ts`: every Security endpoint against the admin app's schemas.
- `src/middleware.test.ts`: the refusal and its report.
- `admin/test/security.test.tsx`: the admin app's actions, pages, forwarding and limits.

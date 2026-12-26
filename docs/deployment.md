# Deployment

1. Set `HARBOR_DATABASE_URL` to Postgres. Railway runs `npm run db:migrate:deploy` before each deploy (`preDeployCommand` in `railway.json`); on other hosts run the same command before `npm start`. It applies `prisma/migrations`. The first time it meets a database created with `prisma db push` (tables but no migration history), it first requires an exact schema match, then records the existing migrations as applied instead of recreating tables. If the schemas differ, deployment stops for review.
   - Create schema changes with `npx prisma migrate dev --name <change>` against a local Postgres database, and commit the generated migration. A failed migration stops the deploy before the new code starts.
   - `prisma/sqlite/` holds the separate SQLite schema and migrations used only by tests and the demo seed.
2. Set `HARBOR_SESSION_SECRET` to a long random value.
3. Optionally set SendGrid, Twilio, VAPID, OpenAI, and calendar OAuth client IDs.
   - Set `HARBOR_CREDENTIAL_ENCRYPTION_KEY` to 32 random bytes encoded as 64 hex characters.
   - Register the exact Google and Microsoft callback URLs shown in `.env.example` (replace the local origin in production).
   - Configure a verified sender (`EMAIL_FROM_ADDRESS`, or the older `SENDGRID_FROM_EMAIL`), a Twilio sender, and a `VAPID_SUBJECT` contact URI.
   - Sign-up email verification and password reset require `SENDGRID_API_KEY` and a verified sender address (`EMAIL_FROM_ADDRESS`, falling back to `SENDGRID_FROM_EMAIL`) in production. Both send a six-digit, one-time code: verification codes expire after 24 hours and reset codes after 15 minutes. Five wrong entries lock a code until a new one is sent.
   - Transactional emails share one branded template (`src/server/email/template.ts`); `src/server/email/messages.ts` holds the verification, password reset, admin sign-in, reminder and test-notification emails. Email variables:
     - `EMAIL_FROM_ADDRESS`: sender address. Falls back to `SENDGRID_FROM_EMAIL`.
     - `EMAIL_FROM_NAME`: sender name, e.g. `Nexdo`. Falls back to `SENDGRID_FROM_NAME`, then `Nexdo`.
     - `EMAIL_SUPPORT_ADDRESS`: support address in the footer. Falls back to the sender address.
     - `APP_URL`: public HTTPS origin that serves `public/email/nexdo-logo-email.png`. Falls back to `https://app.nexdoapp.com`.
   - The sender is currently the single-sender-verified `support@pgrentalapp.com`. Once SendGrid domain authentication (SPF/DKIM) is done for nexdoai.com, move `EMAIL_FROM_ADDRESS` to a nexdoai.com address.
   - Admin sign-in codes use the same template and the same SendGrid setup. `NEXDO_ADMIN_FROM_EMAIL` optionally sets their sender address; otherwise they use `EMAIL_FROM_ADDRESS`. Admins come only from the required `NEXDO_ADMIN_EMAILS`; see `docs/admin-email-login.md`.
   - Preview every email with `npx tsx scripts/render-email-previews.ts`, which writes HTML and text to `output/email-previews/`. It never sends email.
   - Native Sign in with Apple requires `APPLE_CLIENT_ID=com.pinslots.nexdo`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, and the Sign in with Apple `.p8` contents in `APPLE_PRIVATE_KEY`. Keep the private key server-side only.
4. Set `HARBOR_CRON_SECRET`, then point a cron job at `POST /api/notifications` with `Authorization: Bearer <HARBOR_CRON_SECRET>` and `{ "action": "tick" }` every minute. Do not rely on an open browser tab.
   Point a second job at `POST /api/calendar/sync` with the same bearer token every 5–15 minutes. It incrementally syncs every connected calendar, those waiting longest first, and refreshes continuous-replanning proposals that can have changed. One call works for up to four minutes and answers `remaining: true` if calendars are still waiting; they go first next time.
   Point a third job at `POST /api/tasks/follow-ups/tick` with the same bearer token every minute. Saving a task no longer waits for its calendar write or the replan; this retries any that failed or were cut off by a restart. The worker below already calls it.
5. Build with `npm run build` and start with `npm start`.
6. Serve over HTTPS so the Web Speech API, notifications, and secure cookies work.

Harbor can deploy as its own Next.js service. Do not point it at the FSM `home_services` database.

Password sign-in, on web and iOS, requires a verified email for accounts created after 2026-09-15 07:09:15 UTC, when that requirement first deployed. Sign in with Apple and a completed password reset also mark the email verified.

- Migration `20260915071000_email_verification_attempts` adds the code attempt counter and marks accounts created before the cutoff as verified. It runs automatically with the other migrations before each deploy.

- Sign-up no longer starts a session, on web or iOS. The person verifies the emailed code, which signs them in. Password sign-in to an unverified account returns 403 with `code: "EMAIL_NOT_VERIFIED"`, and both clients open their verification screen.
- iOS builds from before the verification screen cannot finish sign-up against this server. Ship the updated iOS build together with this server change.

Native profile photos require the server and database changes as well as the iOS build:

- Apply `8_profile_photo` to add the nullable `User.photo` column.
- Deploy the settings handler that persists `photo` (including `null` for removal) and returns `{ ok: true, profile: { id, photo } }`.
- Deploy `/api/me` with `user.photo` and private, non-cached responses.

An older settings handler returns `{ ok: true }` while ignoring the photo field. The native app intentionally rejects that response when a subsequent profile read cannot confirm the saved picture; rebuilding iOS alone does not resolve this server mismatch.

## Important Moments email and worker

Gmail sending requires `MOMENTS_GOOGLE_CLIENT_ID`, `MOMENTS_GOOGLE_CLIENT_SECRET`,
and `MOMENTS_GOOGLE_REDIRECT_URI`. Register the exact HTTPS
`/api/moments/email/callback` URI with the Google OAuth client and enable Gmail API.
Calendar OAuth credentials alone do not grant Gmail sending consent. Keep the
existing credential encryption key stable; replacing it invalidates stored tokens.

Create a **separate persistent Railway service** from this repository with start
command `node scripts/moments-worker.mjs`, no HTTP health check, and no cron schedule.
Set `MOMENTS_API_BASE_URL` to the API HTTPS origin and share `HARBOR_CRON_SECRET`
with the API service. The worker calls the protected tick every minute without
concurrent requests. Enable `MOMENTS_SCHEDULER_ENABLED=true` on the API only after
this worker is deployed and its cadence is verified. Keep it false otherwise.
Each tick sends due emails first. Festival dates are then refreshed on the first tick after a
start, when `FESTIVAL_CATALOG_JSON` changes, and once a day; a wish for a festival is checked
against the catalog just before it is sent, and opening Moments refreshes that account at once.
This repository change alone does not provision or activate that service.

The same worker also synchronizes connected calendars on its own timer:
`POST /api/calendar/sync` with the shared `HARBOR_CRON_SECRET`, once at start and
then `CALENDAR_SYNC_INTERVAL_MS` after each run finishes. Runs never overlap, a
slow or failed sync does not delay the Moments tick. A run is a series of requests
of up to 40 seconds each, repeated while the API answers `remaining: true`, and it
stops after min(interval, 5 minutes); calendars not reached go first next run. Each run
logs one line: `Calendar sync: ok, N connections, N errors, N ms` or
`Calendar sync: failed (<reason>), …`; no ids, tokens, emails or provider messages.

The worker also calls `POST /api/tasks/follow-ups/tick` every minute, which retries
calendar writes and replans that did not finish after a task was saved. Deploy the
backend first: its migrations add the table and columns this and the sync use.

The worker also checks daily morning emails every minute on an independent timer.
Deploy the backend and worker together; see [Morning summary delivery](morning-summary.md)
for preferences, time zones, delivery claims and retry behavior.

Worker service variables:

| Variable | Required | Value |
| --- | --- | --- |
| `MOMENTS_API_BASE_URL` | yes | API HTTPS origin, e.g. `https://harbour-production-f8a0.up.railway.app` |
| `HARBOR_CRON_SECRET` | yes | Same value as on the API service |
| `CALENDAR_SYNC_INTERVAL_MS` | no | Default `600000` (10 minutes). `0` turns calendar sync off. Otherwise at least `60000`; an invalid value turns calendar sync off and is logged, the Moments tick keeps running. |

Manual deliveries expire 24 hours after their scheduled time if not confirmed.
Expiration is applied during the worker sweep and the owner's Moments refresh,
so it does not depend on automatic email being enabled. Expired wishes remain
under Scheduled / Action needed; create a fresh reviewed wish to send later.

`MOMENTS_DRAFT_MODEL` controls wish text generation independently of `OPENAI_MODEL`.
Its default is `gpt-4o-mini`. The general assistant's model is unchanged.

## New user onboarding email agent

Deploy the API, standalone admin frontend and existing Moments worker together. New password
and Apple signups create a durable email job atomically; there is no historical backfill.
The worker calls the authenticated `POST /api/onboarding/tick` every minute.
Only the production Railway environment can send. Set
`NEXDO_ONBOARDING_MAILING_ADDRESS` to Nexdo's valid business postal address and
`NEXDO_ONBOARDING_EMAIL_ENABLED=true` on the API after reviewing the sender, product email
consent requirements and message. Leave it off until configured. These are server-side variables.
The address is not stored in Git or returned by the admin report. Disabling the flag pauses sending.
Only verified active accounts with email notifications enabled qualify; expired jobs (seven
days from signup) are skipped, not sent in bulk. Explicit SendGrid 429 rejections are retried at
most twice; unknown outcomes are never replayed. Unsubscribe is token-based, preserves security
and transactional notifications, and must be honored by future product email campaigns.
The admin portal's Reports > Onboarding Email Agent shows signup jobs, provider acceptance,
failures, retries, skipped and unsubscribed. Provider acceptance is not proof of inbox delivery
and App Store feedback cannot be attributed to individual recipients.

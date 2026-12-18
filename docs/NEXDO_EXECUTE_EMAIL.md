# NexDo Execute — AI email
Web, native iOS and Expo Android review flow. The server owns drafts and sending authorization; no email is sent without a separate confirmation of the exact edited message and selected sender.

## Configuration and launch
Deploy both Prisma migrations (Postgres production and SQLite development). Configure the existing OPENAI_API_KEY and optionally EXECUTE_EMAIL_MODEL. Register two confidential OAuth clients (Gmail and Outlook; using separate OAuth app registrations is recommended), with exact HTTPS redirects:
- EXECUTE_GMAIL_REDIRECT_URI=https://app.nexdoapp.com/api/execute-email/oauth/gmail/callback
- EXECUTE_OUTLOOK_REDIRECT_URI=https://app.nexdoapp.com/api/execute-email/oauth/outlook/callback
- Set EXECUTE_GMAIL_CLIENT_ID and EXECUTE_GMAIL_CLIENT_SECRET and EXECUTE_OUTLOOK_CLIENT_ID and EXECUTE_OUTLOOK_CLIENT_SECRET through hosting secrets, never git.
- Google: enable Gmail API and request openid, email, gmail.send. Complete provider consent-screen verification as required. Microsoft: register multitenant + personal accounts if desired, add delegated Mail.Send and User.Read and offline_access. No application-wide permission.
- Existing HARBOR_CREDENTIAL_ENCRYPTION_KEY is required in production; OAuth PKCE state and callback tickets are encrypted, short-lived and single-use, with authenticated confirmation bound to the NexDo user.
- Enable NEXDO_EXECUTE_EMAIL_ENABLED=true only after testing in staging. Default false preserves native compose fallback. Remove a connection from the review screen to delete local credentials; revoke consent at the provider portal for full remote revocation.

If the existing Moments Google client already has Gmail send permission, set `EXECUTE_GMAIL_USE_MOMENTS=true` to use its client ID, secret and registered `/api/moments/email/callback` instead of the three Execute Gmail variables. Execute still requires a new consent flow and stores its own tokens. Leave this option off for dedicated clients.

## Web workflow
Open AI Execution Center → Compose email. Connect Gmail or Outlook in the same browser and use the same host as the registered callback. The callback checks the browser cookie and signed-in NexDo account, then returns to the email page. Choose an open task, enter the recipient name and email and any instructions, and generate the draft. Edit the subject and message, choose a sender, review the final message and approve sending. The shopping agent can also open account setup and return to its trip.

## Mobile workflow
1. Create "Email John about the project tomorrow at 9 AM," or include an explicit email. The existing per-device scheduled action reminder now tells the user to review email. Notifications never send or approve mail.
2. Tap Do it for me, confirm the recipient via Contacts or manual selection, open AI Email Execute. Connect Gmail or Outlook. Generate using task title, notes, sender/recipient names and optional instructions. Review and edit subject/body. Draft persists across devices; generate ahead of time if desired.
3. Approve & send displays the exact sender, recipient, and subject for confirmation. Backend atomically claims the reviewed revision, saves the approved content and submits only once. A change to task or selected sender requires review again. A definite rejected submission can be retried with a new approval; accepted/ambiguous submissions cannot be automatically retried. Gmail's ID and Outlook's HTTP 202 are acceptance, not delivery confirmation. A stale SENDING claim becomes UNCERTAIN on refresh after ten minutes. No automatic task completion.
4. Drafting at notification time occurs when the user opens the review, not an unattended server job. Local notifications depend on OS permission, device task synchronization and scheduling limits. Background AI generation, remote revocation and recurring multiple sends from the same task are future work.

## Validation
Run root npm run db:generate, npm run typecheck, npm test (including execute-email/service.test.ts), mobile unit tests and typecheck, and native Xcode build. Test on staging with controlled Gmail and Outlook mailboxes: cancellation; cross-account callback; expired OAuth; reconnect/disconnect; edits; deleted task; send double tap and parallel devices; provider 429, 5xx and lost response; exact recipient and approved content; due/changed schedule and notification permission; logout and account deletion. No live sending tests should use a real third-party recipient.

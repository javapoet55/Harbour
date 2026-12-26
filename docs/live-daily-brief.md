# NexDo live daily brief

The Today screen in Web and iOS has a configurable **Talk to Mira** entry. It is hidden until the backend is configured and the signed-in account allows voice. The entry opens a consent screen. Starting a call shares first name when available, microphone audio, typed questions and selected schedule details with Nuance Labs. Camera input is disabled. Closing the call or backgrounding the app stops the session. The clients request a five-minute session limit and end idle calls after 90 seconds.

## Railway setup

Select **NexdoApp → Production → Harbour → Variables**. Use **New Variable** for each entry. Use a separate test environment and disposable data for the first real call if available.

| Service variable | Value |
| --- | --- |
| `NUANCE_API_KEY` | Nuance Labs server API key. Seal it in Railway and retain your own secure copy. |
| `NUANCE_PERSONA_ID` | `mira` by default. Switch to the exact persona ID supplied by Nuance after Nora is available to your organization. |
| `NUANCE_LIVE_ENABLED` | `true` enables Nuance live audio. The default is off. |

Review the staged changes and deploy the service with the feature code. Changing just the persona requires a server redeploy and reopening Today. A new iPhone binary is required for the initial release only. No database migration is needed. Keep the API key out of browser variables, the iOS app, git, logs and chat. Disable live calls by setting the flag to `false` and redeploying. Existing sessions can continue until they close.

## Boundaries

- NexDo verifies identity and the saved IANA time zone before minting a single-use session token. Each lookup is scoped to the authenticated account. The server advertises just one tool, `read_schedule`, with no edit or approval operations.
- Today’s briefing uses schedule intelligence. Follow-ups can retrieve a brief, tasks, overdue items, scheduled items, overlapping commitments, free work hours or title matches. Each request covers at most 14 days and returns up to 12 cards. An incomplete result must be narrowed before relying on it. Stale calendar warnings suppress free-time suggestions.
- The schedule fields include titles and times. The response excludes raw notes, meeting locations, attendees and credentials. Sensitive information in titles can still be spoken or shared. Users can review the briefing privately through the existing non-video interface.
- The new flag explicitly opts into direct live media. Audio goes to Nuance without passing through NexDo's text preflight. Existing voice providers retain their existing controls. Review Nuance's data processing terms, retention, privacy notices and billing before enabling customer traffic.
- Token issuance uses the existing daily AI quota under `live_brief`. Failed token issuance refunds that use. A successful token followed by a failed join can still use a quota slot. The app requests five minutes, and the provider controls the account's actual duration and capacity limits.
- The session token and conversation data are held in memory. The API key stays in the server environment. NexDo does not add a transcript table or call recording. Review the vendor's own retention separately.

## Acceptance checks with a real key

1. Use a test account with a known local time zone and a task at 07:30 UTC on December 27, 2026. Los Angeles should show December 26 at 11:30 PM. Add an overlapping event and a second account with unrelated titles.
2. On Web and on a signed iPhone build, open Today. Check the speaker name and consent copy. Decline and verify no microphone use or token issuance. Then start a quick brief. Confirm audio, video, captions and first greeting. The camera indicator should stay off.
3. Interrupt the greeting, ask about the overlap, and ask a typed follow-up about free time. Compare the displayed cards against Calendar. Verify private notes and other accounts' items stay absent. Ask to delete a task and confirm no write occurs.
4. Verify mute, explicit interrupt, end, background, microphone denial, network interruption and provider capacity errors. Confirm that an ended call releases the microphone. Test Safari and Chrome media permissions and check the actual assigned LiveKit signaling origin against CSP.
5. Test quota behavior, stale calendar warnings, closing during startup and switching accounts. Verify no raw key in client traffic. Check Nuance usage after the test.

[Nuance personas](https://docs.nuancelabs.ai/configure/personas) · [Native integration](https://docs.nuancelabs.ai/native-apps) · [Nuance limits](https://docs.nuancelabs.ai/limits) · [Railway variables](https://docs.railway.com/variables)

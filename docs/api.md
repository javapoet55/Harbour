# Harbor API

All routes except `/api/auth/login` require the `harbor_session` cookie.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/auth/login` | Email/password sign-in |
| POST | `/api/auth/logout` | Sign this device out (ends its server-side session) |
| POST | `/api/auth/logout-everywhere` | Sign out every browser and app of the account, this one included |
| GET | `/api/me` | Current user and preferences |
| GET | `/api/agenda?days=3` | Tasks, events, overdue, waiting, unscheduled |
| GET/POST | `/api/tasks` | List or create a task. Without `scope` the list holds every task. `?scope=active` returns open tasks and `history: { total, latest, labels }`; `?scope=history&limit=500` pages through completed and cancelled ones (`nextCursor`, passed back as `cursor`), and `since=<latest>` returns only those changed from then on. A client holding history with the same `history` values has nothing to fetch |
| PATCH | `/api/tasks/:id` | Complete, cancel, reschedule. Like a create, answers `{ task, full: true }` with the task exactly as the list shows it, and `next` when completing a repeating task created its next occurrence. Without `full`, reload the list |
| PATCH | `/api/tasks/bulk` | Update up to 100 owned tasks by status, priority, energy, or project |
| POST | `/api/assistant` | `{ transcript, confirmActionId? }` |
| POST | `/api/assistant/explanation` | `{ contextActionId }` → `{ explanation }`, an optional sentence about an answer already shown, or `null`. At most one model call per answer |
| GET | `/api/planner` | Tomorrow’s recommended plan |
| GET/POST | `/api/planner/replan` | Preview or approve continuous replanning changes |
| GET/DELETE | `/api/insights` | Consent-gated personalized predictions or telemetry erasure |
| GET/POST | `/api/notifications` | History; `{ action: tick \| ack \| test }` |
| POST | `/api/calendar/sync` | Idempotent external sync; cron bearer auth syncs users’ calendars in batches (`remaining: true` when more are waiting) and refreshes replans |
| POST | `/api/tasks/follow-ups/tick` | Cron bearer auth; retries calendar writes and replans left over from saved tasks |
| GET | `/api/shopping` | Lists with photos inline. `?view=light` names photos and logos (`imageRef`, `logoRef`) instead, `?view=logos` names photos only, `?photos=<listId>` returns one list’s photos and logo |
| POST | `/api/shopping` | `{ operation, id, revision, input, light? }`. `check` with `{ itemId, checked }` ticks one item and answers `{ ok, revision }`. A saved item may send `imageRef` in place of an unchanged photo |
| POST | `/api/speech` | Spoken reply as `audio/mpeg`, streamed as it is generated |
| GET/PATCH/DELETE | `/api/calendar/connections` | List, configure, or disconnect OAuth calendars |
| GET | `/api/calendar/oauth/:provider/start` | Start Google or Microsoft OAuth |
| GET | `/api/calendar/oauth/:provider/callback` | Complete calendar OAuth |
| GET/POST/DELETE | `/api/push-subscriptions` | Configure Web Push for the current device |
| PATCH | `/api/settings` | Time zone and preferences |

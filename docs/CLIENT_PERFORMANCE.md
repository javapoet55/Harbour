# NexDo client performance

## What gets reused

The Web client shares in-flight reads by exact API path, including the query string. Rapid route changes can reuse a successful profile for 60 seconds, weather for five minutes and the initial agenda, active tasks and projects for 15 seconds. This data stays in the tab. Schedule saves and task change events invalidate schedule reads. Account and time-zone transitions invalidate session reads. A route that leaves cannot cancel another subscriber's request. Only a development server without a scheduler secret can opt into browser notification ticks.

After a minute of inactivity, routine home and Tasks refreshes back off to five minutes. Hidden and offline tabs skip polling. Due-time checks, focus refreshes and the full activity screen keep their own cadence.

On iPhone, a single protected file in Caches contains active tasks and the current Today agenda. The app reads it alongside the session check. Presentation requires a server-confirmed owner, matching API origin, matching device and account time zones and the same local day. Logout removes the snapshot. A failed session check still requires retry. A slow profile response therefore sets a lower bound on warm reopen time.

The active sync request sends up to 160 known row versions. The response includes changed rows and an ordered list of all active versions. Rows absent from the list are removed. The server hashes the complete joined records, including relations. An unchanged Today projection returns HTTP 304. These optimizations reduce transferred data. The server still reads the active set and computes the agenda. Existing clients retain the original response formats. A settings response without an authoritative profile prompts the older verification read.

## Monitoring

Set NEXDO_HEALTH_ENABLED=true on the Web server to enable the existing health pipeline and browser collector. The authenticated admin health API at `/api/admin/health?range=24H` returns the following fields.

- `apiByRelease` groups API samples by deployment with p50 and p95 latency in milliseconds.
- `webPerformance` groups numeric samples by deployment and metric. LCP, INP and the latest time to content on each of today, tasks and calendar are in milliseconds. Browser support determines which vitals are available.
- `requests`, `refreshes` and `seconds` describe a visible session interval ending when the tab becomes hidden. The collector counts same-origin API resources excluding telemetry and counts timer-driven refreshes separately. `refreshesPerTenMinutes` normalizes by duration. Short intervals can make this rate noisy.

The deployment key is the first 12 characters of the Railway or Vercel commit SHA, falling back to local. The collector accepts same-origin authenticated samples with allowlisted numeric fields only. The existing 31-day retention and health query limit apply. Beacons are best effort.

The iPhone app uses the existing Firebase Analytics configuration and the performance category in the device log. Compare app versions using `nexdo_frame` with `screen` and `elapsed_ms`. Launch starts at app initialization. Launch, authenticated and populated end at the next display callback after the corresponding SwiftUI state appears. Populated means a task or agenda event exists. Tab samples start on tab selection. These are frame proxies. Check process startup and actual content visibility with Instruments on the same phone for release comparisons. The `nexdo_foreground` event reports main API client requests, Today agenda refreshes and seconds per foreground interval.

## Regression checks

Run the Web suite with `node_modules/.bin/vitest run`. The Listen PDF tests require Poppler's pdftotext. On macOS run `bash ios/scripts/check-task-refresh.sh LaunchChecks` and repeat with TaskListChecks, TaskRefreshChecks and ProjectChecks. These use local fixtures. LaunchChecks injects a 100 ms profile delay and a 600 ms active-task delay for the warm restore check.

For release validation, measure repeated cold and warm launches, travel and account switching on the same iPhone. Compare browser navigation over five rounds of My Day, Tasks and Calendar, then leave My Day visible and idle for ten minutes. Measure Quick Add input latency separately from the number of task rows redrawn.

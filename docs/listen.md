# NexDo Listen

Open Listen in the web sidebar, More on mobile web or Ask NexDo in the Expo app. Select Create. Choose a PDF up to 4 MiB or paste a public webpage or article URL, then choose language, format, target duration and optional focus. Keep the screen open during generation. If interrupted after script creation, resume from the library. Duration is approximate. Check AI transcripts and PDF page references against the original. For webpage episodes the transcript links to the original URL instead of pretending there are page numbers.

The authenticated Node route requires OPENAI_API_KEY. OPENAI_LISTEN_MODEL defaults to gpt-5.4-mini and must support PDF inputs and structured Responses output. OPENAI_LISTEN_TTS_MODEL defaults to gpt-4o-mini-tts and must support instructions, coral, ash and MP3. The PDF or extracted webpage text goes to OpenAI for script generation with store disabled. The website URL is stored with the episode; the downloaded HTML is not stored. Public HTTP(S) web pages with readable static HTML or text are supported, without logins, paywall bypass, browser script execution or IPv6-only destinations. Imports are limited to 2 MiB of HTML and 60,000 characters of extracted text; only three redirects and a 12-second retrieval window are allowed. Each redirect is validated and connects to a pinned public IPv4 address to avoid private network access. NexDo persists the transcript and audio in the account database. The trash icon on every web and Expo episode card confirms permanent deletion. The authenticated owner-only delete removes the episode and cascades to all transcript/audio sections. Expo also clears that device’s cached listing, position and offline MP3 on successful deletion. Copies downloaded separately or kept offline on other devices may remain.

Run the standard database deploy before serving the web app. The additive Listen tables cascade on account deletion. Allow for audio storage in Postgres and backups. Each account can create three episodes per day and keep a maximum of 20 (including incomplete episodes). New creation is refused at capacity, with a serializable transactional recheck that prevents concurrent requests exceeding the cap. Generation counts against shared monthly voice minutes using a 128 kbps estimate. Playback of completed episodes requires no model calls.

Build fresh Expo binaries for iOS and Android to include background audio configuration. Test picking a PDF and pasting a public article URL, interruption and resume, lock-screen play and seek, offline replay, and audio handoff after calls on physical devices. Check each language with a fluent listener before broad rollout.

## Discover

The existing Expo app (iOS and Android) and web app use /api/listen/discovery. Each signed-in user can follow topics, filter by original language, and keep up to 100 publisher links in My Library independently of their generated episodes. Publisher access conditions apply. Discovery never downloads media or starts an episode conversion.

The moments worker calls the cron-authenticated discovery tick. Production refreshes one unclaimed topic per minute in six-hour UTC windows beginning at 00, 06, 12 and 18 UTC. One database claim per topic per window limits spend across replicas. The worker requests up to two web search tool calls per topic. Set NEXDO_LISTEN_DISCOVERY_ENABLED=false on the backend to pause new paid calls. Failed and uncertain runs stay claimed for the window. The last successful edition within 72 hours remains available with its date. Admin → Reports → Listen Discovery shows costs, searches and daily unique link opens. Opens expire after 90 days. Model token estimates overlap the AI API receipt report.

Between paid searches the worker checks the oldest eligible completed edition for new Google News RSS articles, even if ten stories are already displayed. Each topic is eligible after 30 minutes per process. Manual refresh uses the same check. Queries cover the last 24 hours in groups of up to five approved domains. Each edition retains direct citations and up to ten supplemental stories. Rate limiting pauses RSS requests across topics in that process. A failed fetch leaves prior coverage available with its original dates.

Daily Picks prioritizes publisher diversity within each publication day before filling remaining places from earlier days. Topic screening uses headline terms and specialist outlets, so relevant stories without clear topic signals can be missed.

### Filters and labels

For You keeps the selected topic and original language. Latest sorts by publication day. Listen Only shows podcasts and videos. Saved spans all topics and languages. Trending compares distinct NexDo accounts opening a link in the last six hours against the preceding six hours, using the existing daily deduplicated launch records. It requires at least three recent accounts and an increase of at least two. Refresh to update.

Breaking requires a significant development published today (UTC). Official requires a first-party announcement on an approved organization host. Editor’s Pick is the highest AI quality rating of at least 4/5 in each edition, with recency breaking ties. Audio denotes a podcast link. Runtime is optional and comes from source information extracted during the existing discovery request. Older editions can lack these fields.

### Ranking

The worker asks for up to 20 candidates per topic with two search calls maximum. Discovery rejects items over 72 hours old at intake and read time. Unknown publication times use midnight UTC. Saved bookmarks are independent. Freshness steps are 100/95/90/70/45 at 0/6/12/24/48 hours.

Admin → Reports → Listen Discovery controls seven integer weights totaling 100 and the per-domain limit. Defaults are credibility 25, relevance 20, freshness 15, NexDo trending 15, significance 10, media 10, personalization 5. Credibility uses an editorial domain list, with lower confidence for open platforms. Story keys and normalized headline overlap suppress duplicates within a topic. The top ten surviving candidates are returned.

When personalization is enabled and consent is recorded, saved links, recent opens and in-app podcast resume positions from episodes created since consent affect ordering locally on the server. External playback is unknown. No listening history is sent to the model.

Optional backend YOUTUBE_API_KEY enables public YouTube Data API v3 counts, fetched in batches and cached in memory for one hour. Counts are displayed separately from NexDo's own trends. Missing credentials, quota exhaustion or provider errors leave the feed usable.

## Device reader

Discover and Saved article cards offer Listen Now, AI Quick Brief, Queue and the original publisher link. The authenticated reader route accepts an item ID and mode only. It resolves a current recommendation or the signed-in user's bookmark and reuses public article extraction. A failed extraction leaves the original link available. Listen Now does not call a model. AI Quick Brief uses the existing OpenAI key and a separate listen_brief daily allowance (AI_DAILY_LIMIT, default 10). Reopening a brief requests a fresh summary. No server audio files or new paid subscription are created. The premium article podcast action is informational only. Create remains available for existing podcast users.

Browser playback requires an installed local Web Speech voice. Resume and pause are per section. Browser autoplay rules may require Play. Mobile requires a native Expo rebuild including the local NexdoReader module. It renders temporary CAF or WAV files on device and uses expo-audio background playback and lock-screen integration. The queue lives for the open Listen screen and advances through user-added full articles. Positions are stored on the device by account, pick and mode. Article edits and regenerated briefs may change resume boundaries.

Release checks: test free and paywalled sources, offline voices for each language, switching from podcasts, preview, screen lock, Bluetooth interruption, queue rollover and resume after reopening on physical iOS and Android devices. CI checks registration and TypeScript but does not exercise native audio.

# NexDo Listen

Open Listen in the web sidebar, More on mobile web or Ask NexDo in the Expo app. Choose a PDF up to 4 MiB, language, format, target duration and optional focus. Keep the screen open during generation. If interrupted after script creation, resume from the library. Duration is approximate. Check AI transcripts and page references against the original.

The authenticated Node route requires OPENAI_API_KEY. OPENAI_LISTEN_MODEL defaults to gpt-5.4-mini and must support PDF inputs and structured Responses output. OPENAI_LISTEN_TTS_MODEL defaults to gpt-4o-mini-tts and must support instructions, coral, ash and MP3. The PDF goes to OpenAI for script generation with store disabled. NexDo persists the transcript and audio in the account database. The web transcript panel includes Delete episode. Remove downloaded copies separately on each device.

Run the standard database deploy before serving the web app. The additive Listen tables cascade on account deletion. Allow for audio storage in Postgres and backups. Each account can create three episodes per day and keep 20. Generation counts against shared monthly voice minutes using a 128 kbps estimate. Playback of completed episodes requires no model calls.

Build fresh Expo binaries for iOS and Android to include background audio configuration. Test picking a PDF, interruption and resume, lock-screen play and seek, offline replay, and audio handoff after calls on physical devices. Check each language with a fluent listener before broad rollout.

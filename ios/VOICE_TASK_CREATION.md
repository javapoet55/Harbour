# Add by Voice on iPhone

Build 38 uses a turn-based flow for Tasks and the task editor, including folder creation shortcuts. The iPhone must support on-device speech recognition for the current locale. The user grants AI and voice consent, microphone access and Speech Recognition access. The microphone stops when the user leaves, mutes or backgrounds the app.

When Tasks opens Add by Voice, the app greets the user by first name once per presentation and asks for the task, due date and time. It uses “Hi there” if no usable name is available. The app listens only after playback finishes. With spoken replies disabled, the greeting appears as text. Ask AI and Calendar do not use this greeting.

1. Wait for **Listening…**, which appears once the recorder starts advancing. Speak one task and pause for 1.25 seconds or tap **Send now**. The app detects pauses using the iPhone recorder’s microphone level. It transcribes the completed temporary audio file on device and waits up to eight seconds for final words. The file stays on the phone and is removed after recognition or cancellation.
   - **Done** finishes dictation and waits for the task to save before closing. A clarification or schedule conflict keeps the screen open. **Close** cancels unfinished dictation.
   - If the microphone never starts or dictation produces no text on the first turn, NexDo offers a retry without sending an empty task.
2. The authenticated **/api/voice/task-plan** route screens the transcript, clarification and last task context before requesting a single draft_task function call over a server-side OpenAI Realtime WebSocket. Earlier clients retain the Responses protocol. It checks the monthly voice allowance and charges each plan to the daily voice task request quota.
3. The client only allows creation and correction of the last task in this session. The existing **/api/realtime/tool** route checks ownership, conflicts and folder assignment. A schedule override requires tapping **Save anyway**.
4. The authenticated **/api/voice/task-reply** route uses GPT-Realtime-2.1 and Marin for the greeting, clarification or confirmed result when spoken replies are enabled. The server checks the 100-minute monthly allowance on every request, including cache hits. Task replies do not consume the daily spoken-reply quota. Each server process caches up to 64 personalized greetings for up to 24 hours, keyed by account and exact greeting. It never caches task content. Each new generation uses an isolated turn. The server assembles the complete PCM response as a WAV file and screens its transcript before playback. The microphone reopens after playback. Audio failure leaves the result visible and does not repeat the save.

A 429 from either voice route ends capture and shows the server’s limit and reset message. Already saved tasks stay visible.

## Device regression check

Use a Develop test account. Verify both hands-free submission and tapping **Done** immediately after speech. Check for exactly one save per task, including when tapping **Done** twice. Test silence and **Close** without creating a task. Check the first-name welcome, date and time prompt, mute and resume, then confirm that the welcome does not repeat. Verify the white **Allow and start** and **Try again** labels in both appearances. Say “Buy milk at Costco tomorrow at eleven AM.” Check for one task and an audible confirmation. Say “Actually make that noon.” Confirm the same task moves. Tap **Done**, verify the milk thumbnail, and remove the test task. Also check an occupied slot, denied permissions, a dropped connection and backgrounding mid-utterance. Confirm that none of these silently creates another task.

## Legacy realtime transport

The description below documents the older transport. The server refuses unscreened live sessions. This transport is separate from Build 38 task dictation.

The older client started one WebRTC Realtime session after consent and microphone permission. `gpt-realtime-2.1` handles conversation, tools and spoken replies (Marin); `gpt-live-transcribe` supplies the displayed input text.

The older screen used `VoiceConversationSession`, `VoiceWebRTCTransport`, and `VoiceToolExecutor`. The former single-task `VoiceTaskController` is no longer used. Tasks are saved via authenticated backend tools and reconciled into the app. Replies follow successful tool output, then the screen returns to listening automatically. Corrections resolve “last” to the most recently modified task ID. No microphone tap is required between turns.

Semantic VAD detects turns. The client requests responses on committed input, suppresses duplicate commits, cancels and clears interrupted playback, and rejects tool calls from interrupted responses. Playback completion, rather than generation completion, controls the transition back to listening. A readiness bell is bundled; Done has a white label.

Conversation states are event-driven. Muting is tracked separately from response/tool progress so in-flight saves can finish. The UI timer only checks configurable deadlines. A transient ICE disconnect gets an eight-second recovery window. Confirmed failures wait for a usable network path and make up to three new WebRTC connections with fresh credentials. Recovery retains the logical session ID, idempotency keys, saved tasks, and clarification context, then supplies that context to the replacement Realtime session. In-flight mutations finish without sending stale call output to the replacement connection. Backgrounding mutes audio immediately and closes after the configured grace period. Phone-call interruptions pause and resume the audio session, and headset route changes reactivate it without discarding the conversation. Closing by voice waits for goodbye playback. A failed save is reported and is not automatically retried.

Validation includes native scripted recovery coverage for reconnect context, in-flight mutations, audio interruptions, multiple tasks, correction, graceful goodbye, barge-in, cancellation, mute, and timeouts. The full Swift suite and the original Harbour iOS simulator build pass. Mocked service events cover deterministic state transitions; live iPhone/OpenAI conversation quality and route handoffs still require physical-device verification.

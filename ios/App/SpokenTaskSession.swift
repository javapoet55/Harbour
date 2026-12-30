import Foundation
import Combine
import OSLog

enum TaskSpeechEvent: Sendable {
    case waitingForSound, ready(input: String), activity, speechEnded, unrecognized
    case words(String, final: Bool)
    case failed(String)
}

protocol TaskSpeechInput: Sendable {
    func authorize() async -> Bool
    func begin(preferPhone: Bool, shortAnswer: Bool, _ receive: @escaping @MainActor @Sendable (TaskSpeechEvent) -> Void)
    func endAudio()
    func cancel()
}

/// Capture one utterance at a time. Raw audio stays on this phone and the
/// optional interruption monitor requires verified local echo cancellation.
@MainActor
final class SpokenTaskSession: ObservableObject {
    @Published private(set) var phase = VoicePhase.idle
    @Published private(set) var transcript = ""
    @Published private(set) var reply = ""
    @Published private(set) var error: String?
    @Published private(set) var limitReached = false
    @Published private(set) var canUseKeyboard = false
    @Published private var waitingForSound = false
    @Published private(set) var microphone = ""
    @Published private(set) var preferPhone = true
    @Published private(set) var needsSettings = false
    @Published private(set) var tasks: [NexdoTask] = []
    @Published private(set) var conflict: String?
    private weak var model: AppModel?
    private var owner: String?
    private var executor: (any VoiceToolExecuting)?
    private let sessionID = UUID()
    /// A new generation ends whatever was being said, and what was being fetched to say next.
    private var generation = UUID() { didSet { prefetch.cancel() } }
    private let prefetch = SpeechPrefetch()
    private let playback = VoicePlayback()
    private let input: any TaskSpeechInput
    @Published private(set) var appointment: SpokenCalendarPlan.Appointment?
    @Published private(set) var duplicateAppointment = false
    @Published private(set) var alternatives: [String] = []
    private var calendarOnly = false
    private var appointmentCallID = UUID()
    private var dictatedAppointment = false
    private var repeatedConflictPrompt = false
    private var checkedPresence = false
    private var listeningExpiry: ContinuousClock.Instant?
    private var suggestedMove: SpokenCalendarPlan.Appointment?
    private var calendarConflict: Bool { calendarOnly && appointment != nil && conflict != nil }
    private var resolvingConflict: Bool { calendarConflict || proposed != nil }
    private var inferredTaskTime: String?
    private var timeFragment = ""
    private var taskWarning = ""
    private static let timeQuestion = "What new due date and time should I use?"
    private static let overlap = "This time overlaps an existing task, calendar event, or active focus session."
    private var askMode = false
    private var awaitingAskFollowUp = false
    private var retriedAskInput = false
    private var replyVoice = AskReplyVoice.realtime
    private var remainingAskSeconds: Int?
    private var warmChecking: Task<Void, Never>?
    private var checkingCue: Task<Void, Never>?

    func countAskSecond() {
        guard askMode, let seconds = remainingAskSeconds else { return }
        remainingAskSeconds = max(0, seconds - 1)
        if seconds <= 1 || model?.voiceUsage?.remainingSeconds == 0 {
            limitReached = true
            if phase == .closing { finishSession() }
            else { fail("Your monthly voice allowance is used up. You can still type your questions.") }
        }
    }
    private var finishAfterSave = false
    private var waitingForFinal = false
    private var deadline: Task<Void, Never>?
    private static let log = Logger(subsystem: "com.nexdo.voice", category: "task")

    init(input: any TaskSpeechInput) {
        self.input = input
    }

    private var silence: Task<Void, Never>?
    private var work: Task<Void, Never>?
    private var welcome = SpokenTaskWelcome()
    private var greetedAsk = false
    @Published private(set) var welcoming = false
    private var draft = SpokenDraft()
    private var taskCallID = UUID()
    @Published private(set) var uncertain = false
    @Published private(set) var recoveryText = ""
    @Published private(set) var lastEvent: CalendarEvent?
    private var pending: String? { draft.pending }
    private var memory = VoiceTurnMemory()
    private var lastReceipt: String?
    private var turnStarted = Date()
    var interruptible: Bool { phase == .assistantSpeaking && !resolvingConflict }
    var awaitingPeriod: Bool { draft.field == .period && canUseKeyboard }
    var canUndo: Bool { !resolvingConflict && !askMode && lastReceipt != nil && !uncertain && ((capturing && transcript.isEmpty) || interruptible) }
    private var askingForMore = false
    private var proposed: SpokenTaskPlan.Mutation?
    private var onGoodbye: (() -> Void)?
    private var sayingGoodbye = false
    private var onFinish: (() -> Void)?

    var capturing: Bool { phase == .listening || phase == .userSpeaking }
    var status: String {
        if limitReached { return "Voice limit reached" }
        if proposed != nil && capturing { return "Listening for a new date and time…" }
        if calendarConflict && capturing { return "Listening for your choice…" }
        if conflict != nil { return "Schedule conflict" }
        switch phase {
        case .connecting:
            if welcoming { return "Preparing your greeting…" }
            return waitingForSound ? "Speak now…" : "Preparing microphone…"
        case .listening: return "Listening…"
        case .userSpeaking: return "Hearing you…"
        case .processing: return waitingForFinal ? "Finishing dictation…" : "Understanding…"
        case .toolExecution: return calendarOnly ? "Saving event…" : "Saving task…"
        case .assistantSpeaking, .closing: return "Speaking…"
        case .paused: return "Muted"
        default: return error == nil ? "Ready" : "Voice paused"
        }
    }

    func start(model: AppModel, executor: any VoiceToolExecuting, askMode: Bool = false, calendarOnly: Bool = false, replyVoice: AskReplyVoice = .realtime, onGoodbye: (() -> Void)? = nil, onFinish: @escaping () -> Void) async {
        guard phase == .idle, appointment == nil, proposed == nil, !uncertain, !limitReached, model.aiConsent, model.voiceConsent, let owner = model.profile?.id else { return }
        if self.owner != owner || self.calendarOnly != calendarOnly || self.askMode != askMode {
            memory = VoiceTurnMemory()
            lastReceipt = nil
            tasks.removeAll()
            lastEvent = nil
            draft = SpokenDraft()
        }
        let started = ProcessInfo.processInfo.systemUptime
        if self.owner != owner { greetedAsk = false; remainingAskSeconds = nil; reply = "" }
        self.model = model
        self.owner = owner
        self.calendarOnly = calendarOnly
        self.askMode = askMode && !calendarOnly
        self.replyVoice = self.askMode ? replyVoice : .realtime
        self.executor = executor
        self.onGoodbye = onGoodbye
        self.onFinish = onFinish
        error = nil
        canUseKeyboard = false
        recoveryText = ""
        draft.misses = 0
        needsSettings = false
        phase = .connecting
        let token = generation
        #if DEBUG
        // UI tests use the same permission gate but never capture ambient speech.
        if ProcessInfo.processInfo.arguments.contains("-voice-startup-test") {
            fail("Voice service unavailable in the simulator test.")
            return
        }
        #endif
        let authorized = await input.authorize()
        guard valid(token) else { return }
        guard authorized else {
            needsSettings = true
            fail(calendarOnly ? "Allow Speech Recognition for NexDo in Settings to dictate events." : askMode ? "Allow Speech Recognition for NexDo in Settings to ask by voice." : "Allow Speech Recognition for NexDo in Settings to dictate tasks.")
            return
        }
        if calendarOnly || askMode {
            // Only screened text reaches Realtime for speech synthesis.
            do { try await model.synchronizeDeviceTimeZone() }
            catch { if valid(token) { fail(error.localizedDescription) }; return }
            guard valid(token) else { return }
            let refreshed = await model.refreshVoiceUsage()
            guard valid(token) else { return }
            guard refreshed, model.voiceUsage != nil else {
                fail("Couldn’t check voice usage. Please try again.")
                return
            }
            if self.askMode, let usage = model.voiceUsage {
                // A retry must not replenish seconds still awaiting the next usage report.
                remainingAskSeconds = min(remainingAskSeconds ?? usage.remainingSeconds, usage.remainingSeconds)
            }
            if self.askMode, !greetedAsk, let cache = model.askWelcomeCache,
               let usage = model.voiceUsage, usage.remainingSeconds > 0,
               model.profile?.preference?.voiceEnabled != false {
                greetedAsk = true
                welcoming = true
                let line = AskReplyVoice.greeting(model.profile?.name ?? "")
                reply = line
                work = Task { await playWelcome(line, owner: owner, cache: cache, token: token, started: started) }
                return
            }
            if self.askMode || model.voiceUsage?.remainingSeconds == 0 {
                listen()
                return
            }
        }
        guard let greeting = welcome.take(profileName: model.profile?.name ?? "", calendarOnly: calendarOnly) else {
            listen()
            return
        }
        // Use the same playback barrier as confirmations. Never transcribe our own greeting.
        work = Task { await speak(greeting, token: token) }
    }

    private func playWelcome(_ line: String, owner: String, cache: AskWelcomeCache, token: UUID, started: TimeInterval) async {
        guard valid(token), let model else { return }
        let audio: Data
        if let local = cache.load(owner: owner, line: line) {
            audio = local
            Self.log.info("Ask welcome loaded locally")
        } else {
            do {
                audio = try await model.spokenTaskAudio(for: line)
            } catch {
                guard valid(token), !stopIfLimited(error) else { return }
                // An optional greeting must never prevent asking a question.
                welcoming = false
                listen()
                return
            }
            guard valid(token), model.profile?.preference?.voiceEnabled != false,
                  AskReplyVoice.greeting(model.profile?.name ?? "") == line else {
                if valid(token) { welcoming = false; listen() }
                return
            }
            cache.save(audio, owner: owner, line: line)
            Self.log.info("Ask welcome received from Realtime")
        }
        phase = .assistantSpeaking
        let delay = Int((ProcessInfo.processInfo.systemUptime - started) * 1000)
        Self.log.info("Ask welcome ready after \(delay, privacy: .public) ms")
        // Prepare the fixed cue alongside playback, never on the answer's critical path.
        if replyVoice == .realtime {
            let clip = cache.checking
            let text = AskWelcomeCache.checkingLine
            if clip.load(owner: owner, line: text) == nil {
                warmChecking = Task {
                    guard let data = try? await model.spokenTaskAudio(for: text),
                          !Task.isCancelled, model.profile?.id == owner,
                          model.aiConsent, model.voiceConsent else { return }
                    clip.save(data, owner: owner, line: text)
                    Self.log.info("Ask checking clip prepared")
                }
            }
        }
        // No interruption monitor during the welcome. Only open input after playback.
        playback.play(audio) { [weak self] success in
            guard let self, self.valid(token), self.welcoming else { return }
            if !success { cache.clear() }
            self.welcoming = false
            self.listenAfterPlayback()
        }
    }

    private func valid(_ token: UUID) -> Bool {
        generation == token && !Task.isCancelled && owner != nil && model?.profile?.id == owner
            && model?.aiConsent == true && model?.voiceConsent == true
    }

    private func scheduleChecking(token: UUID) {
        guard replyVoice == .realtime, let owner, let cache = model?.askWelcomeCache?.checking else { return }
        checkingCue?.cancel()
        checkingCue = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard let self, self.valid(token), self.phase == .processing,
                  self.model?.profile?.preference?.voiceEnabled != false,
                  (self.remainingAskSeconds ?? 0) > 0,
                  let audio = cache.load(owner: owner, line: AskWelcomeCache.checkingLine) else { return }
            Self.log.info("Ask checking loaded locally")
            // The answer uses this same player, so it always takes priority.
            self.playback.play(audio) { success in
                if !success { cache.clear() }
            }
        }
    }

    func stop() {
        awaitingAskFollowUp = false
        retriedAskInput = false
        warmChecking?.cancel()
        warmChecking = nil
        checkingCue?.cancel()
        checkingCue = nil
        welcoming = false
        canUseKeyboard = false
        generation = UUID()
        work?.cancel()
        work = nil
        releaseMicrophone()
        finishAfterSave = false
        playback.stop()
        phase = .idle
        conflict = nil
        timeFragment = ""
        proposed = nil
        inferredTaskTime = nil
        appointment = nil
        alternatives = []
        dictatedAppointment = false
        listeningExpiry = nil
        suggestedMove = nil
        checkedPresence = false
        duplicateAppointment = false
        draft = SpokenDraft()
        askingForMore = false
        onGoodbye = nil
        sayingGoodbye = false
        onFinish = nil
    }

    func pause() {
        if resolvingConflict {
            endConflictTurn()
            phase = .paused
            return
        }
        if capturing && !transcript.isEmpty {
            recover("Dictation paused. Review your words below before sending.")
            return
        }
        let followUp = askingForMore
        let clarification = draft
        stop()
        askingForMore = followUp
        draft = clarification
        phase = .paused
    }

    func resume(onFinish: @escaping () -> Void) {
        guard phase == .paused else { return }
        self.onFinish = onFinish
        if resolvingConflict { phase = .idle; askAboutConflict(); return }
        listen()
    }

    private func fail(_ message: String) {
        let saved = draft
        let followUp = askingForMore
        stop()
        draft = saved
        askingForMore = followUp
        error = message
    }

    func interruptReply() {
        guard interruptible, valid(generation) else { return }
        generation = UUID()
        work?.cancel()
        playback.stop()
        releaseMicrophone()
        reply = ""
        listen()
    }

    // Never restart the microphone or replay a write just because the app returns.
    func backgrounded() {
        if phase == .toolExecution {
            unverified("Saving was interrupted. Check your schedule before trying again.")
        } else if resolvingConflict {
            endConflictTurn()
        } else if phase == .processing || capturing || phase == .assistantSpeaking || phase == .connecting {
            recover("Voice paused. Review your request or start listening again.")
        } else if phase == .closing {
            stop()
        }
    }

    func lostInput() {
        guard ![.toolExecution, .processing, .idle, .closing].contains(phase) else { return }
        if resolvingConflict { endConflictTurn(); return }
        recover("Audio was interrupted. Resume or edit your request below.")
    }

    private func recover(_ message: String) {
        let fragment = capturing || waitingForFinal || phase == .processing || phase == .toolExecution || phase == .idle ? transcript : ""
        recoveryText = [pending, fragment].compactMap { $0 }.joined(separator: " ").trimmingCharacters(in: .whitespaces)
        fail(message)
        canUseKeyboard = true
    }

    private func miss() {
        if resolvingConflict { endConflictTurn(); return }
        if finishAfterSave && transcript.isEmpty && !tasks.isEmpty { finishSession(); return }
        draft.misses += 1
        guard draft.misses < 2, !finishAfterSave else {
            recover("I couldn’t catch that. Edit your request below or try again.")
            return
        }
        let question = draft.question ?? (askingForMore ? "Anything else to add?" :
            askMode ? "Could you repeat your question?" : calendarOnly ? "Could you repeat the event?" : "Could you repeat the task?")
        generation = UUID()
        releaseMicrophone()
        phase = .processing
        let token = generation
        work = Task { await speak(question, token: token) }
    }

    private func planningFailed(_ failure: Error) {
        guard !stopIfLimited(failure) else { return }
        recover(failure is URLError ? "Connection lost. Edit or retry your request when online." : failure.localizedDescription)
    }

    private func unverified(_ message: String) {
        uncertain = true
        fail(message)
    }

    private func stopIfLimited(_ failure: Error) -> Bool {
        guard let message = (failure as? APIError)?.taskVoiceLimitMessage else { return false }
        limitReached = true
        // Saved tasks remain visible in the session list even if confirmation audio was denied.
        reply = ""
        fail(message)
        return true
    }

    // Give iOS time to relinquish the playback route before opening a fresh
    // recording session. A paused or closed conversation must stay closed.
    private func listenAfterPlayback() {
        guard askMode else { listen(); return }
        generation = UUID()
        let token = generation
        phase = .connecting
        work = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
            guard let self, self.valid(token), self.phase == .connecting else { return }
            self.listen()
        }
    }

    private func listen() {
        guard valid(generation) else { return }
        welcoming = false
        generation = UUID()
        let token = generation
        transcript = ""
        microphone = ""
        waitingForSound = false
        phase = .connecting
        if calendarOnly || askMode, let usage = model?.voiceUsage, usage.remainingSeconds == 0 {
            if resolvingConflict { endConflictTurn(); return }
            limitReached = true
            fail(calendarOnly ? "Voice minutes used up. You can still add an event manually in Calendar." : "You’ve used all \(usage.limitMinutes) voice minutes this month. You can still type your questions.")
            return
        }
        if model?.profile?.preference?.voiceEnabled == false {
            error = "Enable spoken replies in NexDo Settings to hear OpenAI."
        }
        armDeadline(token, milliseconds: 12_000)
        input.begin(preferPhone: preferPhone, shortAnswer: awaitingAskFollowUp || resolvingConflict || askingForMore || pending != nil) { [weak self] event in
            guard let self, self.valid(token) else { return }
            self.receive(event, token: token)
        }
    }

    // Switch only before dictation. Invalidate the old turn before closing its input.
    func switchMicrophone() {
        guard capturing, transcript.isEmpty, valid(generation) else { return }
        releaseMicrophone()
        reply = ""
        preferPhone.toggle()
        listen()
    }

    // A recognizer may end without words while iOS switches from playback
    // back to recording. Reopen without repeating the answer or request.
    private func retryAskInput(silence: Bool = false) -> Bool {
        guard askMode, !finishAfterSave, transcript.isEmpty, valid(generation),
              !limitReached, !needsSettings else { return false }
        // No-speech callbacks can repeat. Only retry within the original window.
        if silence, let expiry = listeningExpiry {
            if ContinuousClock.now >= expiry { askPresenceTimeout(); return true }
        } else {
            guard (awaitingAskFollowUp || phase == .connecting), !retriedAskInput else { return false }
            retriedAskInput = true
        }
        generation = UUID()
        let token = generation
        releaseMicrophone()
        phase = .connecting
        work = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
            guard let self, self.valid(token), self.phase == .connecting else { return }
            self.listen()
        }
        return true
    }

    private func askPresenceTimeout() {
        guard askMode, valid(generation), let model else { return }
        generation = UUID()
        let token = generation
        releaseMicrophone()
        listeningExpiry = nil
        if checkedPresence { finishSession(); return }
        checkedPresence = true
        retriedAskInput = false
        phase = .processing
        work = Task { await speak(AskReplyVoice.calendarCheckIn(model.profile?.name ?? ""), token: token) }
    }

    private func receive(_ event: TaskSpeechEvent, token: UUID) {
        switch event {
        case .waitingForSound:
            guard askMode, phase == .connecting else { return }
            waitingForSound = true
        case let .ready(input):
            guard phase == .connecting else { return }
            waitingForSound = false
            microphone = input
            phase = .listening
            Self.log.info("Microphone started")
            if resolvingConflict || askMode {
                let expiry = listeningExpiry ?? ContinuousClock.now.advanced(by: .seconds(checkedPresence ? 15 : 10))
                listeningExpiry = expiry
                armDeadline(token, after: ContinuousClock.now.duration(to: expiry))
            } else {
                armDeadline(token, milliseconds: 35_000)
            }
        case .activity:
            guard capturing else { return }
            if phase == .listening {
                Self.log.info("Detected microphone activity")
                phase = .userSpeaking
                if resolvingConflict { armDeadline(token, milliseconds: 15_000) }
                else if askMode { armDeadline(token, milliseconds: 35_000) }
                if !awaitingAskFollowUp { reply = "" }
            }
            if !transcript.isEmpty { waitForPause(token) }
        case .speechEnded:
            guard capturing else { return }
            // A brief pause after the first word can precede a longer task.
            // Keep the existing timer running instead of ending input early.
            if silence != nil { return }
            Self.log.info("Finishing task dictation after speech paused")
            submit()
        case let .words(text, final):
            guard capturing || waitingForFinal else { return }
            if resolvingConflict && final {
                if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { retryConflictCapture() }
                else { handleConflictReply(text) }
                return
            }
            if !text.isEmpty && transcript != text {
                reply = ""
                transcript = text
                if askMode && !waitingForFinal { armDeadline(token, milliseconds: 35_000) }
                if resolvingConflict && !waitingForFinal { armDeadline(token, milliseconds: 15_000) }
                if waitingForFinal {
                    if !final && !resolvingConflict { armDeadline(token, milliseconds: 700) }
                } else {
                    phase = .userSpeaking
                    waitForPause(token)
                }
            }
            if final {
                if transcript.isEmpty && retryAskInput(silence: true) { return }
                planTranscript()
            }
        case .unrecognized:
            guard capturing || waitingForFinal else { return }
            if resolvingConflict { retryConflictCapture(); return }
            if retryAskInput(silence: true) { return }
            if !waitingForFinal && !transcript.isEmpty && !resolvingConflict {
                recover("I caught part of that. Review your words below.")
                return
            }
            if !transcript.isEmpty && waitingForFinal { planTranscript() } else { miss() }
        case let .failed(message):
            guard capturing || waitingForFinal || phase == .connecting else { return }
            if resolvingConflict && !needsSettings { retryConflictCapture(); return }
            if resolvingConflict { endConflictTurn(); return }
            if !needsSettings && retryAskInput() { return }
            // A late recognizer error must not discard already displayed words.
            if waitingForFinal && (!transcript.isEmpty || (finishAfterSave && !tasks.isEmpty)) { planTranscript() }
            else {
                // A failed follow-up microphone must not erase the last answer.
                if !awaitingAskFollowUp { reply = "" }
                recover(message)
            }
        }
    }

    /// Only explicit submission after a failed capture may replace a spoken turn.
    func submitKeyboard(_ text: String, closeAfterSave: Bool = false, onFinish: @escaping () -> Void) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard phase == .idle, canUseKeyboard, !limitReached, valid(generation),
              !trimmed.isEmpty else { return }
        canUseKeyboard = false
        self.onFinish = onFinish
        finishAfterSave = closeAfterSave
        draft.misses = 0
        if !recoveryText.isEmpty && !(draft.field == .period && ["am", "pm"].contains(SpokenTurn(trimmed).phrase)) {
            draft = SpokenDraft()
        }
        recoveryText = ""
        transcript = trimmed
        waitingForFinal = true
        planTranscript(typed: true)
    }

    private func waitForPause(_ token: UUID) {
        let turn = SpokenTurn(transcript)
        let delay = turn.quickReply && !resolvingConflict ? 320 :
            turn.pauseMS(expectingAnswer: askingForMore || resolvingConflict || pending != nil,
                         timing: resolvingConflict ? .init() : .init(normal: 800))
        silence?.cancel()
        silence = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(delay)) } catch { return }
            guard let self, self.valid(token), self.capturing else { return }
            self.silence = nil
            self.submit()
        }
    }

    private func armDeadline(_ token: UUID, milliseconds: Int) {
        armDeadline(token, after: .milliseconds(milliseconds))
    }

    private func armDeadline(_ token: UUID, after duration: Duration) {
        deadline?.cancel()
        deadline = Task { [weak self] in
            do { try await Task.sleep(for: duration) } catch { return }
            guard let self, self.valid(token) else { return }
            self.deadline = nil
            if self.askMode && self.phase == .listening && self.transcript.isEmpty {
                self.askPresenceTimeout()
                return
            }
            if self.resolvingConflict {
                if self.waitingForFinal { self.retryConflictCapture() }
                else if self.capturing && self.phase == .listening { self.checkConflictPresence() }
                else if self.capturing { self.submit() }
                else { self.endConflictTurn() }
                return
            }
            if self.waitingForFinal { self.planTranscript() }
            else if self.capturing { self.submit() }
            else if self.phase == .connecting && !self.retryAskInput() { self.fail("The microphone didn’t start. Tap Try again.") }
        }
    }

    private func releaseMicrophone() {
        waitingForSound = false
        deadline?.cancel()
        deadline = nil
        silence?.cancel()
        silence = nil
        waitingForFinal = false
        input.cancel()
    }

    // Done flushes late recognition and waits for an in-flight plan/save.
    // Close remains the explicit way to discard an unfinished turn.
    func done() {
        if capturing {
            finishAfterSave = !askMode
            submit()
        } else if phase == .processing || phase == .toolExecution {
            finishAfterSave = !askMode
        }
    }

    private func submit() {
        guard capturing, valid(generation) else { return }
        silence?.cancel()
        silence = nil
        waitingForFinal = true
        phase = .processing
        // Prefer final words. If the recognizer never finalizes, use the
        // latest nonempty transcript once, without waiting out a long timeout.
        armDeadline(generation, milliseconds: resolvingConflict || transcript.isEmpty ? 4_000 : (SpokenTurn(transcript).quickReply ? 350 : 700))
        input.endAudio()
    }

    private func planTranscript(typed: Bool = false) {
        guard capturing || waitingForFinal, valid(generation), let model else { return }
        // Never approve an overlap from partial words, an error or a timeout.
        if resolvingConflict { endConflictTurn(); return }
        if askMode && transcript.isEmpty && !typed && retryAskInput(silence: true) { return }
        let afterCheckIn = askMode && checkedPresence
        if askMode {
            checkedPresence = false
            listeningExpiry = nil
            retriedAskInput = false
        }
        if calendarOnly { dictatedAppointment = !typed }
        let command = SpokenTurn(transcript)
        guard !command.phrase.isEmpty, !command.unfinished else {
            if typed { recover("Please finish your request before sending.") }
            else {
                if draft.misses == 0 && command.phrase.contains(" ") {
                    let prompt = command.phrase.hasSuffix(" at") ? "What time?" : "Please finish your thought."
                    if draft.clarify(transcript, question: prompt) {
                        draft.misses = 0
                        transcript = ""
                    }
                }
                miss()
            }
            return
        }
        turnStarted = Date()
        phase = .processing
        generation = UUID()
        releaseMicrophone()
        let token = generation
        let text = transcript
        reply = ""
        error = nil
        let followUp = askingForMore
        askingForMore = false
        work = Task {
            guard valid(token) else { return }
            if afterCheckIn && ["yes", "yes please", "here", "im here", "yes im here", "yes i am", "hello"].contains(command.phrase) {
                await speak("What would you like to ask?", token: token)
                return
            }
            if afterCheckIn && ["no", "no thanks"].contains(command.phrase) {
                await speakFarewell(model: model, token: token)
                return
            }
            let signOff = askMode ? command.endsAskSession : command.endsSession
            if signOff || (followUp && TaskFollowUpAnswer(text) == .decline) {
                draft = SpokenDraft()
                await speakFarewell(model: model, token: token)
                return
            }
            if ["stop talking", "stop", "wait", "pause", "hold on", "one moment", "correction"].contains(command.phrase) {
                askingForMore = followUp
                listen()
                return
            }
            if let recap = memory.recall(command), !(askMode && command.recall) {
                askingForMore = followUp
                await speak(recap, token: token, spoken: String(recap.prefix(450)))
                return
            }
            if !askMode && (command.recall || command.undo) {
                askingForMore = followUp
                let response = command.undo ? "Tap Undo to review before removing it." : lastReceipt
                await speak(lastReceipt == nil ? "Nothing has been saved in this session." : response ?? "", token: token)
                return
            }
            if calendarOnly {
                await planAppointment(text, model: model, token: token)
                return
            }
            if askMode {
                if ["yes", "yes please", "apply", "apply plan", "apply the plan", "confirm", "approve", "no", "reject", "keep current plan", "keep my current plan"].contains(command.phrase) {
                    await speak("Please review any proposed changes on screen.", token: token, closing: model.turn?.confirmation != nil)
                    return
                }
                let question = [pending, text].compactMap { $0 }.joined(separator: " ")
                if !typed { scheduleChecking(token: token) }
                let answered = await model.ask(question, fromVoice: true)
                guard valid(token) else { return }
                checkingCue?.cancel()
                checkingCue = nil
                guard answered, let turn = model.turn else {
                    if valid(token) { recover("NexDo couldn’t answer. Please retry your question.") }
                    return
                }
                guard valid(token) else { return }
                // Return proposals to AskResponseView for explicit review. Never
                // turn a spoken follow-up into automatic approval.
                finishAfterSave = false
                awaitingAskFollowUp = turn.confirmation == nil
                retriedAskInput = false
                draft = SpokenDraft()
                let answer = turn.spoken.isEmpty ? turn.visual.summary : turn.spoken
                if turn.confirmation == nil {
                    memory.remember(answer, id: UUID().uuidString)
                }
                await speak(answer, token: token, closing: turn.confirmation != nil)
                return
            }
            switch TaskFollowUpAnswer(text) {
            case .next,
                 .accept where followUp:
                draft = SpokenDraft()
                finishAfterSave = false
                await speak("Of course. What would you like to add?", token: token)
                return
            default:
                break
            }
            Self.log.info("Submitting recognized task")
            do {
                let plan = try await model.spokenTaskPlan(text, pending: pending, last: tasks.last)
                guard valid(token) else { return }
                switch plan.action {
                case .finish:
                    if tasks.isEmpty { finishSession() }
                    else { await speak(AskReplyVoice.taskFarewell(model.profile?.name ?? ""), token: token, closing: true) }
                case .clarify:
                    finishAfterSave = false
                    let prompt = plan.question ?? "What would you like to add?"
                    if plan.resetPending == true {
                        let misses = draft.misses + 1
                        draft = SpokenDraft()
                        draft.misses = misses
                        if misses >= 2 { recover("Please edit your task below.") }
                        else { await speak(prompt, token: token) }
                    } else if draft.clarify(text, question: prompt) {
                        await speak(prompt, token: token)
                    } else { recover("Please edit your task below.") }
                case .create, .correct:
                    let mutation = try plan.mutation(lastID: tasks.last?.id)
                    taskCallID = UUID()
                    await save(mutation, token: token)
                }
            } catch {
                if valid(token) { planningFailed(error) }
            }
        }
    }

    private func speakFarewell(model: AppModel, token: UUID) async {
        sayingGoodbye = askMode
        let goodbye = askMode ? AskReplyVoice.farewell(model.profile?.name ?? "") : AskReplyVoice.taskFarewell(model.profile?.name ?? "")
        await speak(goodbye, token: token, closing: true)
    }

    private func planAppointment(_ text: String, model: AppModel, token: UUID) async {
        if pending == nil, case .decline = TaskFollowUpAnswer(text) {
            await speakFarewell(model: model, token: token)
            return
        }
        do {
            let plan = try await model.spokenCalendarPlan(text, pending: pending)
            guard valid(token) else { return }
            switch plan.action {
            case .finish: await speakFarewell(model: model, token: token)
            case .clarify:
                finishAfterSave = false
                let prompt = plan.question ?? "What date and start time should I use?"
                guard draft.clarify(text, question: prompt) else { recover("Please edit your event below."); return }
                await speak(prompt, token: token)
            case .review:
                let event = try plan.appointment()
                appointmentCallID = UUID()
                saveAppointment(event, overridingConflict: false)
            }
        } catch {
            if valid(token) { planningFailed(error) }
        }
    }

    // Leave the draft and its idempotency key intact if audio fails or a button
    // wins the race with recognition. Stale audio callbacks cannot confirm it.
    private func endConflictTurn() {
        generation = UUID()
        work?.cancel()
        playback.stop()
        releaseMicrophone()
        phase = .idle
        transcript = ""
        reply = ""
        finishAfterSave = false
    }

    // iOS may end recognition early with no speech. Reopen without
    // restarting the silence clock. A partial transcript never authorizes a save.
    private func retryConflictCapture() {
        let heardWords = !transcript.isEmpty
        endConflictTurn()
        if !heardWords, let expiry = listeningExpiry, ContinuousClock.now < expiry {
            let token = generation
            phase = .connecting
            work = Task { [weak self] in
                do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
                guard let self, self.valid(token), self.phase == .connecting else { return }
                if ContinuousClock.now >= expiry { self.checkConflictPresence() }
                else { self.listen() }
            }
        } else if heardWords {
            repeatedConflictPrompt = true
            askAboutConflict()
        } else {
            checkConflictPresence()
        }
    }

    private func checkConflictPresence() {
        endConflictTurn()
        inferredTaskTime = nil
        suggestedMove = nil
        guard !checkedPresence, let model else { return }
        checkedPresence = true
        playConflictPrompt(AskReplyVoice.calendarCheckIn(model.profile?.name ?? ""), model: model)
    }

    private func askAboutConflict() {
        checkedPresence = false
        suggestedMove = nil
        if proposed != nil {
            inferredTaskTime = nil
            let times = alternatives.compactMap(ServerDate.parse).map {
                SpokenTaskConfirmation.when($0, timeZone: model?.profile?.timeZone ?? TimeZone.current.identifier)
            }
            let question: String
            if times.isEmpty { question = Self.timeQuestion }
            else {
                let choice = times.count == 1 ? "first" : "first or second"
                question = "Could we move it to " + times.joined(separator: " or ") +
                    "? Say \(choice), or give me another due date and time."
            }
            promptForTaskTime(question, explain: true)
            return
        }
        guard calendarConflict, valid(generation), dictatedAppointment,
              let model, model.profile?.preference?.voiceEnabled != false,
              AppVoice.volume > 0 else { phase = .idle; return }
        let times = alternatives.compactMap(ServerDate.parse).map {
            SpokenTaskConfirmation.when($0, timeZone: model.profile?.timeZone ?? TimeZone.current.identifier)
        }
        let options: String
        if times.isEmpty {
            options = repeatedConflictPrompt ? CalendarConflictChoice.retry : CalendarConflictChoice.prompt
        } else {
            let choice = times.count == 1 ? "Say first" : "Say first or second"
            options = "That time conflicts. Could we move it to " + times.joined(separator: " or ") +
                "? " + choice + ", give another time with AM or PM, say save anyway, or cancel."
        }
        let prompt = duplicateAppointment
            ? CalendarConflictChoice.duplicatePrompt(times: times, retry: repeatedConflictPrompt)
            : options
        playConflictPrompt(prompt, model: model)
    }

    private func playConflictPrompt(_ prompt: String, model: AppModel) {
        let token = generation
        if resolvingConflict {
            listeningExpiry = nil
            if calendarConflict || checkedPresence { reply = prompt }
        }
        phase = .assistantSpeaking
        work = Task { [self] in
            do {
                let audio = try await model.spokenTaskAudio(for: prompt)
                guard valid(token) else { return }
                playback.play(audio) { [weak self] finished in
                    guard let self, self.valid(token) else { return }
                    guard finished, AppVoice.volume > 0,
                          self.model?.profile?.preference?.voiceEnabled != false else {
                        self.endConflictTurn()
                        return
                    }
                    self.listen()
                }
            } catch {
                if valid(token) { endConflictTurn() }
            }
        }
    }

    func chooseAlternative(_ index: Int, minutes: Int? = nil) {
        guard calendarConflict, alternatives.indices.contains(index),
              let revised = appointment?.moving(to: alternatives[index], minutes: minutes) else { return }
        saveRevisedAppointment(revised)
    }

    private func saveRevisedAppointment(_ revised: SpokenCalendarPlan.Appointment) {
        endConflictTurn()
        suggestedMove = nil
        appointmentCallID = UUID()
        saveAppointment(revised, overridingConflict: false)
    }

    private func handleConflictReply(_ words: String) {
        let phrase = SpokenTurn(words).phrase
        if checkedPresence && ["yes", "yes i am", "here", "im here", "yes im here", "hello", "no", "yes please", "confirm", "save it"].contains(phrase) {
            endConflictTurn()
            repeatedConflictPrompt = false
            askAboutConflict()
            return
        }
        checkedPresence = false
        if proposed != nil { handleTaskTime(words); return }
        if let move = suggestedMove, ["yes", "yes please", "confirm", "save it"].contains(phrase) {
            saveRevisedAppointment(move)
            return
        }
        if suggestedMove != nil && phrase == "no" {
            endConflictTurn()
            askAboutConflict()
            return
        }
        if let choice = SpokenTurn(words).option(count: alternatives.count) {
            chooseAlternative(choice.index, minutes: choice.minutes)
            return
        }
        if let zone = TimeZone(identifier: model?.profile?.timeZone ?? TimeZone.current.identifier),
           let revised = appointment?.movingAfterDuplicate(words, in: zone) {
            saveRevisedAppointment(revised)
            return
        }
        switch CalendarConflictChoice(words) {
        case .save where !duplicateAppointment: confirmAppointment()
        case .cancel: finishSession()
        case .dictateAgain:
            endConflictTurn()
            appointment = nil
            duplicateAppointment = false
            alternatives = []
            conflict = nil
            draft = SpokenDraft()
            listen()
        case .save:
            endConflictTurn()
            askAboutConflict()
        case .unclear:
            interpretCalendarReply(words)
        }
    }

    // GPT interprets conversational times. Keep the original event details
    // and require confirmation before acting on a model-inferred time.
    private func interpretCalendarReply(_ words: String) {
        guard let event = appointment, let model else { return }
        endConflictTurn()
        suggestedMove = nil
        let token = generation
        phase = .processing
        let context = "New event: \(event.title), \(event.startAt) to \(event.endAt). Start conflicts. " +
            "Alternative start times in order: \(alternatives.joined(separator: ", ")). What new time should I use?"
        work = Task {
            guard valid(token) else { return }
            let plan = try? await model.spokenCalendarPlan(words, pending: context)
            guard valid(token), calendarConflict else { return }
            let zone = TimeZone(identifier: model.profile?.timeZone ?? "") ?? .current
            if let plan, let candidate = try? plan.appointment(),
               ServerDate.parse(candidate.startAt) != ServerDate.parse(event.startAt),
               let move = event.moving(to: candidate.startAt), let range = move.displayRange(in: zone) {
                suggestedMove = move
                playConflictPrompt("Should I save this event for \(range)? Say yes or give another time.", model: model)
            } else {
                repeatedConflictPrompt = true
                askAboutConflict()
            }
        }
    }

    func retryCalendarTime() {
        guard calendarConflict, phase == .idle else { return }
        dictatedAppointment = true
        repeatedConflictPrompt = false
        askAboutConflict()
    }

    func confirmAppointment() {
        guard !duplicateAppointment else { return }
        if calendarConflict { endConflictTurn() }
        guard calendarOnly, phase == .idle, conflict != nil, let event = appointment else { return }
        saveAppointment(event, overridingConflict: true)
    }

    private func saveAppointment(_ event: SpokenCalendarPlan.Appointment, overridingConflict: Bool) {
        guard valid(generation), let executor, let model else { return }
        var input = event
        duplicateAppointment = false
        alternatives = []
        if overridingConflict { input.allowScheduleConflict = true }
        let token = generation
        phase = .toolExecution
        conflict = nil
        appointment = nil
        work = Task {
            guard valid(token) else { return }
            struct Result: Decodable {
                let success: Bool
                let event: CalendarEvent?
                let alternatives: [String]?
                let duplicate: Bool?
                let requiresConfirmation: Bool?
                let uncertain: Bool?
                let warnings: [String]?
                let error: String?
            }
            do {
                let data = try await executor.execute(name: "create_calendar_event", arguments: JSONEncoder().encode(input),
                                                      sessionID: sessionID, callID: appointmentCallID.uuidString)
                guard valid(token) else { return }
                let result = try JSONDecoder().decode(Result.self, from: data)
                if result.uncertain == true { throw APIError.invalidResponse }
                if result.duplicate == true || result.requiresConfirmation == true {
                    let zone = TimeZone(identifier: model.profile?.timeZone ?? "") ?? .current
                    let start = ServerDate.parse(event.startAt)
                    let offered = Set((result.alternatives ?? []).compactMap(ServerDate.parse))
                        .filter { $0 > Date() && $0 != start && $0 >= (model.focusSession?.endsAt ?? .distantPast) }
                        .sorted().prefix(2)
                    var choices = offered.map { ISO8601DateFormatter().string(from: $0) }
                    if input.allowScheduleConflict != true,
                       let window = NearbyCalendarTimes(event, zone: zone),
                       let start, !offered.contains(where: { abs($0.timeIntervalSince(start)) <= 5400 }) {
                        let lookup = try? await executor.execute(name: "get_schedule",
                            arguments: JSONEncoder().encode(window.arguments), sessionID: sessionID, callID: UUID().uuidString)
                        guard valid(token) else { return }
                        if let lookup {
                            let nearby = window.suggestions(lookup, focusUntil: model.focusSession?.endsAt)
                            if !nearby.isEmpty { choices = nearby }
                        }
                    }
                    finishAfterSave = false
                    duplicateAppointment = result.duplicate == true
                    conflict = duplicateAppointment
                        ? "This event already exists. Choose a different time or cancel."
                        : (result.warnings?.joined(separator: "\n") ?? "This time overlaps your schedule.")
                    alternatives = choices
                    appointment = event
                    phase = .idle
                    repeatedConflictPrompt = false
                    if duplicateAppointment || input.allowScheduleConflict != true { askAboutConflict() }
                    return
                }
                guard result.success else { recover(result.error ?? "No event was saved. Try again."); return }
                model.calendarDidChange()
                // Read back the write without ever replaying the creation request.
                guard let saved = result.event, !saved.id.isEmpty,
                      let start = ServerDate.parse(event.startAt), let end = ServerDate.parse(event.endAt)
                else { throw APIError.invalidResponse }
                let dates = CalendarDates(timeZone: model.profile?.timeZone ?? TimeZone.current.identifier)
                let agenda = try await model.calendarAgenda(from: dates.key(start), days: 1)
                guard valid(token) else { return }
                let matches = agenda.events.filter {
                    $0.title == event.title && ServerDate.parse($0.startAt) == start && ServerDate.parse($0.endAt) == end
                }
                guard matches.count == 1, matches.first?.id == saved.id else {
                    unverified(matches.count > 1 ? "Multiple matching events found. Check Calendar before adding another." :
                         "I couldn’t verify the event in Calendar. Check your schedule before trying again.")
                    return
                }
                draft = SpokenDraft()
                lastEvent = saved
                askingForMore = true
                lastReceipt = "Added “\(event.title)” to Calendar."
                if let warnings = result.warnings, !warnings.isEmpty { error = warnings.joined(separator: "\n") }
                if finishAfterSave && error == nil { finishSession(); return }
                let zone = TimeZone(identifier: model.profile?.timeZone ?? "") ?? .current
                let range = event.displayRange(in: zone).map { "\n" + $0 } ?? ""
                memory.remember((lastReceipt ?? "") + range, id: saved.id)
                await speak("Added “\(event.title)” to Calendar.\(range)", token: token,
                            spoken: "Event saved. Anything else to add?")
            } catch {
                if valid(token) { unverified("I couldn’t confirm the save. Check Calendar before trying again.") }
            }
        }
    }

    private func finishSession() {
        let finish = onFinish
        if sayingGoodbye { onGoodbye?() }
        stop()
        finish?()
    }

    private func promptForTaskTime(_ question: String, explain: Bool = false) {
        guard proposed != nil, valid(generation), let model else { return }
        conflict = taskWarning + " " + question
        phase = .idle
        guard model.profile?.preference?.voiceEnabled != false, AppVoice.volume > 0 else { return }
        // Never send task details or arbitrary server warnings to the voice renderer.
        playConflictPrompt(explain ? Self.overlap + " " + question : question, model: model)
    }

    func retryTaskTime() {
        guard proposed != nil, phase == .idle, valid(generation) else { return }
        timeFragment = ""
        listeningExpiry = nil
        checkedPresence = false
        inferredTaskTime = nil
        listen()
    }

    func chooseTaskAlternative(_ index: Int) {
        guard alternatives.indices.contains(index), proposed != nil else { return }
        rescheduleTask(at: alternatives[index])
    }

    private func rescheduleTask(at instant: String) {
        guard let original = proposed, valid(generation) else { return }
        endConflictTurn()
        guard let date = ServerDate.parse(instant), date > Date(),
              date != original.scheduledAt.flatMap(ServerDate.parse) else {
            promptForTaskTime("Please say a different future time.")
            return
        }
        let revised = SpokenTaskPlan.Mutation(title: original.title, durationMin: original.durationMin,
                                              scheduledAt: instant, taskId: original.taskId)
        proposed = nil
        conflict = nil
        inferredTaskTime = nil
        alternatives = []
        timeFragment = ""
        taskCallID = UUID()
        let token = generation
        phase = .toolExecution
        work = Task { await save(revised, token: token) }
    }

    private func handleTaskTime(_ words: String) {
        guard let original = proposed, valid(generation), let model else { return }
        endConflictTurn()
        let answer = words.trimmingCharacters(in: .whitespacesAndNewlines)
        let turn = SpokenTurn(answer)
        if let inferred = inferredTaskTime {
            inferredTaskTime = nil
            if ["yes", "yes please", "confirm", "save it"].contains(turn.phrase) {
                rescheduleTask(at: inferred)
                return
            }
            if turn.phrase == "no" { askAboutConflict(); return }
        }
        if let choice = turn.option(count: alternatives.count), choice.minutes == nil {
            chooseTaskAlternative(choice.index)
            return
        }
        let zone = TimeZone(identifier: model.profile?.timeZone ?? "") ?? .current
        if timeFragment.isEmpty, let start = original.scheduledAt.flatMap(ServerDate.parse),
           let date = NearbyCalendarTimes.clockReply(answer, original: start, zone: zone) {
            rescheduleTask(at: ISO8601DateFormatter().string(from: date))
            return
        }
        switch CalendarConflictChoice(answer) {
        case .cancel: finishSession(); return
        case .save:
            promptForTaskTime("Tap Save anyway to keep this time, or say a new date and time.")
            return
        case .dictateAgain:
            timeFragment = ""
            promptForTaskTime(Self.timeQuestion)
            return
        case .unclear: break
        }
        if SpokenTurn(answer).endsSession { finishSession(); return }
        guard !answer.isEmpty else { return }
        let text = [timeFragment, answer].filter { !$0.isEmpty }.joined(separator: " ")
        timeFragment = ""
        guard text.count <= 1000 else { promptForTaskTime(Self.timeQuestion); return }
        // A missing time must never take the normal quick-add default of now + 1 minute.
        let hasDay = text.range(of: #"(?i)\b(today|tomorrow|tonight|mon(day)?|tue(sday)?|wed(nesday)?|thu(rsday)?|fri(day)?|sat(urday)?|sun(day)?|jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|jun(e)?|jul(y)?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?|\d{1,2}/\d{1,2}|\d{1,2}(st|nd|rd|th))\b"#, options: .regularExpression) != nil
        let hasClock = text.range(of: #"(?i)(?:\b(?:noon|midnight|midday)\b|(?:\d|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(?:[ap]\.?\s*m\b|(?:in the )?(?:morning|afternoon|evening)\b)|\b(?:00|1[3-9]|2[0-3]):[0-5]\d\b)"#, options: .regularExpression) != nil
        guard !SpokenTurn(answer).unfinished || !hasClock else {
            promptForTaskTime(Self.timeQuestion)
            return
        }
        let conversational = !hasDay && text.range(of: #"(?i)\b(later|earlier|after|before|instead|push|shift|move|delay|option|minutes?|hours?)\b"#, options: .regularExpression) != nil
        guard (hasDay && hasClock) || conversational else {
            if hasDay || hasClock { timeFragment = text }
            promptForTaskTime(hasDay ? "What time, including A M or P M?" : hasClock ? "Which day?" : Self.timeQuestion)
            return
        }
        let token = generation
        turnStarted = Date()
        phase = .processing
        work = Task {
            do {
                // Parse the time with the authenticated planner, never bind to a previous save.
                var context = "Add a task to " + original.title
                if conversational, let start = original.scheduledAt {
                    context += ". Requested time: \(start). Conflict. Alternatives: \(alternatives.joined(separator: ", ")). What new time?"
                }
                let plan = try await model.spokenTaskPlan(text, pending: context, last: nil)
                guard valid(token) else { return }
                if plan.action == .finish { finishSession(); return }
                guard plan.action == .create, let raw = plan.scheduledAt,
                      plan.title?.localizedCaseInsensitiveCompare(original.title) == .orderedSame,
                      let date = ServerDate.parse(raw), date > Date(),
                      date != original.scheduledAt.flatMap(ServerDate.parse) else {
                    promptForTaskTime("Please say a different future date and time, including A M or P M.")
                    return
                }
                if conversational {
                    inferredTaskTime = raw
                    let when = SpokenTaskConfirmation.when(date, timeZone: zone.identifier)
                    promptForTaskTime("Should I schedule it for \(when)? Say yes or give another time.")
                } else {
                    rescheduleTask(at: raw)
                }
            } catch {
                guard valid(token), !stopIfLimited(error) else { return }
                endConflictTurn()
                conflict = "I couldn’t verify that time. Nothing was saved. Please try another date and time."
            }
        }
    }

    func confirmConflict() {
        guard var input = proposed, valid(generation), phase != .processing else { return }
        endConflictTurn()
        timeFragment = ""
        proposed = nil
        conflict = nil
        alternatives = []
        inferredTaskTime = nil
        input.allowScheduleConflict = true
        let token = generation
        phase = .toolExecution
        work = Task { await save(input, token: token) }
    }

    private func save(_ input: SpokenTaskPlan.Mutation, token: UUID) async {
        guard valid(token), let executor, let model else { return }
        phase = .toolExecution
        struct Result: Decodable {
            let success: Bool
            let task: NexdoTask?
            let uncertain: Bool?
            let requiresConfirmation: Bool?
            let warnings: [String]?
            let error: String?
        }
        do {
            let data = try await executor.execute(name: input.tool, arguments: JSONEncoder().encode(input),
                                                  sessionID: sessionID, callID: taskCallID.uuidString)
            guard valid(token) else { return }
            let result = try JSONDecoder().decode(Result.self, from: data)
            if result.uncertain == true { throw APIError.invalidResponse }
            if result.requiresConfirmation == true {
                finishAfterSave = false
                alternatives = []
                let zone = TimeZone(identifier: model.profile?.timeZone ?? "") ?? .current
                if let start = input.scheduledAt.flatMap(ServerDate.parse),
                   let window = NearbyCalendarTimes(start: start, end: start.addingTimeInterval(Double(input.durationMin) * 60), zone: zone) {
                    let lookup = try? await executor.execute(name: "get_schedule",
                        arguments: JSONEncoder().encode(window.arguments), sessionID: sessionID, callID: UUID().uuidString)
                    guard valid(token) else { return }
                    if let lookup { alternatives = window.suggestions(lookup, focusUntil: model.focusSession?.endsAt) }
                }
                proposed = input
                let warning = result.warnings?.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                taskWarning = warning.isEmpty ? Self.overlap : warning
                timeFragment = ""
                transcript = ""
                draft = SpokenDraft()
                askAboutConflict()
                return
            }
            guard result.success else {
                recover(result.error ?? "No task was saved. Please check the task and try again.")
                return
            }
            guard let task = result.task, !task.id.isEmpty, task.title == input.title,
                  task.durationMin == input.durationMin, input.taskId == nil || task.id == input.taskId,
                  input.scheduledAt == nil || task.startAt.flatMap(ServerDate.parse) == input.scheduledAt.flatMap(ServerDate.parse)
            else { throw APIError.invalidResponse }
            draft = SpokenDraft()
            lastReceipt = "I saved “\(task.title)”."
            tasks.removeAll { $0.id == task.id }
            tasks.append(task)
            Self.log.info("Voice task save confirmed")
            let date = task.startAt.flatMap(ServerDate.parse)
            let zone = model.profile?.timeZone ?? TimeZone.current.identifier
            model.taskQuery.revealCreatedTask(scheduledAt: date, timeZone: zone)
            if finishAfterSave { finishSession(); return }
            let when = date.map { " for " + SpokenTaskConfirmation.when($0, timeZone: zone) } ?? ""
            let verb = input.taskId == nil ? "added" : "updated"
            if let warnings = result.warnings, !warnings.isEmpty { self.error = warnings.joined(separator: "\n") }
            askingForMore = true
            // Keep the full details visible. The spoken line contains no task data.
            memory.remember("“\(task.title)”\(when).", id: task.id)
            let spoken = input.taskId == nil ? "Saved. Anything else to add?" : "Updated. Anything else to add?"
            await speak("I’ve \(verb) “\(task.title)”\(when). Anything else to add?", token: token, spoken: spoken)
        } catch {
            if valid(token) { unverified("I couldn’t confirm the save. Check Tasks before trying again.") }
        }
    }

    #if os(iOS)
    // Opt-in prototype. No hands-free override of conflicts, approval or farewell.
    private func monitorInterruption(_ output: String, token: UUID) {
        guard valid(token), playback.monitoring, interruptible,
              let mic = input as? DeviceTaskSpeechInput else { return }
        mic.begin(preferPhone: true, shortAnswer: true, monitoring: true) { [weak self, weak mic] event in
            guard let self, let mic, self.valid(token) else { return }
            if self.capturing || self.waitingForFinal {
                self.receive(event, token: token)
                return
            }
            guard self.interruptible, self.playback.monitoring,
                  case let .words(words, _) = event, SpokenTurn(words).interrupts(output) else { return }
            self.playback.interruptKeepingInput()
            self.prefetch.cancel()
            mic.takeSession()
            self.transcript = ""
            self.reply = ""
            self.microphone = "iPhone mic"
            self.phase = .userSpeaking
            self.armDeadline(token, milliseconds: 35_000)
            self.receive(event, token: token)
        }
    }
    #endif

    private func speak(_ message: String, token: UUID, spoken: String? = nil, closing: Bool = false, chunk: Int = 0) async {
        guard valid(token), let model else { return }
        if phase == .processing || phase == .toolExecution {
            let elapsed = Int(Date().timeIntervalSince(turnStarted) * 1000)
            Self.log.info("Voice feedback after \(elapsed, privacy: .public) ms")
        }
        reply = message
        phase = closing ? .closing : .assistantSpeaking
        guard model.profile?.preference?.voiceEnabled != false else {
            if closing { showFarewellThenClose(token) } else { listen() }
            return
        }
        do {
            let parts = askMode ? SpeechText.chunks(message) : [spoken ?? message]
            guard parts.indices.contains(chunk) else { throw APIError.invalidResponse }
            let audio: Data
            if askMode && replyVoice.forReply(message) == .standard {
                if let ready = try await prefetch.take(parts[chunk]) { audio = ready }
                else if valid(token) { audio = try await model.speechAudio(for: parts[chunk]) }
                else { return }
            }
            else {
                // Server checks consent, text policy and monthly allowance before
                // generating Marin audio. No client credential or raw audio upload.
                let line = closing ? AskReplyVoice.warmFarewell(parts[chunk], name: model.profile?.name ?? "") : parts[chunk]
                audio = try await model.spokenTaskAudio(for: line)
                if askMode { Self.log.info("Ask AI Realtime reply received") }
            }
            guard valid(token) else { return }
            #if os(iOS)
            playback.requestEchoControl = !closing && preferPhone && UserDefaults.standard.bool(forKey: "voice.interruptOnSpeech")
            #endif
            if chunk == 0 && !closing && !transcript.isEmpty {
                let latency = Int(Date().timeIntervalSince(turnStarted) * 1000)
                Self.log.info("Voice audio ready after \(latency, privacy: .public) ms")
            }
            playback.play(audio) { [weak self] success in
                guard let self, self.valid(token), self.phase == (closing ? .closing : .assistantSpeaking) else { return }
                self.input.cancel()
                if !success { self.prefetch.cancel() }
                if success && chunk + 1 < parts.count {
                    self.work = Task { await self.speak(message, token: token, closing: closing, chunk: chunk + 1) }
                    return
                }
                if closing {
                    if success {
                        if self.askMode { Self.log.info("Ask AI closing reply finished, dismissing voice") }
                        else { Self.log.info("Task farewell playback finished") }
                        self.finishSession()
                    } else { self.showFarewellThenClose(token) }
                    return
                }
                if !success { self.error = "OpenAI audio couldn’t play. Your reply is shown below." }
                self.listenAfterPlayback()
            }
            if askMode && chunk + 1 < parts.count {
                prefetch.prepare(parts[chunk + 1], remaining: { [weak self] in
                    guard let self, self.generation == token else { return nil }
                    return self.playback.remaining
                }, fetch: { [weak model] in
                    guard let model else { throw CancellationError() }
                    return try await model.speechAudio(for: $0, ahead: true)
                })
            }
            #if os(iOS)
            monitorInterruption(parts[chunk], token: token)
            #endif
        } catch {
            guard valid(token) else { return }
            if closing && askMode { showFarewellThenClose(token); return }
            guard !stopIfLimited(error) else { return }
            if closing { showFarewellThenClose(token); return }
            self.error = "OpenAI audio is unavailable. Your reply is shown below."
            listen()
        }
    }

    // Give the user time to read the sign-off if spoken replies are off or audio fails.
    private func showFarewellThenClose(_ token: UUID) {
        work = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(1400)) } catch { return }
            guard let self, self.valid(token) else { return }
            self.finishSession()
        }
    }
}

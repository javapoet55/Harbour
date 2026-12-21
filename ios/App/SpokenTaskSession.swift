import AVFoundation
import Combine
import Speech

/// Capture one utterance at a time. Raw audio stays on this phone and the
/// microphone is released before the app can play its own OpenAI reply.
@MainActor
final class SpokenTaskSession: ObservableObject {
    @Published private(set) var phase = VoicePhase.idle
    @Published private(set) var transcript = ""
    @Published private(set) var reply = ""
    @Published private(set) var error: String?
    @Published private(set) var limitReached = false
    @Published private(set) var needsSettings = false
    @Published private(set) var tasks: [NexdoTask] = []
    @Published private(set) var conflict: String?
    private weak var model: AppModel?
    private var owner: String?
    private var executor: VoiceToolExecutor?
    private let sessionID = UUID()
    private var generation = UUID()
    private let playback = VoicePlayback()
    private var recognizer: SFSpeechRecognizer?
    private var recognition: SFSpeechRecognitionTask?
    private var engine: AVAudioEngine?
    private var silence: Task<Void, Never>?
    private var work: Task<Void, Never>?
    private var welcome = SpokenTaskWelcome()
    private var pending: String?
    private var proposed: SpokenTaskPlan.Mutation?
    private var onFinish: (() -> Void)?

    var capturing: Bool { phase == .listening || phase == .userSpeaking }
    var status: String {
        if limitReached { return "Voice limit reached" }
        if conflict != nil { return "Schedule conflict" }
        switch phase {
        case .connecting: return "Preparing microphone…"
        case .listening, .userSpeaking: return "Listening…"
        case .processing: return "Understanding…"
        case .toolExecution: return "Saving task…"
        case .assistantSpeaking: return "OpenAI reply…"
        case .paused: return "Muted"
        default: return error == nil ? "Ready" : "Voice paused"
        }
    }

    func start(model: AppModel, executor: VoiceToolExecutor, onFinish: @escaping () -> Void) async {
        guard phase == .idle, !limitReached, model.aiConsent, model.voiceConsent, let owner = model.profile?.id else { return }
        self.model = model
        self.owner = owner
        self.executor = executor
        self.onFinish = onFinish
        error = nil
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
        let authorized = await Self.authorizeSpeech()
        guard valid(token) else { return }
        guard authorized else {
            needsSettings = true
            fail("Allow Speech Recognition for NexDo in Settings to dictate tasks.")
            return
        }
        guard let recognizer = SFSpeechRecognizer(locale: Locale.current), recognizer.supportsOnDeviceRecognition else {
            fail("On-device speech recognition is unavailable for this language. Check your iPhone’s Dictation language in Settings.")
            return
        }
        self.recognizer = recognizer
        guard let greeting = welcome.take(profileName: model.profile?.name ?? "") else {
            listen()
            return
        }
        // Use the same playback barrier as confirmations. Never transcribe our own greeting.
        work = Task { await speak(greeting, token: token) }
    }

    private nonisolated static func authorizeSpeech() async -> Bool {
        await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0 == .authorized) }
        }
    }
    private func valid(_ token: UUID) -> Bool {
        generation == token && !Task.isCancelled && owner != nil && model?.profile?.id == owner
            && model?.aiConsent == true && model?.voiceConsent == true
    }

    func stop() {
        generation = UUID()
        work?.cancel()
        work = nil
        releaseMicrophone()
        playback.stop()
        phase = .idle
        conflict = nil
        proposed = nil
        pending = nil
        onFinish = nil
    }

    func pause() {
        stop()
        phase = .paused
    }

    func resume(onFinish: @escaping () -> Void) {
        guard phase == .paused else { return }
        self.onFinish = onFinish
        listen()
    }

    private func fail(_ message: String) {
        stop()
        error = message
    }

    private func stopIfLimited(_ failure: Error) -> Bool {
        guard let message = (failure as? APIError)?.taskVoiceLimitMessage else { return false }
        limitReached = true
        // Saved tasks remain visible in the session list even if confirmation audio was denied.
        reply = ""
        fail(message)
        return true
    }

    private func listen() {
        guard valid(generation), let recognizer, recognizer.isAvailable else {
            fail("Speech recognition is unavailable. Please try again.")
            return
        }
        generation = UUID()
        let token = generation
        transcript = ""
        if model?.profile?.preference?.voiceEnabled == false {
            error = "Enable spoken replies in NexDo Settings to hear OpenAI."
        }
        let audio = AVAudioSession.sharedInstance()
        do {
            try audio.setCategory(.record, mode: .measurement)
            try audio.setActive(true)
            let engine = AVAudioEngine()
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else { throw APIError.invalidResponse }
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.requiresOnDeviceRecognition = true
            request.shouldReportPartialResults = true
            request.taskHint = .dictation
            Self.installTap(input, format: format, request: request)
            self.engine = engine
            recognition = Self.recognize(recognizer, request: request) { [weak self] text, final, failed in
                guard let self, self.valid(token), self.capturing else { return }
                if failed { self.fail("I couldn’t hear a complete task. Please try again."); return }
                if !text.isEmpty && self.transcript != text {
                    self.reply = ""
                    self.transcript = text
                    self.phase = .userSpeaking
                    self.waitForPause(token, seconds: 1.25)
                }
                if final { self.submit() }
            }
            engine.prepare()
            try engine.start()
            phase = .listening
            waitForPause(token, seconds: 35)
        } catch {
            if engine == nil { try? audio.setActive(false, options: .notifyOthersOnDeactivation) }
            fail("The microphone is unavailable. Close any active call and try again.")
        }
    }

    // AVAudioEngine and Speech invoke their callbacks off the main actor.
    private nonisolated static func installTap(_ input: AVAudioInputNode, format: AVAudioFormat,
                                              request: SFSpeechAudioBufferRecognitionRequest) {
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
    }
    private nonisolated static func recognize(_ recognizer: SFSpeechRecognizer,
        request: SFSpeechAudioBufferRecognitionRequest,
        callback: @escaping @MainActor @Sendable (String, Bool, Bool) -> Void) -> SFSpeechRecognitionTask {
        recognizer.recognitionTask(with: request) { result, error in
            let text = result?.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let final = result?.isFinal == true
            let failed = error != nil
            Task { @MainActor in callback(text, final, failed) }
        }
    }

    private func waitForPause(_ token: UUID, seconds: Double) {
        silence?.cancel()
        silence = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard let self, self.valid(token), self.capturing else { return }
            self.submit()
        }
    }

    private func releaseMicrophone() {
        silence?.cancel()
        silence = nil
        if let engine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            self.engine = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
        recognition?.cancel()
        recognition = nil
    }

    func submit() {
        guard capturing, valid(generation), let model else { return }
        guard !transcript.isEmpty else { fail("No speech detected. Tap Try again when you’re ready."); return }
        phase = .processing
        releaseMicrophone()
        let token = generation
        let text = transcript
        reply = ""
        error = nil
        work = Task {
            do {
                let plan = try await model.spokenTaskPlan(text, pending: pending, last: tasks.last)
                guard valid(token) else { return }
                switch plan.action {
                case .finish:
                    onFinish?()
                case .clarify:
                    pending = String([pending, text].compactMap { $0 }.joined(separator: " ").suffix(1000))
                    await speak(plan.question ?? "What would you like to add?", token: token)
                case .create, .correct:
                    pending = nil
                    let mutation = try plan.mutation(lastID: tasks.last?.id)
                    await save(mutation, token: token)
                }
            } catch {
                if valid(token), !stopIfLimited(error) { fail(error.localizedDescription) }
            }
        }
    }

    func confirmConflict() {
        guard var input = proposed, valid(generation) else { return }
        proposed = nil
        conflict = nil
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
            let requiresConfirmation: Bool?
            let warnings: [String]?
            let error: String?
        }
        do {
            let data = try await executor.execute(name: input.tool, arguments: JSONEncoder().encode(input),
                                                  sessionID: sessionID, callID: UUID().uuidString)
            guard valid(token) else { return }
            let result = try JSONDecoder().decode(Result.self, from: data)
            if result.requiresConfirmation == true {
                proposed = input
                conflict = result.warnings?.joined(separator: "\n") ?? "This time overlaps your schedule."
                phase = .idle
                return
            }
            guard result.success, let task = result.task else {
                fail(result.error ?? "No task was saved. Please check the task and try again.")
                return
            }
            tasks.removeAll { $0.id == task.id }
            tasks.append(task)
            let date = task.startAt.flatMap(ServerDate.parse)
            model.taskQuery.revealCreatedTask(scheduledAt: date, timeZone: model.profile?.timeZone ?? TimeZone.current.identifier)
            let when = date.map { " for " + $0.formatted(date: .abbreviated, time: .shortened) } ?? ""
            let verb = input.taskId == nil ? "Added" : "Updated"
            if let warnings = result.warnings, !warnings.isEmpty { self.error = warnings.joined(separator: "\n") }
            await speak("\(verb) \(task.title)\(when).", token: token)
        } catch {
            if valid(token) { fail("I couldn’t confirm the save. Check Tasks before trying again.") }
        }
    }

    private func speak(_ message: String, token: UUID) async {
        guard valid(token), let model else { return }
        reply = message
        guard model.profile?.preference?.voiceEnabled != false else { listen(); return }
        phase = .assistantSpeaking
        do {
            let audio = try await model.spokenTaskAudio(for: message)
            guard valid(token) else { return }
            playback.play(audio) { [weak self] success in
                guard let self, self.valid(token) else { return }
                if !success { self.error = "OpenAI audio couldn’t play. Your reply is shown below." }
                self.listen()
            }
        } catch {
            guard valid(token), !stopIfLimited(error) else { return }
            self.error = "OpenAI audio is unavailable. Your reply is shown below."
            listen()
        }
    }
}

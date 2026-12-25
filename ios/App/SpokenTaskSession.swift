import Foundation
import Combine
import OSLog

enum TaskSpeechEvent: Sendable {
    case ready(input: String), activity, speechEnded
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
/// microphone is released before the app can play its own OpenAI reply.
@MainActor
final class SpokenTaskSession: ObservableObject {
    @Published private(set) var phase = VoicePhase.idle
    @Published private(set) var transcript = ""
    @Published private(set) var reply = ""
    @Published private(set) var error: String?
    @Published private(set) var limitReached = false
    @Published private(set) var canUseKeyboard = false
    @Published private(set) var microphone = ""
    @Published private(set) var preferPhone = true
    @Published private(set) var needsSettings = false
    @Published private(set) var tasks: [NexdoTask] = []
    @Published private(set) var conflict: String?
    private weak var model: AppModel?
    private var owner: String?
    private var executor: (any VoiceToolExecuting)?
    private let sessionID = UUID()
    private var generation = UUID()
    private let playback = VoicePlayback()
    private let input: any TaskSpeechInput
    @Published private(set) var appointment: SpokenCalendarPlan.Appointment?
    private var calendarOnly = false
    private var appointmentCallID = UUID()
    private var dictatedAppointment = false
    private var repeatedConflictPrompt = false
    private var calendarConflict: Bool { calendarOnly && appointment != nil && conflict != nil }
    private var askMode = false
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
    private var pending: String?
    private var askingForMore = false
    private var proposed: SpokenTaskPlan.Mutation?
    private var onFinish: (() -> Void)?

    var capturing: Bool { phase == .listening || phase == .userSpeaking }
    var status: String {
        if limitReached { return "Voice limit reached" }
        if calendarConflict && capturing { return "Listening for your choice…" }
        if conflict != nil { return "Schedule conflict" }
        switch phase {
        case .connecting: return "Preparing microphone…"
        case .listening: return "Listening…"
        case .userSpeaking: return "Hearing you…"
        case .processing: return waitingForFinal ? "Finishing dictation…" : "Understanding…"
        case .toolExecution: return calendarOnly ? "Saving event…" : "Saving task…"
        case .assistantSpeaking, .closing: return "Speaking…"
        case .paused: return "Muted"
        default: return error == nil ? "Ready" : "Voice paused"
        }
    }

    func start(model: AppModel, executor: any VoiceToolExecuting, askMode: Bool = false, calendarOnly: Bool = false, onFinish: @escaping () -> Void) async {
        guard phase == .idle, appointment == nil, !limitReached, model.aiConsent, model.voiceConsent, let owner = model.profile?.id else { return }
        self.model = model
        self.owner = owner
        self.calendarOnly = calendarOnly
        self.askMode = askMode && !calendarOnly
        self.executor = executor
        self.onFinish = onFinish
        error = nil
        canUseKeyboard = false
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
            // Both flows use on-device dictation and screened text, never realtime audio.
            do { try await model.synchronizeDeviceTimeZone() }
            catch { if valid(token) { fail(error.localizedDescription) }; return }
            guard valid(token) else { return }
            let refreshed = await model.refreshVoiceUsage()
            guard valid(token) else { return }
            guard refreshed, model.voiceUsage != nil else {
                fail("Couldn’t check voice usage. Please try again.")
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

    private func valid(_ token: UUID) -> Bool {
        generation == token && !Task.isCancelled && owner != nil && model?.profile?.id == owner
            && model?.aiConsent == true && model?.voiceConsent == true
    }

    func stop() {
        canUseKeyboard = false
        generation = UUID()
        work?.cancel()
        work = nil
        releaseMicrophone()
        finishAfterSave = false
        playback.stop()
        phase = .idle
        conflict = nil
        proposed = nil
        appointment = nil
        dictatedAppointment = false
        pending = nil
        askingForMore = false
        onFinish = nil
    }

    func pause() {
        if calendarConflict {
            endConflictTurn()
            phase = .paused
            return
        }
        let followUp = askingForMore
        let clarification = pending
        stop()
        askingForMore = followUp
        pending = clarification
        phase = .paused
    }

    func resume(onFinish: @escaping () -> Void) {
        guard phase == .paused else { return }
        self.onFinish = onFinish
        if calendarConflict { askAboutConflict(); return }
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
        guard valid(generation) else { return }
        generation = UUID()
        let token = generation
        transcript = ""
        microphone = ""
        phase = .connecting
        if calendarOnly || askMode, let usage = model?.voiceUsage, usage.remainingSeconds == 0 {
            if calendarConflict { endConflictTurn(); return }
            limitReached = true
            fail(calendarOnly ? "Voice minutes used up. You can still add an event manually in Calendar." : "You’ve used all \(usage.limitMinutes) voice minutes this month. You can still type your questions.")
            return
        }
        if model?.profile?.preference?.voiceEnabled == false {
            error = "Enable spoken replies in NexDo Settings to hear OpenAI."
        }
        armDeadline(token, milliseconds: 12_000)
        input.begin(preferPhone: preferPhone, shortAnswer: calendarConflict || askingForMore || pending != nil) { [weak self] event in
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

    private func receive(_ event: TaskSpeechEvent, token: UUID) {
        switch event {
        case let .ready(input):
            guard phase == .connecting else { return }
            microphone = input
            phase = .listening
            Self.log.info("Microphone started")
            armDeadline(token, milliseconds: calendarConflict ? 12_000 : 35_000)
        case .activity:
            guard capturing else { return }
            if phase == .listening {
                Self.log.info("Detected microphone activity")
                phase = .userSpeaking
                reply = ""
            }
            if !transcript.isEmpty { waitForPause(token) }
        case .speechEnded:
            guard capturing else { return }
            // A brief pause after the first word can precede a longer task.
            // Keep the existing timer running instead of ending input early.
            if needsMoreSpeech && silence != nil { return }
            Self.log.info("Finishing task dictation after speech paused")
            submit()
        case let .words(text, final):
            guard capturing || waitingForFinal else { return }
            if calendarConflict && final {
                handleConflictReply(text)
                return
            }
            if !text.isEmpty && transcript != text {
                reply = ""
                transcript = text
                if waitingForFinal {
                    if !final && !calendarConflict { armDeadline(token, milliseconds: 700) }
                } else {
                    phase = .userSpeaking
                    waitForPause(token)
                }
            }
            if final { planTranscript() }
        case let .failed(message):
            guard capturing || waitingForFinal || phase == .connecting else { return }
            if calendarConflict { endConflictTurn(); return }
            // A late recognizer error must not discard already displayed words.
            if waitingForFinal && (!transcript.isEmpty || (finishAfterSave && !tasks.isEmpty)) { planTranscript() }
            else {
                reply = ""
                fail(message)
                canUseKeyboard = true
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
        transcript = trimmed
        waitingForFinal = true
        planTranscript(typed: true)
    }

    private var needsMoreSpeech: Bool {
        pending == nil && !askingForMore && !transcript.isEmpty &&
            !transcript.contains(where: { $0.isWhitespace })
    }

    private func waitForPause(_ token: UUID) {
        let delay = needsMoreSpeech ? 1900 : 1050
        silence?.cancel()
        silence = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(delay)) } catch { return }
            guard let self, self.valid(token), self.capturing else { return }
            self.silence = nil
            self.submit()
        }
    }

    private func armDeadline(_ token: UUID, milliseconds: Int) {
        deadline?.cancel()
        deadline = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(milliseconds)) } catch { return }
            guard let self, self.valid(token) else { return }
            self.deadline = nil
            if self.calendarConflict && !self.capturing { self.endConflictTurn(); return }
            if self.waitingForFinal { self.planTranscript() }
            else if self.capturing { self.submit() }
            else if self.phase == .connecting { self.fail("The microphone didn’t start. Tap Try again.") }
        }
    }

    private func releaseMicrophone() {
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
            finishAfterSave = true
            submit()
        } else if phase == .processing || phase == .toolExecution {
            finishAfterSave = true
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
        armDeadline(generation, milliseconds: calendarConflict || transcript.isEmpty ? 4_000 : 700)
        input.endAudio()
    }

    private func planTranscript(typed: Bool = false) {
        guard capturing || waitingForFinal, valid(generation), let model else { return }
        // Never approve an overlap from partial words, an error or a timeout.
        if calendarConflict { endConflictTurn(); return }
        if calendarOnly { dictatedAppointment = !typed }
        guard !transcript.isEmpty else {
            reply = ""
            if finishAfterSave && !tasks.isEmpty { finishSession() }
            else {
                fail(calendarOnly ? "I didn’t catch the event. Try again or type it below." : askMode ? "I didn’t catch your question. Please try again." : "I didn’t catch a task. Try again or dictate with the keyboard below.")
                canUseKeyboard = true
            }
            return
        }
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
            if calendarOnly {
                await planAppointment(text, model: model, token: token)
                return
            }
            if askMode {
                guard await model.ask(text), let turn = model.turn else {
                    if valid(token) { fail("Nexdo couldn’t answer that question. Please try again.") }
                    return
                }
                guard valid(token) else { return }
                // Return proposals to AskResponseView for explicit review. Never
                // turn a spoken follow-up into automatic approval.
                if finishAfterSave { finishSession(); return }
                let answer = turn.spoken.isEmpty ? turn.visual.summary : turn.spoken
                await speak(answer, token: token, closing: turn.confirmation != nil)
                return
            }
            switch TaskFollowUpAnswer(text) {
            case .decline where followUp:
                await speak("You’re all set.", token: token, closing: true)
                return
            case .next,
                 .accept where followUp:
                pending = nil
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
                    else { await speak("You’re all set.", token: token, closing: true) }
                case .clarify:
                    finishAfterSave = false
                    pending = plan.resetPending == true ? nil : String([pending, text].compactMap { $0 }.joined(separator: " ").suffix(1000))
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

    private func planAppointment(_ text: String, model: AppModel, token: UUID) async {
        if case .decline = TaskFollowUpAnswer(text) { finishSession(); return }
        do {
            let plan = try await model.spokenCalendarPlan(text, pending: pending)
            guard valid(token) else { return }
            switch plan.action {
            case .finish: finishSession()
            case .clarify:
                finishAfterSave = false
                pending = String([pending, text].compactMap { $0 }.joined(separator: " ").suffix(1000))
                await speak(plan.question ?? "What date and start time should I use?", token: token)
            case .review:
                let event = try plan.appointment()
                appointmentCallID = UUID()
                pending = nil
                saveAppointment(event, overridingConflict: false)
            }
        } catch {
            if valid(token), !stopIfLimited(error) { fail(error.localizedDescription) }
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

    private func askAboutConflict() {
        guard calendarConflict, valid(generation), dictatedAppointment,
              let model, model.profile?.preference?.voiceEnabled != false,
              AppVoice.volume > 0 else { phase = .idle; return }
        let prompt = repeatedConflictPrompt ? CalendarConflictChoice.retry : CalendarConflictChoice.prompt
        let token = generation
        phase = .assistantSpeaking
        work = Task {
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

    private func handleConflictReply(_ words: String) {
        switch CalendarConflictChoice(words) {
        case .save: confirmAppointment()
        case .cancel: finishSession()
        case .dictateAgain:
            endConflictTurn()
            appointment = nil
            conflict = nil
            pending = nil
            listen()
        case .unclear:
            endConflictTurn()
            guard !repeatedConflictPrompt else { return }
            repeatedConflictPrompt = true
            askAboutConflict()
        }
    }

    func confirmAppointment() {
        if calendarConflict { endConflictTurn() }
        guard calendarOnly, phase == .idle, conflict != nil, let event = appointment else { return }
        saveAppointment(event, overridingConflict: true)
    }

    private func saveAppointment(_ event: SpokenCalendarPlan.Appointment, overridingConflict: Bool) {
        guard valid(generation), let executor, let model else { return }
        var input = event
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
                let requiresConfirmation: Bool?
                let warnings: [String]?
                let error: String?
            }
            do {
                let data = try await executor.execute(name: "create_calendar_event", arguments: JSONEncoder().encode(input),
                                                      sessionID: sessionID, callID: appointmentCallID.uuidString)
                guard valid(token) else { return }
                let result = try JSONDecoder().decode(Result.self, from: data)
                if result.requiresConfirmation == true {
                    finishAfterSave = false
                    conflict = result.warnings?.joined(separator: "\n") ?? "This time overlaps your schedule."
                    appointment = event
                    phase = .idle
                    repeatedConflictPrompt = false
                    if input.allowScheduleConflict != true { askAboutConflict() }
                    return
                }
                guard result.success else { fail(result.error ?? "No event was saved. Try again."); return }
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
                    fail(matches.count > 1 ? "Multiple matching events found. Check Calendar before adding another." :
                         "I couldn’t verify the event in Calendar. Check your schedule before trying again.")
                    return
                }
                if let warnings = result.warnings, !warnings.isEmpty { error = warnings.joined(separator: "\n") }
                if finishAfterSave && error == nil { finishSession(); return }
                let zone = TimeZone(identifier: model.profile?.timeZone ?? "") ?? .current
                let range = event.displayRange(in: zone).map { "\n" + $0 } ?? ""
                await speak("Added “\(event.title)” to Calendar.\(range)", token: token,
                            spoken: "Event saved. Anything else to add?")
            } catch {
                if valid(token) { fail("I couldn’t confirm the save. Check Calendar before trying again.") }
            }
        }
    }

    private func finishSession() {
        let finish = onFinish
        stop()
        finish?()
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
                finishAfterSave = false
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
            let spoken = input.taskId == nil ? "Saved. Anything else to add?" : "Updated. Anything else to add?"
            await speak("I’ve \(verb) “\(task.title)”\(when). Anything else to add?", token: token, spoken: spoken)
        } catch {
            if valid(token) { fail("I couldn’t confirm the save. Check Tasks before trying again.") }
        }
    }

    private func speak(_ message: String, token: UUID, spoken: String? = nil, closing: Bool = false, chunk: Int = 0) async {
        guard valid(token), let model else { return }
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
            if askMode { audio = try await model.speechAudio(for: parts[chunk]) }
            else { audio = try await model.spokenTaskAudio(for: parts[chunk]) }
            guard valid(token) else { return }
            playback.play(audio) { [weak self] success in
                guard let self, self.valid(token) else { return }
                if success && chunk + 1 < parts.count {
                    self.work = Task { await self.speak(message, token: token, closing: closing, chunk: chunk + 1) }
                    return
                }
                if closing {
                    if success {
                        if !self.askMode { Self.log.info("Task farewell playback finished") }
                        self.finishSession()
                    } else { self.showFarewellThenClose(token) }
                    return
                }
                if !success { self.error = "OpenAI audio couldn’t play. Your reply is shown below." }
                self.listen()
            }
        } catch {
            guard valid(token) else { return }
            if closing && askMode { finishSession(); return }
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

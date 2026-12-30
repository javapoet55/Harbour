import SwiftUI
import AVFoundation
import Network
import OSLog
import Combine
import MediaPlayer

@MainActor
private final class VoiceNetworkMonitor: ObservableObject {
    @Published private(set) var isConnected = true
    @Published private(set) var pathSignature = ""
    private let monitor = NWPathMonitor()
    private let queue = DispatchQueue(label: "com.nexdo.voice.network-monitor")

    init() {
        monitor.pathUpdateHandler = { [weak self] path in
            let connected = path.status == .satisfied
            let interface = path.usesInterfaceType(.wifi) ? "wifi" : path.usesInterfaceType(.cellular) ? "cellular" : path.usesInterfaceType(.wiredEthernet) ? "wired" : "other"
            let signature = "\(connected)-\(interface)"
            Task { @MainActor [weak self] in
                guard let self else { return }
                if self.pathSignature != signature {
                    Logger(subsystem: "com.nexdo.voice", category: "network").info("Network path: \(signature, privacy: .public)")
                }
                self.isConnected = connected
                self.pathSignature = signature
            }
        }
        monitor.start(queue: queue)
    }
    deinit { monitor.cancel() }
}

/// Keep the session and its dependencies in the same SwiftUI lifetime. Creating
/// them separately in a View initializer can pair retained state with new objects.
@MainActor
private final class VoiceSessionResources: ObservableObject {
    let executor: VoiceToolExecutor
    let transport: VoiceWebRTCTransport
    let session: VoiceConversationSession

    init(calendarOnly: Bool, foodOnly: Bool, projectID: String?) {
        let executor = VoiceToolExecutor(projectID: projectID)
        executor.calendarOnly = calendarOnly
        executor.foodOnly = foodOnly
        let transport = VoiceWebRTCTransport()
        self.executor = executor
        self.transport = transport
        self.session = VoiceConversationSession(transport: transport, executor: executor)
    }
}

struct AddTaskByVoiceView: View {
    @StateObject private var resources: VoiceSessionResources
    private let askMode: Bool
    private let calendarOnly: Bool
    private let foodContext: FoodVoiceContext?
    private let onGoodbye: (() -> Void)?

    init(askMode: Bool = false, calendarOnly: Bool = false, foodContext: FoodVoiceContext? = nil, projectID: String? = nil, onGoodbye: (() -> Void)? = nil) {
        self.onGoodbye = onGoodbye
        self.askMode = askMode
        self.calendarOnly = calendarOnly
        self.foodContext = foodContext
        _resources = StateObject(wrappedValue: VoiceSessionResources(calendarOnly: calendarOnly, foodOnly: foodContext != nil, projectID: projectID))
    }

    var body: some View {
        VoiceConversationView(resources: resources, askMode: askMode, calendarOnly: calendarOnly, foodContext: foodContext, onGoodbye: onGoodbye)
    }
}

private struct VoiceConversationView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ObservedObject private var voice: VoiceConversationSession
    @StateObject private var connectivity = VoiceNetworkMonitor()
    private let executor: VoiceToolExecutor
    private let transport: VoiceWebRTCTransport
    @AppStorage(AppVoice.volumeStorageKey) private var voiceLevel = AppVoice.defaultVolume
    @State private var reviewTask: NexdoTask?
    @State private var reviewEvent: CalendarEvent?
    @AppStorage("voice.interruptOnSpeech") private var handsFree = false
    @State private var showingSpeaker = false
    @State private var routingSpeaker = false
    @State private var taskDraft = ""
    @State private var speakerError: String?
    @State private var audioOutput = "Device audio"
    @State private var startupRequest: UUID?
    @State private var starting = false
    @State private var microphoneDenied = false
    @State private var isVisible = false
    @State private var readyBell: AVAudioPlayer?
    private let clock = Timer.publish(every: 1, on: .main, in: .common).autoconnect()
    @State private var startupError: String?
    @State private var backgroundTask: UIBackgroundTaskIdentifier = .invalid
    @State private var recoveryTask: Task<Void, Never>?
    @State private var recoveryAttempt = 0
    @State private var recovering = false
    @State private var usageOwner: String?
    @State private var usageSessionID=UUID()
    @State private var activeVoiceSeconds:Double=0
    @State private var lastReportedVoiceSeconds=0
    private let gradient = LinearGradient(colors: [.nexdoMagenta, .nexdoIndigo, .nexdoBlue], startPoint: .topLeading, endPoint: .bottomTrailing)
    private let askMode: Bool
    private let calendarOnly: Bool
    private let foodContext: FoodVoiceContext?
    private let onGoodbye: (() -> Void)?
    init(resources: VoiceSessionResources, askMode: Bool, calendarOnly: Bool, foodContext: FoodVoiceContext?, onGoodbye: (() -> Void)?) {
        self.onGoodbye = onGoodbye
        self.foodContext = foodContext
        self.askMode = askMode
        self.calendarOnly = calendarOnly
        _spoken = StateObject(wrappedValue: SpokenTaskSession(input: DeviceTaskSpeechInput(askMode: askMode && !calendarOnly && foodContext == nil)))
        self.executor = resources.executor
        self.transport = resources.transport
        _voice = ObservedObject(wrappedValue: resources.session)
    }
    private var needsConsent: Bool { !model.aiConsent || !model.voiceConsent }

    @StateObject private var spoken: SpokenTaskSession
    private var usesDeviceDictation: Bool { foodContext == nil }
    private var phase: VoicePhase { usesDeviceDictation ? spoken.phase : voice.phase }
    private var muted: Bool { usesDeviceDictation ? spoken.phase == .paused : voice.muted }
    private var transcript: String { usesDeviceDictation ? spoken.transcript : voice.transcript }
    private var reply: String { usesDeviceDictation ? spoken.reply : voice.reply }
    private var added: [NexdoTask] { usesDeviceDictation ? spoken.tasks : voice.sessionCreatedTasks }
    private var voiceError: String? { usesDeviceDictation ? spoken.error : voice.error }

    var body: some View {
        ZStack {
            Color(uiColor: .systemBackground).ignoresSafeArea()
            GeometryReader { geometry in
                Circle().fill(Color.nexdoMagenta.opacity(0.06)).frame(width: 420).blur(radius: 30).offset(x: geometry.size.width / 2, y: -180)
                Circle().fill(Color.nexdoBlue.opacity(0.05)).frame(width: 400).blur(radius: 20).offset(x: -230, y: 180)
            }.ignoresSafeArea().accessibilityHidden(true)
            VStack(spacing: 0) {
                HStack {
                    Button { endSession(); dismiss() } label: { Label("Close", systemImage: "xmark") }
                    Spacer(); Text(foodContext != nil ? "Ask AI about this item" : askMode ? "Ask by Voice" : "Add by Voice").font(.headline); Spacer()
                    Text("Close").hidden().accessibilityHidden(true)
                }.padding(20)
                ScrollView {
                    VStack(spacing: 18) {
                        Text(foodContext != nil ? "Ask about your food" : calendarOnly ? "Speak your appointment" : askMode ? "Ask Nexdo anything" : "Speak your task").font(.largeTitle.bold()).multilineTextAlignment(.center)
                        Text(foodContext != nil ? "Compare \(foodContext!.original.name) and \(foodContext!.alternative.name). Ask about nutrition, ingredients, or allergies." : calendarOnly ? "Include the date and start time. Default duration: 30 minutes." : askMode ? "Plan or make changes to your schedule by Voice." : spoken.limitReached ? "Tap Done to return to Tasks. You can still add a task manually." : "Say one task, then pause. I’ll save it automatically and listen for the next one.")
                            .foregroundStyle(Color.nexdoSecondary).multilineTextAlignment(.center)
                        if usesDeviceDictation && spoken.interruptible {
                            Button { spoken.interruptReply() } label: {
                                VStack {
                                    orb
                                    Text("Tap to interrupt").font(.subheadline.bold())
                                }
                            }.buttonStyle(.plain).accessibilityLabel("Interrupt reply and listen")
                        } else { orb }
                        if usesDeviceDictation && spoken.canUndo {
                            Button("Undo or review last save") {
                                spoken.stop()
                                if calendarOnly { reviewEvent = spoken.lastEvent }
                                else { reviewTask = spoken.tasks.last }
                            }
                        }
                        Text(recovering && !connectivity.isConnected ? "Waiting for network…" : recovering ? "Reconnecting…" : starting ? "Connecting…" : foodContext != nil && phase == .toolExecution ? "Looking up food information…" : usesDeviceDictation ? spoken.status : voice.status).font(.title2.bold()).foregroundStyle(usesDeviceDictation && !askMode ? Color.primary : Color.nexdoIndigo)
                            .accessibilityAddTraits(.updatesFrequently)
                        if let error = startupError ?? voiceError { Text(error).foregroundStyle(.red).multilineTextAlignment(.center) }
                        if microphoneDenied || spoken.needsSettings {
                            Button("Open Settings") {
                                if let url = URL(string: UIApplication.openSettingsURLString) {
                                    UIApplication.shared.open(url)
                                }
                            }
                            .voicePrimary()
                        }
                        if let appointment = spoken.appointment {
                            reviewAppointment(appointment)
                        } else if let warning = spoken.conflict {
                            Text(warning).multilineTextAlignment(.center)
                            ForEach(Array(spoken.alternatives.enumerated()), id: \.offset) { index, instant in
                                if let date = ServerDate.parse(instant) {
                                    let time = SpokenTaskConfirmation.when(date, timeZone: model.profile?.timeZone ?? TimeZone.current.identifier)
                                    Button("Option \(index + 1) · \(time)") { spoken.chooseTaskAlternative(index) }.voicePrimary()
                                }
                            }
                            if phase == .idle {
                                Button("Say a new date and time") { spoken.retryTaskTime() }.voicePrimary()
                            }
                            Button("Save anyway") { spoken.confirmConflict() }.voicePrimary()
                                .disabled(phase == .processing)
                            Button("Cancel") { spoken.stop() }
                        } else if needsConsent && isVisible && !calendarOnly {
                            consentCard
                        } else if !needsConsent && phase == .idle && !starting && !microphoneDenied && startupError == nil && voiceError == nil {
                            Button("Start listening") { startupRequest = UUID() }
                            .voicePrimary()
                            .accessibilityIdentifier("voice-start-listening")
                        }
                        if usesDeviceDictation && spoken.capturing {
                            if transcript.isEmpty {
                                Button { spoken.switchMicrophone() } label: {
                                    Label(spoken.microphone + " · Switch input", systemImage: "mic")
                                }
                                .accessibilityHint(spoken.preferPhone ? "Use a connected headset if available" : "Use the iPhone microphone")
                                .frame(minHeight: 44)
                            } else {
                                Text(transcript).frame(maxWidth: .infinity, alignment: .leading)
                                    .padding().background(.thinMaterial, in: RoundedRectangle(cornerRadius: 18))
                            }
                        } else if !usesDeviceDictation && phase == .paused {
                            Button("Resume") { Task { await voice.resumeAfterAudioInterruption() } }
                                .voicePrimary()
                        } else if spoken.appointment == nil && (startupError != nil || spoken.error != nil && phase == .idle || phase == .connectionLost) && !recovering && !spoken.limitReached && !spoken.uncertain {
                            Button("Try again") {
                                if phase == .idle { taskDraft = ""; startupRequest = UUID() }
                                else { beginAutomaticRecovery(resetAttempts: true) }
                            }
                                .voicePrimary().disabled(starting)
                        }
                        if usesDeviceDictation && !needsConsent && spoken.canUseKeyboard && !starting {
                            VStack(spacing: 12) {
                                if spoken.awaitingPeriod {
                                    HStack {
                                        ForEach(["AM", "PM"], id: \.self) { period in
                                            Button(period) { spoken.submitKeyboard(period) { dismiss() } }.voicePrimary()
                                        }
                                    }
                                }
                                TextField(calendarOnly ? "Dictate or type your event" : askMode ? "Dictate or type your question" : "Dictate or type your task", text: $taskDraft, axis: .vertical)
                                    .textFieldStyle(.roundedBorder)
                                    .lineLimit(1...5)
                                    .accessibilityIdentifier("voice-task-draft")
                                Button(calendarOnly ? "Add event" : askMode ? "Ask Nexdo" : "Send task") {
                                    spoken.submitKeyboard(taskDraft) { dismiss() }
                                    taskDraft = ""
                                }
                                .voicePrimary()
                                .disabled(taskDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            }
                        }
                        if !transcript.isEmpty && !(usesDeviceDictation && spoken.capturing) { Text(transcript).frame(maxWidth: .infinity, alignment: .leading).padding().background(.thinMaterial, in: RoundedRectangle(cornerRadius: 18)) }
                        if !reply.isEmpty { Text(reply).multilineTextAlignment(.center).foregroundStyle(Color.nexdoSecondary) }
                        if !added.isEmpty {
                            VStack(alignment: .leading, spacing: 12) {
                                Text("Added this session").font(.headline)
                                ForEach(added) { task in
                                    HStack(spacing: 12) {
                                        Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                                        VStack(alignment: .leading, spacing: 3) {
                                            Text(task.title).font(.headline)
                                            if let raw = task.startAt, let date = ISO8601DateFormatter().date(from: raw) ?? fractionalDate(raw) {
                                                Text(date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, timeZone: TimeZone(identifier: model.profile?.timeZone ?? "") ?? .current))).font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                                            }
                                        }
                                        Spacer()
                                    }.padding(12).background(.thinMaterial, in: RoundedRectangle(cornerRadius: 16))
                                }
                            }
                        } else if transcript.isEmpty && spoken.conflict == nil && !spoken.limitReached && !spoken.uncertain {
                            if calendarOnly {
                                Text("“Lunch Friday at noon”")
                                    .font(.subheadline)
                                    .lineLimit(1).minimumScaleFactor(0.8)
                                    .accessibilityIdentifier("calendar-voice-example")
                            } else {
                                VStack(spacing: 12) {
                                    Text("Try saying something like:").foregroundStyle(Color.nexdoSecondary)
                                    Text(foodContext != nil ? "“Which item has more protein?”" : askMode ? "“What birthdays are coming up?”" : "“Call Damien tomorrow at 11 AM”")
                                    Text(foodContext != nil ? "“What allergens are declared?”" : askMode ? "“Add two gallons of milk to my shopping list”" : "“Actually make that noon”")
                                    Text(foodContext != nil ? "“How can I use this in a recipe?”" : askMode ? "“Remind me to call Damien at 11 AM”" : "“That’s all”")
                                }.font(.subheadline).padding()
                            }
                        }
                    }.padding(24)
                }
                HStack {
                    Button {
                        if !usesDeviceDictation { voice.toggleMute() }
                        else if muted { spoken.resume { dismiss() } }
                        else { spoken.pause() }
                    } label: { Label(muted ? "Unmute" : "Mute", systemImage: muted ? "mic.slash.fill" : "mic.fill") }
                        .disabled(usesDeviceDictation ? !(spoken.capturing || spoken.interruptible || muted) : starting || recovering || [.idle, .connecting, .reconnecting, .paused, .closing, .disconnected, .connectionLost].contains(phase))
                    Spacer()
                    Button { updateAudioOutput(); showingSpeaker = true; if !usesDeviceDictation { activateDeviceSpeaker() } } label: {
                        Label("Speaker", systemImage: "speaker.wave.2.fill")
                    }.accessibilityIdentifier("voice-speaker").disabled(needsConsent)
                    Spacer()
                    Button {
                        if usesDeviceDictation {
                            if (calendarOnly || askMode) && phase == .listening && transcript.isEmpty { spoken.stop(); dismiss() }
                            else if spoken.canUseKeyboard && spoken.recoveryText.isEmpty && !taskDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                spoken.submitKeyboard(taskDraft, closeAfterSave: true) { dismiss() }
                                taskDraft = ""
                            } else if spoken.capturing || phase == .processing || phase == .toolExecution { spoken.done() }
                            else { spoken.stop(); dismiss() }
                        } else {
                            voice.finish()
                            if phase == .idle { dismiss() }
                        }
                    } label: { Text("Done").foregroundStyle(.white) }
                        .voicePrimary().disabled(phase == .closing)
                }.padding(24)
            }
        }.tint(calendarOnly && colorScheme == .dark ? Color(red: 0.77, green: 0.72, blue: 1) : .nexdoIndigo)
        .onChange(of: spoken.canUseKeyboard) { _, enabled in
            if enabled { taskDraft = spoken.recoveryText }
        }
        .sheet(item: $reviewTask, onDismiss: { dismiss() }) { task in
            TaskDetailsView(task: model.tasks.first { $0.id == task.id } ?? task)
        }
        .sheet(item: $reviewEvent, onDismiss: { dismiss() }) { event in
            CalendarEventDetailsView(event: event, fallbackTimeZone: model.profile?.timeZone ?? TimeZone.current.identifier) {
                await model.refresh()
            }
        }
        .sheet(isPresented: $showingSpeaker) {
            VStack(alignment: .leading, spacing: 20) {
                HStack {
                    Text("Voice audio").font(.title2.bold())
                    Spacer()
                    Button("Done") { showingSpeaker = false }
                }
                Label(audioOutput, systemImage: "speaker.wave.2.fill")
                if #available(iOS 18.2, *), usesDeviceDictation, AVAudioSession.sharedInstance().isEchoCancelledInputAvailable {
                    Toggle("Interrupt by speaking (beta)", isOn: $handsFree)
                    Text("Listen locally during replies on the iPhone speaker when echo cancellation is available. You can always tap the mic to interrupt.").font(.footnote)
                }
                if !usesDeviceDictation {
                    Button("Use device speaker", action: activateDeviceSpeaker)
                        .voicePrimary()
                        .disabled(!canRouteSpeaker)
                }
                HStack {
                    Text("Nexdo voice level").font(.headline)
                    Spacer()
                    Text(voiceLevel, format: .percent.precision(.fractionLength(0)))
                }
                Slider(value: $voiceLevel, in: 0...1)
                    .accessibilityLabel("Nexdo voice level")
                    .onChange(of: voiceLevel) { _, _ in AppVoice.notifyVolumeChanged() }
                Text("Device volume").font(.headline)
                VoiceDeviceVolumeControl().frame(height: 44)
                Text(usesDeviceDictation ? "OpenAI uses your iPhone’s selected audio output." : "Adjust the slider or use your phone’s volume buttons. Switching to speaker uses the built-in microphone too.")
                    .font(.footnote).foregroundStyle(.secondary)
                if let speakerError { Text(speakerError).foregroundStyle(.red) }
            }.padding(24).presentationDetents([.medium, .large])
        }
        .task(id: startupRequest) {
            #if DEBUG && targetEnvironment(simulator)
            // Exercise both real covers in UI tests without starting a microphone or a paid session.
            if askMode && ProcessInfo.processInfo.arguments.contains("-simulate-ask-signoff") {
                do { try await Task.sleep(for: .milliseconds(750)) } catch { return }
                onGoodbye?()
                dismiss()
                return
            }
            #endif
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-ask-voice-design-preview") || ProcessInfo.processInfo.arguments.contains("-calendar-voice-preview") { return }
            #endif
            isVisible = true
            voice.onClose = { dismiss() }
            voice.onTokenUsage = { receipt in Task { await model.recordVoiceTokens(receipt) } }
            if !usesDeviceDictation { voice.onTelemetry = { _ in Task{await model.recordVoiceUsage(sessionID:usageSessionID,duration:activeVoiceSeconds)} } }
            if !needsConsent && scenePhase != .background { await start() }
        }
        .onReceive(clock) { _ in
            voice.tick()
            if [.listening,.userSpeaking,.processing,.toolExecution,.assistantSpeaking].contains(phase) || (askMode && usesDeviceDictation && phase == .closing) {
                activeVoiceSeconds += 1
                if usesDeviceDictation && askMode { spoken.countAskSecond() }
                let completed=Int(activeVoiceSeconds)
                if completed-lastReportedVoiceSeconds>=15 {
                    lastReportedVoiceSeconds=completed
                    Task{await model.recordVoiceUsage(sessionID:usageSessionID,duration:activeVoiceSeconds)}
                }
            }
        }
        .onChange(of: voice.phase) { _, phase in
            if phase == .listening, !voice.muted, let url = Bundle.main.url(forResource: "ListeningReady", withExtension: "wav") {
                readyBell = try? AVAudioPlayer(contentsOf: url)
                readyBell?.volume = 1.0; readyBell?.play()
            } else { readyBell?.stop() }
            if phase == .connectionLost, scenePhase == .active { beginAutomaticRecovery() }
            if phase == .listening {
                recoveryTask?.cancel(); recoveryTask = nil; recoveryAttempt = 0; recovering = false; startupError = nil
            }
        }
        .onChange(of: connectivity.pathSignature) { _, _ in
            if connectivity.isConnected, voice.phase == .connectionLost, scenePhase == .active {
                beginAutomaticRecovery(resetAttempts: true)
            }
        }
        .onDisappear {
            isVisible = false
            spoken.stop()
            if usesDeviceDictation, activeVoiceSeconds > 0, model.profile?.id == usageOwner {
                Task { await model.recordVoiceUsage(sessionID: usageSessionID, duration: activeVoiceSeconds) }
            }
            recoveryTask?.cancel()
            readyBell?.stop()
            voice.onClose = nil
            if !usesDeviceDictation { voice.close() }
            executor.clear()
            endBackgroundTask()
        }
        .onChange(of: scenePhase) { _, phase in
            if usesDeviceDictation {
                if phase == .background { spoken.backgrounded(); startupRequest = nil }
                if phase == .active && (microphoneDenied || spoken.needsSettings) { startupRequest = UUID() }
                return
            }
            // Permission setup has no live session to suspend (including trips to Settings).
            guard voice.phase != .idle else { return }
            if phase == .background {
                voice.background(true)
                backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Finish voice session") { voice.close(reason: .appBackgrounded); endBackgroundTask() }
            } else if phase == .active {
                voice.tick(); voice.background(false); endBackgroundTask()
                if voice.phase == .connectionLost { beginAutomaticRecovery() }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification).receive(on: DispatchQueue.main)) { event in
            guard let raw = event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            if usesDeviceDictation {
                if type == .began { spoken.lostInput() }
                return
            }
            if type == .began { voice.pauseForAudioInterruption() }
            else if type == .ended {
                let rawOptions = event.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
                if AVAudioSession.InterruptionOptions(rawValue: rawOptions).contains(.shouldResume) {
                    Task { await voice.resumeAfterAudioInterruption() }
                }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification).receive(on: DispatchQueue.main)) { event in
            updateAudioOutput()
            if (event.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt) == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue {
                if usesDeviceDictation { spoken.lostInput() }
                else { Task { await voice.recoverAudioRoute() } }
            }
        }
        .onChange(of: model.profile?.id) { _, _ in endSession(); dismiss() }
        .onChange(of: model.aiConsent) { _, allowed in if !allowed { endSession(); dismiss() } }
        .onChange(of: model.voiceConsent) { _, allowed in if !allowed { endSession(); dismiss() } }
    }
    private func endSession() {
        if usesDeviceDictation { spoken.stop() } else { voice.close() }
    }

    private var consentCard: some View {
        VStack(alignment: usesDeviceDictation && !askMode ? .center : .leading, spacing: 12) {
            Text(foodContext != nil ? "Ask about food by voice?" : askMode ? "Ask Nexdo by voice?" : "Use voice to manage tasks?")
                .font(.headline)
            Text(foodContext != nil
                 ? "Your voice and these two product names are shared with OpenAI. Food lookups use USDA and Open Food Facts. This conversation does not change your shopping list."
                 : askMode && usesDeviceDictation ? "Your iPhone transcribes your voice. OpenAI uses your first name for greetings, check-ins and goodbyes, and your question and relevant account details to answer."
                 : usesDeviceDictation ? "Your iPhone transcribes your voice. OpenAI uses your first name for greetings and goodbyes and your transcript and last task for AI-generated voice replies. No calls or emails."
                 : "Your voice and relevant task, calendar, and recommendation details are shared with OpenAI during this conversation. Clear task requests are saved automatically. Calls and emails still require your approval.")
                .font(.subheadline)
                .foregroundStyle(Color.nexdoSecondary)
                .fixedSize(horizontal: false, vertical: true)
            let allow = Button("Allow and start") {
                model.aiConsent = true
                model.voiceConsent = true
                startupRequest = UUID()
            }.voicePrimary()
            let decline = Button("Not now") { dismiss() }.buttonStyle(.borderless)
            if askMode && usesDeviceDictation {
                ViewThatFits(in: .horizontal) {
                    HStack {
                        decline.fixedSize().frame(minHeight: 44)
                        Spacer(minLength: 12)
                        allow.fixedSize().frame(minHeight: 44)
                    }
                    VStack(alignment: .leading, spacing: 12) {
                        decline.frame(minHeight: 44)
                        allow
                    }
                }
            } else {
                allow
                decline
            }
        }
        .multilineTextAlignment(usesDeviceDictation && !askMode ? .center : .leading)
        .padding(16)
        .frame(maxWidth: .infinity, alignment: usesDeviceDictation && !askMode ? .center : .leading)
        .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 18))
    }

    private func reviewAppointment(_ event: SpokenCalendarPlan.Appointment) -> some View {
        let zone = TimeZone(identifier: model.profile?.timeZone ?? "") ?? .current
        return VStack(spacing: 12) {
            Text(event.title).font(.headline)
            if let range = event.displayRange(in: zone) {
                Text(range)
                Text(zone.identifier).font(.caption)
            }
            if !event.location.isEmpty { Label(event.location, systemImage: "mappin") }
            if !event.notes.isEmpty { Text(event.notes) }
            if let warning = spoken.conflict {
                Text(warning).foregroundStyle(.orange)
                if spoken.capturing || phase == .assistantSpeaking || phase == .connecting {
                    if spoken.duplicateAppointment {
                        Text("Say a different time with AM or PM, or say “Cancel”.").font(.callout)
                    } else {
                        Text("Say a new time with AM or PM, “Save anyway”, or “Cancel”.").font(.callout)
                    }
                }
            }
            ForEach(Array(spoken.alternatives.enumerated()), id: \.offset) { index, instant in
                if let option = event.moving(to: instant), let range = option.displayRange(in: zone) {
                    Button("Option \(index + 1) · \(range)") { spoken.chooseAlternative(index) }.voicePrimary()
                }
            }
            if phase == .idle {
                Button("Say another time") { spoken.retryCalendarTime() }.voicePrimary()
            }
            if !spoken.duplicateAppointment {
                Button("Save anyway") {
                    spoken.confirmAppointment()
                }.voicePrimary().accessibilityIdentifier("voice-calendar-confirm")
            }
            Button("Dictate again") { spoken.stop(); startupRequest = UUID() }
            Button("Cancel") { spoken.stop(); dismiss() }
        }.multilineTextAlignment(.center)
    }

    private var canRouteSpeaker: Bool {
        !routingSpeaker && !starting && !recovering && ![.idle, .connecting, .reconnecting, .paused, .closing, .disconnected, .connectionLost].contains(voice.phase)
    }
    private func activateDeviceSpeaker() {
        guard canRouteSpeaker else {
            if !routingSpeaker { speakerError = "Speaker is available when voice is connected. Try again once connected." }
            return
        }
        routingSpeaker = true
        speakerError = nil
        Task {
            defer { routingSpeaker = false }
            do { try await transport.useDeviceSpeaker(); updateAudioOutput() }
            catch { speakerError = "Couldn’t switch to the speaker. Try again while voice is connected." }
        }
    }
    private func updateAudioOutput() {
        let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
        audioOutput = outputs.map { $0.portType == .builtInSpeaker ? "Device speaker" : $0.portName }.joined(separator: ", ")
        if audioOutput.isEmpty { audioOutput = "Device audio" }
    }
    private func start() async {
        guard !starting, !needsConsent, voice.phase == .idle, let owner = model.profile?.id else { return }
        starting = true; startupError = nil; microphoneDenied = false; defer { starting = false }
        executor.attach(model)
        do {
            try await VoicePermissionGate.authorize { await AVAudioApplication.requestRecordPermission() }
            try Task.checkCancellation()
            guard isVisible, !needsConsent, model.profile?.id == owner else { return }
            if usesDeviceDictation {
                guard scenePhase != .background else { return }
                usageOwner = owner
                await spoken.start(model: model, executor: executor, askMode: askMode, calendarOnly: calendarOnly, onGoodbye: onGoodbye) { dismiss() }
                return
            }
            let credential = try await model.voiceTaskSession(calendarOnly: calendarOnly, foodContext: foodContext)
            try Task.checkCancellation()
            guard isVisible, !needsConsent, model.profile?.id == owner else { return }
            voice.start(credential: credential)
        } catch VoicePermissionGate.Failure.microphoneDenied {
            microphoneDenied = true
            startupError = VoicePermissionGate.Failure.microphoneDenied.localizedDescription
        } catch is CancellationError {
            // If the view remains open, provide an actionable retry instead of
            // leaving the idle “Ready” screen without a live microphone.
            if isVisible { startupError = "Voice setup was interrupted. Try again to start listening." }
        } catch {
            startupError = error.localizedDescription
        }
    }
    private func beginAutomaticRecovery(resetAttempts: Bool = false) {
        if resetAttempts { recoveryAttempt = 0; startupError = nil }
        guard !usesDeviceDictation, recoveryTask == nil, voice.phase == .connectionLost else { return }
        recovering = true
        recoveryTask = Task { @MainActor in
            defer { recoveryTask = nil; recovering = false }
            while recoveryAttempt < 3, !Task.isCancelled, voice.phase == .connectionLost {
                while !connectivity.isConnected, !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(500))
                }
                guard !Task.isCancelled else { return }
                recoveryAttempt += 1
                if recoveryAttempt > 1 { try? await Task.sleep(for: .seconds(Double(recoveryAttempt - 1))) }
                do {
                    let credential = try await model.voiceTaskSession(calendarOnly: calendarOnly, foodContext: foodContext)
                    try Task.checkCancellation()
                    voice.reconnect(credential: credential)
                    for _ in 0..<120 {
                        if voice.phase == .listening || voice.phase == .toolExecution || voice.phase == .paused { return }
                        if voice.phase == .connectionLost { break }
                        try? await Task.sleep(for: .milliseconds(250))
                    }
                } catch is CancellationError { return }
                catch { startupError = error.localizedDescription }
            }
            if voice.phase == .connectionLost {
                let detail = voice.connectionFailureDetail.map { " (\($0))" } ?? ""
                startupError = "Automatic reconnection couldn’t finish\(detail). Your saved tasks are safe. Tap Try Again."
            }
        }
    }
    private func endBackgroundTask() {
        if backgroundTask != .invalid { UIApplication.shared.endBackgroundTask(backgroundTask); backgroundTask = .invalid }
    }
    private func fractionalDate(_ raw: String) -> Date? {
        let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return formatter.date(from: raw)
    }
    private var orb: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 24, paused: reduceMotion || muted || ![.listening, .userSpeaking, .assistantSpeaking, .processing, .toolExecution].contains(phase))) { timeline in
            let time = reduceMotion ? 0 : timeline.date.timeIntervalSinceReferenceDate
            let active = phase == .userSpeaking || phase == .assistantSpeaking
            ZStack {
                ForEach(0..<3) { index in
                    Circle().stroke(Color.nexdoIndigo.opacity(0.08), lineWidth: 2)
                        .frame(width: CGFloat(185 + index * 26), height: CGFloat(185 + index * 26))
                        .scaleEffect(reduceMotion ? 1 : 1 + 0.025 * sin(time * 2 + Double(index)))
                }
                HStack(spacing: 6) {
                    ForEach(0..<25) { index in
                        Capsule().fill(Color.nexdoIndigo.opacity(0.28))
                            .frame(width: 5, height: reduceMotion ? 18 : 8 + (active ? 38 : 12) * abs(sin(time * (active ? 7 : 2) + Double(index) * 0.8)))
                    }
                }
                Image(systemName: muted ? "mic.slash" : "mic")
                    .font(.system(size: 58, weight: .medium)).foregroundStyle(.white)
                    .frame(width: 146, height: 146).background(gradient, in: Circle())
                    .overlay(Circle().stroke(.white.opacity(0.8), lineWidth: 2))
                    .shadow(color: Color.nexdoIndigo.opacity(0.2), radius: 18)
            }.frame(maxWidth: .infinity).frame(height: 260)
        }.accessibilityHidden(true)
    }
}

/// Apple's user-controlled system volume slider; never programmatically changes device volume.
private struct VoiceDeviceVolumeControl: UIViewRepresentable {
    func makeUIView(context: Context) -> MPVolumeView {
        let view = MPVolumeView(frame: .zero)
        view.showsVolumeSlider = true
        return view
    }
    func updateUIView(_ uiView: MPVolumeView, context: Context) {}
}

private extension View {
    func voicePrimary() -> some View {
        buttonStyle(.borderedProminent)
            .tint(Color(red: 0.23, green: 0.14, blue: 0.82))
            .foregroundStyle(.white)
            .fontWeight(.semibold)
    }
}

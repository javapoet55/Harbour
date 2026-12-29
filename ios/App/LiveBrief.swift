import SwiftUI
import AVFoundation
import LiveKit
import UserNotifications

private struct BriefConfiguration: Decodable, Sendable {
    struct Allowance: Decodable, Sendable {
        let remaining, limit: Int
        let resetsAt: String
    }
    let allowance: Allowance?
    let enabled: Bool
    let persona, owner: String
    var isMeera: Bool { persona.lowercased() == "mira" || persona.lowercased() == "meera" }
    var name: String { isMeera ? "Meera" : persona.capitalized }
}

private struct BriefFacts: Codable, Sendable {
    struct Card: Codable, Sendable { let title, detail: String }
    let heading, localNow, timeZone: String
    var cardHeading: String {
        ["Overdue", "Overlaps", "Open tasks", "Matches"].contains(heading) ? "\(heading) (\(total))" : heading
    }
    let cards: [Card]
    let warnings: [String]
    let total: Int
}

private struct BriefSession: Decodable, Sendable {
    let token, opening: String
    var asOf: String? = nil
    let facts: BriefFacts
}

private func briefKey(_ owner: String, _ field: String) -> String {
    "livebrief." + TaskActionCoordinator.ownerKey(owner) + "." + field
}

private struct Sunrise: View {
    var body: some View {
        Canvas { context, size in
            let w = size.width, h = size.height
            let sun = CGPoint(x: w * 0.81, y: h * 0.72)
            context.fill(Path(CGRect(origin: .zero, size: size)), with: .radialGradient(
                Gradient(colors: [.orange, .pink, .purple, .indigo, Color(red: 0.12, green: 0.1, blue: 0.37)]),
                center: sun, startRadius: 0, endRadius: w * 0.59))
            let radius = min(w * 0.085, h * 0.25)
            context.fill(Path(ellipseIn: CGRect(x: sun.x-radius, y: sun.y-radius,
                                                width: radius*2, height: radius*2)), with: .color(Color(red: 1, green: 0.91, blue: 0.73)))
            func ridge(_ points: [CGFloat], _ color: Color) {
                var path = Path()
                path.move(to: CGPoint(x: 0, y: h))
                for (index, level) in points.enumerated() {
                    path.addLine(to: CGPoint(x: CGFloat(index) * w / CGFloat(points.count-1), y: level * h))
                }
                path.addLine(to: CGPoint(x: w, y: h))
                path.closeSubpath()
                context.fill(path, with: .color(color))
            }
            ridge([1,1,0.96,0.92,0.82,0.87,0.72,0.63,0.73,0.61,0.54], Color(red: 0.46, green: 0.28, blue: 0.83))
            ridge([1,1,1,0.98,0.91,0.79,0.83,0.72,0.78,0.64,0.71], Color(red: 0.28, green: 0.2, blue: 0.65))
            ridge([1,1,1,1,0.88,0.93,0.84,0.8,0.88,0.79,0.67], Color(red: 0.14, green: 0.11, blue: 0.42))
        }
        .overlay(LinearGradient(colors: [.black.opacity(0.32), .black.opacity(0.24), .clear, .clear],
                                startPoint: .leading, endPoint: .trailing))
        .accessibilityHidden(true)
    }
}

private struct BriefReminders: View {
    let owner: String
    @Environment(AppModel.self) private var model
    @AppStorage private var minutes: Int
    @State private var enabled = false
    @State private var updating = true
    @State private var editing = false
    @State private var draft = Date.now
    @State private var message = ""

    init(owner: String) {
        self.owner = owner
        _minutes = AppStorage(wrappedValue: 480, briefKey(owner, "morningMinutes"))
    }

    var body: some View {
        VStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 6) {
                Toggle("Morning brief", isOn: Binding(get: { enabled }, set: { schedule($0, minutes) }))
                    .font(.title3.bold()).tint(.green)
                Button {
                    draft = MorningBriefTime(minutes: minutes).pickerDate()
                    editing = true
                } label: {
                    HStack {
                        Text(MorningBriefTime(minutes: minutes).pickerDate(), style: .time)
                            .font(.largeTitle.bold()).minimumScaleFactor(0.75)
                        Image(systemName: "pencil").font(.title3)
                    }.frame(minHeight: 44)
                }
                .buttonStyle(.plain).accessibilityHint("Change morning reminder time")
                .accessibilityIdentifier("brief.morning.time")
                Text("Every day").font(.subheadline)
            }
            .padding(18).background(Sunrise()).clipShape(RoundedRectangle(cornerRadius: 20))
            .disabled(updating)
            if !message.isEmpty { Text(message).font(.footnote).foregroundStyle(.orange) }
        }
        .task(id: owner) {
            let center = UNUserNotificationCenter.current()
            let requests = await center.pendingNotificationRequests()
            guard !Task.isCancelled, model.profile?.id == owner else { return }
            // Retire legacy schedules for this account only.
            let old = [BriefAlert.evening.identifier(owner), BriefAlert.weekly.identifier(owner)]
            center.removePendingNotificationRequests(withIdentifiers: old)
            center.removeDeliveredNotifications(withIdentifiers: old)
            let request = requests.first { $0.identifier == BriefAlert.morning.identifier(owner) }
            enabled = request != nil
            if let trigger = request?.trigger as? UNCalendarNotificationTrigger,
               let hour = trigger.dateComponents.hour, let minute = trigger.dateComponents.minute {
                minutes = hour * 60 + minute
            }
            updating = false
        }
        .sheet(isPresented: $editing) {
            NavigationStack {
                ScrollView {
                    DatePicker("Morning time", selection: $draft, displayedComponents: .hourAndMinute)
                        .datePickerStyle(.wheel).labelsHidden()
                    Text("The reminder opens your brief. You start the call.")
                        .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                .navigationTitle("Morning brief").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { editing = false } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save") {
                            editing = false
                            let value = MorningBriefTime(date: draft).minutes
                            if enabled { schedule(true, value) } else { minutes = value }
                        }
                    }
                }
            }.presentationDetents([.medium, .large])
        }
    }

    private func schedule(_ value: Bool, _ time: Int) {
        updating = true
        Task { await update(value, time) }
    }

    private func update(_ value: Bool, _ time: Int) async {
        let kind = BriefAlert.morning
        defer { updating = false }
        message = ""
        let center = UNUserNotificationCenter.current()
        let id = kind.identifier(owner)
        guard value else {
            center.removePendingNotificationRequests(withIdentifiers: [id])
            center.removeDeliveredNotifications(withIdentifiers: [id])
            enabled = false
            return
        }
        do {
            guard try await center.requestAuthorization(options: [.alert, .sound]) else {
                message = "Allow notifications in Settings to receive reminders."
                return
            }
            guard model.profile?.id == owner else { return }
            let content = UNMutableNotificationContent()
            content.title = kind.title
            content.body = "Open NexDo when you’re ready to talk."
            content.userInfo = ["briefOwner": TaskActionCoordinator.ownerKey(owner), "briefMode": kind.rawValue]
            content.sound = .default
            let trigger = MorningBriefTime(minutes: time).trigger
            try await center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger))
            guard model.profile?.id == owner else {
                center.removePendingNotificationRequests(withIdentifiers: [id])
                return
            }
            minutes = time
            enabled = true
        } catch { message = "Couldn’t schedule the reminder. Try again." }
    }
}

private struct BriefCardLabel: View {
    let config: BriefConfiguration
    @Environment(\.dynamicTypeSize) private var typeSize
    private let thumbnailWidth: CGFloat = 104
    private let thumbnailMinimumHeight: CGFloat = 59
    private let columnSpacing: CGFloat = 12

    var body: some View {
        Group {
            if config.isMeera && !typeSize.isAccessibilitySize {
                // The text sets the row height; the overlay matches that exact height
                // without letting the image inflate the card or compress the text.
                cardText
                    .frame(minHeight: thumbnailMinimumHeight)
                    .padding(.leading, thumbnailWidth + columnSpacing)
                    .overlay(alignment: .leading) {
                        GeometryReader { geometry in
                            meeraThumbnail(width: geometry.size.width, height: geometry.size.height)
                        }
                        .frame(width: thumbnailWidth)
                        .accessibilityHidden(true)
                    }
            } else {
                // Keep the existing stacked layout for accessibility text sizes,
                // and the existing waveform layout for other assistants.
                let layout = typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
                    : AnyLayout(HStackLayout(spacing: columnSpacing))
                layout {
                    if config.isMeera {
                        meeraThumbnail(width: thumbnailWidth, height: thumbnailMinimumHeight)
                    } else {
                        Image(systemName: "waveform.circle.fill").font(.largeTitle)
                            .accessibilityHidden(true)
                    }
                    cardText
                }
            }
        }
        .padding(12)
        .foregroundStyle(.white)
        .background(LinearGradient(colors: [Color(red: 0.1, green: 0.17, blue: 0.34), .indigo], startPoint: .leading, endPoint: .trailing), in: RoundedRectangle(cornerRadius: 20))
    }

    private func meeraThumbnail(width: CGFloat, height: CGFloat) -> some View {
        Image("meera-thumbnail")
            .resizable().scaledToFill()
            .frame(width: width, height: height)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(.white.opacity(0.35), lineWidth: 1)
            }
            .accessibilityHidden(true)
    }

    private var cardText: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 3) {
                Text("Talk to \(config.name)").font(.headline)
                Text("Review your schedule and priorities")
                    .font(.footnote)
                    .foregroundStyle(.white.opacity(0.92))
                Text("Your Executive Personal Assistant")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.white.opacity(0.86))
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.right").font(.subheadline.weight(.semibold))
                .accessibilityHidden(true)
        }
    }
}

struct LiveBriefEntry: View {
    @Environment(AppModel.self) private var model
    @State private var config: BriefConfiguration?
    @State private var presenting = false
    @ObservedObject private var alerts = BriefAlertRoute.shared

    private func openAlert() {
        guard let config, config.enabled, config.owner == model.profile?.id,
              let pending = alerts.destination, pending.owner == TaskActionCoordinator.ownerKey(config.owner) else { return }
        alerts.destination = nil
        guard !presenting else { return }
        presenting = true
    }

    var body: some View {
        VStack(spacing: 0) {
            if let config, config.enabled, config.owner == model.profile?.id {
                Button {
                    presenting = true
                } label: {
                    BriefCardLabel(config: config)
                }
                .buttonStyle(.plain)
                .fullScreenCover(isPresented: $presenting) { BriefConversation(config: config).environment(model) }
            }
        }
        .task(id: model.profile?.id) {
            config = try? await model.momentAPI.request("/api/live-brief", timeout: 10)
            openAlert()
        }
        .onChange(of: alerts.destination) { _, _ in openAlert() }
    }
}

private struct BriefConversation: View {
    let config: BriefConfiguration
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @StateObject private var call = BriefCall()
    @State private var question = ""
    @FocusState private var typing: Bool
    // Invalid saved choices (including the retired Detailed option) use the AppStorage default.
    private enum Length: String { case quick, standard }
    @AppStorage private var length: Length
    @AppStorage private var style: String
    @AppStorage private var learnHours: Bool

    init(config: BriefConfiguration) {
        self.config = config
        _length = AppStorage(wrappedValue: Length.standard, briefKey(config.owner, "length"))
        _style = AppStorage(wrappedValue: "warm", briefKey(config.owner, "style"))
        _learnHours = AppStorage(wrappedValue: false, briefKey(config.owner, "learnHours"))
    }
    @State private var selected: Int?
    @State private var allowance: BriefConfiguration.Allowance?
    @State private var refreshID = UUID()

    private func refreshAllowance() async {
        guard phase == .active, !call.active else { return }
        do {
            let latest: BriefConfiguration = try await model.momentAPI.request("/api/live-brief?allowance=1", timeout: 10)
            guard !Task.isCancelled, latest.owner == config.owner, model.profile?.id == config.owner else { return }
            allowance = latest.allowance
        } catch {
            if !Task.isCancelled { allowance = nil }
        }
    }

    @ViewBuilder private var usage: some View {
        if let allowance {
            VStack(alignment: .leading, spacing: 4) {
                Text("\(allowance.remaining) of \(allowance.limit) briefs left today").font(.headline)
                    .accessibilityIdentifier("brief.remaining")
                    .task(id: allowance.resetsAt) {
                        guard let reset = try? Date(allowance.resetsAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)),
                              reset.timeIntervalSinceNow > 0 else { return }
                        try? await Task.sleep(for: .seconds(reset.timeIntervalSinceNow + 1))
                        if !Task.isCancelled { await refreshAllowance() }
                    }
                if allowance.remaining == 0 {
                    if let reset = try? Date(allowance.resetsAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) {
                        Text("Resets \(reset.formatted(date: .abbreviated, time: .shortened))").font(.subheadline)
                    }
                    Text("Daily limit reached. You can still use Ask NexDo.").foregroundStyle(.orange)
                    Button("Refresh allowance") { refreshID = UUID() }
                }
            }
        }
    }

    @State private var privacy = false

    private var setup: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                VStack(alignment: .leading, spacing: 8) {
                    Label { Text("Your briefing") } icon: { Image(systemName: "waveform.circle.fill").foregroundStyle(.mint) }
                        .font(.largeTitle.bold()).foregroundStyle(.white)
                    usage
                }
                BriefReminders(owner: config.owner)
                VStack(alignment: .leading, spacing: 10) {
                    Text("Preferences").font(.title2.bold())
                    VStack(spacing: 0) {
                        LabeledContent("Brief length") {
                            Picker("Brief length", selection: $length) {
                                Text("Quick").tag(Length.quick)
                                Text("Standard").tag(Length.standard)
                            }.labelsHidden()
                        }.frame(minHeight: 48)
                        Divider()
                        LabeledContent("Tone") {
                            Picker("Tone", selection: $style) {
                                Text("Warm").tag("warm")
                                Text("Direct").tag("direct")
                                Text("Coaching").tag("coach")
                            }.labelsHidden()
                        }.frame(minHeight: 48)
                        Divider()
                        Toggle("Learn preferred hours", isOn: $learnHours)
                            .tint(.green).padding(.vertical, 8)
                    }
                    .pickerStyle(.menu).tint(.white)
                    .padding(.horizontal, 16).padding(.vertical, 4)
                    .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 16))
                }
                VStack(spacing: 8) {
                    Button {
                        call.start(model: model, config: config, length: length.rawValue, mode: "morning", style: style, learnHours: learnHours)
                    } label: {
                        Label("Allow and start brief", systemImage: "waveform")
                            .font(.headline).frame(maxWidth: .infinity, minHeight: 34)
                    }
                    .buttonStyle(.borderedProminent).controlSize(.large)
                    .tint(Color(red: 0.02, green: 0.48, blue: 0.26))
                    .foregroundStyle(.white)
                    .disabled(allowance?.remaining == 0)
                    Button { privacy = true } label: {
                        HStack {
                            Text("Privacy details")
                            Image(systemName: "chevron.right").font(.caption)
                        }.frame(minHeight: 44)
                    }.font(.subheadline.bold())
                }.frame(maxWidth: .infinity)
            }.padding(.vertical, 12)
        }
        .sheet(isPresented: $privacy) {
            NavigationStack {
                List {
                    Section("Live brief") {
                        Text("Our AI system uses a third-party voice service to process your first name, microphone audio, typed questions, relevant tasks and calendar details, changes and suggestions for this call. Your camera stays off.")
                        Text("Calls last up to five minutes. You approve each change.")
                        Text("You agree not to use political, restricted or abusive language with AI.")
                    }
                    Section("Preferred hours") {
                        Text("When enabled, the last six weeks of completed focus sessions help suggest work times. Turn it off to stop analysis. Calendar settings stay unchanged.")
                    }
                    Section("On this iPhone") {
                        Text("Preferences and the last brief time are saved for this account. Reminders open setup without starting a call.")
                    }
                }
                .navigationTitle("Privacy details").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { privacy = false } } }
            }
        }
    }

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                Text("\(config.name) · AI assistant").font(.headline)
                if call.ready { BriefPlaybackIndicator(meter: call.meter) }
                Spacer()
                Button("Close", systemImage: "xmark.circle.fill") { call.stop(); dismiss() }
                    .labelStyle(.iconOnly).font(.title).tint(Color(red: 0.8, green: 0.74, blue: 1))
            }
            if call.active {
                ZStack {
                    if let track = call.video {
                        SwiftUIVideoView(track).clipShape(RoundedRectangle(cornerRadius: 22))
                    } else if call.ready {
                        VStack(spacing: 12) {
                            Image(systemName: "waveform.circle.fill").font(.system(size: 68)).foregroundStyle(.mint)
                            Text("Live audio · Waiting for video").font(.subheadline)
                        }
                    } else { ProgressView("Preparing your brief…") }
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
                ScrollView {
                    Text(call.caption.isEmpty ? "Interrupt anytime or type a question." : call.caption)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if let facts = call.facts {
                        Text("\(facts.cardHeading) · \(facts.timeZone)").font(.caption).foregroundStyle(.secondary)
                            .accessibilityIdentifier("brief.cards.heading")
                        ForEach(facts.warnings, id: \.self) { Text($0).font(.caption).foregroundStyle(.orange) }
                        ScrollView(.horizontal) {
                            HStack {
                                ForEach(facts.cards.indices, id: \.self) { index in
                                    let card = facts.cards[index]
                                    Button {
                                        selected = selected == index ? nil : index
                                    } label: {
                                        VStack(alignment: .leading) {
                                            Text(card.title).font(.headline)
                                            Text(card.detail).font(.subheadline).lineLimit(selected == index ? nil : 2)
                                        }.frame(width: 200, alignment: .leading).padding()
                                        .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 16))
                                    }.buttonStyle(.plain)
                                }
                            }
                        }
                    }
                }.frame(maxHeight: 210)
                if call.ready {
                    HStack {
                        TextField("When am I free?", text: $question).textFieldStyle(.roundedBorder)
                            .focused($typing)
                            .onSubmit { send() }
                        Button("Send", systemImage: "paperplane.fill") { send() }.labelStyle(.iconOnly)
                    }
                }
                HStack {
                    if call.ready {
                        Button(call.muted ? "Unmute" : "Mute", systemImage: call.muted ? "mic.slash" : "mic") { call.toggleMute() }
                        Button("Interrupt", systemImage: "stop.fill") { call.interrupt() }
                    }
                    Button("End", systemImage: "phone.down.fill") { call.stop(); dismiss() }.tint(.red)
                }.buttonStyle(.borderedProminent).controlSize(.large)
            } else {
                setup
            }
            if !call.notice.isEmpty { Text(call.notice).font(.callout).foregroundStyle(.orange) }
        }
        .padding().background(Color(red: 0.06, green: 0.09, blue: 0.19).ignoresSafeArea())
        .preferredColorScheme(.dark)
        .tint(call.active ? Color.accentColor : Color(red: 0.8, green: 0.74, blue: 1))
        .sheet(item: Binding(get: { call.review }, set: { _ in })) { item in
            VStack(alignment: .leading, spacing: 18) {
                Text(item.title).font(.title2.bold())
                ScrollView {
                    Text(item.summary).frame(maxWidth: .infinity, alignment: .leading)
                }
                Text("Only the button below approves this change.").font(.footnote).foregroundStyle(.secondary)
                Button {
                    call.decide(item, confirm: true, model: model)
                } label: {
                    Text(call.saving ? "Please wait…" : item.label).frame(maxWidth: .infinity)
                }.buttonStyle(.borderedProminent).tint(item.destructive ? .red : .blue)
                Button("Cancel", role: .cancel) {
                    call.decide(item, confirm: false, model: model)
                }.frame(maxWidth: .infinity)
            }
            .padding(24).controlSize(.large).disabled(call.saving)
            .interactiveDismissDisabled().presentationDetents([.medium, .large])
        }
        .task(id: refreshID) { await refreshAllowance() }
        .onChange(of: call.active) { _, active in
            if active { allowance = nil } else { refreshID = UUID() }
        }
        .onChange(of: phase) { _, value in if value == .active { refreshID = UUID() } }
        .onDisappear { call.stop() }
        .onChange(of: phase) { _, value in if value == .background { call.stop() } }
        .onChange(of: model.profile?.id) { _, value in if value != config.owner { call.stop(); dismiss() } }
        .onReceive(NotificationCenter.default.publisher(for: .NSSystemTimeZoneDidChange)) { _ in call.stop("Time zone changed. Restart your brief.") }
    }

    private func send() {
        let text = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, call.ready else { return }
        typing = false
        call.ask(String(text.prefix(450)))
        question = ""
    }
}

// Measure only the mixed playout signal. No samples or transcripts are retained.
private final class BriefMeter: NSObject, AudioRenderer, @unchecked Sendable {
    private let lock = NSLock()
    private var lastSound: TimeInterval = -100
    var audible: Bool {
        lock.withLock { ProcessInfo.processInfo.systemUptime - lastSound < 0.45 }
    }

    nonisolated func render(pcmBuffer: AVAudioPCMBuffer) {
        let count = Int(pcmBuffer.frameLength)
        guard count > 0 else { return }
        let loud: Bool
        if let f = pcmBuffer.floatChannelData?[0] {
            loud = (0..<count).contains { abs(f[$0]) > 0.01 }
        } else if let i = pcmBuffer.int16ChannelData?[0] {
            loud = (0..<count).contains { abs(Int(i[$0])) > 328 }
        } else { return }
        if loud { lock.withLock { lastSound = ProcessInfo.processInfo.systemUptime } }
    }
}

private struct BriefPlaybackIndicator: View {
    let meter: BriefMeter
    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.3)) { _ in
            let session = AVAudioSession.sharedInstance()
            let volume = Int(session.outputVolume * 100)
            let route = session.currentRoute.outputs.first?.portType.rawValue ?? "No output"
            let playing = meter.audible && AudioManager.shared.isEngineRunning && volume > 0
            Image(systemName: volume == 0 ? "speaker.slash" : "waveform")
                .foregroundStyle(playing ? Color.mint : Color.secondary)
                .accessibilityLabel(playing ? "Playing audio" : "Audio output")
                .accessibilityValue("\(route), \(volume)%")
        }
    }
}

private struct ChangeReview: Decodable, Identifiable, Sendable {
    let id, title, summary, label: String
    let destructive: Bool
}

private struct ChangeReply: Decodable, Sendable {
    let proposal: ChangeReview?
    let message: String
    let saved: Bool?
}

@MainActor private final class BriefCall: NSObject, ObservableObject, RoomDelegate {
    let meter = BriefMeter()
    @Published var review: ChangeReview?
    @Published var saving = false
    @Published var active = false
    @Published var ready = false
    @Published var muted = false
    @Published var video: VideoTrack?
    @Published var caption = ""
    @Published var notice = ""
    @Published var facts: BriefFacts?
    private var room: Room?
    private var poll: Task<Void, Never>?
    private var idle: Task<Void, Never>?
    private var lastActivity = Date()
    private var session: BriefSession?
    private var api: APIClient?
    private var owner = ""
    private var conversation = ""
    private var admitted = false
    private var toggling = false
    private var parts: [String] = []
    private var pending: [String: [[String: Any]]] = [:]
    private var handled = Set<String>()
    private var delegations: [String: BriefTurn] = [:]
    private var overdueRead: Task<BriefFacts, Error>?
    private var cardFallback: Task<Void, Never>?
    private var turn = BriefTurn()
    private var work: Task<Void, Never>?
    private var receivingSpeech = false
    private var interruptID = ""

    // Transcript fragments can arrive while a lookup is in flight. Finish the
    // tool exchange even if a new utterance starts, or Nuance waits for its result.
    private func nextTurn() {
        cardFallback?.cancel()
        cardFallback = nil
        overdueRead = nil
        facts = nil
        caption = ""
        turn = BriefTurn()
        receivingSpeech = false
    }

    func start(model: AppModel, config: BriefConfiguration, length: String, mode: String, style: String, learnHours: Bool) {
        guard !active else { return }
        // Use a separate subscriber connection so Mira's video can negotiate
        // independently of the microphone-only publishing connection.
        let room = Room(delegate: self, roomOptions: RoomOptions(singlePeerConnection: false))
        self.room = room
        AudioManager.shared.add(remoteAudioRenderer: meter)
        active = true
        notice = ""
        owner = config.owner
        let api = model.momentAPI
        self.api = api
        lastActivity = Date()
        idle = Task {
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                guard !Task.isCancelled, self.room === room else { return }
                if video == nil {
                    for participant in room.remoteParticipants.values {
                        for case let publication as RemoteTrackPublication in participant.videoTracks {
                            if let track = publication.track as? VideoTrack {
                                video = track
                            } else if !publication.isSubscribed {
                                try? await publication.set(subscribed: true)
                            }
                        }
                    }
                }
                if Date().timeIntervalSince(lastActivity) > 90 { stop("Call ended after 90 seconds of inactivity."); return }
            }
        }
        poll = Task {
            do {
                guard await AVAudioApplication.requestRecordPermission() else {
                    if self.room === room { stop("Allow microphone access in Settings, or use Ask NexDo.") }
                    return
                }
                try Task.checkCancellation()
                try await model.synchronizeDeviceTimeZone(checkServer: true)
                guard model.profile?.id == config.owner, self.room === room else { throw APIError.signedOut }
                let zone = TimeZone.autoupdatingCurrent.identifier
                var preferences: [String: Any] = ["mode": mode, "style": style, "learnHours": learnHours]
                preferences["since"] = UserDefaults.standard.string(forKey: briefKey(owner, "last"))
                let body: [String: Any] = ["owner": owner, "consent": true, "supportsChanges": true,
                    "timeZone": zone, "length": length, "personal": preferences]
                let result: BriefSession = try await api.request("/api/live-brief", method: "POST", body: JSONSerialization.data(withJSONObject: body), timeout: 25)
                try Task.checkCancellation()
                session = result
                facts = result.facts
                let created: Created = try await vendor("/conversation", token: result.token,
                    body: JSONSerialization.data(withJSONObject: ["timezone": zone, "max_session_seconds": 300]))
                try Task.checkCancellation()
                conversation = created.id
                var after = 0
                while !Task.isCancelled {
                    let page: Page = try await vendor("/conversation/\(created.id)/events?after=\(after)", token: result.token)
                    try Task.checkCancellation()
                    for event in page.events where event.id > after {
                        after = event.id
                        if event.type == "ended" { stop("Call ended."); return }
                        if event.type == "admitted", !admitted, let url = event.livekit_url, url.hasPrefix("wss://"), let token = event.token {
                            admitted = true
                            Task {
                                do {
                                    try await room.connect(url: url, token: token)
                                    guard self.room === room else { await room.disconnect(); return }
                                    try await room.localParticipant.setMicrophone(enabled: true)
                                } catch { if self.room === room { stop("Unable to join. Check your microphone or use Ask NexDo.") } }
                            }
                        }
                    }
                }
            } catch APIError.server(429, let message) {
                if self.room === room { stop(message) }
            } catch APIError.response(429) {
                if self.room === room { stop("Live brief limit reached. Check your allowance or use Ask NexDo.") }
            } catch APIError.signedOut {
                if self.room === room { stop("Please sign in again to start a live brief.") }
            } catch APIError.server(409, _) {
                if self.room === room { stop("Account or time zone changed. Restart the brief.") }
            } catch {
                if self.room === room { stop("Couldn’t connect to the live brief. Try again or use Ask NexDo.") }
            }
        }
    }

    private struct Created: Decodable { let id: String }
    private struct Page: Decodable {
        struct Event: Decodable { let id: Int; let type: String; let livekit_url, token: String? }
        let events: [Event]
    }

    private func vendor<T: Decodable>(_ path: String, token: String, body: Data? = nil) async throws -> T {
        var request = URLRequest(url: URL(string: "https://api.nuancelabs.ai" + path)!)
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 35
        if let body {
            request.httpMethod = "POST"
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { throw APIError.invalidResponse }
        return try JSONDecoder().decode(T.self, from: data)
    }

    func stop(_ message: String = "") {
        review = nil; saving = false
        poll?.cancel(); idle?.cancel()
        poll = nil; idle = nil
        let previous = room
        if previous != nil { AudioManager.shared.remove(remoteAudioRenderer: meter) }
        if !conversation.isEmpty, !admitted, let token = session?.token,
           let url = URL(string: "https://api.nuancelabs.ai/conversation/\(conversation)/abandon") {
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
            request.httpBody = Data()
            URLSession.shared.dataTask(with: request).resume()
        }
        room = nil; api = nil; session = nil; facts = nil; video = nil
        active = false; ready = false; muted = false; toggling = false; admitted = false
        caption = ""; notice = message; conversation = ""
        work?.cancel(); work = nil
        pending.removeAll(); delegations.removeAll(); nextTurn(); parts.removeAll(); handled.removeAll()
        if let previous {
            Task {
                _ = try? await previous.localParticipant.setMicrophone(enabled: false)
                try? await previous.localParticipant.publish(data: Data(#"{"type":"session.close"}"#.utf8), options: DataPublishOptions(topic: "nuance_live", reliable: true))
                await previous.disconnect()
            }
        }
    }

    func toggleMute() {
        guard let room, !toggling else { return }
        toggling = true
        let next = !muted
        Task {
            do {
                try await room.localParticipant.setMicrophone(enabled: !next)
                if self.room === room { muted = next; toggling = false }
            } catch { if self.room === room { stop("Unable to change microphone state. Call ended.") } }
        }
    }

    private func publish(_ event: [String: Any], to room: Room) async throws {
        guard self.room === room else { throw CancellationError() }
        let data = try JSONSerialization.data(withJSONObject: event)
        try await room.localParticipant.publish(data: data, options: DataPublishOptions(topic: "nuance_live", reliable: true))
    }

    private func stopSpeech(in room: Room) async throws {
        interruptID = UUID().uuidString
        try await publish(["type": "session.output_audio.interrupt", "event_id": interruptID], to: room)
    }

    func interrupt() {
        guard let room else { return }
        Task { try? await stopSpeech(in: room) }
    }

    func ask(_ text: String) {
        guard let room else { return }
        nextTurn()
        finishQuestion(text)
        lastActivity = Date(); notice = ""
        Task {
            do {
                try await stopSpeech(in: room)
                try await publish(["type": "response.item.create", "item": ["type":"message", "role":"user", "content":text]], to: room)
                try await publish(["type":"response.create"], to: room)
            } catch { if self.room === room { notice = "Could not send your question." } }
        }
    }

    nonisolated func room(_ room: Room, didDisconnectWithError error: LiveKitError?) {
        Task { @MainActor in if self.room === room { self.stop("Call ended.") } }
    }

    nonisolated func room(_ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication) {
        guard let track = publication.track as? VideoTrack else { return }
        Task { @MainActor in if self.room === room { self.video = track } }
    }

    nonisolated func room(_ room: Room, participant: RemoteParticipant?, didReceiveData data: Data, forTopic topic: String, encryptionType: EncryptionType) {
        if topic == "clock-sync" {
            let now = Date().timeIntervalSince1970
            guard var ping = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  ping["type"] as? String == "clock_sync_ping" else { return }
            ping["type"] = "clock_sync_pong"; ping["t1"] = now; ping["t2"] = Date().timeIntervalSince1970
            guard let bytes = try? JSONSerialization.data(withJSONObject: ping) else { return }
            Task { try? await room.localParticipant.publish(data: bytes, options: DataPublishOptions(topic: topic, reliable: true)) }
        } else if topic == "nuance_live" {
            Task { @MainActor in if self.room === room { self.receive(data, room: room) } }
        }
    }

    private func receive(_ data: Data, room: Room) {
        guard let event = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = event["type"] as? String else { return }
        switch type {
        case "message.part":
            guard let index = event["index"] as? Int, let count = event["count"] as? Int,
                  (1...256).contains(count), let text = event["text"] as? String else { return }
            if index == 0 { parts.removeAll() }
            guard index == parts.count else { return }
            parts.append(text)
            if parts.count == count {
                let bytes = Data(parts.joined().utf8); parts.removeAll()
                receive(bytes, room: room)
            }
        case "session.started":
            guard let session, !ready else { return }
            ready = true; lastActivity = Date()
            Task {
                do {
                    try await publish(["type":"response.create","response":["instructions":session.opening]], to: room)
                    if self.room === room, let asOf = session.asOf {
                        UserDefaults.standard.set(asOf, forKey: briefKey(owner, "last"))
                    }
                }
                catch { if self.room === room { stop("Couldn’t start your briefing.") } }
            }
        case "session.input_transcript.delta":
            if !receivingSpeech {
                nextTurn()
                receivingSpeech = true
            }
            turn.appendInput(event["delta"] as? String ?? "")
            lastActivity = Date()
        case "session.input_transcript.done":
            // A correction is still the same question.
            if !receivingSpeech, !(event["replaces_event_id"] is String) { nextTurn() }
            receivingSpeech = false
            finishQuestion(event["text"] as? String ?? event["transcript"] as? String)
            lastActivity = Date()
        case "session.output_transcript.delta":
            lastActivity = Date()
            if notice == "I couldn’t check that. Please ask again." { notice = "" }
            caption = String((caption + (event["delta"] as? String ?? "")).suffix(200))
        case "session.closed": stop("Call ended.")
        case "error", "response.failed":
            // Stopping an already silent avatar can race with the end of speech.
            let error = event["error"] as? [String: Any]
            if error?["code"] as? String == "command_refused",
               error?["client_event_id"] as? String == interruptID { return }
            notice = "I couldn’t check that. Please ask again."
        case "response.event":
            guard let id = event["delegation_id"] as? String, let inner = event["event"] as? [String: Any] else { return }
            // A delegation can finish after the next utterance has started.
            if delegations[id] == nil { delegations[id] = turn }
            if inner["type"] as? String == "response.output_item.done",
               let item = inner["item"] as? [String: Any], item["type"] as? String == "function_call",
               let key = item["call_id"] as? String, handled.insert(key).inserted {
                pending[id, default: []].append(item)
            }
            if inner["type"] as? String == "response.completed" {
                guard let question = delegations.removeValue(forKey: id),
                      let calls = pending.removeValue(forKey: id) else { return }
                let previous = work
                work = Task {
                    await previous?.value
                    guard !Task.isCancelled, self.room === room else { return }
                    await answer(calls, question: question, room: room)
                }
            }
        default: break
        }
    }

    func decide(_ item: ChangeReview, confirm: Bool, model: AppModel) {
        guard review?.id == item.id, !saving, let room, let api, let zone = session?.facts.timeZone,
              model.profile?.id == owner else { return }
        saving = true
        lastActivity = Date()
        Task {
            let body: [String: Any] = ["owner": owner, "consent": true, "timeZone": zone,
                "supportsChanges": true, "decision": ["id": item.id, "confirm": confirm]]
            do {
                let result: ChangeReply = try await api.request("/api/live-brief", method: "POST",
                    body: JSONSerialization.data(withJSONObject: body), timeout: 35)
                if result.saved == true, model.profile?.id == owner {
                    Task { await model.refresh() }
                }
                guard self.room === room else { return }
                review = nil; saving = false; notice = result.message
                nextTurn()
                try? await publish(["type": "response.create", "response": [
                    "instructions": "Report this NexDo result once. Do not call tools. " + result.message
                ]], to: room)
            } catch {
                guard self.room === room else { return }
                review = nil; saving = false
                notice = confirm ? "Couldn’t verify the change. Check your schedule before trying again." : "Cancelled."
                if confirm { await model.refresh() }
            }
        }
    }

    private func finishQuestion(_ text: String?) {
        turn.finalizeInput(text)
        cardFallback?.cancel()
        let question = turn
        guard question.asksOverdue, let api, let zone = session?.facts.timeZone else { return }
        if facts?.heading != "Overdue" { facts = nil }
        // Meera can speak a count from the opening brief without delegating a read.
        // Populate the cards silently, sharing the same request with a delegated read.
        cardFallback = Task {
            do {
                try await Task.sleep(for: .milliseconds(400))
                guard question === turn, facts == nil else { return }
                let result = try await readFacts(["kind": "overdue"], question: question, api: api, zone: zone)
                guard !Task.isCancelled, question === turn, facts == nil else { return }
                facts = result
            } catch { /* A missing card must never trigger an extra spoken reply. */ }
        }
    }

    private func readFacts(_ args: [String: Any], question: BriefTurn, api: APIClient, zone: String) async throws -> BriefFacts {
        let share = question === turn && args["kind"] as? String == "overdue" && args["query"] == nil
        if share, let overdueRead { return try await overdueRead.value }
        let body: [String: Any] = ["owner":owner, "consent":true, "timeZone":zone, "tool":["name":"read_schedule","arguments":args]]
        let data = try JSONSerialization.data(withJSONObject: body)
        let request = Task<BriefFacts, Error> {
            try await api.request("/api/live-brief", method:"POST", body: data, timeout:15)
        }
        if share { overdueRead = request }
        return try await request.value
    }

    private func answer(_ calls: [[String: Any]], question: BriefTurn, room: Room) async {
        guard let api, let zone = session?.facts.timeZone else { return }
        let shouldSpeak = question.claimReply()
        do {
            for item in calls {
                try Task.checkCancellation()
                guard self.room === room, let id = item["call_id"] as? String else { return }
                var output = #"{"error":{"message":"Schedule unavailable. Do not guess."}}"#
                if let name = item["name"] as? String, ["read_schedule", "propose_change"].contains(name), let raw = item["arguments"] as? String,
                   let original = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any] {
                    let args = name == "read_schedule" ? question.readArguments(original) : original
                    let key = try BriefTurn.key(["name": name, "arguments": args])
                    if let cached = question[key] {
                        output = cached
                    } else if name == "propose_change" {
                        var message = "Finish the current review first. Nothing else was changed."
                        if review == nil, question === turn {
                            let body: [String: Any] = ["owner": owner, "consent": true, "timeZone": zone,
                                "supportsChanges": true, "tool": ["name": name, "arguments": args]]
                            do {
                                let result: ChangeReply = try await api.request("/api/live-brief", method: "POST",
                                    body: JSONSerialization.data(withJSONObject: body), timeout: 15)
                                guard self.room === room, !Task.isCancelled else { return }
                                if question === turn {
                                    review = result.proposal
                                    message = result.message
                                    notice = review == nil ? message : ""
                                }
                            } catch {
                                message = "Couldn’t prepare this change. Nothing was saved."
                            }
                        }
                        // The review ID stays on this device. The delegate can only propose.
                        output = String(decoding: try JSONEncoder().encode(["message": message]), as: UTF8.self)
                        question[key] = output
                    } else {
                        do {
                            let result = try await readFacts(args, question: question, api: api, zone: zone)
                            guard self.room === room else { return }
                            try Task.checkCancellation()
                            if question === turn && (!question.asksOverdue || result.heading == "Overdue") {
                                facts = result
                                notice = ""
                            }
                            output = String(decoding: try JSONEncoder().encode(result), as: UTF8.self)
                            question[key] = output
                        } catch APIError.signedOut { stop("Please sign in again."); return }
                        catch APIError.server(409, _) { stop("Account or time zone changed. Restart the brief."); return }
                        catch { if !Task.isCancelled, question === turn { notice = "Schedule unavailable. Please try again." } }
                    }
                }
                try Task.checkCancellation()
                // Acknowledge repeat tool calls silently, including calls with new IDs.
                var result: [String: Any] = ["type":"function_call_output","call_id":id,"output":output]
                if !shouldSpeak || question !== turn { result["reply"] = false }
                try await publish(["type":"response.item.create","item":result], to:room)
            }
            try Task.checkCancellation()
            try await publish(["type":"response.create"], to:room)
        } catch { if !Task.isCancelled, self.room === room { stop("The live connection was interrupted.") } }
    }
}

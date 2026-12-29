import SwiftUI
import AVFoundation

/// Shopping never requests a realtime credential. Only the reviewed text goes to the grocery parser.
@MainActor final class ShoppingVoice: ObservableObject {
    @Published private(set) var listening = false
    @Published private(set) var connecting = false
    @Published private(set) var finishing = false
    @Published var text = ""
    @Published var error: String?
    private var requestingPermission = false
    private let input: any TaskSpeechInput
    private var run = UUID()
    private var turn = UUID()
    private var prefix = ""
    private var timer: Task<Void, Never>?
    private var finalWait: Task<Void, Never>?
    private var started: DispatchTime?
    private var record: ((UUID, Int) -> Void)?
    private var budget = 0

    init(input: any TaskSpeechInput) { self.input = input }

    func start(microphone: () async -> Bool, allowance: () async throws -> Int,
               record: @escaping (UUID, Int) -> Void) async {
        guard !listening, !connecting, !finishing else { return }
        error = nil
        connecting = true
        let id = UUID()
        run = id
        requestingPermission = true
        let granted = await microphone()
        guard id == run else { return }
        guard granted else { stop("Allow microphone access in Settings, or type your items."); return }
        let authorized = await input.authorize()
        guard id == run else { return }
        requestingPermission = false
        guard authorized else { stop("Allow Speech Recognition in Settings, or type your items."); return }
        do {
            let remaining = try await allowance()
            guard id == run else { return }
            guard remaining > 0 else { stop("Monthly voice limit reached. You can still type your items."); return }
            budget = min(300, remaining)
            self.record = record
            beginTurn()
            timer = Task { [weak self, budget] in
                try? await Task.sleep(for: .seconds(budget))
                guard !Task.isCancelled, let self, self.run == id else { return }
                self.error = remaining <= 300 ? "Monthly voice limit reached. Review your items." : "Five minutes reached. Review your items."
                self.finish()
            }
        } catch {
            if id == run { stop("Couldn’t check your voice allowance. Retry or type your items.") }
        }
    }

    private func beginTurn() {
        let id = UUID()
        turn = id
        prefix = text.trimmingCharacters(in: .whitespacesAndNewlines)
        input.begin(preferPhone: true, shortAnswer: false) { [weak self] event in
            guard let self, self.turn == id else { return }
            self.receive(event)
        }
    }

    private func receive(_ event: TaskSpeechEvent) {
        switch event {
        case .ready:
            guard !finishing else { return }
            if started == nil { started = .now() }
            connecting = false
            listening = true
        case .waitingForSound, .activity: break
        case .speechEnded:
            // End this recognition request on a natural pause. The next one gets a new ID.
            if !finishing && finalWait == nil { endTurn() }
        case .words(let words, let final):
            // Apple sends the entire hypothesis each time, not a delta.
            let value = words.trimmingCharacters(in: .whitespacesAndNewlines)
            if !value.isEmpty { text = prefix.isEmpty ? value : prefix + "; " + value }
            if text.utf16.count >= 12000 { stop("Transcript full. Shorten it before adding items."); return }
            if final { advance() }
        case .unrecognized:
            stop(text.isEmpty ? "No speech detected. Try again or type your items." : nil)
        case .failed(let message): stop(message)
        }
    }

    private func endTurn() {
        input.endAudio()
        let id = turn
        finalWait = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled, let self, self.turn == id else { return }
            self.advance()
        }
    }

    private func advance() {
        finalWait?.cancel()
        finalWait = nil
        if finishing { close() } else { beginTurn() }
    }

    func finish() {
        guard !finishing else { return }
        guard listening else { close(); return }
        finishing = true
        listening = false
        if finalWait == nil { endTurn() }
    }

    func sceneChanged(to phase: ScenePhase) {
        let scene: ShoppingVoiceScene = switch phase { case .active: .active; case .background: .background; default: .inactive }
        if ShoppingVoiceScene.shouldClose(scene, requestingPermission: requestingPermission) { close() }
    }

    private func stop(_ message: String?) { error = message; close() }

    func close() {
        let id = run
        run = UUID()
        turn = UUID()
        timer?.cancel()
        timer = nil
        finalWait?.cancel()
        finalWait = nil
        input.cancel()
        if let started {
            let elapsed = Double(DispatchTime.now().uptimeNanoseconds - started.uptimeNanoseconds) / 1_000_000_000
            record?(id, min(budget, max(1, Int(elapsed.rounded()))))
        }
        started = nil
        record = nil
        requestingPermission = false
        listening = false
        connecting = false
        finishing = false
    }
}

struct ShoppingVoiceView:View {
    @ObservedObject var store:ShoppingStore
    let onAdd:([GroceryItem])->Void
    @StateObject private var voice=ShoppingVoice(input: DeviceTaskSpeechInput(shopping: true))
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @AppStorage("shopping.liveTranscriptionEnabled") private var consent = true
    @State private var startBell = ShoppingVoiceBell()
    @State private var operation: Task<Void, Never>?
    @State private var parsing=false
    @State private var error:String?
    var body:some View {
        NavigationStack {
            ZStack{TodayBackdrop();ScrollView{VStack(spacing:22){
                Text("Tell me what to add").font(.largeTitle.bold())
                Text("Try “six bananas, one gallon of milk, and two bags of rice 5 kg.”").foregroundStyle(.secondary)
                Button{
                    error = nil
                    if voice.listening { voice.finish() }
                    else {
                        startBell.play()
                        operation = Task {
                            guard !Task.isCancelled, consent else { return }
                            await voice.start(microphone: { await AVAudioApplication.requestRecordPermission() },
                                              allowance: { try await store.remainingVoiceSeconds() },
                                              record: { [store] id, seconds in store.recordDictation(id, seconds: seconds) })
                        }
                    }
                }label:{
                    Image(systemName:voice.listening ? "pause.fill":"mic.fill").font(.system(size:48)).foregroundStyle(.white).frame(width:140,height:140).background(NexdoTheme.gradient,in:Circle()).shadow(color:.nexdoIndigo.opacity(0.2),radius:24)
                }.disabled(parsing || !consent || voice.connecting || voice.finishing).accessibilityLabel(voice.listening ? "Pause listening":"Start listening")
                Text(!consent ? "Enable live transcription below to start":voice.finishing ? "Finishing transcription…":voice.connecting ? "Starting microphone…":voice.listening ? "Listening — tap pause to review":"Tap Mic and Talk").font(.headline)
                if let message=voice.error {Text(message).font(.callout).foregroundStyle(.red).multilineTextAlignment(.center)}
                Toggle("Allow live voice transcription",isOn:$consent).onChange(of:consent){_,value in if !value{voice.close()}}
                Text("Dictate in English on this iPhone. Audio stays here. Pause to edit, then tap Add to List to send the text to NexDo.").font(.caption).foregroundStyle(.secondary)
                TextEditor(text:$voice.text).frame(minHeight:120).padding(10).background(.ultraThinMaterial,in:RoundedRectangle(cornerRadius:16)).accessibilityLabel("Shopping transcript").disabled(voice.listening || voice.connecting || voice.finishing || parsing)
                MomentPrimary(title:parsing ? "Adding…":"Add to List"){operation = Task { await addItems() }}
                    .disabled(parsing || voice.connecting || voice.listening || voice.finishing || voice.text.utf16.count > 12000 || voice.text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                if let message=error {Text(message).foregroundStyle(.red)}
            }.padding(20)}}
            .navigationTitle("Add by Voice").navigationBarTitleDisplayMode(.inline)
            .toolbar{ToolbarItem(placement:.cancellationAction){Button("Close"){operation?.cancel();voice.close();dismiss()}}}
            .onDisappear{operation?.cancel();voice.close()}
            .onChange(of:phase){_,value in voice.sceneChanged(to:value)}
        }
    }
    @MainActor private func addItems() async {
        parsing=true;error=nil
        guard !Task.isCancelled else { return }
        do {
            let items=try await store.parse(voice.text).filter{!$0.name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty}
            guard !Task.isCancelled else { return }
            guard !items.isEmpty else{error="No items found. Type or dictate an item.";parsing=false;return}
            onAdd(items);dismiss()
        } catch {self.error=error.localizedDescription;parsing=false}
    }
}


/// A short local cue; it does not start recording or change the shared audio session.
@MainActor private final class ShoppingVoiceBell {
    private var player: AVAudioPlayer?
    func play() {
        guard let url = Bundle.main.url(forResource: "shopping-mic-bell", withExtension: "wav") else { return }
        player = try? AVAudioPlayer(contentsOf: url)
        player?.volume = 0.5
        player?.prepareToPlay()
        player?.play()
    }
}

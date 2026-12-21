import AVFoundation
import Speech
import OSLog

/// Keep a bounded turn in memory. The tap only converts samples. All audio
/// session, recognition and buffer ownership changes run on the serial queue.
final class DeviceTaskSpeechInput: TaskSpeechInput, @unchecked Sendable {
    private let queue = DispatchQueue(label: "com.nexdo.task.dictation", qos: .userInitiated)
    private var engine: AVAudioEngine?
    private var captureID = UUID()
    private var samples = Data()
    private var active = false
    private var recognizer: SFSpeechRecognizer?
    private var recognition: SFSpeechRecognitionTask?
    private var send: (@Sendable (TaskSpeechEvent) -> Void)?
    private var signal = TaskVoiceSignal()
    private var previousOrientation: AVAudioSession.Orientation?
    private var changedMic: AVAudioSessionPortDescription?
    private static let log = Logger(subsystem: "com.nexdo.voice", category: "dictation")

    func authorize() async -> Bool {
        await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0 == .authorized) }
        }
    }

    func begin(_ receive: @escaping @MainActor @Sendable (TaskSpeechEvent) -> Void) {
        let send: @Sendable (TaskSpeechEvent) -> Void = { event in
            DispatchQueue.main.async { receive(event) }
        }
        queue.async { [self] in
            reset()
            guard let recognizer = SFSpeechRecognizer(locale: Locale.current),
                  recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else {
                send(.failed("On-device dictation is unavailable. Check your iPhone’s Dictation language and try again."))
                return
            }
            self.recognizer = recognizer
            self.send = send
            startCapture(retry: false)
        }
    }

    private func startCapture(retry: Bool) {
        let session = AVAudioSession.sharedInstance()
        do {
            // The greeting player has released the session. No speaker or
            // duplex processing is needed while we're recording a turn.
            try session.setCategory(.record, mode: retry ? .videoRecording : .measurement,
                                    options: [.allowBluetoothHFP])
            try session.setActive(true)
            active = true
            guard !AVAudioApplication.shared.isInputMuted else {
                fail("The microphone is muted. Unmute it and tap Try again.")
                return
            }
            guard session.isInputAvailable else { throw APIError.invalidResponse }
            if let mic = session.currentRoute.inputs.first, mic.portType == .builtInMic {
                if retry {
                    let alternate = mic.dataSources?.first {
                        $0.orientation != previousOrientation && ($0.orientation == .front || $0.orientation == .bottom)
                    }
                    if let alternate, (try? mic.setPreferredDataSource(alternate)) != nil { changedMic = mic }
                }
                previousOrientation = mic.selectedDataSource?.orientation
            }
            let engine = AVAudioEngine()
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0,
                  let converter = TaskPCMConverter(input: format) else { throw APIError.invalidResponse }
            let id = UUID()
            captureID = id
            signal = TaskVoiceSignal(retry: retry)
            self.engine = engine
            input.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buffer, _ in
                let data = converter.convert(buffer)
                self?.queue.async { [weak self] in
                    guard let self, self.captureID == id else { return }
                    guard let data else { self.fail("Couldn’t read the microphone. Tap Try again."); return }
                    self.consume(data)
                }
            }
            engine.prepare()
            try engine.start()
            let port = session.currentRoute.inputs.first?.portType.rawValue ?? "none"
            Self.log.info("Task microphone route: \(port, privacy: .public), retry: \(retry, privacy: .public)")
        } catch {
            Self.log.error("Task recorder setup error \((error as NSError).code, privacy: .public)")
            fail("The microphone is unavailable. Close any active call and tap Try again.")
        }
    }

    private func consume(_ data: Data) {
        guard !data.isEmpty else { return }
        guard samples.count + data.count <= 40 * 48000 else {
            fail("Recording timed out. Try a shorter task.")
            return
        }
        if AVAudioApplication.shared.isInputMuted {
            fail("The microphone is muted. Unmute it and tap Try again.")
            return
        }
        let event = signal.consumePCM(data)
        switch event {
        case .restart:
            Self.log.info("Task microphone returned zero samples. Restarting capture once.")
            stopRecording()
            samples.removeAll()
            startCapture(retry: true)
        case .silent:
            Self.log.info("Task microphone still silent after restart")
            fail("The microphone is still silent. Tap Try again or use the keyboard microphone in Add Manually.")
        case .ready, .speech, .none:
            samples.append(data)
            if event == .ready { send?(.ready) }
            if event == .speech { send?(.activity) }
        }
    }

    func endAudio() {
        queue.async { [self] in
            guard let send, let recognizer, engine != nil else { return }
            stopRecording()
            guard let buffer = TaskPCMConverter.dictationBuffer(samples) else {
                fail("I didn’t catch a task. Please try again.")
                return
            }
            samples.removeAll()
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.requiresOnDeviceRecognition = true
            request.shouldReportPartialResults = true
            request.taskHint = .dictation
            Self.log.info("Starting local task transcription")
            recognition = recognizer.recognitionTask(with: request) { result, error in
                if let result {
                    let text = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                    send(.words(text, final: result.isFinal))
                }
                if let error, result?.isFinal != true {
                    Self.log.debug("Recognition ended with code \((error as NSError).code, privacy: .public)")
                    send(.failed("I heard audio but couldn’t recognize a task. Tap Try again."))
                }
            }
            request.append(buffer)
            request.endAudio()
        }
    }

    func cancel() { queue.async { [self] in reset() } }

    private func fail(_ message: String) {
        send?(.failed(message))
        reset()
    }

    private func stopRecording() {
        captureID = UUID()
        engine?.stop()
        engine?.inputNode.removeTap(onBus: 0)
        engine = nil
        try? changedMic?.setPreferredDataSource(nil)
        changedMic = nil
        if active {
            active = false
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    private func reset() {
        stopRecording()
        recognition?.cancel()
        recognition = nil
        recognizer = nil
        send = nil
        samples.removeAll()
        previousOrientation = nil
    }
}

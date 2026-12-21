import AVFoundation
import Speech
import OSLog

/// Record a single bounded local turn, then transcribe the completed file on device.
/// Recorder, meter, temporary file and session lifecycle are confined to queue.
final class DeviceTaskSpeechInput: TaskSpeechInput, @unchecked Sendable {
    private let queue = DispatchQueue(label: "com.nexdo.task.dictation", qos: .userInitiated)
    private var recorder: AVAudioRecorder?
    private var file: URL?
    private var meter: DispatchSourceTimer?
    private var active = false
    private var recognizer: SFSpeechRecognizer?
    private var recognition: SFSpeechRecognitionTask?
    private var send: (@Sendable (TaskSpeechEvent) -> Void)?
    private var signal = TaskVoiceSignal()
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
            let session = AVAudioSession.sharedInstance()
            do {
                try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
                try session.setActive(true)
                active = true
                guard !AVAudioApplication.shared.isInputMuted else {
                    send(.failed("The microphone is muted. Unmute it and tap Try again."))
                    reset()
                    return
                }
                // Keep an explicitly connected headset. Otherwise prefer the phone over a USB input.
                let external: Set<AVAudioSession.Port> = [.bluetoothHFP, .headsetMic, .carAudio, .bluetoothLE]
                if !session.currentRoute.inputs.contains(where: { external.contains($0.portType) }),
                   let mic = session.availableInputs?.first(where: { $0.portType == .builtInMic }) {
                    try session.setPreferredInput(mic)
                }
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("task-\(UUID()).caf")
                file = url
                let recorder = try AVAudioRecorder(url: url, settings: [
                    AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16000,
                    AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16,
                    AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false
                ])
                self.recorder = recorder
                recorder.isMeteringEnabled = true
                guard recorder.prepareToRecord(), recorder.record(forDuration: 40) else { throw APIError.invalidResponse }
                let port = session.currentRoute.inputs.first?.portType.rawValue ?? "none"
                Self.log.info("Task microphone route: \(port, privacy: .public)")
                signal = TaskVoiceSignal()
                let timer = DispatchSource.makeTimerSource(queue: queue)
                timer.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(100))
                timer.setEventHandler { [weak self, weak recorder] in
                    guard let self, let recorder, recorder === self.recorder else { return }
                    guard recorder.isRecording else {
                        self.stopRecording()
                        send(.failed("Recording stopped. Tap Try again."))
                        return
                    }
                    recorder.updateMeters()
                    let event = self.signal.sample(time: recorder.currentTime,
                                                   average: recorder.averagePower(forChannel: 0),
                                                   peak: recorder.peakPower(forChannel: 0))
                    switch event {
                    case .ready: send(.ready)
                    case .speech: send(.activity)
                    case .silent:
                        Self.log.info("Task microphone returned silence")
                        self.stopRecording()
                        send(.failed("No audio reached NexDo. Check your iPhone microphone and disconnect any audio accessories, then tap Try again."))
                    case .none: break
                    }
                }
                meter = timer
                timer.resume()
            } catch {
                Self.log.error("Task recorder setup error \((error as NSError).code, privacy: .public)")
                reset()
                send(.failed("The microphone is unavailable. Close any active call and tap Try again."))
            }
        }
    }

    func endAudio() {
        queue.async { [self] in
            guard let send, let file, let recognizer, recorder != nil else { return }
            stopRecording()
            guard signal.hasSignal else {
                send(.failed("The recording was silent. Check your microphone and tap Try again."))
                return
            }
            let request = SFSpeechURLRecognitionRequest(url: file)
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
        }
    }

    func cancel() { queue.async { [self] in reset() } }

    private func stopRecording() {
        meter?.cancel()
        meter = nil
        recorder?.stop()
        recorder = nil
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
        if let file { try? FileManager.default.removeItem(at: file) }
        file = nil
    }
}

import AVFoundation
import Speech
import OSLog

/// Keep a bounded turn in memory. The tap only converts samples. All audio
/// session, recognition and buffer ownership changes run on the serial queue.
final class DeviceTaskSpeechInput: NSObject, TaskSpeechInput, AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
    private let queue = DispatchQueue(label: "com.nexdo.task.dictation", qos: .userInitiated)
    private var engine: AVAudioEngine?
    private var captureID = UUID()
    private var samples = Data()
    private var active = false
    private var recognizer: SFSpeechRecognizer?
    private var recognition: SFSpeechRecognitionTask?
    private var send: (@Sendable (TaskSpeechEvent) -> Void)?
    private var signal = TaskVoiceSignal()
    private var capture: AVCaptureSession?
    private var captureOutput: AVCaptureAudioDataOutput?
    private var captureConverter: TaskPCMConverter?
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
            startCapture()
        }
    }

    private func startCapture() {
        let session = AVAudioSession.sharedInstance()
        do {
            // The greeting player has released the session. No speaker or
            // duplex processing is needed while we're recording a turn.
            try session.setCategory(.record, mode: .measurement,
                                    options: [.allowBluetoothHFP])
            try session.setActive(true)
            active = true
            guard !AVAudioApplication.shared.isInputMuted else {
                fail("The microphone is muted. Unmute it and tap Try again.")
                return
            }
            guard session.isInputAvailable else { throw APIError.invalidResponse }
            let engine = AVAudioEngine()
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0,
                  let converter = TaskPCMConverter(input: format) else { throw APIError.invalidResponse }
            let id = UUID()
            captureID = id
            signal = TaskVoiceSignal()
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
            Self.log.info("Task microphone route: \(port, privacy: .public), engine")
        } catch {
            Self.log.error("Task recorder setup error \((error as NSError).code, privacy: .public)")
            fail("The microphone is unavailable. Close any active call and tap Try again.")
        }
    }

    // Fallback uses AVFoundation's capture-session routing, independent of
    // the engine tap and the playback configuration used for the greeting.
    private func startAlternateCapture() {
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized,
              !AVAudioApplication.shared.isInputMuted,
              let device = AVCaptureDevice.default(for: .audio) else {
            fail("Check microphone access and mute settings, then tap Try again.")
            return
        }
        do {
            let session = AVCaptureSession()
            let input = try AVCaptureDeviceInput(device: device)
            let output = AVCaptureAudioDataOutput()
            guard session.canAddInput(input) else { throw APIError.invalidResponse }
            session.addInput(input)
            guard session.canAddOutput(output) else { throw APIError.invalidResponse }
            session.addOutput(output)
            capture = session
            captureOutput = output
            signal = TaskVoiceSignal(retry: true)
            output.setSampleBufferDelegate(self, queue: queue)
            session.startRunning()
            active = true
            guard session.isRunning else { throw APIError.invalidResponse }
            Self.log.info("Task microphone started alternate audio capture")
        } catch {
            Self.log.error("Task recorder setup error \((error as NSError).code, privacy: .public)")
            fail("Couldn’t restart the microphone. Try again or use keyboard dictation.")
        }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer,
                       from connection: AVCaptureConnection) {
        guard output === captureOutput else { return }
        guard let description = sampleBuffer.formatDescription, sampleBuffer.numSamples > 0 else { return }
        let format = AVAudioFormat(cmAudioFormatDescription: description)
        guard let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(sampleBuffer.numSamples))
        else { return }
        pcm.frameLength = pcm.frameCapacity
        let status = CMSampleBufferCopyPCMDataIntoAudioBufferList(sampleBuffer, at: 0,
                        frameCount: Int32(sampleBuffer.numSamples), into: pcm.mutableAudioBufferList)
        guard status == noErr else { return }
        if captureConverter == nil { captureConverter = TaskPCMConverter(input: format) }
        guard let data = captureConverter?.convert(pcm) else { return }
        consume(data)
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
            startAlternateCapture()
        case .silent:
            Self.log.info("Task microphone still silent after restart")
            fail("No sound was captured. Try again or use the keyboard microphone below.")
        case .ready, .speech, .none:
            samples.append(data)
            if event == .ready { send?(.ready) }
            if event == .speech { send?(.activity) }
        }
    }

    func endAudio() {
        queue.async { [self] in
            guard let send, let recognizer, engine != nil || capture != nil else { return }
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
        captureOutput?.setSampleBufferDelegate(nil, queue: nil)
        captureOutput = nil
        capture?.stopRunning()
        capture = nil
        captureConverter = nil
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
    }
}

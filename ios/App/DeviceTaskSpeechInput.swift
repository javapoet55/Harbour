import AVFoundation
import Speech
import OSLog

/// Stream bounded microphone frames into local speech recognition. Audio
/// session, request lifecycle and buffer ownership stay on the serial queue.
final class DeviceTaskSpeechInput: NSObject, TaskSpeechInput, AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
    private let shopping: Bool
    private let askMode: Bool
    private var sawFrames = false
    init(shopping: Bool = false, askMode: Bool = false) {
        self.askMode = askMode
        self.shopping = shopping
        super.init()
    }

    private let queue = DispatchQueue(label: "com.nexdo.task.dictation", qos: .userInitiated)
    private var engine: AVAudioEngine?
    private var captureID = UUID()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var recordedSeconds = 0.0
    private var preferPhone = true
    private var shortAnswer = false
    private var active = false
    private var monitoring = false
    func takeSession() {
        queue.async { [self] in
            if monitoring && engine != nil { active = true }
            else { try? AVAudioSession.sharedInstance().setActive(false) }
            monitoring = false
        }
    }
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

    func begin(preferPhone: Bool, shortAnswer: Bool, _ receive: @escaping @MainActor @Sendable (TaskSpeechEvent) -> Void) {
        begin(preferPhone: preferPhone, shortAnswer: shortAnswer, monitoring: false, receive)
    }

    func begin(preferPhone: Bool, shortAnswer: Bool, monitoring: Bool,
               _ receive: @escaping @MainActor @Sendable (TaskSpeechEvent) -> Void) {
        let send: @Sendable (TaskSpeechEvent) -> Void = { event in
            DispatchQueue.main.async { receive(event) }
        }
        queue.async { [self] in
            reset()
            guard let recognizer = SFSpeechRecognizer(locale: shopping ? Locale(identifier: "en-US") : Locale.current),
                  recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else {
                send(.failed("On-device dictation is unavailable. Check your iPhone’s Dictation language and try again."))
                return
            }
            self.monitoring = monitoring
            self.preferPhone = preferPhone
            self.shortAnswer = shortAnswer
            self.recognizer = recognizer
            self.send = send
            startCapture()
        }
    }

    private func activateMicrophone(recovering: Bool = false) throws {
        let session = AVAudioSession.sharedInstance()
        // Do not let a paired car or headset silently take over phone dictation.
        // The OpenAI reply has a separate playback session.
        // Ask switches between a spoken reply and a new question every turn.
        // Keep duplex routing on the phone, with a plain recorder as fallback.
        let duplex = recovering || (askMode && preferPhone)
        let options: AVAudioSession.CategoryOptions = preferPhone
            ? (askMode && duplex ? [.defaultToSpeaker] : []) : [.allowBluetoothHFP]
        try session.setCategory(duplex ? .playAndRecord : .record,
                                mode: duplex ? .default : .measurement, options: options)
        try session.setActive(true)
        active = true
        let inputs = session.availableInputs ?? []
        let preferred = preferPhone ? inputs.first { $0.portType == .builtInMic }
                                    : inputs.first { $0.portType == .bluetoothHFP }
        try session.setPreferredInput(preferred)
    }

    private func startCapture() {
        let session = AVAudioSession.sharedInstance()
        do {
            if monitoring {
                guard #available(iOS 18.2, *), session.isEchoCancelledInputEnabled else { reset(); return }
            } else { try activateMicrophone() }
            guard !AVAudioApplication.shared.isInputMuted else {
                fail("The microphone is muted. Unmute it and tap Try again.")
                return
            }
            guard session.isInputAvailable else { throw APIError.invalidResponse }
            let engine = AVAudioEngine()
            let input = engine.inputNode
            if askMode && !monitoring && preferPhone && session.currentRoute.inputs.first?.portType == .builtInMic {
                // Use the phone's speech path when supported. A failed setup
                // leaves the normal engine tap available.
                do { try input.setVoiceProcessingEnabled(true) }
                catch { Self.log.info("Ask input using standard engine") }
            }
            let format = input.outputFormat(forBus: 0)
            let native = askMode && !monitoring && format.channelCount == 1 && format.commonFormat == .pcmFormatFloat32
            guard format.sampleRate > 0, format.channelCount > 0,
                  let converter = TaskPCMConverter(input: format) else { throw APIError.invalidResponse }
            let id = UUID()
            captureID = id
            signal = TaskVoiceSignal(shortAnswer: shortAnswer, askMode: askMode && !monitoring)
            self.engine = engine
            input.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buffer, _ in
                if native, let frame = AskMicrophoneFrame(buffer) {
                    self?.queue.async { [weak self] in
                        guard let self, self.captureID == id else { return }
                        self.consume(.native(frame))
                    }
                    return
                }
                let data = converter.convert(buffer)
                self?.queue.async { [weak self] in
                    guard let self, self.captureID == id else { return }
                    guard let data else { self.fail("Couldn’t read the microphone. Tap Try again."); return }
                    self.consume(.converted(data))
                }
            }
            engine.prepare()
            try engine.start()
            watchStartup()
            let port = session.currentRoute.inputs.first?.portType.rawValue ?? "none"
            if askMode && !monitoring {
                Self.log.info("Ask input native=\(native, privacy: .public) voiceProcessing=\(input.isVoiceProcessingEnabled, privacy: .public)")
            }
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
            try activateMicrophone(recovering: true)
            let session = AVCaptureSession()
            session.automaticallyConfiguresApplicationAudioSession = false
            let input = try AVCaptureDeviceInput(device: device)
            let output = AVCaptureAudioDataOutput()
            guard session.canAddInput(input) else { throw APIError.invalidResponse }
            session.addInput(input)
            guard session.canAddOutput(output) else { throw APIError.invalidResponse }
            session.addOutput(output)
            capture = session
            captureOutput = output
            signal = TaskVoiceSignal(retry: true, shortAnswer: shortAnswer)
            output.setSampleBufferDelegate(self, queue: queue)
            session.startRunning()
            active = true
            guard session.isRunning else { throw APIError.invalidResponse }
            watchStartup()
            let port = AVAudioSession.sharedInstance().currentRoute.inputs.first?.portType.rawValue ?? "none"
            Self.log.info("Alternate microphone route: \(port, privacy: .public), default mode")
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
        consume(.converted(data))
    }

    private func watchStartup() {
        let id = captureID
        queue.asyncAfter(deadline: .now() + signal.startupTimeout) { [weak self] in
            // Cancellation, a new turn or switching recorders invalidates this timer.
            guard let self, self.captureID == id else { return }
            self.handleStartupFailure(self.signal.startupFailure)
        }
    }

    private func handleStartupFailure(_ event: TaskVoiceSignal.Event) {
        guard event == .restart || event == .silent else { return }
        // Never escalate the optional playback monitor into a recording session.
        if monitoring { reset(); return }
        if askMode {
            Self.log.info("Ask input timeout: frames received=\(self.sawFrames, privacy: .public)")
        }
        if event == .restart {
            Self.log.info("No usable microphone frames. Switching audio mode and recorder.")
            stopRecording()
            recordedSeconds = 0
            startAlternateCapture()
        } else {
            Self.log.info("No usable microphone frames after alternate capture.")
            if askMode && sawFrames {
                fail("The microphone is silent. Tap Try again and speak when prompted, or type your question below.")
                return
            }
            fail("No microphone audio. End any active call or screen sharing, then tap Try again or use keyboard dictation.")
        }
    }

    private enum Frame {
        case native(AskMicrophoneFrame)
        case converted(Data)
    }

    private func consume(_ audioFrame: Frame) {
        let duration: Double
        switch audioFrame {
        case .native(let frame): duration = frame.duration
        case .converted(let data): duration = Double(data.count) / 48000
        }
        guard duration > 0 else { return }
        guard recordedSeconds + duration <= (shopping ? 300 : 40) else {
            fail(shopping ? "Five minutes reached. Review your items." : "Recording timed out. Try a shorter task.")
            return
        }
        if AVAudioApplication.shared.isInputMuted {
            fail("The microphone is muted. Unmute it and tap Try again.")
            return
        }
        if monitoring {
            let audio = AVAudioSession.sharedInstance()
            guard #available(iOS 18.2, *), audio.isEchoCancelledInputEnabled,
                  audio.currentRoute.inputs.first?.portType == .builtInMic,
                  audio.currentRoute.outputs.first?.portType == .builtInSpeaker else { reset(); return }
        }
        let event: TaskVoiceSignal.Event
        switch audioFrame {
        case .native(let frame): event = frame.observe(&signal)
        case .converted(let data): event = signal.consumePCM(data)
        }
        if askMode && !monitoring && !sawFrames {
            sawFrames = true
            Self.log.info("Ask input received first buffer")
            if event == .none { send?(.waitingForSound) }
        }
        switch event {
        case .restart, .silent:
            handleStartupFailure(event)
        case .ready, .speech, .pause, .none:
            if event == .ready { startRecognition() }
            guard let request else { return } // Ignore initial zero buffers.
            let buffer: AVAudioPCMBuffer?
            switch audioFrame {
            case .native(let frame): buffer = frame.dictationBuffer()
            case .converted(let data): buffer = TaskPCMConverter.dictationBuffer(data)
            }
            guard let frame = buffer else {
                fail("Couldn’t read the microphone. Tap Try again.")
                return
            }
            recordedSeconds += duration
            request.append(frame)
            if event == .speech { send?(.activity) }
            if event == .pause { send?(.speechEnded) }
        }
    }

    private func startRecognition() {
        guard let send, let recognizer, request == nil else { return }
        let port = AVAudioSession.sharedInstance().currentRoute.inputs.first?.portType
        let label: String
        switch port {
        case .builtInMic: label = "iPhone mic"
        case .bluetoothHFP, .bluetoothLE: label = "Bluetooth mic"
        case .headsetMic: label = "Headset mic"
        case .carAudio: label = "Car mic"
        default: label = "Device mic"
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.taskHint = .dictation
        self.request = request
        Self.log.info("Starting live local transcription with \(label, privacy: .public)")
        send(.ready(input: label))
        recognition = recognizer.recognitionTask(with: request) { result, error in
            if let result {
                let text = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                send(.words(text, final: result.isFinal))
            }
            if let error, result?.isFinal != true {
                let code = (error as NSError).code
                Self.log.info("Recognition ended with code \(code, privacy: .public)")
                if code == 1110 {
                    send(.unrecognized)
                } else {
                    send(.failed("Dictation stopped. Try again or use keyboard dictation below."))
                }
            }
        }
    }

    func endAudio() {
        queue.async { [self] in
            guard let request else { return }
            self.request = nil
            request.endAudio()
            stopRecording()
        }
    }

    func cancel() { queue.async { [self] in reset() } }

    private func fail(_ message: String) {
        send?(.failed(message))
        reset()
    }

    private func stopRecording() {
        captureID = UUID()
        sawFrames = false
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
        monitoring = false
        recognition?.cancel()
        recognition = nil
        recognizer = nil
        send = nil
        request = nil
        recordedSeconds = 0
    }
}

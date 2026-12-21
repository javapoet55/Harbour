import AVFoundation
import Accelerate
import Speech
import OSLog

/// Engine and AVAudioSession changes are serialized off the UI thread.
/// The audio tap feeds only the local recognizer and reports activity, never audio.
final class DeviceTaskSpeechInput: TaskSpeechInput, @unchecked Sendable {
    private let queue = DispatchQueue(label: "com.nexdo.task.dictation", qos: .userInitiated)
    private var engine: AVAudioEngine?
    private var active = false
    private var recognizer: SFSpeechRecognizer?
    private var recognition: SFSpeechRecognitionTask?
    private var request: SFSpeechAudioBufferRecognitionRequest?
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
            let session = AVAudioSession.sharedInstance()
            do {
                try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
                try session.setActive(true)
                active = true
                let engine = AVAudioEngine()
                let input = engine.inputNode
                let format = input.outputFormat(forBus: 0)
                guard format.sampleRate > 0, format.channelCount > 0 else { throw APIError.invalidResponse }
                let request = SFSpeechAudioBufferRecognitionRequest()
                request.requiresOnDeviceRecognition = true
                request.shouldReportPartialResults = true
                request.taskHint = .dictation
                self.request = request
                self.engine = engine
                recognition = recognizer.recognitionTask(with: request) { result, error in
                    if let result {
                        let text = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                        send(.words(text, final: result.isFinal))
                    }
                    if let error, result?.isFinal != true {
                        Self.log.debug("Recognition ended with code \((error as NSError).code, privacy: .public)")
                        send(.failed("I couldn’t finish dictation. Check your microphone and tap Try again."))
                    }
                }
                let tap = TaskSpeechTap(request: request, send: send)
                input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in tap.append(buffer) }
                engine.prepare()
                try engine.start()
            } catch {
                reset()
                send(.failed("The microphone is unavailable. Close any active call and tap Try again."))
            }
        }
    }

    // Finish input before cancelling recognition so a final-only result can arrive.
    func endAudio() {
        queue.async { [self] in
            stopEngine()
            request?.endAudio()
        }
    }

    func cancel() { queue.async { [self] in reset() } }

    private func stopEngine() {
        if let engine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            self.engine = nil
        }
        if active {
            active = false
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    private func reset() {
        stopEngine()
        recognition?.cancel()
        recognition = nil
        request = nil
        recognizer = nil
    }
}

/// Accessed only from this input tap's serial audio callbacks.
private final class TaskSpeechTap: @unchecked Sendable {
    let request: SFSpeechAudioBufferRecognitionRequest
    let send: @Sendable (TaskSpeechEvent) -> Void
    private var started = false
    private var elapsed = 0.0
    private var voiced = 0.0

    init(request: SFSpeechAudioBufferRecognitionRequest, send: @escaping @Sendable (TaskSpeechEvent) -> Void) {
        self.request = request
        self.send = send
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        guard buffer.frameLength > 0 else { return }
        if !started {
            started = true
            send(.ready)
        }
        request.append(buffer)
        guard let channel = buffer.floatChannelData?[0] else { return }
        var rms: Float = 0
        vDSP_rmsqv(channel, 1, &rms, vDSP_Length(buffer.frameLength))
        let seconds = Double(buffer.frameLength) / buffer.format.sampleRate
        elapsed += seconds
        if rms > 0.008 { voiced += seconds }
        if elapsed >= 0.16 {
            if voiced >= 0.06 { send(.activity) }
            elapsed = 0
            voiced = 0
        }
    }
}

#if canImport(AVFoundation)
import AVFoundation
import Foundation

/// Confined to the audio tap's serial callback. No actor-isolated closure enters the audio engine.
final class TaskPCMConverter: @unchecked Sendable {
    private let converter: AVAudioConverter
    private let output: AVAudioFormat
    init?(input: AVAudioFormat) {
        guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24000, channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: input, to: format) else { return nil }
        output = format; self.converter = converter
    }
    static func dictationBuffer(_ samples: Data) -> AVAudioPCMBuffer? {
        guard !samples.isEmpty, samples.count.isMultiple(of: 2), samples.count <= 40 * 48000,
              let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24000, channels: 1, interleaved: true),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count / 2)),
              let output = buffer.int16ChannelData?[0] else { return nil }
        buffer.frameLength = buffer.frameCapacity
        samples.copyBytes(to: UnsafeMutableRawBufferPointer(start: output, count: samples.count))
        return buffer
    }

    private final class Input: @unchecked Sendable {
        let buffer: AVAudioPCMBuffer
        var supplied = false
        init(_ buffer: AVAudioPCMBuffer) { self.buffer = buffer }
    }
    func convert(_ buffer: AVAudioPCMBuffer) -> Data? {
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * output.sampleRate / buffer.format.sampleRate + 32)
        guard let result = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: capacity) else { return nil }
        let input = Input(buffer)
        var error: NSError?
        let status = converter.convert(to: result, error: &error) { _, status in
            guard !input.supplied else { status.pointee = .noDataNow; return nil }
            input.supplied = true; status.pointee = .haveData
            return input.buffer
        }
        guard error == nil, status != .error else { return nil }
        // A resampler can buffer an initial chunk without emitting frames.
        guard result.frameLength > 0 else { return Data() }
        guard let bytes = result.int16ChannelData?[0] else { return nil }
        return Data(bytes: bytes, count: Int(result.frameLength) * MemoryLayout<Int16>.size)
    }
}

// The engine reuses tap memory. Keep one owned mono copy for the dictation
// queue and let Speech consume the original sample rate and precision.
struct AskMicrophoneFrame: Sendable {
    let samples: [Float]
    let rate: Double

    init?(_ input: AVAudioPCMBuffer) {
        guard input.frameLength > 0, input.format.channelCount == 1, input.stride == 1,
              input.format.sampleRate > 0, let source = input.floatChannelData?[0] else { return nil }
        rate = input.format.sampleRate
        samples = Array(UnsafeBufferPointer(start: source, count: Int(input.frameLength)))
    }

    var duration: Double { Double(samples.count) / rate }

    func observe(_ signal: inout TaskVoiceSignal) -> TaskVoiceSignal.Event {
        var sum = 0.0
        var peak: Float = 0
        for sample in samples {
            sum += Double(sample * sample)
            peak = max(peak, abs(sample))
        }
        return signal.sample(seconds: duration, rms: Float(sqrt(sum / Double(samples.count))), peak: peak)
    }

    func dictationBuffer() -> AVAudioPCMBuffer? {
        guard let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1),
              let result = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)),
              let destination = result.floatChannelData?[0] else { return nil }
        result.frameLength = result.frameCapacity
        samples.withUnsafeBufferPointer { destination.update(from: $0.baseAddress!, count: $0.count) }
        return result
    }
}

extension TaskVoiceSignal {
    mutating func consumePCM(_ data: Data) -> Event {
        guard !data.isEmpty, data.count.isMultiple(of: 2) else { return .none }
        var sum: Double = 0
        var peak: Float = 0
        data.withUnsafeBytes { raw in
            for i in stride(from: 0, to: raw.count, by: 2) {
                let value = Float(raw.loadUnaligned(fromByteOffset: i, as: Int16.self)) / 32768
                sum += Double(value * value)
                peak = max(peak, abs(value))
            }
        }
        let count = Double(data.count / 2)
        return sample(seconds: count / 24000, rms: Float(sqrt(sum / count)), peak: peak)
    }
}
#endif

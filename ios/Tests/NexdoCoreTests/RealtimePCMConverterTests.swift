#if canImport(AVFoundation)
import AVFoundation
import Foundation
import Testing
@testable import NexdoCore

@Test func realtimeConvertsDeviceMicrophoneFormatsToNonSilentPCM() throws {
    for (rate, channels) in [(48000.0, AVAudioChannelCount(1)), (44100.0, AVAudioChannelCount(2))] {
        let format = try #require(AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: channels, interleaved: false))
        let converter = try #require(TaskPCMConverter(input: format))
        var output = Data()
        for chunk in 0..<24 {
            let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 2048))
            buffer.frameLength = 2048
            for channel in 0..<Int(channels) {
                let values = try #require(buffer.floatChannelData?[channel])
                for frame in 0..<2048 {
                    values[frame] = Float(sin(2 * Double.pi * 440 * Double(chunk * 2048 + frame) / rate) * 0.3)
                }
            }
            output.append(try #require(converter.convert(buffer)))
        }
        let expectedBytes = Double(24 * 2048) / rate * 48000
        #expect(abs(Double(output.count) - expectedBytes) < 1024)
        #expect(output.contains { $0 != 0 })
        #expect(output.count % 2 == 0)
    }
}

@Test func spokenTaskCapturesQuietPCMAndPassesItIntactToDictation() throws {
    var signal = TaskVoiceSignal()
    let silence = Data(repeating: 0, count: 4800)
    for _ in 0..<14 { #expect(signal.consumePCM(silence) == .none) }
    #expect(signal.consumePCM(silence) == .restart)
    signal = TaskVoiceSignal(retry: true)
    let quiet = [Int16](repeating: 1, count: 2400).withUnsafeBytes { Data($0) }
    #expect(signal.consumePCM(quiet) == .ready)
    let speech = [Int16](repeating: -2048, count: 2400).withUnsafeBytes { Data($0) }
    #expect(signal.consumePCM(speech) == .none)
    #expect(signal.consumePCM(speech) == .speech)
    let audio = quiet + speech + speech
    let buffer = try #require(TaskPCMConverter.dictationBuffer(audio))
    #expect(buffer.frameLength == 7200)
    #expect(buffer.format.sampleRate == 24000)
    #expect(buffer.format.channelCount == 1)
    let bytes = try #require(buffer.int16ChannelData?[0])
    #expect(Data(bytes: bytes, count: audio.count) == audio)
    #expect(TaskPCMConverter.dictationBuffer(Data()) == nil)
    #expect(TaskPCMConverter.dictationBuffer(Data([0])) == nil)
    #expect(TaskPCMConverter.dictationBuffer(Data(count: 40 * 48000 + 2)) == nil)
}

@Test func taskDictationEndsOnceAfterSpeechEvenWithoutLiveWords() {
    let quiet = [Int16](repeating: 1, count: 2400).withUnsafeBytes { Data($0) }
    let voiced = [Int16](repeating: 4800, count: 2400).withUnsafeBytes { Data($0) }
    var signal = TaskVoiceSignal()
    #expect(signal.consumePCM(quiet) == .ready)
    _ = signal.consumePCM(voiced)
    for _ in 0..<12 { #expect(signal.consumePCM(quiet) != .pause) }
    for _ in 0..<5 { _ = signal.consumePCM(voiced) }
    for _ in 0..<6 { #expect(signal.consumePCM(quiet) != .pause) }
    for _ in 0..<4 { #expect(signal.consumePCM(voiced) != .pause) }
    let events = (0..<20).map { _ in signal.consumePCM(quiet) }
    #expect(events.filter { $0 == .pause }.count == 1)
    #expect(events.prefix(8).allSatisfy { $0 != .pause })
    #expect(events.prefix(10).contains(.pause))
}

@Test func askMicrophoneWaitsForSpeechAndPreservesQuietNativeInput() throws {
    let format = try #require(AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1))
    let tap = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4800))
    #expect(AskMicrophoneFrame(tap) == nil)
    tap.frameLength = 4800
    let values = try #require(tap.floatChannelData?[0])
    values.update(repeating: 0, count: 4800)
    let silent = try #require(AskMicrophoneFrame(tap))
    var signal = TaskVoiceSignal(askMode: true)
    for _ in 0..<30 { #expect(silent.observe(&signal) == .none) }
    values[12] = 0.000001
    let quiet = try #require(AskMicrophoneFrame(tap))
    values[12] = 0
    #expect(quiet.observe(&signal) == .ready)
    #expect(signal.startupFailure == .none)
    let buffer = try #require(quiet.dictationBuffer())
    #expect(buffer.format.sampleRate == 48000)
    #expect(buffer.frameLength == 4800)
    #expect(buffer.floatChannelData?[0][12] == 0.000001)
    var dead = TaskVoiceSignal(askMode: true)
    #expect(dead.startupTimeout == 4)
    #expect((0..<40).map { _ in silent.observe(&dead) }.last == .restart)
    #expect(TaskVoiceSignal(retry: true, askMode: true).startupFailure == .silent)
}
#endif

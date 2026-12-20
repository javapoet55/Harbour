import Testing
@testable import NexdoCore

@Test func quickBriefLengthsMatchReaderContractAndKeepPositionsSeparate() {
  let options = QuickBriefLength.allCases
  #expect(options.map(\.rawValue) == [30, 60, 180])
  #expect(options.map(\.label) == ["30 sec", "1 min", "3 min"])
  #expect(Set(options.map { $0.playbackKey(for: "same-article") }).count == 3)
  #expect(QuickBriefLength(rawValue: 90) == nil)
}

@Test func quickBriefTimingPreservesTheWholeRecordingAndSeekPositions() {
  for option in QuickBriefLength.allCases {
    let seconds = Double(option.rawValue)
    for ratio in [0.9, 1.0, 1.2] {
      let timing = ListenTiming(recording: seconds * ratio, target: option)
      #expect(timing.duration == seconds)
      #expect(timing.rate(1) == Float(ratio))
      #expect(abs(timing.listeningTime(timing.playerTime(15)) - 15) < 0.001)
      #expect(abs(timing.playerTime(timing.duration) - seconds * ratio) < 0.001)
    }
  }
  let actual = ListenTiming(recording: 36, target: .short)
  #expect(actual.playerTime(15) == 18)
  #expect(actual.rate(2) == 2)
  #expect(ListenTiming(recording: 36).duration == 36)
  #expect(ListenTiming(recording: 12, target: .standard).scale == 0.85)
  #expect(ListenTiming(recording: 90, target: .standard).scale == 1.25)
}

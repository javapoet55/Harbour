import Testing
@testable import NexdoCore

@Test func quickBriefLengthsMatchReaderContractAndKeepPositionsSeparate() {
  let options = QuickBriefLength.allCases
  #expect(options.map(\.rawValue) == [30, 60, 180])
  #expect(options.map(\.label) == ["30 sec", "1 min", "3 min"])
  #expect(Set(options.map { $0.playbackKey(for: "same-article") }).count == 3)
  #expect(QuickBriefLength(rawValue: 90) == nil)
}

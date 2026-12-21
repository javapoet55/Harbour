import Testing
@testable import NexdoCore

@Test func listenWaveformTracksPowerFromCenterAndDropsOldAudio() {
  var waveform = ListenWaveform()
  waveform.append(decibels: -160)
  #expect(waveform.levels.allSatisfy { $0 == 0 })
  waveform.append(decibels: -12)
  let peak = waveform.levels[0]
  #expect(peak > 0.7)
  waveform.append(decibels: -80)
  #expect(waveform.levels[1] == peak)
  #expect(waveform.levels[0] < peak)
  for _ in 0..<42 { waveform.append(decibels: -160) }
  #expect(waveform.levels.count == 24)
  #expect(waveform.levels.allSatisfy { $0 < 0.001 })
}

@Test func listenWaveformHandlesBadSamplesAndUnmeteredSpeech() {
  var waveform = ListenWaveform()
  for power in [Double.nan, -.infinity, .infinity, 6, -94] { waveform.append(decibels: power) }
  #expect(waveform.levels.allSatisfy { (0...1).contains($0) })
  for _ in 0..<48 { waveform.append(decibels: nil) }
  #expect(waveform.levels.allSatisfy { (0...1).contains($0) })
  #expect(Set(waveform.levels).count > 10)
}

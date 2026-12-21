import Foundation

/// A short history of playback levels, drawn from the center out on both sides.
struct ListenWaveform {
  private(set) var levels = Array(repeating: 0.0, count: 24)
  private var phase = 0.0

  mutating func append(decibels: Double?) {
    let target: Double
    if let decibels {
      // Speech is typically well below full scale. Keep silence at the baseline.
      target = decibels.isFinite ? min(1, max(0, (decibels + 54) / 48)) : 0
    } else {
      phase += 0.42
      target = 0.48 + 0.28 * sin(phase) + 0.16 * sin(phase * 2.3)
    }
    let previous = levels[0]
    let response = target > previous ? 0.85 : 0.45
    levels.removeLast()
    levels.insert(previous + response * (target - previous), at: 0)
  }
}

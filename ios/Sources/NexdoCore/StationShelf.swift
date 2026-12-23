import Foundation

extension ListenStationData {
  // Library can target an empty station. Only a fresh or stale selection falls back.
  func shelfSelection(_ requested: String?) -> (id: String, name: String) {
    Self.names.first { $0.0 == requested }
      ?? Self.names.first { groups[$0.0]?.isEmpty == false }
      ?? Self.names[0]
  }

  func playableArticles(in id: String) -> [ListenStory] {
    (groups[id] ?? []).filter(\.eligible)
  }
}

extension ListenStory {
  // The feed supplies calendar days. Don't shift them into yesterday at UTC midnight.
  func stationDate(now: Date = Date(), calendar: Calendar = .current) -> String {
    let parts = publishedAt.prefix(10).split(separator: "-").compactMap { Int($0) }
    var gregorian = Calendar(identifier: .gregorian)
    gregorian.timeZone = calendar.timeZone
    guard parts.count == 3,
      let date = gregorian.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    else { return publishedAt }
    if gregorian.isDate(date, inSameDayAs: now) { return "Today" }
    if let prior = gregorian.date(byAdding: .day, value: -1, to: now),
      gregorian.isDate(date, inSameDayAs: prior) { return "Yesterday" }
    return date.formatted(Date.FormatStyle(timeZone: calendar.timeZone).month(.abbreviated).day())
  }
}

extension ListenStory {
  var lineupTile: Int {
    let words = Set(title.lowercased().split(whereSeparator: { !$0.isLetter }).map(String.init))
    let cues: [(Int, Set<String>)] = [
      (5, ["doctor","medical","health","healthcare","whoop","hospital"]),
      (7, ["book","books","dune","novel","library","school"]),
      (11, ["rocket","launch","nasa"]), (8, ["space","galaxy","stars"]),
      (15, ["solar","energy"]), (4, ["world","travel","flights"]),
      (13, ["agents","robots","robot","robotics"]), (10, ["shares","stocks","markets","trading"]),
      (12, ["cloud","servers","datacenter"]), (3, ["chip","gpu","chips"]),
      (9, ["founder","ceo","board"]), (0, ["ai","openai","chatgpt"])
    ]
    if let match = cues.first(where: { !words.isDisjoint(with: $0.1) }) { return match.0 }
    return ["ai":0,"india":1,"business":2,"tech":3,"world":4,"health":5,"sports":6,
            "education":7,"science":8,"leadership":9,"markets":10,"startups":11][category] ?? 14
  }
}

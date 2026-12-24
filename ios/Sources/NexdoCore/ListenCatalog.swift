import Foundation

enum QuickBriefLength: Int, CaseIterable, Sendable {
  case short = 30, standard = 60, extended = 180
  var label: String {
    switch self {
    case .short: "30 sec"
    case .standard: "1 min"
    case .extended: "3 min"
    }
  }
  func playbackKey(for id: String) -> String { "brief-\(rawValue)-" + id }
}

// Keep a brief's timeline in listening seconds at 1x. Bound the tempo correction
// so a short source stays short and unusually long speech remains intelligible.
struct ListenTiming: Sendable {
  let duration: Double
  let scale: Double

  init(recording: Double, target: QuickBriefLength? = nil) {
    if let target, recording.isFinite, recording > 0 {
      let seconds = Double(target.rawValue)
      let ratio = recording / seconds
      scale = min(1.25, max(0.85, ratio))
      duration = ratio == scale ? seconds : recording / scale
    } else {
      scale = 1
      duration = recording
    }
  }

  func playerTime(_ position: Double) -> Double { position * scale }
  func listeningTime(_ time: Double) -> Double { time / scale }
  func rate(_ speed: Float) -> Float { min(2, max(0.5, speed * Float(scale))) }
}

struct ListenStory: Codable, Identifiable, Sendable {
  let id, title, publisher, url, kind, language, category, publishedAt: String
  var storyKey: String?
  var aiRestricted, official, editorPick, significant: Bool?
  var durationMinutes: Int?
  var youtubeViews: String?
  var eligible: Bool { kind == "article" && aiRestricted != true && category != "india" }
  var link: URL? { Self.link(url) }
  static func link(_ raw: String) -> URL? {
    guard let u = URL(string: raw), ["https", "http"].contains(u.scheme?.lowercased()),
      u.host != nil, u.user == nil, u.password == nil
    else { return nil }
    return u
  }
}
struct ListenProfile: Codable, Sendable, Equatable {
  var effectiveMix: ListenProfile {
    var mix = self
    mix.daily = daily ?? true
    mix.mode = mode ?? "Everyday"
    mix.format = format ?? "headline"
    mix.count = count ?? 5
    return mix
  }

  var topics: [String], language: String
  var focus = "", role = "", level = "", sources = "", blocked = "", avoid = "", exceptions = "",
    style = "", regions = ""
  var routine = "On demand", time = "07:00"
  var minutes = 0, limit = 0
  var daily: Bool?, format: String?, count: Int?, mode: String?
  var lens: [String: String] { ["role": role, "focus": focus, "level": level, "style": style] }
  var share: String {
    let data = try? JSONSerialization.data(withJSONObject: [
      "topics": topics, "focus": focus, "sources": sources, "minutes": minutes, "limit": limit,
      "language": language,
    ])
    return "NEXDO1:" + String(decoding: data ?? Data(), as: UTF8.self)
  }
  mutating func apply(_ code: String) throws {
    struct Shared: Decodable {
      let topics: [String], focus: String, sources: String, language: String, minutes: Int,
        limit: Int
    }
    guard code.hasPrefix("NEXDO1:"),
      let p = try? JSONDecoder().decode(Shared.self, from: Data(code.dropFirst(7).utf8)),
      !p.topics.isEmpty, Set(p.topics).count == p.topics.count,
      p.topics.allSatisfy({ ListenCatalog.topics.contains($0) }), p.focus.count <= 240,
      p.sources.count <= 240, ListenCatalog.languages.contains(p.language),
      (0...60).contains(p.minutes), (0...30).contains(p.limit)
    else { throw APIError.server(400, "Check the station code and try again.") }
    topics = p.topics
    focus = p.focus
    sources = p.sources
    minutes = p.minutes
    limit = p.limit
    language = p.language
  }
}
struct ListenCatalog: Decodable, Sendable {
  static let topics = [
    "ai", "business", "tech", "world", "health", "sports", "education", "science",
    "leadership", "markets", "startups",
  ]
  static let labels = [
    "Artificial intelligence", "Business", "Technology", "World news",
    "Health & wellness", "Sports", "Education", "Science", "Leadership", "Markets & finance",
    "Entrepreneurship",
  ]
  static let languages = ["Any language", "English", "Spanish", "Tamil", "Hindi"]
  static func label(_ id: String) -> String {
    topics.firstIndex(of: id).map { labels[$0] }
      ?? String(id.dropFirst(id.hasPrefix("custom:") ? 7 : 0))
  }
  struct Feed: Decodable, Sendable {
    let category: String, items: [ListenStory], views: [String: [ListenStory]]?, day: String?
  }
  struct Vote: Decodable, Sendable { let key, direction, publisher, category: String }
  let owner: String, feeds: [Feed]
  var interests: [String]
  let language: String
  // An older server may still return this topic during rollout.
  mutating func removeRetiredTopics() {
    interests.removeAll { $0 == "india" }
    if interests.isEmpty { interests = ["ai", "business", "tech"] }
    radioProfile?.topics.removeAll { $0 == "india" }
    if radioProfile?.topics.isEmpty == true { radioProfile?.topics = interests }
  }
  var interestSources: [ListenInterest]?
  var saved: [ListenStory], dailyMix: [ListenStory]?, radioProfile: ListenProfile?, votes: [Vote]?,
    trending: [String]?
  static func dailyLabel(_ topic: String) -> String {
    if topic == "news" { return "News" }
    if topic == "entertainment" { return "Entertainment" }
    if topic == "money" { return "Money & Finance" }
    return topic == "ai" || topic == "tech" ? "AI & Technology" : label(topic)
  }

  // Keep each original subscription for settings, authorization and radio.
  var dailyTopics: [String] { Self.displayTopics(interests) }
  var videoTopics: [String] { Self.displayTopics(interests, videos: true) }

  private static func displayTopics(_ interests: [String], videos: Bool = false) -> [String] {
    var seen = false
    var visible = interests.filter { id in
      guard id != "money" else { return false }
      guard id == "ai" || id == "tech" else { return true }
      defer { seen = true }
      return !seen
    }
    visible.insert("money", at: min(2, visible.count))
    if videos {
      visible.insert("entertainment", at: min(3, visible.count))
      visible.insert("news", at: min(4, visible.count))
    }
    // Hide Business after positioning the pinned categories to preserve their order.
    return visible.filter { $0 != "business" }
  }

  static func dailySelection(_ current: String, in interests: [String]) -> String {
    let topics = displayTopics(interests)
    return topics.contains(current) ? current : topics.first ?? "ai"
  }

  func dailySources(_ topic: String) -> [String] {
    guard topic == "ai" || topic == "tech" else { return [topic] }
    return interests.filter { $0 == "ai" || $0 == "tech" }
  }

  func dailyPicks(_ topic: String, _ filter: String) -> [ListenStory] {
    if topic == "money" { return picks("markets", filter) }
    let sources = dailySources(topic)
    guard filter != "Saved", sources.count > 1 else { return picks(topic, filter) }
    var ids = Set<String>(), links = Set<String>(), keys = Set<String>()
    return sources.flatMap { picks($0, filter) }
      .sorted { $0.publishedAt > $1.publishedAt }
      .filter { row in
        guard ids.insert(row.id).inserted, links.insert(row.url).inserted else { return false }
        guard let key = row.storyKey, !key.isEmpty else { return true }
        return keys.insert(key).inserted
      }
  }

  func picks(_ topic: String, _ filter: String) -> [ListenStory] {
    if filter == "Saved" { return saved }
    guard let f = feeds.first(where: { $0.category == topic }) else { return [] }
    let rows = f.views?[filter] ?? f.views?["For You"] ?? f.items
    return rows.filter {
      (language == "Any language" || $0.language == language)
        && (filter != "Listen Only" || $0.kind != "article")
    }
  }
  // The server locks the original IDs and indices for the day, even if we hide a listing.
  func recordingSlots(for rows: [ListenStory]) -> [String] {
    if let dailyMix, !dailyMix.isEmpty { return dailyMix.map(\.id) }
    return rows.map(\.id)
  }
  func lineup(_ p: ListenProfile, calendar: [String] = []) -> [ListenStory] {
    let daily = p.daily ?? true
    if daily, let fixed = dailyMix, !fixed.isEmpty {
      return fixed.filter { $0.eligible && $0.isStoryPage }
    }
    let lists = p.topics.compactMap { topic in feeds.first { $0.category == topic }?.items }
    var seen = Set<String>()
    var ranked = [(ListenStory, Int)]()
    func hits(_ terms: String, _ text: String) -> Int {
      terms.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber }).filter {
        $0.count > 1 && text.contains($0)
      }.count
    }
    for i in 0..<(lists.map(\.count).max() ?? 0) {
      for list in lists where list.indices.contains(i) {
        let a = list[i]
        guard a.kind == "article", a.isStoryPage,
          p.language == "Any language" || a.language == p.language,
          !(daily || p.format == "brief" || p.format == "article") || a.eligible
        else { continue }
        let publisher = (a.publisher + " " + (a.link?.host ?? "")).lowercased()
        let text = a.title.lowercased() + " " + publisher
        guard hits(p.blocked, publisher) == 0,
          hits(p.avoid, text) == 0 || hits(p.exceptions, text) > 0
        else { continue }
        let keys = [a.id, String(a.url.prefix { $0 != "?" && $0 != "#" }), a.storyKey ?? ""].filter
        { !$0.isEmpty }
        guard seen.isDisjoint(with: keys) else { continue }
        seen.formUnion(keys)
        var score =
          hits(p.focus, text) * 12 + hits(p.sources, publisher) * 5 + hits(p.regions, text) * 3
        for v in votes ?? [] {
          let n =
            v.key == a.id
            ? 60 : (v.publisher == a.publisher ? 4 : 0) + (v.category == a.category ? 2 : 0)
          score += v.direction == "more" ? n : -n
        }
        ranked.append((a, score + (calendar.contains(a.id) ? 1000 : 0)))
      }
    }
    let count = p.limit > 0 ? p.limit : (p.minutes > 0 ? 30 : (p.count ?? 5))
    return Array(ranked.sorted { $0.1 > $1.1 }.prefix(daily ? min(5, count) : count).map(\.0))
  }
}
struct ListenEpisode: Codable, Identifiable, Sendable {
  struct Part: Codable, Sendable { let ready: Bool, words: String?, speaker: String?, page: Int? }
  let id, title, language, format: String
  let sourceUrl: String?
  var position: Double
  let parts: [Part]
  var ready: Bool { !parts.isEmpty && parts.allSatisfy(\.ready) }
  var transcript: String {
    parts.compactMap { p in
      p.words.map {
        (p.speaker ?? "") + (sourceUrl == nil ? " · p. \(p.page ?? 1)" : "") + "\n" + $0
      }
    }.joined(separator: "\n\n")
  }
}
struct ListenStationData: Decodable, Sendable {
  let owner: String, groups: [String: [ListenStory]]
  var saved: [String]
  static let names = [
    ("morning", "Morning AI Brief"), ("breaking", "Breaking Tech"), ("agents", "AI Agents Today"),
    ("developer", "Developer Daily"), ("enterprise", "Enterprise AI Brief"),
    ("startup", "Startup Watch"), ("research", "AI Deep Dive"), ("podcasts", "AI Podcast Picks"),
    ("evening", "Evening Tech Recap"), ("weekly", "Weekly AI Roundup"),
  ]
}
struct ListenEntry: Decodable, Identifiable, Sendable {
  let kind, key: String
  let title, note, url, direction: String?
  let profile: ListenProfile?
  var id: String { kind + ":" + key }
}
struct ListenUpload: Equatable {
  var url = "", language = "English", format = "Two-host podcast", minutes = "5",
    depth = "Balanced", focus = ""
  var pdf: Data?
  var requestId = UUID()
  func payload(boundary: String) throws -> Data {
    var data = Data()
    func append(_ value: String) { data.append(Data(value.utf8)) }
    var fields = [
      "language": language, "format": format, "minutes": minutes, "depth": depth, "focus": focus,
      "requestId": requestId.uuidString,
    ]
    if let pdf {
      guard pdf.count <= 4_194_304, pdf.starts(with: Data("%PDF-".utf8)) else {
        throw APIError.server(400, "Select a PDF up to 4 MB.")
      }
      append(
        "--\(boundary)\r\nContent-Disposition: form-data; name=\"pdf\"; filename=\"source.pdf\"\r\nContent-Type: application/pdf\r\n\r\n"
      )
      data.append(pdf)
      append("\r\n")
    } else {
      guard let u = ListenStory.link(url.trimmingCharacters(in: .whitespacesAndNewlines)) else {
        throw APIError.server(400, "Paste a public article URL.")
      }
      fields["url"] = u.absoluteString
    }
    for (k, v) in fields {
      append("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(k)\"\r\n\r\n\(v)\r\n")
    }
    append("--\(boundary)--\r\n")
    return data
  }
}

extension ListenStory {
  var compactTitle: String {
    for separator in [" — ", " – ", " - ", " | ", ": "] {
      if let split = title.range(of: separator) {
        let lead = title[..<split.lowerBound]
        if lead.count >= 18 && lead.count <= 60 { return String(lead) }
      }
    }
    return title
  }

  func acceptsHeadline(_ candidate: String) -> Bool {
    guard (8...42).contains(candidate.count), !candidate.contains("\n"),
          !candidate.contains("://"), candidate.contains("?") == title.contains("?") else { return false }
    func words(_ text: String) -> [String] {
      text.lowercased().replacingOccurrences(of: "’", with: "'")
        .split { !$0.isLetter && !$0.isNumber && $0 != "'" }.map(String.init)
    }
    let original = words(title), short = words(candidate)
    let qualifiers: Set<String> = ["may","might","can","could","would","will","wants","plans",
      "not","never","no","without","if","allegedly","reportedly","denies","warns","claims","says"]
    func important(_ token: String) -> Bool {
      qualifiers.contains(token) || token.hasSuffix("n't") || token.contains(where: { $0.isNumber })
    }
    guard short.count >= 3, original.filter(important) == short.filter(important) else { return false }
    var remaining = original[...]
    for word in short {
      guard let index = remaining.firstIndex(of: word) else { return false }
      remaining = remaining.suffix(from: index + 1)
    }
    return true
  }

}

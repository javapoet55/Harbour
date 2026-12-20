import Foundation

extension ListenStory {
  var isStoryPage: Bool {
    guard let link else { return false }
    let name = title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let page = link.path.lowercased()
    if name.range(
      of:
        #"^(?:(?:research|latest|all|recent|featured|news) (?:articles|stories|posts)|articles|news|archives?|search results|author profile)(?:\s*[|:–—-].*)?$|^(?:stories|articles|posts) by .+"#,
      options: .regularExpression) != nil
    {
      return false
    }
    if page.range(
      of:
        #"/(?:authors?|contributors?|tags?|categories|category|topics?|archive|search|collections?)(?:/[^/]+)?/?$|/(?:research-articles|articles|news|latest)/?$"#,
      options: .regularExpression) != nil
    {
      return false
    }
    return !name.isEmpty
      && (!page.trimmingCharacters(in: CharacterSet(charactersIn: "/")).isEmpty
        || link.query != nil)
  }
}

struct ListenRecording: Decodable, Sendable {
  let owner: String
  let text: String
  let audio: String?
  let fallback: String?

  static func recovery(status: Int, data: Data, owner: String) -> Self? {
    guard let value = try? JSONDecoder().decode(Self.self, from: data),
      value.owner == owner, value.audio == nil,
      !value.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else { return nil }
    switch (status, value.fallback) {
    case (502, "failed"), (409, "exhausted"), (409, "busy"): return value
    default: return nil
    }
  }
}

enum ListenPlayback {
  static let skipSeconds = 15
  static func transient(_ error: Error) -> Bool {
    if let url = error as? URLError {
      return [
        .networkConnectionLost, .timedOut, .cannotConnectToHost, .notConnectedToInternet,
        .dnsLookupFailed, .cannotFindHost,
      ].contains(url.code)
    }
    switch error as? APIError {
    case .response(let code), .server(let code, _): return [408, 500, 502, 503, 504].contains(code)
    default: return false
    }
  }

  // Only used for a fixed daily slot and its read-only download. Never retry a purchase,
  // a quota rejection, policy denial, session error or an arbitrary POST.
  static func retry<T: Sendable>(
    delays: [Duration] = [.seconds(1), .seconds(3)],
    _ operation: @Sendable () async throws -> T
  ) async throws -> T {
    var attempt = 0
    while true {
      try Task.checkCancellation()
      do {
        let value = try await operation()
        try Task.checkCancellation()
        return value
      } catch {
        guard transient(error), attempt < delays.count else { throw error }
        try await Task.sleep(for: delays[attempt])
        attempt += 1
      }
    }
  }
}

enum ListenArticle {
  private struct Reading: Decodable, Sendable {
    let owner: String
    let text: String
  }

  static func load(api: APIClient, owner: String, id: String) async throws -> String {
    try Task.checkCancellation()
    let body = try JSONEncoder().encode(["id": id, "mode": "article"])
    let reading: Reading = try await api.request(
      "/api/listen/reader", method: "POST", body: body, timeout: 20)
    try Task.checkCancellation()
    guard reading.owner == owner else { throw APIError.signedOut }
    let text = reading.text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else {
      throw APIError.server(422, "No readable text was found. Open the original article or try again.")
    }
    return text
  }

  // /api/speech measures JavaScript string length in UTF-16 units. Prefer complete
  // sentences, then words, without splitting emoji or dropping the end of a story.
  static func passages(_ text: String) throws -> [String] {
    var rest = text[...]
    var parts = [String]()
    while !rest.isEmpty {
      var end = rest.startIndex, sentence: String.Index?, word: String.Index?
      var units = 0
      while end < rest.endIndex {
        let c = rest[end]
        units += c.utf16.count
        if units > 4000 { break }
        end = rest.index(after: end)
        if c.isWhitespace {
          word = end
          if units >= 2000 && c.isNewline { sentence = end }
        } else if units >= 2000 && ".!?।。！？".contains(c) &&
          (end == rest.endIndex || rest[end].isWhitespace) {
          sentence = end
        }
      }
      guard end > rest.startIndex else { throw APIError.invalidResponse }
      if end != rest.endIndex { end = sentence ?? word ?? end }
      let part = rest[..<end].trimmingCharacters(in: .whitespacesAndNewlines)
      if !part.isEmpty { parts.append(part) }
      rest = rest[end...]
    }
    guard !parts.isEmpty else { throw APIError.invalidResponse }
    return parts
  }

  static func narration(api: APIClient, text: String) async throws -> Data {
    try Task.checkCancellation()
    guard !text.isEmpty, text.utf16.count <= 4000 else { throw APIError.invalidResponse }
    let data = try await api.requestData(
      "/api/speech", method: "POST", body: JSONEncoder().encode(["text": text]),
      timeout: 55, expectedMimeType: "audio/mpeg")
    try Task.checkCancellation()
    return data
  }
}

struct ListenClip: Sendable {
  let text: String
  let bytes: Data?
  static func load(api: APIClient, owner: String, body: Data) async throws -> Self {
    let recording: ListenRecording = try await ListenPlayback.retry {
      try await api.request(
        "/api/listen/daily", method: "POST", body: body, timeout: 135,
        recover: { ListenRecording.recovery(status: $0, data: $1, owner: owner) })
    }
    guard recording.owner == owner else { throw APIError.signedOut }
    if recording.audio == nil, ["busy", "failed", "exhausted"].contains(recording.fallback ?? ""),
      !recording.text.isEmpty
    {
      return Self(text: recording.text, bytes: nil)
    }
    guard let path = recording.audio, path.hasPrefix("/api/listen/daily?") else {
      throw APIError.invalidResponse
    }
    let bytes = try await ListenPlayback.retry {
      try await api.requestData(path, expectedMimeType: "audio/wav")
    }
    return Self(text: recording.text, bytes: bytes)
  }
}

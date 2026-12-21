import Foundation

struct ListenInterest: Codable, Equatable, Identifiable, Sendable {
  var id: String
  var urls = [String]()
  var keywords = [String]()
  var hasFilters: Bool { !urls.isEmpty || !keywords.isEmpty }
  static let limit = 5

  static func clean(_ text: String) -> String {
    text.precomposedStringWithCompatibilityMapping.split(whereSeparator: { $0.isWhitespace })
      .joined(separator: " ")
  }

  static func source(_ text: String) throws -> String {
    let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let raw = value.lowercased().hasPrefix("https://") || value.lowercased().hasPrefix("http://")
      ? value : "https://" + value
    guard value.utf16.count <= 256, !value.contains(where: { $0.isWhitespace }),
      value.rangeOfCharacter(from: CharacterSet(charactersIn: "\\%?#")) == nil,
      let u = URLComponents(string: raw), let host = u.host?.lowercased(),
      u.user == nil, u.password == nil, u.port == nil,
      host.range(of: #"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$"#, options: .regularExpression) != nil,
      !["local", "localhost", "internal", "test", "invalid", "onion", "arpa", "lan", "home", "example"].contains(String(host.split(separator: ".").last ?? "")),
      u.path.range(of: #"^[A-Za-z0-9_./~+-]*$"#, options: .regularExpression) != nil,
      !u.path.split(separator: "/").contains(where: { $0 == "." || $0 == ".." })
    else { throw APIError.server(400, "Use a public website or section without sign-in details, a query or a fragment.") }
    let domain = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    let result = ("https://" + domain + u.path).replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
    guard result.utf16.count <= 256 else { throw APIError.server(400, "Use a shorter web address.") }
    return result
  }

  static func phrase(_ raw: String) throws -> String {
    let text = clean(raw)
    guard text.range(of: #"^[\p{L}\p{N}][\p{L}\p{M}\p{N} &+.#’'()-]{1,59}$"#, options: .regularExpression) != nil,
      text.rangeOfCharacter(from: .letters) != nil,
      text.range(of: #"www\.|\.[a-z]{2,}\b"#, options: [.regularExpression, .caseInsensitive]) == nil
    else { throw APIError.server(400, "Use 2–60 characters for each name or keyword. Put links in Websites.") }
    return text
  }

  static func make(name: String, websites: String, terms: String, others: [String]) throws -> Self {
    let label = try phrase(name)
    let id = "custom:" + label
    guard others.count < limit else { throw APIError.server(400, "You can add up to five custom interests.") }
    guard !(ListenCatalog.labels + ListenCatalog.topics + others.map(ListenCatalog.label)).contains(where: {
      $0.lowercased() == label.lowercased()
    }) else { throw APIError.server(400, "That interest already exists. Choose a different name.") }
    let sites = try websites.components(separatedBy: .newlines).filter { !clean($0).isEmpty }.map(source)
    let words = try terms.components(separatedBy: CharacterSet.newlines.union(CharacterSet(charactersIn: ",")))
      .filter { !clean($0).isEmpty }.map(phrase)
    guard sites.count <= 5, words.count <= 10 else {
      throw APIError.server(400, "Use up to 5 websites and 10 keywords per interest.")
    }
    guard Set(sites).count == sites.count, Set(words.map { $0.lowercased() }).count == words.count else {
      throw APIError.server(400, "Remove repeated websites or keywords.")
    }
    return Self(id: id, urls: sites, keywords: words)
  }
}

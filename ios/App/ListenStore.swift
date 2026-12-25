import Combine
import Foundation

struct ListenVideo: Identifiable, Codable, Sendable {
  let id, title, channel, publishedAt: String
  let views, likes: Int
  var date: Date? {
    (try? Date(publishedAt, strategy: .iso8601)) ??
      (try? Date(publishedAt, strategy: .iso8601.time(includingFractionalSeconds: true)))
  }
}

@MainActor final class ListenStore: ObservableObject {
  let player: ListenPlayer
  var owner: String { player.owner }
  var api: APIClient { player.api }
  @Published var catalog: ListenCatalog?
  @Published var stations: ListenStationData?
  @Published var episodes = [ListenEpisode]()
  @Published var entries = [ListenEntry]()
  @Published var profile = ListenProfile(topics: ["ai"], language: "Any language")
  @Published var headlines: [String:String] = [:]
  @Published var artworkEnabled = false {
    didSet { UserDefaults.standard.set(artworkEnabled, forKey: "listen.artwork." + owner) }
  }
  var mixChanged: Bool {
    guard let catalog else { return false }
    let saved = catalog.radioProfile ?? ListenProfile(topics: catalog.interests, language: catalog.language)
    return profile.effectiveMix != saved.effectiveMix
  }
  @Published var topic = "ai"
  @Published private(set) var savedVideos = [ListenVideo]()
  @Published private(set) var syncingVideos = false
  @Published private(set) var videosLoaded = false
  private var legacyVideos: URL { player.folder.appendingPathComponent("saved-videos.json") }
  private var videoCache: URL { player.folder.appendingPathComponent("video-cache.json") }
  private struct Bookmarks: Decodable, Sendable {
    let owner: String
    let videos: [ListenVideo]
  }

  private func bookmarks(_ operation: String, fields: [String: Any] = [:]) async throws -> [ListenVideo] {
    var payload = fields
    payload["action"] = "videoBookmarks"
    payload["operation"] = operation
    payload["owner"] = owner
    let result: Bookmarks = try await post("/discovery", payload)
    try Task.checkCancellation()
    guard result.owner == owner else { throw APIError.signedOut }
    return result.videos
  }

  private func applyBookmarks(_ videos: [ListenVideo]) {
    savedVideos = videos
    videosLoaded = true
    try? JSONEncoder().encode(videos).write(to: videoCache, options: [.atomic, .completeFileProtection])
  }

  func syncVideos() async {
    guard !syncingVideos else { return }
    syncingVideos = true
    defer { syncingVideos = false }
    do {
      // Only the pre-sync file is eligible for upload. Never import a stale server cache.
      if FileManager.default.fileExists(atPath: legacyVideos.path) {
        var pending = try JSONDecoder().decode([ListenVideo].self, from: Data(contentsOf: legacyVideos))
        while !pending.isEmpty {
          let batch = Array(pending.suffix(5).reversed())
          let values = try JSONSerialization.jsonObject(with: JSONEncoder().encode(batch))
          _ = try await bookmarks("import", fields: ["videos": values])
          pending.removeLast(batch.count)
        }
        applyBookmarks(try await bookmarks("list"))
        try FileManager.default.removeItem(at: legacyVideos)
      } else {
        applyBookmarks(try await bookmarks("list"))
      }
      if message == syncError { message = nil }
    } catch {
      if !Task.isCancelled { message = syncError }
    }
  }

  private let syncError = "Couldn’t sync saved videos. Pull down to retry."

  func toggleVideo(_ video: ListenVideo) {
    guard !syncingVideos, videosLoaded else { return }
    let remove = savedVideos.contains { $0.id == video.id }
    syncingVideos = true
    videoTask = Task {
      defer { syncingVideos = false; videoTask = nil }
      do {
        if remove {
          applyBookmarks(try await bookmarks("remove", fields: ["videoId": video.id]))
        } else {
          let value = try JSONSerialization.jsonObject(with: JSONEncoder().encode(video))
          applyBookmarks(try await bookmarks("save", fields: ["video": value]))
        }
        if message == syncError { message = nil }
      } catch {
        if !Task.isCancelled { message = syncError }
      }
    }
  }
  private var videoTask: Task<Void, Never>?

  @Published var filter = "Videos"
  @Published var tab = "Daily Picks"
  @Published var calendar = [String]()
  @Published var changes = [Change]()
  @Published var message: String?
  @Published var busy: String?
  @Published var upload = ListenUpload()
  @Published var pdfName: String?
  @Published var station: String?
  @Published var selected: ListenStory?
  @Published var showPlayer = false
  @Published var showTopics = false
  @Published var showProfile = false
  @Published var revision = 0
  private var job: Task<Void, Never>?
  private var loaded = false
  private var lastRequest: ListenUpload?
  private var lastID = UUID()
  struct Change: Decodable, Identifiable { let id, label: String, previous: String? }
  struct Result: Decodable {
    let entries: [ListenEntry]?, profile: ListenProfile?, ids: [String]?, changes: [Change]?,
      text: String?, sources: [Citation]?
  }
  struct Citation: Decodable { let publisher, url: String }
  init(model: AppModel, owner: String) {
    player = ListenPlayer(model: model, owner: owner)
    if let data = try? Data(contentsOf: FileManager.default.fileExists(atPath: legacyVideos.path) ? legacyVideos : videoCache) {
      savedVideos = (try? JSONDecoder().decode([ListenVideo].self, from: data)) ?? []
    }
    artworkEnabled = UserDefaults.standard.bool(forKey: "listen.artwork." + owner)
    if let data = try? Data(contentsOf: cache),
      let saved = try? JSONDecoder().decode([ListenEpisode].self, from: data)
    {
      episodes = saved
    }
  }
  var cache: URL { player.folder.appendingPathComponent("library.json") }
  func cacheEpisodes() {
    try? JSONEncoder().encode(episodes).write(
      to: cache, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
  func run(_ name: String, _ block: @escaping @MainActor () async throws -> Void) {
    guard busy == nil else {
      message = "Please wait for the current request."
      return
    }
    busy = name
    message = nil
    job = Task {
      defer {
        busy = nil
        job = nil
      }
      do { try await block() } catch {
        if !Task.isCancelled { message = error.localizedDescription }
      }
    }
  }
  func end() {
    job?.cancel()
    videoTask?.cancel()
    player.close()
  }
  func post<T: Decodable & Sendable>(_ route: String, _ body: [String: Any]) async throws -> T {
    try Task.checkCancellation()
    let data = try JSONSerialization.data(withJSONObject: body)
    return try await api.request("/api/listen" + route, method: "POST", body: data, timeout: 135)
  }
  func send(_ route: String, _ body: [String: Any]) async throws {
    let _: Result = try await post(route, body)
  }
  func studio(_ body: [String: Any]) async throws -> Result { try await post("/studio", body) }
  func discovery() async throws {
    var d: ListenCatalog = try await api.request("/api/listen/discovery")
    guard d.owner == owner else { throw APIError.signedOut }
    d.removeRetiredTopics()
    if !loaded {
      profile = d.radioProfile ?? ListenProfile(topics: d.interests, language: d.language)
      loaded = true
    }
    topic = ListenCatalog.dailySelection(topic, in: d.interests)
    catalog = d
  }
  func loadStations() async throws {
    let morning = Int(Calendar.current.startOfDay(for: Date()).timeIntervalSince1970 * 1000)
    let s: ListenStationData = try await api.request("/api/listen/stations?morning=\(morning)")
    guard s.owner == owner else { throw APIError.signedOut }
    stations = s
  }
  func library() async throws {
    let list: [ListenEpisode] = try await api.request("/api/listen")
    for e in episodes where !list.contains(where: { $0.id == e.id }) { purge(e) }
    episodes = list
    cacheEpisodes()
  }
  func reloadEntries() async throws { entries = try await studio(["action": "list"]).entries ?? [] }
  func refresh() async {
    while busy == "Refreshing" {
      do { try await Task.sleep(for: .milliseconds(80)) } catch { return }
    }
    guard busy == nil, !Task.isCancelled, tab != "Create" else { return }
    busy = "Refreshing"
    defer { busy = nil }
    do {
      switch tab {
      case "Stations": try await loadStations()
      case "Library":
        try await library()
        try await reloadEntries()
        try await loadStations()
        if catalog == nil { try await discovery() }
      case "My AI Radio":
        try await discovery()
        try await reloadEntries()
      default:
        try await discovery()
        if message == "Topic updates are paused on this server." { message = nil }
      }
    } catch { if !Task.isCancelled { message = error.localizedDescription } }
  }
  func bookmark(_ a: ListenStory) {
    let saved = catalog?.saved.contains { $0.id == a.id } == true
    run("Saving") {
      try await self.send("/discovery", ["action": saved ? "remove" : "save", "id": a.id])
      if saved {
        self.catalog?.saved.removeAll { $0.id == a.id }
      } else {
        self.catalog?.saved.insert(a, at: 0)
      }
    }
  }
  func saveTopics(_ builtIn: [String], _ interests: [ListenInterest], _ language: String) {
    let topics = builtIn + interests.map(\.id)
    let rules = interests.filter(\.hasFilters)
    let changed = interests.filter { interest in
      guard let catalog, catalog.interests.contains(interest.id) else { return true }
      let old = catalog.interestSources?.first { $0.id == interest.id } ?? ListenInterest(id: interest.id)
      return interest != old
    }
    run("Saving interests") {
      let supported = self.catalog?.interestSources != nil
      guard supported || rules.isEmpty else {
        throw APIError.server(400, "This server needs an update to save websites and keywords.")
      }
      var payload: [String: Any] = ["action": supported ? "interestSettings" : "preferences",
        "interests": topics, "language": language, "customEditor": true]
      if supported {
        payload["interestSources"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(rules))
      }
      try await self.send("/discovery", payload)
      self.showTopics = false
      if self.catalog?.radioProfile == nil {
        self.profile.topics = topics
        self.profile.language = language
      }
      self.topic = changed.first?.id ?? ListenCatalog.dailySelection(self.topic, in: topics)
      self.filter = "For You"
      try await self.discovery()
      var notices = [String]()
      for interest in changed {
        try Task.checkCancellation()
        let name = ListenCatalog.label(interest.id)
        self.busy = "Finding articles for \(name)…"
        do {
          struct Refresh: Decodable { let status: String }
          let result: Refresh = try await self.post("/discovery", ["action": "refresh", "category": interest.id])
          switch result.status {
          case "RUNNING", "claimed": notices.append("Articles for \(name) are updating. Pull down to refresh.")
          case "EMPTY": notices.append("No recent articles for \(name). Try fewer filters.")
          case "SUCCESS", "done": break
          default: notices.append("Saved \(name). Article search is unavailable right now.")
          }
          try await self.discovery()
        } catch {
          if Task.isCancelled { return }
          notices.append("\(name) saved. \(error.localizedDescription)")
        }
      }
      if !notices.isEmpty { self.message = notices.joined(separator: "\n") }
    }
  }
  func profileJSON() throws -> Any {
    try JSONSerialization.jsonObject(with: JSONEncoder().encode(profile))
  }
  func configure(_ action: String, prompt: String = "") {
    run("Updating radio") {
      var body: [String: Any] = ["action": action]
      if action != "clear" { body["profile"] = try self.profileJSON() }
      if action == "preview" { body["prompt"] = prompt }
      let r: Result = try await self.post("/profile", body)
      self.profile =
        r.profile
        ?? ListenProfile(
          topics: self.catalog?.interests ?? ["ai"],
          language: self.catalog?.language ?? "Any language")
      if action != "preview" {
        self.catalog?.radioProfile = r.profile
        self.showProfile = false
        self.message = action == "save" ? "Radio preferences saved." : "Radio preferences cleared."
      }
    }
  }
  func task(_ body: [String: Any]) async throws {
    try Task.checkCancellation()
    let data = try JSONSerialization.data(withJSONObject: body)
    _ = try await api.requestData("/api/tasks", method: "POST", body: data)
    revision += 1
    message = "Added to Tasks."
  }
  func reminder() {
    run("Scheduling") {
      let data = try JSONSerialization.data(withJSONObject: [
        "action": "schedule", "routine": self.profile.routine, "time": self.profile.time,
      ])
      let reply = try await self.api.requestData("/api/listen/studio", method: "POST", body: data)
      guard let obj = try JSONSerialization.jsonObject(with: reply) as? [String: Any],
        let task = obj["task"] as? [String: Any]
      else { throw APIError.invalidResponse }
      try await self.task(task)
    }
  }
  func track(_ a: ListenStory, mode: String, station: Bool = false) -> ListenPlayer.Track {
    .init(
      title: a.title, lang: a.language, key: mode + a.id, story: a, mode: mode, station: station,
      lens: mode == "brief" ? profile.lens : nil, text: a.publisher + ". " + a.title)
  }
  var lineup: [ListenStory] { catalog?.lineup(profile, calendar: calendar) ?? [] }
  func playBrief(_ item: ListenStory, length: QuickBriefLength, fromLineup: Bool = false) {
    guard item.eligible else { return }
    var brief = track(item, mode: "brief")
    brief.briefLength = length
    brief.key = length.playbackKey(for: item.id)
    selected = nil
    player.play([brief], minutes: fromLineup ? 1 : 0)
    if fromLineup { showPlayer = true }
  }

  func radio(_ start: Int = 0) {
    let rows = lineup
    let daily = profile.daily ?? true
    let ids = catalog?.recordingSlots(for: rows) ?? rows.map(\.id)
    let list = rows.enumerated().dropFirst(start).map { i, a in
      var t = track(a, mode: daily ? "daily" : profile.format ?? "headline")
      t.presentation = profile.mode ?? "Everyday"
      if daily {
        t.mix = ids
        t.index = ids.firstIndex(of: a.id) ?? i
        t.lens = profile.lens.values.allSatisfy { $0.isEmpty } ? nil : profile.lens
      }
      return t
    }
    player.play(list, minutes: daily ? 0 : profile.minutes)
    if !list.isEmpty { showPlayer = true }
  }
  func purge(_ e: ListenEpisode) {
    if player.current?.episode?.id == e.id { player.close() }
    try? FileManager.default.removeItem(at: player.file(e.id))
    UserDefaults.standard.removeObject(
      forKey: "listen." + player.folder.lastPathComponent + ".episode" + e.id)
  }
  func delete(_ e: ListenEpisode) {
    run("Deleting") {
      try await self.send("", ["action": "delete", "id": e.id])
      self.purge(e)
      self.episodes.removeAll { $0.id == e.id }
      self.cacheEpisodes()
    }
  }
  func create(_ previous: ListenEpisode? = nil) {
    run("Preparing podcast") {
      var e: ListenEpisode
      if let previous {
        e = previous
      } else {
        var form = self.upload
        if form != self.lastRequest {
          self.lastID = UUID()
          self.lastRequest = form
        }
        form.requestId = self.lastID
        let boundary = UUID().uuidString
        e = try await self.api.request(
          "/api/listen", method: "POST", body: form.payload(boundary: boundary), timeout: 145,
          contentType: "multipart/form-data; boundary=" + boundary)
        self.lastID = UUID()
        self.lastRequest = nil
        self.upload = ListenUpload()
        self.pdfName = nil
      }
      self.tab = "Library"
      repeat {
        self.episodes.removeAll { $0.id == e.id }
        self.episodes.insert(e, at: 0)
        self.cacheEpisodes()
        if e.ready { break }
        let n = e.parts.filter(\.ready).count
        self.busy = "Recording part \(n+1) of \(e.parts.count)"
        let next: ListenEpisode = try await self.post("", ["action": "next", "id": e.id])
        guard next.parts.filter(\.ready).count > n else {
          throw APIError.server(409, "Recording is still pending. Resume from Library.")
        }
        e = next
      } while !Task.isCancelled
      try Task.checkCancellation()
      _ = try await self.player.download(e)
      self.revision += 1
      self.message = "Podcast ready for offline listening."
    }
  }
}

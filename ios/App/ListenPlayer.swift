import AVFoundation
import Combine
import CryptoKit
import MediaPlayer
import UIKit

@MainActor final class ListenPlayer: NSObject, ObservableObject, AVSpeechSynthesizerDelegate {
  struct Track {
    let title: String, lang: String
    var key: String
    var presentation = "Everyday"
    var story: ListenStory?
    var mode = "headline"
    var briefLength: QuickBriefLength?
    var mix: [String]?
    var index = 0
    var station = false
    var lens: [String: String]?
    var episode: ListenEpisode?
    var text = ""
  }
  struct Source: Decodable {
    let owner: String, text: String, audio: String?, mp3: Data?, voiceNotice: String?, seconds: Int?
  }
  @Published var current: Track?
  @Published private(set) var needsArticlePermission = false
  private weak var model: AppModel?
  private var articlePermission = false
  private var canNarrate: Bool { articlePermission || model?.aiConsent == true }

  // Granting narration alone never authorizes sharing tasks or calendar data.
  func allowArticleNarration() {
    guard needsArticlePermission, let track = current, track.mode == "article" else { return }
    articlePermission = true
    start(track)
  }
  // Keep only this account's most recent article in memory for replay and retry.
  private var articleID: String?
  private var articleText = ""
  private var passages = [String]()
  private var recordings = [Int: Data]()
  private var part = 0
  private var articleKey: String { "openai-article-" + (articleID ?? "") }
  private var partKey: String { "listen." + folder.lastPathComponent + "." + articleKey + ".part" }

  func withdrawArticlePermission() {
    articlePermission = false
    if current?.mode == "article" { close() }
    recordings.removeAll()
    passages.removeAll()
    articleID = nil
    articleText = ""
  }
  @Published var upcoming = [Track]()
  @Published var playing = false
  @Published var loading = false
  @Published var notice: String?
  @Published var error: String?
  @Published var transcript = ""
  @Published var position: Double = 0
  @Published var duration: Double = 0
  @Published var speed: Float = 1
  private var timing = ListenTiming(recording: 0)
  let api: APIClient, owner: String, folder: URL
  private var player: AVAudioPlayer?
  private let voice = AVSpeechSynthesizer()
  private var utterance: AVSpeechUtterance?
  private var chunks = [String]()
  private var pending: Task<Void, Never>?, ticker: Task<Void, Never>?
  private var commands = [(MPRemoteCommand, Any)]()
  private var budget: Double?
  private var lastSaved = 0
  // Serialize session changes off the UI thread, including fast close/replay.
  private static let sessionQueue = DispatchQueue(label: "com.nexdo.listen.session", qos: .userInitiated)
  private var activation: UUID?
  private var requestedSession = false
  private var interrupted = false
  private var past = [Track]()
  init(model: AppModel, owner: String) {
    self.model = model
    let api = model.momentAPI
    self.api = api
    self.owner = owner
    let key = SHA256.hash(data: Data((api.baseURL.absoluteString + "|" + owner).utf8)).map {
      String(format: "%02x", $0)
    }.joined()
    folder = URL.applicationSupportDirectory.appendingPathComponent("Listen-" + key)
    super.init()
    voice.delegate = self
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var url = folder
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? url.setResourceValues(values)
    NotificationCenter.default.addObserver(
      self, selector: #selector(interruption), name: AVAudioSession.interruptionNotification,
      object: nil)
    NotificationCenter.default.addObserver(
      self, selector: #selector(route), name: AVAudioSession.routeChangeNotification, object: nil)
  }
  @objc nonisolated private func interruption(_ n: Notification) {
    guard let type = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt else { return }
    let options = n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
    Task { @MainActor [weak self] in self?.handleInterruption(type, options) }
  }
  private func handleInterruption(_ type: UInt, _ options: UInt) {
    if type == AVAudioSession.InterruptionType.began.rawValue {
      interrupted = playing || activation != nil
      pause()
    } else if interrupted {
      interrupted = false
      if AVAudioSession.InterruptionOptions(rawValue: options).contains(.shouldResume) {
        resume()
      }
    }
  }
  @objc nonisolated private func route(_ n: Notification) {
    if n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
      == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
    {
      Task { @MainActor [weak self] in
        self?.interrupted = false
        self?.pause()
      }
    }
  }
  func file(_ id: String) -> URL {
    folder.appendingPathComponent(
      SHA256.hash(data: Data(id.utf8)).map { String(format: "%02x", $0) }.joined() + ".mp3")
  }
  func download(_ e: ListenEpisode) async throws -> URL {
    let url = file(e.id)
    if !FileManager.default.fileExists(atPath: url.path) {
      guard let id = e.id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else {
        throw APIError.invalidResponse
      }
      let data = try await api.requestData(
        "/api/listen?audio=" + id, timeout: 150, expectedMimeType: "audio/mpeg")
      try Task.checkCancellation()
      try data.write(
        to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    return url
  }
  func play(_ list: [Track], minutes: Int = 0) {
    guard !list.isEmpty else { return }
    close()
    budget = minutes > 0 ? Double(minutes * 60) : nil
    upcoming = list
    next()
  }
  func next() {
    if let current { past.append(current) }
    guard !upcoming.isEmpty else {
      close()
      return
    }
    start(upcoming.removeFirst())
  }
  func previous() {
    guard let last = past.popLast() else {
      seek(0)
      return
    }
    if let current { upcoming.insert(current, at: 0) }
    start(last)
  }
  private var buffered: (payload: Data, task: Task<ListenClip, Error>)?
  private var inFlight: Task<ListenClip, Error>?

  private func payload(_ t: Track) throws -> Data {
    guard let ids = t.mix, ids.indices.contains(t.index), let story = t.story,
      ids[t.index] == story.id, story.eligible, story.isStoryPage
    else {
      throw APIError.invalidResponse
    }
    var fields: [String: Any] = ["ids": ids, "index": t.index]
    if let lens = t.lens { fields["lens"] = lens }
    return try JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])
  }

  // Prepare at most the next authorized Play All slot while the audio session is active.
  private func warmNext() {
    guard playing, current?.mode == "daily", let next = upcoming.first, next.mode == "daily",
      let body = try? payload(next), buffered?.payload != body
    else { return }
    buffered?.task.cancel()
    buffered = (
      body,
      Task { [api, owner] in
        try await ListenClip.load(api: api, owner: owner, body: body)
      }
    )
  }

  private func dailyClip(_ t: Track) async throws -> ListenClip {
    let body = try payload(t)
    let task: Task<ListenClip, Error>
    if let cached = buffered, cached.payload == body {
      task = cached.task
    } else {
      buffered?.task.cancel()
      task = Task { [api, owner] in try await ListenClip.load(api: api, owner: owner, body: body) }
    }
    buffered = nil
    inFlight = task
    let background = UIApplication.shared.beginBackgroundTask(withName: "Listen handoff") {
      task.cancel()
    }
    defer {
      if background != .invalid { UIApplication.shared.endBackgroundTask(background) }
      if !Task.isCancelled { inFlight = nil }
    }
    return try await task.value
  }

  private nonisolated static func activateSession() throws {
    let session = AVAudioSession.sharedInstance()
    if session.category != .playback || session.mode != .spokenAudio {
      try session.setCategory(.playback, mode: .spokenAudio)
    }
    try session.setActive(true)
  }

  // AVAudioPlayer.play() otherwise initializes the hardware on the UI thread.
  // Transfer the prepared player to the main actor only after setup is complete.
  private func prepareArticle(_ bytes: Data) async throws -> AVAudioPlayer {
    requestedSession = true
    return try await withCheckedThrowingContinuation { completion in
      Self.sessionQueue.async {
        do {
          try Self.activateSession()
          let audio = try AVAudioPlayer(data: bytes)
          audio.enableRate = true
          guard audio.duration > 0, audio.prepareToPlay() else { throw APIError.invalidResponse }
          completion.resume(returning: audio)
        } catch {
          completion.resume(throwing: error)
        }
      }
    }
  }

  private func articleAudio(_ item: ListenStory) async throws -> AVAudioPlayer {
    guard item.eligible else {
      throw APIError.server(403, "OpenAI narration is unavailable for this story.")
    }
    guard let model, model.profile?.id == owner, canNarrate else { throw APIError.signedOut }
    if articleID != item.id {
      let text = try await ListenArticle.load(api: api, owner: owner, id: item.id)
      try Task.checkCancellation()
      let parts = try ListenArticle.passages(text)
      recordings.removeAll()
      articleID = item.id
      articleText = text
      passages = parts
    }
    part = UserDefaults.standard.integer(forKey: partKey)
    if !passages.indices.contains(part) { part = 0 }
    current?.key = articleKey + "-\(part)"
    transcript = articleText
    notice = passages.count > 1 ? "Part \(part + 1) of \(passages.count)" : nil
    if let cached = recordings[part] { return try await prepareArticle(cached) }
    guard canNarrate, model.profile?.id == owner else { throw APIError.signedOut }
    let background = UIApplication.shared.beginBackgroundTask(withName: "Article narration")
    defer {
      if background != .invalid { UIApplication.shared.endBackgroundTask(background) }
    }
    let bytes = try await ListenArticle.narration(api: api, text: passages[part])
    try Task.checkCancellation()
    guard canNarrate, model.profile?.id == owner else { throw APIError.signedOut }
    let audio = try await prepareArticle(bytes)
    try Task.checkCancellation()
    recordings[part] = bytes
    let seconds = ceil(audio.duration)
    Task { [weak model, owner] in
      guard let model, model.profile?.id == owner else { return }
      await model.recordVoiceUsage(sessionID: UUID(), duration: seconds)
    }
    return audio
  }

  func start(_ t: Track) {
    reset()
    current = t
    if t.mode == "article", !canNarrate {
      needsArticlePermission = true
      return
    }
    loading = true
    pending = Task { [weak self] in
      guard let self else { return }
      do {
        var audio: AVAudioPlayer?
        var text = t.text
        if let e = t.episode {
          let url = try await download(e)
          audio = try AVAudioPlayer(contentsOf: url)
          text = e.transcript
        } else if t.mode == "daily", t.mix != nil {
          let clip = try await dailyClip(t)
          try Task.checkCancellation()
          text = clip.text
          if let bytes = clip.bytes {
            audio = try AVAudioPlayer(data: bytes)
          } else {
            notice = "AI recording unavailable. Reading the headline with your device voice."
            current?.key = "fallback-" + t.key
          }
        } else if t.mode == "article" {
          guard let item = t.story else { throw APIError.invalidResponse }
          audio = try await articleAudio(item)
          try Task.checkCancellation()
          notice = notice.map { "OpenAI narration · " + $0 } ?? "OpenAI narration"
          text = articleText
        } else if let item = t.story, t.mode != "headline" {
          let daily = t.mode == "daily" || t.mode == "pick"
          guard item.eligible else {
            throw APIError.server(403, "AI audio is unavailable for this story.")
          }
          var body: [String: Any] = ["id": item.id, "mode": t.mode]
          if daily {
            body = ["pick": item.id]
            if t.station { body["station"] = true }
          }
          if t.mode == "brief", let length = t.briefLength { body["seconds"] = length.rawValue }
          if let lens = t.lens, t.mode != "pick" { body["lens"] = lens }
          let path = daily ? "/api/listen/daily" : "/api/listen/reader"
          let payload = try JSONSerialization.data(withJSONObject: body)
          let source: Source = try await api.request(
            path, method: "POST", body: payload, timeout: 135)
          try Task.checkCancellation()
          guard source.owner == owner else { throw APIError.signedOut }
          text = source.text
          if let length = t.briefLength {
            guard source.seconds == length.rawValue else { throw APIError.invalidResponse }
            if let bytes = source.mp3 { audio = try? AVAudioPlayer(data: bytes) }
            if audio == nil {
              notice = (source.voiceNotice ?? "AI narration unavailable.") + " Using device voice."
              current?.key = "local-" + t.key
            }
          }
          if daily {
            guard let path = source.audio, path.hasPrefix("/api/listen/daily?") else {
              throw APIError.invalidResponse
            }
            let bytes = try await api.requestData(path, expectedMimeType: "audio/wav")
            audio = try AVAudioPlayer(data: bytes)
          }
        }
        try Task.checkCancellation()
        transcript = text
        player = audio
        if let audio {
          if !audio.enableRate { audio.enableRate = true }
          timing = ListenTiming(recording: audio.duration, target: t.briefLength)
          duration = timing.duration
          if let length = t.briefLength, abs(duration - Double(length.rawValue)) >= 1 {
            notice = "Length adjusted for the available narration."
          }
        } else {
          chunks = []
          var part = ""
          for word in text.split(whereSeparator: { $0.isWhitespace }) {
            if part.count + word.count > 230 && !part.isEmpty {
              chunks.append(part)
              part = ""
            }
            part += part.isEmpty ? String(word) : " " + word
          }
          if !part.isEmpty { chunks.append(part) }
          guard !chunks.isEmpty else { throw APIError.invalidResponse }
          duration = Double(chunks.count)
        }
        let saved =
          UserDefaults.standard.object(forKey: positionKey(current ?? t)) as? Double ?? t.episode?
          .position
          ?? 0
        position = saved < duration ? max(0, saved) : 0
        player?.currentTime = timing.playerTime(position)
        lastSaved = Int(position)
        loading = false
        if t.mode == "article" { beginPlayback() } else { resume() }
      } catch {
        if !Task.isCancelled {
          if t.mode == "daily", ListenPlayback.transient(error), !upcoming.isEmpty {
            next()
            notice = "Skipped a story after repeated connection failures."
            return
          }
          self.error = error.localizedDescription
          loading = false
        }
      }
    }
  }
  func pause() {
    activation = nil
    guard playing else { return }
    playing = false
    if let player {
      player.pause()
      position = timing.listeningTime(player.currentTime)
    }
    if utterance != nil { voice.pauseSpeaking(at: .immediate) }
    ticker?.cancel()
    save()
    metadata()
  }
  func resume() {
    guard current != nil, !playing, !loading, duration > 0, activation == nil else { return }
    let id = UUID()
    activation = id
    requestedSession = true
    Self.sessionQueue.async { [weak self] in
      let result = Result {
        try Self.activateSession()
      }
      Task { @MainActor [weak self] in
        guard let self, self.activation == id else { return }
        self.activation = nil
        switch result {
        case .success: self.beginPlayback()
        case .failure(let error): self.error = error.localizedDescription
        }
      }
    }
  }
  private func beginPlayback() {
    do {
      if let player {
        player.rate = timing.rate(speed)
        guard player.play() else { throw APIError.invalidResponse }
      } else if utterance == nil || !voice.continueSpeaking() {
        speak()
      }
      playing = true
      remote()
      warmNext()
      metadata()
      ticker = Task { [weak self] in
        while !Task.isCancelled {
          do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
          guard let self, self.playing else { return }
          if let b = self.budget {
            self.budget = b - 0.5
            if b <= 0.5 {
              self.close()
              return
            }
          }
          if let p = self.player {
            self.position = self.timing.listeningTime(p.currentTime)
            if !p.isPlaying && !self.interrupted {
              self.finished()
              return
            }
            if Int(self.position) - self.lastSaved >= 10 { self.save() }
          }
        }
      }
    } catch { self.error = error.localizedDescription }
  }
  func speak() {
    guard chunks.indices.contains(Int(position)) else { return }
    let u = AVSpeechUtterance(string: chunks[Int(position)])
    u.voice = AVSpeechSynthesisVoice(
      language: ["Spanish": "es-ES", "Tamil": "ta-IN", "Hindi": "hi-IN"][current?.lang ?? ""]
        ?? "en-US")
    u.rate = min(AVSpeechUtteranceMaximumSpeechRate, AVSpeechUtteranceDefaultSpeechRate * speed)
    utterance = u
    voice.speak(u)
  }
  nonisolated func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance
  ) {
    let id = ObjectIdentifier(utterance)
    Task { @MainActor [weak self] in
      guard let self, let u = self.utterance, ObjectIdentifier(u) == id else { return }
      self.utterance = nil
      self.position += 1
      if self.position >= self.duration {
        self.finished()
      } else {
        self.save()
        if self.playing { self.speak() }
      }
    }
  }
  func seek(_ time: Double) {
    guard duration > 0 else { return }
    position = min(max(0, time), max(0, duration - (player == nil ? 1 : 0.1)))
    if let player {
      player.currentTime = timing.playerTime(position)
    } else {
      position = floor(position)
      utterance = nil
      voice.stopSpeaking(at: .immediate)
      if playing { speak() }
    }
    save()
    metadata()
  }
  // Only the visible Now Playing banner samples the output. No microphone,
  // extra audio session, or high-frequency updates to the whole player.
  func meterBanner(_ update: (Double?) -> Void) async {
    let audio = player
    defer { audio?.isMeteringEnabled = false }
    while !Task.isCancelled, playing, audio === player {
      if let audio {
        guard audio.isPlaying else { return }
        if !audio.isMeteringEnabled { audio.isMeteringEnabled = true }
        audio.updateMeters()
        update(Double(audio.averagePower(forChannel: 0)))
      } else {
        // System speech has no exposed audio meter.
        update(nil)
      }
      do { try await Task.sleep(for: .milliseconds(42)) } catch { return }
    }
  }

  var speech: Bool { player == nil }
  func changeSpeed(_ rate: Float) {
    speed = rate
    if let player {
      player.rate = timing.rate(rate)
      metadata()
    } else {
      seek(position)
    }
  }
  func positionKey(_ t: Track) -> String { "listen." + folder.lastPathComponent + "." + t.key }
  private func save() {
    guard let current, duration > 0 else { return }
    UserDefaults.standard.set(position, forKey: positionKey(current))
    lastSaved = Int(position)
    if let e = current.episode,
      let body = try? JSONSerialization.data(withJSONObject: [
        "action": "progress", "id": e.id, "position": position,
      ])
    {
      Task { [api] in _ = try? await api.requestData("/api/listen", method: "POST", body: body) }
    }
  }
  private func finished() {
    position = 0
    save()
    duration = 0
    if let track = current, track.mode == "article" {
      let more = part + 1 < passages.count
      UserDefaults.standard.set(more ? part + 1 : 0, forKey: partKey)
      if more {
        start(track)
        return
      }
    }
    next()
  }
  private func reset() {
    activation = nil
    needsArticlePermission = false
    inFlight?.cancel()
    inFlight = nil
    notice = nil
    pending?.cancel()
    pending = nil
    ticker?.cancel()
    ticker = nil
    save()
    player?.stop()
    player = nil
    timing = ListenTiming(recording: 0)
    utterance = nil
    voice.stopSpeaking(at: .immediate)
    current = nil
    transcript = ""
    duration = 0
    position = 0
    playing = false
    loading = false
    error = nil
    interrupted = false
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
  }
  func close() {
    articlePermission = false
    buffered?.task.cancel()
    buffered = nil
    let active = current != nil
    if active { reset() }
    past = []
    upcoming = []
    budget = nil
    for (cmd, target) in commands { cmd.removeTarget(target) }
    commands = []
    if requestedSession {
      requestedSession = false
      Self.sessionQueue.async {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
      }
    }
  }
  private func remote() {
    guard commands.isEmpty else { return }
    let c = MPRemoteCommandCenter.shared()
    func bind(
      _ cmd: MPRemoteCommand, _ action: @escaping @MainActor @Sendable (ListenPlayer) -> Void
    ) {
      let token = cmd.addTarget { [weak self] _ in
        Task { @MainActor in if let self { action(self) } }
        return .success
      }
      commands.append((cmd, token))
    }
    bind(c.playCommand) { $0.resume() }
    bind(c.pauseCommand) { $0.pause() }
    bind(c.togglePlayPauseCommand) { $0.playing ? $0.pause() : $0.resume() }
    bind(c.nextTrackCommand) { $0.next() }
    bind(c.previousTrackCommand) { $0.previous() }
    let interval = NSNumber(value: ListenPlayback.skipSeconds)
    c.skipForwardCommand.preferredIntervals = [interval]
    c.skipBackwardCommand.preferredIntervals = [interval]
    bind(c.skipForwardCommand) {
      $0.seek($0.position + ($0.speech ? 1 : Double(ListenPlayback.skipSeconds)))
    }
    bind(c.skipBackwardCommand) {
      $0.seek($0.position - ($0.speech ? 1 : Double(ListenPlayback.skipSeconds)))
    }
  }
  private func metadata() {
    guard let current else { return }
    var info: [String: Any] = [
      MPMediaItemPropertyTitle: current.title, MPMediaItemPropertyArtist: "NexDo Listen",
      MPNowPlayingInfoPropertyPlaybackRate: playing ? timing.rate(speed) / Float(timing.scale) : 0,
    ]
    if !speech {
      info[MPMediaItemPropertyPlaybackDuration] = duration
      info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = position
    }
    MPNowPlayingInfoCenter.default().nowPlayingInfo = info
  }
}

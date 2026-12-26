import SwiftUI

struct ListenView: View {
  @ObservedObject var store: ListenStore
  @EnvironmentObject private var model: AppModel
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.isShownTab) private var isShownTab
  @State private var refreshedAt: [String: Date] = [:]
  @State private var viewportHeight: CGFloat = 0
  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        Text("Watch, Hear, and Personalize.")
          .font(.subheadline.weight(.medium))
          .foregroundStyle(Color.listenDetail)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal)
          .padding(.bottom, 4)
        ListenTabs(value: $store.tab)
        ScrollView {
          // Keep the horizontal selectors mounted during vertical scrolling.
          // Only repeated content should be recycled, never the scroll readers.
          VStack(alignment: .leading, spacing: 16) {
            if store.tab != "My AI Radio" { ListenNotice(store: store) }
            switch store.tab {
            case "Stations":
              LazyVStack(alignment: .leading, spacing: 16) { ListenStations(store: store) }
            case "My AI Radio":
              ListenRadio(store: store, viewportHeight: viewportHeight)
            case "Library":
              LazyVStack(alignment: .leading, spacing: 16) { ListenLibrary(store: store) }
            case "Create": ListenCreate(store: store)
            default: ListenPicks(store: store)
            }
          }.padding(.horizontal)
            .padding(.vertical, store.tab == "My AI Radio" ? 0 : 16)
        }.background(Color.listenPage)
          .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { viewportHeight = $0 }
          .id(store.tab).refreshable { await refreshPage() }
      }.background(Color.listenPage).navigationTitle("NexDo Discover").navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .topBarLeading) {
            Button("Interests", systemImage: "slider.horizontal.3") { store.showTopics = true }
              .accessibilityIdentifier("listen.interests")
              .disabled(store.catalog == nil)
          }
          ToolbarItem(placement: .topBarTrailing) {
            Button("Refresh", systemImage: "arrow.clockwise") { Task { await refreshPage() } }
              .disabled(store.busy != nil)
          }
        }
    }
    .tint(Color.listenAccent)
    .task(id: store.tab) {
      // Coming straight back to Discover shows what is already there.
      if let at = refreshedAt[store.tab], Date().timeIntervalSince(at) < 30 { return }
      await refreshPage()
    }
    .onChange(of: store.filter) { _, filter in
      if filter == "Saved" { Task { await store.syncVideos() } }
    }
    .onChange(of: scenePhase) { _, phase in
      if phase == .active && isShownTab && store.tab == "Daily Picks" { Task { await store.syncVideos() } }
    }
    .onChange(of: store.revision) { _, _ in Task { await model.refreshTasks() } }
    .sheet(isPresented: $store.showTopics) { ListenTopics(store: store) }
    .sheet(isPresented: $store.showProfile) { ListenSettings(store: store) }
    .sheet(item: $store.selected) { a in ListenStoryTools(store: store, item: a) }
    .sheet(isPresented: $store.showPlayer) { ListenNow(player: store.player) }
  }

  private func refreshPage() async {
    let tab = store.tab
    async let bookmarks: Void = refreshVideos()
    await store.refresh()
    await bookmarks
    // After a problem, coming back tries again.
    if !Task.isCancelled, store.message == nil { refreshedAt[tab] = Date() }
  }

  private func refreshVideos() async {
    if store.tab == "Daily Picks" { await store.syncVideos() }
  }
}
struct ListenNotice: View {
  @ObservedObject var store: ListenStore
  var body: some View {
    if let busy = store.busy {
      HStack {
        ProgressView()
        Text(busy).font(.subheadline)
      }
    }
    if let message = store.message {
      HStack {
        Text(message).font(.subheadline)
        Spacer()
        Button("Dismiss") { store.message = nil }
      }
    }
  }
}
extension View {
  func listenPanel() -> some View {
    padding(16).frame(maxWidth: .infinity, alignment: .leading).background(
      Color.listenPanel, in: RoundedRectangle(cornerRadius: 20))
      .overlay { RoundedRectangle(cornerRadius: 20).stroke(Color.listenDetail.opacity(0.28)).allowsHitTesting(false) }
  }
}
private struct ListenTabs: View {
  @Binding var value: String
  @Environment(\.colorScheme) private var scheme
  private let tabs = ["Daily Picks", "My AI Radio", "Stations", "Library", "Create"]

  private func buttons(spacing: CGFloat) -> some View {
    HStack(spacing: spacing) {
      ForEach(tabs, id: \.self) { tab in
        Button { value = tab } label: {
          Text(tab).font(.subheadline.weight(value == tab ? .bold : .medium))
            .foregroundStyle(value == tab ? Color.primary : Color.secondary)
            .fixedSize().frame(minWidth: 44, minHeight: 44)
            .overlay(alignment: .bottom) {
              if value == tab {
                Capsule().fill(scheme == .dark ? Color(red: 0.78, green: 0.68, blue: 1)
                                               : Color(red: 0.32, green: 0.12, blue: 0.62))
                  .frame(height: 3)
              }
            }.contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityAddTraits(value == tab ? .isSelected : []).id(tab)
      }
    }.padding(.horizontal, 10)
  }

  var body: some View {
    ViewThatFits(in: .horizontal) {
      buttons(spacing: 18)
      buttons(spacing: 12)
      ScrollViewReader { reader in
        ScrollView(.horizontal, showsIndicators: false) { buttons(spacing: 16) }
          .onChange(of: value, initial: true) { _, tab in reader.scrollTo(tab, anchor: .center) }
      }
    }.padding(.vertical, 4)
  }
}

struct ListenChips: View {
  let items: [String]
  @Binding var value: String
  enum Kind { case tab, topic, filter }
  var kind: Kind = .topic

  @ViewBuilder private func chip(_ id: String) -> some View {
    let selected = value == id
    // Keep the API feed key unchanged.
    let label = Text(kind == .filter && id == "For You" ? "Articles" : kind == .topic ? ListenCatalog.dailyLabel(id) : ListenCatalog.label(id))
    switch kind {
    case .tab:
      label.font(.subheadline.bold())
        .foregroundStyle(selected ? Color.primary : Color.listenDetail)
        .padding(.horizontal, 6).frame(minHeight: 44)
        .overlay(alignment: .bottom) {
          if selected { Capsule().fill(Color.listenAccent).frame(height: 4) }
        }
    case .topic:
      HStack(spacing: 6) {
        if selected { Image(systemName: "checkmark").accessibilityHidden(true) }
        label
      }.font(.subheadline.bold()).padding(.horizontal, 13).frame(minHeight: 44)
        .foregroundStyle(selected ? Color.ink : Color.primary)
        .background(selected ? Color.lavender : Color.listenChip, in: Capsule())
    case .filter:
      label.font(.subheadline.weight(selected ? .bold : .medium))
        .fixedSize(horizontal: true, vertical: true)
        .padding(.horizontal, 6).frame(maxWidth: .infinity, minHeight: 44)
        .foregroundStyle(selected ? Color.white : Color.primary)
        .background(selected ? Color.listenViolet : Color.clear, in: Capsule())
    }
  }

  private var buttons: some View {
    ForEach(items, id: \.self) { id in
      Button { value = id } label: { chip(id).contentShape(Rectangle()) }
        .buttonStyle(.plain)
        .accessibilityAddTraits(value == id ? .isSelected : []).id(id)
    }
  }

  var body: some View {
    if kind == .filter {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 0) { buttons }
          .background(Color.listenChip, in: Capsule())
        VStack(spacing: 4) { buttons }
          .background(Color.listenChip, in: RoundedRectangle(cornerRadius: 22))
      }.padding(.vertical, 5)
    } else {
      ScrollViewReader { reader in
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 6) { buttons }.padding(.horizontal, 6)
        }
        .onAppear {
          if value != items.first { reader.scrollTo(value, anchor: .center) }
        }
        .onChange(of: value) { _, v in reader.scrollTo(v, anchor: .center) }
      }.padding(.vertical, 5)
    }
  }
}
struct ListenPicks: View {
  @ObservedObject var store: ListenStore
  @State private var videoRefresh = 0
  @State private var videoOnlyTopic: String?

  // Keep the previous article selection while browsing a video-only category.
  private var videoTopic: Binding<String> {
    Binding(get: { videoOnlyTopic ?? store.topic }, set: { id in
      videoOnlyTopic = (id == "entertainment" || id == "news") ? id : nil
      if videoOnlyTopic == nil { store.topic = id }
    })
  }
  @State private var showingPlaybackInfo = false

  private var picksTitle: some View {
    HStack(spacing: 0) {
      Text("Daily Picks").font(.title2.bold())
      if (store.profile.daily ?? true) || store.profile.format == "brief" || store.profile.format == "article" {
        Button { showingPlaybackInfo = true } label: {
          Image(systemName: "info.circle").font(.body)
            .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("AI playback information")
        .accessibilityIdentifier("listen.picks.info")
      }
    }
  }

  private var updateTopic: some View {
    Button("Update topic", systemImage: "arrow.triangle.2.circlepath") {
      if store.filter == "Videos" { videoRefresh += 1; return }
      store.run("Updating picks") {
        struct Refresh: Decodable { let status: String }
        var statuses = [String]()
        for source in store.catalog?.dailySources(store.topic) ?? [store.topic] {
          let result: Refresh = try await store.post(
            "/discovery", ["action": "refresh", "category": source])
          statuses.append(result.status)
        }
        try await store.discovery()
        switch statuses.first(where: { $0 != "EMPTY" }) ?? "EMPTY" {
        case "paused": store.message = "Topic updates are paused on this server."
        case "claimed", "RUNNING": store.message = "This topic is updating. Refresh again shortly."
        case "EMPTY": store.message = "No fresh stories found for this topic yet."
        case "FAILED", "UNCERTAIN": store.message = "Couldn’t update this topic. Try again later."
        default: break
        }
      }
    }.font(.subheadline.weight(.medium)).disabled(store.busy != nil)
      .frame(minHeight: 44)
      .accessibilityIdentifier("listen.picks.update")
  }

  var body: some View {
    if let c = store.catalog {
      ListenHero(store: store)
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 0) {
          picksTitle.fixedSize()
          Spacer(minLength: 8)
          updateTopic.fixedSize()
        }
        VStack(alignment: .leading, spacing: 0) { picksTitle; updateTopic }
      }
      .alert("AI playback", isPresented: $showingPlaybackInfo) {
        Button("OK", role: .cancel) {}
      } message: {
        Text("OpenAI receives story text and preferences. New audio uses voice minutes.")
      }
      if store.filter == "Videos" {
        ListenChips(items: c.videoTopics, value: videoTopic)
      } else if store.filter != "Saved" {
        ListenChips(items: c.dailyTopics, value: $store.topic)
          .onChange(of: store.topic) { _, _ in videoOnlyTopic = nil }
      }
      ListenChips(
        items: ["Videos", "For You", "Saved"], value: $store.filter, kind: .filter)
      if store.filter == "Videos" {
        DailyVideos(store: store, topic: videoTopic.wrappedValue, language: c.language, refresh: videoRefresh)
          .id(videoTopic.wrappedValue)
          .onChange(of: store.busy) { previous, current in
            if previous == "Refreshing" && current == nil { videoRefresh += 1 }
          }
      } else {
        if store.filter != "Saved", let rule = c.interestSources?.first(where: { $0.id == store.topic }) {
          Button { store.showTopics = true } label: {
            HStack {
              Image(systemName: "line.3.horizontal.decrease.circle.fill")
              Text((rule.urls.map { String($0.dropFirst(8)) } + rule.keywords).joined(separator: " · "))
                .multilineTextAlignment(.leading)
              Spacer()
              Image(systemName: "chevron.right").font(.caption)
            }.font(.subheadline).padding(12)
              .background(Color.listenChip, in: RoundedRectangle(cornerRadius: 14))
          }.accessibilityHint("Edit interest sources")
        }
        if let day = c.feeds.filter({ c.dailySources(store.topic == "money" ? "markets" : store.topic).contains($0.category) }).compactMap({ $0.day }).max(),
          store.filter != "Saved"
        {
          Text("Edition · " + day + " · " + c.language).font(.caption).foregroundStyle(Color.listenDetail)
        }
        let rows = c.dailyPicks(store.topic, store.filter)
        let saved = store.filter == "Saved"
        if saved && store.syncingVideos { ProgressView("Syncing videos…") }
        if saved && !store.savedVideos.isEmpty {
          Text("Saved videos").font(.headline)
          VideoList(store: store, videos: store.savedVideos)
        }
        if saved && !rows.isEmpty { Text("Saved articles").font(.headline) }
        if saved && store.videosLoaded && !store.syncingVideos && rows.isEmpty && store.savedVideos.isEmpty && store.busy == nil {
          ContentUnavailableView("Nothing saved yet", systemImage: "bookmark",
            description: Text("Bookmark a video or article to find it here."))
        }
        if !saved && rows.isEmpty && store.busy == nil {
          ContentUnavailableView(
            "No picks here yet", systemImage: "newspaper",
            description: Text(c.interestSources?.contains(where: { $0.id == store.topic }) == true && store.filter != "Saved"
              ? "Try fewer keywords, change the sites or check the language and filter."
              : "Try another topic, language or filter."))
        }
        if !rows.isEmpty {
          LazyVStack(alignment: .leading, spacing: 16) {
            ForEach(rows) { a in ListenCard(store: store, item: a, dailyPick: true) }
          }
        }
        if store.filter != "Saved", c.interestSources?.contains(where: { $0.id == store.topic }) != true {
          HStack {
            ForEach(["Spotify", "YouTube"], id: \.self) { site in
              let query =
                (ListenCatalog.dailyLabel(store.topic) + " news podcast").addingPercentEncoding(
                  withAllowedCharacters: .alphanumerics) ?? ""
              if let url = URL(
                string: (site == "Spotify"
                  ? "https://open.spotify.com/search/"
                  : "https://www.youtube.com/results?search_query=") + query)
              {
                Link("Search " + site, destination: url)
              }
            }
          }.font(.footnote)
        }
      }
    } else if store.busy == nil {
      ContentUnavailableView(
        "Picks unavailable", systemImage: "wifi.exclamationmark",
        description: Text("Pull down to retry or open Library for downloads."))
    }
  }
}
private struct VideoList: View {
  @ObservedObject var store: ListenStore
  let videos: [ListenVideo]

  var body: some View {
    LazyVStack(spacing: 14) {
      ForEach(videos) { video in
        if let url = URL(string: "https://www.youtube.com/watch?v=" + video.id) {
          let saved = store.savedVideos.contains { $0.id == video.id }
          VStack(alignment: .leading, spacing: 8) {
            Link(destination: url) {
              VStack(alignment: .leading, spacing: 8) {
                AsyncImage(url: URL(string: "https://i.ytimg.com/vi/" + video.id + "/mqdefault.jpg")) { result in
                  if let image = result.image {
                    image.resizable().scaledToFit()
                  } else {
                    Rectangle().fill(Color.listenChip).overlay {
                      Image(systemName: "play.rectangle.fill").font(.largeTitle)
                    }
                  }
                }.aspectRatio(16.0 / 9, contentMode: .fit)
                  .clipShape(RoundedRectangle(cornerRadius: 12)).accessibilityHidden(true)
                Text(video.title).font(.headline).foregroundStyle(Color.primary)
              }
            }.accessibilityIdentifier("listen.youtube." + video.id)
            HStack {
              VStack(alignment: .leading, spacing: 6) {
                Text(video.channel).font(.subheadline).foregroundStyle(Color.listenDetail)
                Text("\(video.views.formatted()) views · \(video.likes.formatted()) likes")
                  .font(.caption).foregroundStyle(Color.listenDetail)
              }
              Spacer(minLength: 4)
              Button { store.toggleVideo(video) } label: {
                Image(systemName: saved ? "bookmark.fill" : "bookmark")
                  .font(.title3).foregroundStyle(Color.listenAccent)
                  .frame(width: 44, height: 44).contentShape(Rectangle())
              }
              .disabled(store.syncingVideos || !store.videosLoaded)
              .accessibilityLabel(saved ? "Remove saved video" : "Save video")
              .accessibilityHint(video.title)
              .accessibilityAddTraits(saved ? .isSelected : [])
              .accessibilityIdentifier("listen.saveVideo." + video.id)
            }
            Link(destination: url) {
              HStack {
                Label("Watch on YouTube", systemImage: "play.fill").font(.subheadline.bold())
                Spacer()
                if let date = video.date { Text(date, style: .relative).font(.caption) }
              }.foregroundStyle(Color.listenAccent)
            }
          }.buttonStyle(.plain).multilineTextAlignment(.leading).listenPanel()
        }
      }
    }
  }
}

private struct DailyVideos: View {
  @ObservedObject var store: ListenStore
  let topic: String
  let language: String
  let refresh: Int
  @Environment(\.scenePhase) private var phase
  @State private var attempt = 0
  @State private var response: Page?

  struct Page: Decodable, Sendable {
    let status: String
    let videos: [ListenVideo]
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if topic == "markets" { BloombergLiveView(player: store.player) }
      Label("YouTube · English", systemImage: "play.rectangle.fill").font(.headline)
      if let page = response {
        switch page.status {
        case "ready":
          Group {
            let videos = page.videos.filter { video in
              guard let date = video.date else { return false }
              // The server fills sparse topics with older picks. Reject future or mixed-script cards.
              let title = video.title.precomposedStringWithCompatibilityMapping
              return date <= Date() && title.range(of: #"[A-Za-z]"#, options: .regularExpression) != nil
                && title.range(of: #"(?!\p{script=Latin})\p{L}"#, options: .regularExpression) == nil
            }
            if videos.isEmpty {
              ContentUnavailableView("No popular videos yet", systemImage: "video",
                description: Text("No English videos matched this topic and the popularity filters."))
            } else {
              let countLabel = videos.count == 1 ? "1 video" : "\(videos.count) videos"
              Text(videos.contains { ($0.date?.timeIntervalSinceNow ?? 0) < -259200 }
                ? "\(countLabel) · Includes older picks"
                : "\(countLabel) · Last 72 hours")
                .font(.caption).foregroundStyle(Color.listenDetail)
                .accessibilityIdentifier("listen.videoCount")
              VideoList(store: store, videos: videos)
            }
          }
        case "disabled":
          ContentUnavailableView("YouTube isn’t connected yet", systemImage: "video.slash")
        default:
          ContentUnavailableView {
            Label("Videos temporarily unavailable", systemImage: "wifi.exclamationmark")
          } actions: {
            Button("Try again") { attempt += 1 }
          }
        }
      } else {
        ProgressView("Finding popular videos…").frame(maxWidth: .infinity)
      }
    }
    .task(id: [topic, language, String(refresh), String(attempt)]) {
      response = nil
      do {
        try await Task.sleep(for: .milliseconds(250))
        let page: Page = try await store.post("/discovery", ["action": "videos", "category": topic])
        guard !Task.isCancelled else { return }
        response = page
      } catch {
        if !Task.isCancelled { response = Page(status: "unavailable", videos: []) }
      }
    }
    .onChange(of: phase) { _, value in if value == .active { attempt += 1 } }
  }
}

struct ListenCard: View {
  @ObservedObject var store: ListenStore
  let item: ListenStory
  var station = false
  var dailyPick = false
  @Environment(\.dynamicTypeSize) private var size
  @Environment(\.openURL) var openURL
  var saved: Bool { store.catalog?.saved.contains { $0.id == item.id } == true }
  private var pickBadges: [String] {
    var list = [String]()
    if item.official == true { list.append("Official") }
    if item.editorPick == true { list.append("Editor’s pick") }
    if store.catalog?.trending?.contains(item.id) == true { list.append("Trending") }
    return list
  }
  var labels: [String] {
    var list = pickBadges
    if let n = item.durationMinutes { list.append("\(n) min") }
    if let n = item.youtubeViews { list.append(n + " views") }
    return list
  }
  var body: some View {
    if dailyPick {
      compactPick
    } else {
      standardCard
    }
  }

  private var badges: [String] { pickBadges + (item.youtubeViews.map { [$0 + " views"] } ?? []) }

  private var pickMetadata: String {
    let language = item.language.trimmingCharacters(in: .whitespacesAndNewlines)
    let isEnglish = ["english", "en", "en-us", "en-gb"].contains(language.lowercased())
    return [isEnglish ? "" : language, item.publishedAt, item.durationMinutes.map { "\($0) min" } ?? ""]
      .filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private var compactPick: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top, spacing: 12) {
        if !size.isAccessibilitySize { ListenArtwork(item: item) }
        VStack(alignment: .leading, spacing: 4) {
          HStack(alignment: .top, spacing: 4) {
            VStack(alignment: .leading, spacing: 2) {
              Text(item.publisher).font(.subheadline.bold())
              Text(pickMetadata).font(.caption).foregroundStyle(Color.listenDetail)
                .accessibilityIdentifier("listen.pickMetadata." + item.id)
            }.frame(maxWidth: .infinity, alignment: .leading)
            Button { store.bookmark(item) } label: {
              Image(systemName: saved ? "bookmark.fill" : "bookmark")
                .frame(width: 44, height: 44).contentShape(Rectangle())
            }.accessibilityLabel(saved ? "Remove bookmark" : "Save story")
          }
          LineupHeadline(item: item, store: store)
            .accessibilityIdentifier("listen.pickHeadline." + item.id)
          if !badges.isEmpty {
            Text(badges.joined(separator: " · ")).font(.caption.bold()).foregroundStyle(Color.listenAccent)
          }
        }
      }.padding(.vertical, 10)
      Divider()
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 0) {
          HStack(spacing: 22) { pickActions }
          Spacer(minLength: 0)
          if item.kind == "article" { storyMenu }
        }
        VStack(alignment: .leading, spacing: 0) {
          pickActions
          if item.kind == "article" { storyMenu }
        }
      }.font(.subheadline.weight(.semibold))
    }
    .padding(.horizontal, 12).padding(.bottom, 2)
    .background(Color.listenPanel, in: RoundedRectangle(cornerRadius: 16))
    .overlay { RoundedRectangle(cornerRadius: 16).stroke(Color.listenDetail.opacity(0.3)).allowsHitTesting(false) }
  }

  @ViewBuilder private var pickActions: some View {
    if item.eligible {
      Button {
        store.player.play([store.track(item, mode: "article", station: false)])
        store.showPlayer = true
      } label: {
        Label("Listen", systemImage: "play.fill").frame(minHeight: 44).contentShape(Rectangle())
      }
      .accessibilityHint("Uses OpenAI narration and voice minutes")
      .accessibilityIdentifier("listen.article." + item.id)
      Button {
        store.playBrief(item, length: .standard)
        store.showPlayer = true
      } label: {
        Label("AI Quick Brief", systemImage: "sparkles").frame(minHeight: 44).contentShape(Rectangle())
      }
      .accessibilityHint("Plays a one-minute AI summary using voice minutes")
      .accessibilityIdentifier("listen.pickBrief." + item.id)
    } else {
      originalLink
    }
  }

  @ViewBuilder private var originalLink: some View {
    if let link = item.link {
      Button(item.kind == "article" ? "Read article ↗" : "Open " + item.kind + " ↗") {
        openURL(link)
        Task { try? await store.send("/discovery", ["action": "launch", "id": item.id]) }
      }.frame(minHeight: 44)
    }
  }

  private var storyMenu: some View {
    Menu {
      if item.eligible { originalLink }
      ListenPlaybackActions(store: store, item: item, station: false)
      Button(item.eligible ? "Quick Brief, notes & tasks" : "Notes, tasks & insights") {
        store.selected = item
      }
      if let url = item.link { ShareLink(item: url) }
    } label: {
      Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
    }.accessibilityLabel("Story actions")
  }

  private var standardCard: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(alignment: .top) {
        if !size.isAccessibilitySize { ListenArtwork(item: item) }
        VStack(alignment: .leading) {
          Text(item.publisher).font(.subheadline.bold())
          Text(item.publishedAt + " · " + item.language).foregroundStyle(Color.listenDetail).font(.caption)
        }
        Spacer()
        if !station {
          Button(
            saved ? "Remove bookmark" : "Save story",
            systemImage: saved ? "bookmark.fill" : "bookmark"
          ) { store.bookmark(item) }.labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
        }
      }
      Text(item.title).font(.headline).fixedSize(horizontal: false, vertical: true)
      if !labels.isEmpty {
        Text(labels.joined(separator: " · ")).font(.caption.bold()).foregroundStyle(Color.listenAccent)
      }
      ListenRow {
        if item.kind == "article" {
          if item.eligible {
            Button("Listen", systemImage: "play.fill") {
              store.player.play([store.track(item, mode: "article", station: station)])
              store.showPlayer = true
            }.buttonStyle(ListenAction())
              .frame(minHeight: 44)
              .accessibilityHint("Uses OpenAI narration and voice minutes")
              .accessibilityIdentifier("listen.article." + item.id)
          }
          Menu {
            ListenPlaybackActions(store: store, item: item, station: station)
            if !station {
              Button(item.eligible ? "Quick Brief, notes & tasks" : "Notes, tasks & insights") {
                store.selected = item
              }
            }
            if let url = item.link { ShareLink(item: url) }
          } label: {
            Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 44)
          }.accessibilityLabel("Story actions")
        }
        Spacer()
        if let link = item.link {
          Button(item.kind == "article" ? "Read article ↗" : "Open " + item.kind + " ↗") {
            openURL(link)
            if !station {
              Task { try? await store.send("/discovery", ["action": "launch", "id": item.id]) }
            }
          }
        }
      }.font(.subheadline.weight(.semibold))
    }.listenPanel()
  }
}

struct ListenPlaybackActions: View {
  @ObservedObject var store: ListenStore
  let item: ListenStory
  let station: Bool

  var body: some View {
    if item.eligible {
      Button("Add to queue") {
        let t = store.track(item, mode: "article", station: station)
        if store.player.current == nil {
          store.player.play([t])
          store.showPlayer = true
        } else {
          store.player.upcoming.append(t)
          store.message = "Added to your queue."
        }
      }
      Button("AI conversation · uses voice minutes") {
        store.player.play([store.track(item, mode: "pick", station: station)])
      }
    }
  }
}

import SwiftUI

struct ListenView: View {
  @ObservedObject var store: ListenStore
  @EnvironmentObject private var model: AppModel
  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        ListenChips(
          items: ["Daily Picks", "My AI Radio", "Stations", "Library", "Create"], value: $store.tab, kind: .tab)
        ScrollView {
          // Keep the horizontal selectors mounted during vertical scrolling.
          // Only repeated content should be recycled, never the scroll readers.
          VStack(alignment: .leading, spacing: 16) {
            ListenNotice(store: store)
            switch store.tab {
            case "Stations":
              LazyVStack(alignment: .leading, spacing: 16) { ListenStations(store: store) }
            case "My AI Radio":
              LazyVStack(alignment: .leading, spacing: 16) { ListenRadio(store: store) }
            case "Library":
              LazyVStack(alignment: .leading, spacing: 16) { ListenLibrary(store: store) }
            case "Create": ListenCreate(store: store)
            default: ListenPicks(store: store)
            }
          }.padding()
        }.background(Color.listenPage)
          .id(store.tab).refreshable { await store.refresh() }
      }.background(Color.listenPage).navigationTitle("NexDo Listen").navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .topBarLeading) {
            Button("Interests", systemImage: "slider.horizontal.3") { store.showTopics = true }
              .accessibilityIdentifier("listen.interests")
              .disabled(store.catalog == nil)
          }
          ToolbarItem(placement: .topBarTrailing) {
            Button("Refresh", systemImage: "arrow.clockwise") { Task { await store.refresh() } }
              .disabled(store.busy != nil)
          }
        }
    }
    .tint(Color.listenAccent)
    .task(id: store.tab) { await store.refresh() }
    .onChange(of: store.revision) { _, _ in Task { await model.refreshTasks() } }
    .sheet(isPresented: $store.showTopics) { ListenTopics(store: store) }
    .sheet(isPresented: $store.showProfile) { ListenSettings(store: store) }
    .sheet(item: $store.selected) { a in ListenStoryTools(store: store, item: a) }
    .sheet(isPresented: $store.showPlayer) { ListenNow(player: store.player) }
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
struct ListenChips: View {
  let items: [String]
  @Binding var value: String
  enum Kind { case tab, topic, filter }
  var kind: Kind = .topic

  @ViewBuilder private func chip(_ id: String) -> some View {
    let selected = value == id
    let label = Text(ListenCatalog.label(id))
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
        .padding(.horizontal, 12).frame(minHeight: 44)
        .foregroundStyle(selected ? Color.white : Color.primary)
        .background(selected ? Color.listenViolet : Color.clear, in: Capsule())
    }
  }

  var body: some View {
    ScrollViewReader { reader in
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 6) {
          ForEach(items, id: \.self) { id in
            Button { value = id } label: { chip(id).contentShape(Rectangle()) }
              .buttonStyle(.plain)
              .accessibilityAddTraits(value == id ? .isSelected : []).id(id)
          }
        }.background(kind == .filter ? Color.listenChip : Color.clear, in: Capsule())
          .padding(.horizontal, 6)
      }
      // Avoid issuing another scroll command for the already visible first option.
      .onAppear {
        if value != items.first { reader.scrollTo(value, anchor: .center) }
      }
      .onChange(of: value) { _, v in reader.scrollTo(v, anchor: .center) }
    }.padding(.vertical, 5)
  }
}
struct ListenPicks: View {
  @ObservedObject var store: ListenStore
  var body: some View {
    if let c = store.catalog {
      ListenHero(store: store)
      ListenRow {
        Text("Daily Picks").font(.title2.bold())
        Spacer()
        Button("Update topic", systemImage: "arrow.triangle.2.circlepath") {
          store.run("Updating picks") {
            struct Refresh: Decodable { let status: String }
            let result: Refresh = try await store.post(
              "/discovery", ["action": "refresh", "category": store.topic])
            try await store.discovery()
            switch result.status {
            case "paused": store.message = "Topic updates are paused on this server."
            case "claimed", "RUNNING": store.message = "This topic is updating. Refresh again shortly."
            case "EMPTY": store.message = "No fresh stories found for this topic yet."
            case "FAILED", "UNCERTAIN": store.message = "Couldn’t update this topic. Try again later."
            default: break
            }
          }
        }.font(.subheadline.weight(.medium)).disabled(store.busy != nil)
      }
      if store.filter != "Saved" { ListenChips(items: c.interests, value: $store.topic) }
      ListenChips(
        items: ["For You", "Trending", "Latest", "Listen Only", "Saved"], value: $store.filter, kind: .filter)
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
      if let day = c.feeds.first(where: { $0.category == store.topic })?.day,
        store.filter != "Saved"
      {
        Text("Edition · " + day + " · " + c.language).font(.caption).foregroundStyle(Color.listenDetail)
      }
      let rows = c.picks(store.topic, store.filter)
      if rows.isEmpty && store.busy == nil {
        ContentUnavailableView(
          "No picks here yet", systemImage: "newspaper",
          description: Text(c.interestSources?.contains(where: { $0.id == store.topic }) == true && store.filter != "Saved"
            ? "Try fewer keywords, change the sites or check the language and filter."
            : "Try another topic, language or filter."))
      }
      if !rows.isEmpty {
        LazyVStack(alignment: .leading, spacing: 16) {
          ForEach(rows) { a in ListenCard(store: store, item: a) }
        }
      }
      if store.filter != "Saved", c.interestSources?.contains(where: { $0.id == store.topic }) != true {
        HStack {
          ForEach(["Spotify", "YouTube"], id: \.self) { site in
            let query =
              (ListenCatalog.label(store.topic) + " news podcast").addingPercentEncoding(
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
    } else if store.busy == nil {
      ContentUnavailableView(
        "Picks unavailable", systemImage: "wifi.exclamationmark",
        description: Text("Pull down to retry or open Library for downloads."))
    }
  }
}
struct ListenCard: View {
  @ObservedObject var store: ListenStore
  let item: ListenStory
  var station = false
  @Environment(\.dynamicTypeSize) private var size
  @Environment(\.openURL) var openURL
  var saved: Bool { store.catalog?.saved.contains { $0.id == item.id } == true }
  var labels: [String] {
    var list = [String]()
    if item.official == true { list.append("Official") }
    if item.editorPick == true { list.append("Editor’s pick") }
    if store.catalog?.trending?.contains(item.id) == true { list.append("Trending") }
    if let n = item.durationMinutes { list.append("\(n) min") }
    if let n = item.youtubeViews { list.append(n + " views") }
    return list
  }
  var body: some View {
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
struct ListenStations: View {
  @ObservedObject var store: ListenStore
  var body: some View {
    Text("Stations").font(.title2.bold())
    if let s = store.stations {
      ForEach(ListenStationData.names, id: \.0) { pair in
        let id = pair.0
        let saved = s.saved.contains(id)
        let rows = s.groups[id] ?? []
        VStack(alignment: .leading, spacing: 10) {
          HStack {
            Button {
              store.station = store.station == id ? nil : id
            } label: {
              VStack(alignment: .leading) {
                Text(pair.1).font(.headline)
                Text("\(rows.count) picks").font(.caption)
              }
              Spacer()
              Image(systemName: store.station == id ? "chevron.up" : "chevron.down")
            }.foregroundStyle(.primary)
            Button(
              saved ? "Unsave station" : "Save station", systemImage: saved ? "star.fill" : "star"
            ) {
              store.run("Updating station") {
                try await store.send("/stations?id=" + id + "&saved=" + String(!saved), [:])
                try await store.loadStations()
              }
            }.labelStyle(.iconOnly).frame(width: 40, height: 44)
          }
          let articles = rows.filter { $0.eligible }
          if !articles.isEmpty {
            Button("Play all articles", systemImage: "play.fill") {
              store.player.play(articles.map { store.track($0, mode: "article", station: true) })
              store.showPlayer = true
            }.buttonStyle(.bordered)
          }
        }.listenPanel()
        if store.station == id {
          ForEach(rows) { a in ListenCard(store: store, item: a, station: true) }
        }
      }
    }
  }
}

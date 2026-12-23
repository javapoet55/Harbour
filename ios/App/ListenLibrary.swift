import SwiftUI

struct ListenLibrary: View {
  @ObservedObject var store: ListenStore
  @State private var remove: ListenEpisode?
  @State private var removeEntry: ListenEntry?
  @State private var section: ListenCollection?

  private func picks() {
    store.filter = "For You"
    store.tab = "Daily Picks"
  }

  private func browse() {
    store.station = nil
    store.tab = "Stations"
  }

  var body: some View {
    let stations = (store.stations?.saved.count ?? 0) + store.entries.count
    let stories = store.catalog?.saved ?? []
    VStack(alignment: .leading, spacing: 14) {
      if let section {
        Button("Library", systemImage: "chevron.left") { self.section = nil }
          .frame(minHeight: 44).accessibilityIdentifier("listen.library.back")
        Text(section.rawValue).font(.title.bold()).accessibilityAddTraits(.isHeader)
        switch section {
        case .podcasts:
          Text("\(store.episodes.count) of 20").foregroundStyle(.secondary)
          if store.episodes.count < 20 {
            Button("Create podcast", systemImage: "plus") { store.tab = "Create" }.frame(minHeight: 44)
          }
          ForEach(store.episodes) { e in episode(e) }
        case .stations:
          if stations == 0 { Button("Find a station", action: browse) }
          savedStations
        case .stories:
          if stories.isEmpty { Button("Browse Daily Picks", action: picks) }
          ForEach(stories) { item in ListenCard(store: store, item: item) }
        }
      } else {
        ListenCollections(
          podcasts: store.episodes.count, stations: stations, stories: stories.count,
          open: { target in
            if target == .stations && stations == 0 { browse() }
            else if target == .stories && stories.isEmpty { picks() }
            else { section = target }
          }, create: { store.tab = "Create" }, picks: picks, browse: browse)
      }
    }
    .onAppear {
      if store.busy == "Preparing podcast" || store.busy?.hasPrefix("Recording part") == true { section = .podcasts }
    }
    .confirmationDialog(
      "Permanently delete this podcast, transcript and offline copy?",
      isPresented: Binding(get: { remove != nil }, set: { if !$0 { remove = nil } }),
      titleVisibility: .visible, presenting: remove
    ) { e in Button("Delete podcast", role: .destructive) { store.delete(e) } }
    .confirmationDialog(
      "Remove this saved entry?",
      isPresented: Binding(get: { removeEntry != nil }, set: { if !$0 { removeEntry = nil } }),
      titleVisibility: .visible, presenting: removeEntry
    ) { entry in
      Button("Remove", role: .destructive) {
        store.run("Removing") {
          try await store.send(
            "/studio", ["action": "delete", "kind": entry.kind, "key": entry.key])
          try await store.reloadEntries()
          try await store.discovery()
        }
      }
    }
  }
  @ViewBuilder private var savedStations: some View {
    if let stations = store.stations {
      ForEach(stations.saved, id: \.self) { id in
        Button(ListenStationData.names.first { $0.0 == id }?.1 ?? id) {
          store.station = id
          store.tab = "Stations"
        }
      }
    }
    ForEach(store.entries) { entry in
      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Text(entry.title ?? entry.key).font(.headline)
          Spacer()
          Button("Remove", systemImage: "trash", role: .destructive) { removeEntry = entry }
            .labelStyle(.iconOnly)
        }
        if let profile = entry.profile {
          Button("Tune in") {
            store.profile = profile
            store.tab = "My AI Radio"
          }
        }
        if let note = entry.note { Text(note).textSelection(.enabled) }
        if let direction = entry.direction {
          Text("Show " + direction + " like this").font(.caption)
        }
        if let link = entry.url.flatMap(ListenStory.link) { Link("Source", destination: link) }
      }.listenPanel()
    }
  }

  func episode(_ e: ListenEpisode) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text(e.title).font(.headline)
        Spacer()
        Button("Delete podcast", systemImage: "trash", role: .destructive) { remove = e }
          .labelStyle(.iconOnly)
      }
      Text(e.language + " · " + e.format).font(.caption).foregroundStyle(.secondary)
      if e.ready {
        HStack {
          Button("Play", systemImage: "play.fill") {
            store.player.play([
              .init(title: e.title, lang: e.language, key: "episode" + e.id, episode: e)
            ])
          }.buttonStyle(.borderedProminent)
          if FileManager.default.fileExists(atPath: store.player.file(e.id).path) {
            Label("Offline", systemImage: "checkmark.circle").font(.footnote)
          } else {
            Button("Download", systemImage: "arrow.down.circle") {
              store.run("Downloading") {
                _ = try await store.player.download(e)
                store.message = "Available offline."
              }
            }
          }
        }
      } else {
        Button("Resume generation · \(e.parts.filter(\.ready).count)/\(e.parts.count)") {
          store.create(e)
        }.disabled(store.busy != nil)
      }
      if let url = e.sourceUrl.flatMap(ListenStory.link) {
        Link("Original article", destination: url)
      }
      DisclosureGroup("Transcript") { Text(e.transcript).textSelection(.enabled).font(.body) }
    }.listenPanel()
  }
}

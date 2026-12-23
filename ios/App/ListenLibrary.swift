import SwiftUI
import UniformTypeIdentifiers

struct ListenLibrary: View {
  @ObservedObject var store: ListenStore
  @State private var remove: ListenEpisode?
  @State private var removeEntry: ListenEntry?
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text("Podcasts · \(store.episodes.count)/20").font(.title2.bold())
      if store.episodes.isEmpty {
        Button("Create your first podcast") { store.tab = "Create" }.buttonStyle(ListenAction())
      }
      ForEach(store.episodes) { e in episode(e) }
      Text("Saved stations & notes").font(.title3.bold())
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
      Text("Saved stories").font(.title3.bold())
      ForEach(store.catalog?.saved ?? []) { item in ListenCard(store: store, item: item) }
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
  func episode(_ e: ListenEpisode) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text(e.title).font(.headline)
        Spacer()
        Button("Delete podcast", systemImage: "trash", role: .destructive) { remove = e }
          .labelStyle(.iconOnly)
      }
      Text(e.language + " · " + e.format).font(.caption).foregroundStyle(Color.listenDetail)
      if e.ready {
        ListenRow {
          Button("Play", systemImage: "play.fill") {
            store.player.play([
              .init(title: e.title, lang: e.language, key: "episode" + e.id, episode: e)
            ])
          }.buttonStyle(ListenAction())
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
struct ListenCreate: View {
  @ObservedObject var store: ListenStore
  @State private var picking = false
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text("Create a podcast").font(.title2.bold())
      if let name = store.pdfName {
        Button("Remove " + name, systemImage: "xmark.circle") {
          store.pdfName = nil
          store.upload.pdf = nil
        }
      } else {
        TextField("Public article URL", text: $store.upload.url).keyboardType(.URL)
          .textInputAutocapitalization(.never).autocorrectionDisabled().textFieldStyle(
            .roundedBorder)
        Button("Choose PDF · up to 4 MB", systemImage: "doc") { picking = true }
      }
      options("Language", $store.upload.language, Array(ListenCatalog.languages.dropFirst()))
      options(
        "Format", $store.upload.format,
        ["Two-host podcast", "Executive briefing", "Deep dive", "Single narrator"])
      options("Depth", $store.upload.depth, ["Simple", "Balanced", "Expert"])
      options("Minutes", $store.upload.minutes, ["2", "5", "10"])
      TextField("Optional focus", text: $store.upload.focus, axis: .vertical).textFieldStyle(
        .roundedBorder)
      Text(
        "NexDo uploads your PDF or retrieves the article and sends extracted text to OpenAI. Your account stores the transcript and audio. Uses voice minutes. Up to three podcasts per day."
      ).font(.footnote).foregroundStyle(Color.listenDetail)
      Button("Generate podcast", systemImage: "waveform") { store.create() }.buttonStyle(
        ListenAction()
      ).disabled(
        store.upload.focus.count > 300 || (store.pdfName == nil && store.upload.url.isEmpty))
    }.listenPanel().disabled(store.busy != nil)
      .fileImporter(isPresented: $picking, allowedContentTypes: [.pdf]) { result in
        do {
          let url = try result.get()
          let access = url.startAccessingSecurityScopedResource()
          defer { if access { url.stopAccessingSecurityScopedResource() } }
          let handle = try FileHandle(forReadingFrom: url)
          defer { try? handle.close() }
          guard let data = try handle.read(upToCount: 4_194_305), data.count <= 4_194_304 else {
            throw APIError.server(400, "Select a PDF up to 4 MB.")
          }
          store.upload.pdf = data
          store.pdfName = url.lastPathComponent
        } catch { store.message = error.localizedDescription }
      }
  }
  func options(_ title: String, _ selection: Binding<String>, _ values: [String]) -> some View {
    HStack {
      Text(title)
      Spacer()
      Picker(title, selection: selection) { ForEach(values, id: \.self) { Text($0) } }
        .labelsHidden()
    }
  }
}

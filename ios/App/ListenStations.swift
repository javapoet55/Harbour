import SwiftUI

// Slice bundled artwork once. Scrolling the shelf never requires a network request.
@MainActor private enum StationArtwork {
  static let covers = tiles("station-covers", columns: 5, rows: 2)
  static let topics = tiles("lineup-topics", columns: 4, rows: 4)

  private static func tiles(_ name: String, columns: Int, rows: Int) -> [Int: UIImage] {
    guard let image = UIImage(named: name)?.cgImage else { return [:] }
    let width = CGFloat(image.width) / CGFloat(columns)
    let height = CGFloat(image.height) / CGFloat(rows)
    var result = [Int: UIImage]()
    for index in 0..<(columns * rows) {
      let rect = CGRect(x: CGFloat(index % columns) * width, y: CGFloat(index / columns) * height,
                        width: width, height: height).insetBy(dx: 2, dy: 2).integral
      if let tile = image.cropping(to: rect) { result[index] = UIImage(cgImage: tile) }
    }
    return result
  }
}

struct ListenStations: View {
  @ObservedObject var store: ListenStore
  @Environment(\.colorScheme) private var scheme
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  private var accent: Color {
    scheme == .dark ? Color(red: 0.78, green: 0.68, blue: 1) : Color(red: 0.32, green: 0.12, blue: 0.62)
  }

  var body: some View {
    if let data = store.stations {
      let selected = data.shelfSelection(store.station)
      let rows = data.groups[selected.id] ?? []
      VStack(spacing: 12) {
        shelf(data, active: selected.id)
        VStack(spacing: 0) {
          controls(data, id: selected.id, name: selected.name)
          if rows.isEmpty {
            Text("No picks yet. Pull down to refresh.")
              .foregroundStyle(.secondary).font(.subheadline).padding()
          }
          ForEach(rows) { story in
            if story.id != rows.first?.id { Divider().padding(.horizontal, 12) }
            StationStoryRow(store: store, story: story)
          }
        }
        .background(Color(uiColor: .secondarySystemGroupedBackground))
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
      }
      .tint(accent)
    } else if store.busy == nil {
      ContentUnavailableView("Stations unavailable", systemImage: "antenna.radiowaves.left.and.right",
                             description: Text("Pull down to try again."))
    }
  }

  private func shelf(_ data: ListenStationData, active: String) -> some View {
    ScrollViewReader { reader in
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(alignment: .top, spacing: 8) {
          ForEach(ListenStationData.names.indices, id: \.self) { index in
            let (id, name) = ListenStationData.names[index]
            let selected = id == active
            Button { store.station = id } label: {
              VStack(spacing: 4) {
                RoundedRectangle(cornerRadius: 15, style: .continuous)
                  .fill(.indigo.opacity(0.15)).aspectRatio(1, contentMode: .fit)
                  .overlay {
                    if let art = StationArtwork.covers[index] {
                      Image(uiImage: art).resizable().scaledToFill()
                    } else { Image(systemName: "radio.fill") }
                  }
                  .clipShape(RoundedRectangle(cornerRadius: 15, style: .continuous))
                  .padding(5)
                  .overlay {
                    if selected {
                      RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .strokeBorder(accent, lineWidth: 2.5)
                    }
                  }
                Text(name).font(.footnote.weight(.semibold)).multilineTextAlignment(.center)
                  .minimumScaleFactor(0.92).fixedSize(horizontal: false, vertical: true)
              }
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .containerRelativeFrame(.horizontal, count: typeSize.isAccessibilitySize ? 2 : 3,
                                    span: 1, spacing: 8)
            .accessibilityLabel(name)
            .accessibilityValue("\(data.groups[id]?.count ?? 0) picks")
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("listen.station." + id)
            .id(id)
          }
        }.scrollTargetLayout()
      }
      .scrollTargetBehavior(.viewAligned)
      .onChange(of: active, initial: true) { old, current in
        withAnimation(reduceMotion || old == current ? nil : .easeInOut(duration: 0.22)) {
          reader.scrollTo(current, anchor: .center)
        }
      }
    }
  }

  private func controls(_ data: ListenStationData, id: String, name: String) -> some View {
    let saved = data.saved.contains(id)
    let articles = data.playableArticles(in: id)
    let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading))
                                             : AnyLayout(HStackLayout(spacing: 4))
    return layout {
      Text(name).font(.headline).fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      HStack(spacing: 4) {
        Button {
          store.run("Updating station") {
            try await store.send("/stations?id=" + id + "&saved=" + String(!saved), [:])
            try await store.loadStations()
          }
        } label: {
          Image(systemName: saved ? "star.fill" : "star").font(.title3)
            .foregroundStyle(accent).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel(saved ? "Unsave station" : "Save station")
        .accessibilityIdentifier("listen.station.favorite")
        .disabled(store.busy != nil)
        if !articles.isEmpty {
          Button {
            store.player.play(articles.map { store.track($0, mode: "article", station: true) })
            store.showPlayer = true
          } label: {
            Label("Play all", systemImage: "play.fill").font(.subheadline.bold())
              .foregroundStyle(.white).padding(.horizontal, 14).padding(.vertical, 8)
              .background(Color(red: 0.31, green: 0.11, blue: 0.62), in: Capsule())
              .frame(minHeight: 44).contentShape(Rectangle())
          }
          .accessibilityLabel("Play all articles")
          .accessibilityHint("Uses OpenAI narration and voice minutes")
        }
      }.buttonStyle(.plain)
    }
    .padding(.horizontal, 12).padding(.vertical, 4)
    .background(accent.opacity(scheme == .dark ? 0.14 : 0.07))
  }
}

private struct StationStoryRow: View {
  @ObservedObject var store: ListenStore
  let story: ListenStory
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.openURL) private var openURL

  var body: some View {
    HStack(spacing: 0) {
      Button {
        if story.eligible {
          store.player.play([store.track(story, mode: "article", station: true)])
          store.showPlayer = true
        } else if let url = story.link { openURL(url) }
      } label: {
        HStack(spacing: 10) {
          if !typeSize.isAccessibilitySize {
            RoundedRectangle(cornerRadius: 9).fill(.indigo.opacity(0.12))
              .frame(width: 92, height: 56)
              .overlay {
                if let tile = StationArtwork.topics[story.lineupTile] {
                  Image(uiImage: tile).resizable().scaledToFill()
                }
              }.clipShape(RoundedRectangle(cornerRadius: 9))
              .overlay(alignment: .leading) {
                Image(systemName: story.eligible ? "play.fill" : "arrow.up.right")
                  .font(.caption2.bold()).foregroundStyle(.black)
                  .frame(width: 22, height: 22).background(.white, in: Circle()).padding(.leading, 8)
              }.accessibilityHidden(true)
          }
          VStack(alignment: .leading, spacing: 3) {
            Text(story.title).font(.subheadline.weight(.semibold))
              .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
            Text(story.publisher + " · " + story.stationDate())
              .font(.caption).foregroundStyle(.secondary)
          }.multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
        }.padding(.vertical, 7).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(!story.eligible && story.link == nil)
      .accessibilityLabel((story.eligible ? "Listen to " : "Open ") + story.title + ", " + story.publisher)
      .accessibilityHint(story.eligible ? "Uses OpenAI narration and voice minutes" : "Opens the original")
      .accessibilityIdentifier("listen.article." + story.id)
      Menu {
        if let url = story.link {
          Link(story.kind == "article" ? "Read article" : "Open " + story.kind, destination: url)
        }
        ListenPlaybackActions(store: store, item: story, station: true)
        NavigationLink("Story details") {
          ScrollView { ListenCard(store: store, item: story, station: true).padding() }
            .navigationTitle("Story details").navigationBarTitleDisplayMode(.inline)
        }
        if let url = story.link { ShareLink(item: url) }
      } label: {
        Image(systemName: "ellipsis").font(.headline).foregroundStyle(.primary)
          .frame(width: 44, height: 44).contentShape(Rectangle())
      }.accessibilityLabel("Story actions").accessibilityIdentifier("listen.actions." + story.id)
    }.padding(.leading, 12).padding(.trailing, 2)
  }
}

import SwiftUI

struct ListenTabs: View {
  @Binding var value: String

  var body: some View {
    ViewThatFits(in: .horizontal) {
      buttons.fixedSize(horizontal: true, vertical: false)
      ScrollViewReader { reader in
        ScrollView(.horizontal, showsIndicators: false) { buttons }
          .onChange(of: value, initial: true) { _, tab in reader.scrollTo(tab, anchor: .center) }
      }
    }.frame(maxWidth: .infinity)
  }

  private var buttons: some View {
    HStack(spacing: 0) {
      ForEach(["Daily Picks", "My AI Radio", "Stations", "Library", "Create"], id: \.self) { tab in
        Button { value = tab } label: {
          Text(tab).font(.footnote.weight(.semibold))
            .foregroundStyle(value == tab ? Color.primary : .secondary)
            .padding(.horizontal, 6).frame(minHeight: 44).contentShape(Rectangle())
            .overlay(alignment: .bottom) {
              if value == tab { Capsule().fill(Color.indigo).frame(height: 3) }
            }
        }.buttonStyle(.plain).accessibilityAddTraits(value == tab ? .isSelected : []).id(tab)
      }
    }
  }
}

enum ListenCollection: String {
  case podcasts = "Podcasts"
  case stations = "Stations & notes"
  case stories = "Saved stories"
}

struct ListenCollections: View {
  let podcasts: Int
  let stations: Int
  let stories: Int
  let open: (ListenCollection) -> Void
  let create: () -> Void
  let picks: () -> Void
  let browse: () -> Void
  @Environment(\.colorScheme) private var scheme
  @Environment(\.dynamicTypeSize) private var size

  private var dark: Bool { scheme == .dark }
  private var accent: Color {
    dark ? Color(red: 0.83, green: 0.78, blue: 1) : Color(red: 0.31, green: 0.1, blue: 0.68)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Library").font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
      podcastCard
      let layout = size >= .xxLarge
        ? AnyLayout(VStackLayout(spacing: 12)) : AnyLayout(HStackLayout(spacing: 12))
      layout {
        tile(.stations, count: stations, image: "library-radio", tint: .mint)
        tile(.stories, count: stories, image: "library-stories", tint: .orange)
      }
      Text("Start exploring").font(.title2.bold()).padding(.top, 10).accessibilityAddTraits(.isHeader)
      VStack(spacing: 0) {
        shortcut("Browse Daily Picks", icon: "sparkles", action: picks)
        Divider()
        shortcut("Find a station", icon: "antenna.radiowaves.left.and.right", action: browse)
      }
    }.frame(maxWidth: 620).frame(maxWidth: .infinity)
  }

  private func showPodcasts() {
    if podcasts == 0 { create() } else { open(.podcasts) }
  }

  private var podcastCard: some View {
    HStack(spacing: 0) {
      VStack(alignment: .leading, spacing: 10) {
        Button(action: showPodcasts) {
          VStack(alignment: .leading, spacing: 3) {
            Text("Podcasts").font(.title2.bold())
            Text("\(podcasts) of 20").font(.subheadline)
          }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
        }.accessibilityIdentifier("listen.library.podcasts")
          .accessibilityHint(podcasts == 0 ? "Create a podcast" : "View podcasts")
        Button { podcasts >= 20 ? open(.podcasts) : create() } label: {
          Label(podcasts >= 20 ? "Manage" : "Create", systemImage: podcasts >= 20 ? "list.bullet" : "plus")
            .font(.subheadline.bold()).padding(.horizontal, 15).padding(.vertical, 7)
            .overlay(Capsule().stroke(accent, lineWidth: 1.4)).frame(minHeight: 44)
        }.foregroundStyle(accent).accessibilityIdentifier("listen.library.create")
      }.padding(.vertical, 14)
      if !size.isAccessibilitySize {
        Button(action: showPodcasts) {
          Image("library-mic").resizable().scaledToFit().frame(maxWidth: 174, maxHeight: 150)
            .background { waveform }.contentShape(Rectangle())
        }.accessibilityHidden(true)
      }
    }.padding(.leading, 18).padding(.trailing, 10).frame(maxWidth: .infinity, minHeight: 166)
      .buttonStyle(.plain).background(surface(Color(red: 0.54, green: 0.27, blue: 1)))
  }

  private var waveform: some View {
    Canvas { context, bounds in
      for i in 0..<49 {
        let t = Double(i) / 48
        let h = bounds.height * (0.04 + 0.55 * pow(sin(t * .pi * 3), 2))
        let rect = CGRect(x: t * bounds.width, y: (bounds.height - h) / 2, width: 2, height: h)
        context.fill(Path(roundedRect: rect, cornerRadius: 1), with: .color(accent.opacity(0.26)))
      }
    }
  }

  private func surface(_ tint: Color) -> some View {
    RoundedRectangle(cornerRadius: 19, style: .continuous)
      .fill(LinearGradient(colors: [tint.opacity(dark ? 0.29 : 0.12), tint.opacity(dark ? 0.17 : 0.24)],
                           startPoint: .topLeading, endPoint: .bottomTrailing))
      .background(.background, in: RoundedRectangle(cornerRadius: 19))
  }

  private func tile(_ section: ListenCollection, count: Int, image: String, tint: Color) -> some View {
    Button { open(section) } label: {
      VStack(alignment: .leading, spacing: 4) {
        Image(image).resizable().scaledToFit().frame(height: 105)
          .frame(maxWidth: .infinity).accessibilityHidden(true)
        Text(section.rawValue).font(.headline).minimumScaleFactor(0.85)
          .fixedSize(horizontal: false, vertical: true)
        Text("\(count) saved").font(.subheadline).foregroundStyle(.primary.opacity(0.8))
      }.padding(12).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(surface(tint)).contentShape(Rectangle())
    }.buttonStyle(.plain)
      .accessibilityIdentifier(section == .stations ? "listen.library.stations" : "listen.library.stories")
      .accessibilityHint(count == 0 ? (section == .stations ? "Find a station" : "Browse Daily Picks") : "View saved items")
  }

  private func shortcut(_ title: String, icon: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      HStack(spacing: 14) {
        Image(systemName: icon).foregroundStyle(accent).frame(width: 26)
        Text(title).font(.headline)
        Spacer()
        Image(systemName: "arrow.right").foregroundStyle(accent)
      }.padding(.horizontal, 6).frame(minHeight: 54).contentShape(Rectangle())
    }.buttonStyle(.plain)
  }
}

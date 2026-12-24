import SwiftUI

struct ListenHero: View {
  @ObservedObject var store: ListenStore
  @Environment(\.dynamicTypeSize) private var size

  fileprivate var heading: some View {
    Menu {
      Picker("Playlist", selection: Binding(get: { store.profile.daily ?? true },
                                           set: { store.profile.daily = $0 })) {
        Text("Daily Mix").tag(true)
        Text("Custom").tag(false)
      }
    } label: {
      HStack(spacing: 5) {
        Text((store.profile.daily ?? true) ? "Daily Mix" : "Custom").font(.title2.bold())
        Image(systemName: "chevron.down").font(.caption.bold())
      }.frame(minHeight: store.tab == "My AI Radio" ? 30 : 46).contentShape(Rectangle().inset(by: -7))
    }.accessibilityIdentifier("listen.playlist")
  }

  fileprivate var personalize: some View {
    Button {
      store.tab = "My AI Radio"
      store.showProfile = true
    } label: {
      HStack(spacing: 5) { Image(systemName: "slider.horizontal.3"); Text("Personalize") }
        .font(.subheadline.weight(.semibold)).padding(.vertical, 6).frame(minHeight: 46).contentShape(Rectangle())
    }.accessibilityLabel("Personalize radio").accessibilityIdentifier("listen.personalize")
  }

  var body: some View {
    let daily = store.profile.daily ?? true
    let count = store.lineup.count
    let stories = count == 1 ? "1 story" : "\(count) stories"
    VStack(alignment: .leading, spacing: 8) {
      VStack(alignment: .leading, spacing: 5) {
        ViewThatFits(in: .horizontal) {
          HStack { heading.fixedSize(); Spacer(minLength: 8); personalize.fixedSize() }
          VStack(alignment: .leading, spacing: 0) { heading; personalize }
        }.buttonStyle(.plain).tint(.white)
        Text(count == 0 ? "Choose more topics or refresh your picks." :
          daily ? "Coral & Ash · \(stories) · Up to 10 min" :
          "\(stories) · " + (store.profile.mode ?? "Everyday"))
          .font(.subheadline).fixedSize(horizontal: false, vertical: true)
        HStack(spacing: 10) {
          Button("Play all", systemImage: "play.fill") { store.radio() }
            .buttonStyle(ListenAction()).disabled(count == 0).layoutPriority(1)
          if !size.isAccessibilitySize || store.tab == "My AI Radio" {
            ListenRibbon(player: store.player).frame(maxWidth: .infinity)
          }
          if store.tab != "My AI Radio" {
            Button("See lineup") { store.tab = "My AI Radio" }
              .buttonStyle(ListenAction(outlined: true)).layoutPriority(1)
          }
        }.padding(.top, 5)
      }.padding(.horizontal, 16).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(.white)
        .background(LinearGradient.listenRadio, in: RoundedRectangle(cornerRadius: 18))
    }
  }
}

struct ListenRadio: View {
  @ObservedObject var store: ListenStore
  let viewportHeight: CGFloat
  @State private var headerHeight: CGFloat = 0
  @State private var name = ""
  @State private var code = ""
  @State private var schedule = false
  @State private var expanded = false
  @Environment(\.dynamicTypeSize) private var size

  private var mode: some View {
    Menu {
      Picker("Mode", selection: Binding(get: { store.profile.mode ?? "Everyday" },
                                         set: { store.profile.mode = $0 })) {
        ForEach(["Everyday", "Driving", "Workout"], id: \.self) { Text($0) }
      }
    } label: {
      HStack(spacing: 6) {
        Text(store.profile.mode ?? "Everyday")
        Image(systemName: "chevron.down").font(.caption.bold())
      }.font(.subheadline.weight(.semibold)).frame(minHeight: 46).contentShape(Rectangle())
    }.accessibilityIdentifier("listen.mode")
  }

  private var summary: some View {
    let count = store.lineup.count
    let daily = store.profile.daily ?? true
    let stories = count == 1 ? "1 story" : "\(count) stories"
    return HStack(spacing: 12) {
      ListenRibbon(player: store.player)
        .frame(width: 66, height: 66)
        .background(LinearGradient.listenRadio, in: RoundedRectangle(cornerRadius: 14))
        .clipShape(RoundedRectangle(cornerRadius: 14))
      VStack(alignment: .leading, spacing: 3) {
        ListenHero(store: store).heading.buttonStyle(.plain).foregroundStyle(Color.primary)
        Text(count == 0 ? "Choose more topics or refresh your picks." :
              daily ? "\(stories) · Up to 10 min" : stories)
        if daily { Text("Coral & Ash") }
      }.font(.subheadline).foregroundStyle(Color.listenDetail)
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  private var play: some View {
    Button { store.radio() } label: {
      HStack(spacing: 7) {
        Image(systemName: "play.fill").foregroundStyle(Color.ink)
          .frame(width: 40, height: 40).background(Color.mintPlay, in: Circle())
        Text("Play all").font(.headline)
      }.frame(minHeight: 44).contentShape(Rectangle())
    }.buttonStyle(.plain).disabled(store.lineup.isEmpty).accessibilityLabel("Play all")
  }

  private var save: some View {
    Button("Save mix") { store.configure("save") }
      .font(.subheadline.weight(.semibold)).frame(minHeight: 46)
      .disabled(store.busy != nil || !store.mixChanged)
      .accessibilityIdentifier("listen.saveMix")
  }

  var body: some View {
    let stories = store.lineup
    // Share spare space only for a full lineup. Larger content can still scroll.
    let fill = stories.count == 5 && !expanded && !size.isAccessibilitySize && headerHeight > 0
    let rowHeight = fill ? max(0, (viewportHeight - headerHeight - 8) / 5) : 0
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 16) {
        ListenNotice(store: store)
        header
      }
      .padding(.vertical, 4)
      .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headerHeight = $0 }
      ForEach(Array(stories.enumerated()), id: \.element.id) { i, item in
        storyRow(i, item)
          .padding(.vertical, 3)
          .frame(minHeight: rowHeight)
          .overlay(alignment: .bottom) { Divider() }
      }
    }.padding(.bottom, 8)
  }

  private var header: some View {
    VStack(alignment: .leading, spacing: 2) {
      ViewThatFits(in: .horizontal) {
        HStack { summary.fixedSize(); Spacer(minLength: 6); play.fixedSize() }
        VStack(alignment: .leading) { summary; play }
      }
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 6) {
          ListenHero(store: store).personalize.fixedSize()
          Spacer(minLength: 0)
          Divider().frame(height: 22)
          Spacer(minLength: 0)
          mode.fixedSize()
          Spacer(minLength: 0)
          Divider().frame(height: 22)
          Spacer(minLength: 0)
          save.fixedSize()
        }
        VStack(alignment: .leading, spacing: 0) { ListenHero(store: store).personalize; mode; save }
      }.tint(Color.listenAccent)
      if (store.profile.daily ?? true) || store.profile.format == "brief" || store.profile.format == "article" {
        Label("OpenAI receives story text and preferences. New audio uses voice minutes.",
              systemImage: "info.circle").font(.caption).foregroundStyle(Color.listenDetail)
          .fixedSize(horizontal: false, vertical: true)
      }
      if store.profile.routine != "On demand" {
        Button("Schedule \(store.profile.routine) at \(store.profile.time)") { schedule = true }
          .confirmationDialog(
            "Add a recurring Listen reminder to Tasks at \(store.profile.time) in your account time zone?",
            isPresented: $schedule, titleVisibility: .visible
          ) { Button("Add reminder") { store.reminder() } }
      }
      HStack {
        Text("Lineup").font(.title2.bold())
        Spacer()
        Button { expanded.toggle() } label: {
          HStack(spacing: 5) {
            Text("Radio studio")
            Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.caption.bold())
          }.font(.subheadline.weight(.semibold)).frame(minHeight: 46).contentShape(Rectangle())
        }.accessibilityIdentifier("listen.studio")
          .accessibilityValue(expanded ? "Expanded" : "Collapsed")
      }
      if expanded { studio }
    }
  }

  private func storyRow(_ i: Int, _ item: ListenStory) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      if let change = store.changes.first(where: { $0.id == item.id }) {
        Text(change.label).font(.caption.bold()).foregroundStyle(Color.listenAccent)
        if let previous = change.previous { Text(previous).font(.footnote) }
      }
      HStack(spacing: 4) {
        ZStack(alignment: .bottomTrailing) {
          Button { store.radio(i) } label: {
            HStack(spacing: 9) {
              if !size.isAccessibilitySize {
                Text("\(i+1)").font(.caption.bold().monospacedDigit()).foregroundStyle(Color.listenDetail)
              }
              LineupCover(store: store, item: item)
              VStack(alignment: .leading, spacing: 0) {
                LineupHeadline(item: item, store: store)
                ViewThatFits(in: .horizontal) {
                  HStack(spacing: 6) {
                    source(item).fixedSize()
                    Spacer(minLength: 0)
                    if item.eligible { briefLabel.frame(height: size.isAccessibilitySize ? nil : 26).hidden().accessibilityHidden(true) }
                  }
                  HStack(spacing: 6) {
                    source(item, compact: true).fixedSize()
                    Spacer(minLength: 0)
                    if item.eligible { briefLabel.frame(height: size.isAccessibilitySize ? nil : 26).hidden().accessibilityHidden(true) }
                  }
                  if !size.isAccessibilitySize {
                    HStack(spacing: 4) {
                      Text(item.publisher).lineLimit(1).truncationMode(.tail)
                      if store.profile.daily ?? true {
                        Text("≤2m").fixedSize().accessibilityLabel("Up to 2 minutes")
                      } else if let minutes = item.durationMinutes {
                        Text("\(minutes) min").fixedSize()
                      }
                      Spacer(minLength: 0)
                      if item.eligible { briefLabel.frame(height: 26).hidden().accessibilityHidden(true) }
                    }.font(.caption).foregroundStyle(Color.listenDetail)
                  }
                  VStack(alignment: .leading, spacing: 0) {
                    source(item)
                    if item.eligible { briefLabel.frame(height: size.isAccessibilitySize ? nil : 26).hidden().accessibilityHidden(true) }
                  }
                }
              }.frame(maxWidth: .infinity, alignment: .leading)
                .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            }.contentShape(Rectangle())
          }.buttonStyle(.plain).accessibilityHint("Play from this story")
            .accessibilityIdentifier("listen.lineup.\(i)")
          if item.eligible {
            Button { store.playBrief(item, length: .standard, fromLineup: true) } label: {
              briefLabel
            }.buttonStyle(.plain)
              .offset(y: size.isAccessibilitySize ? 0 : 4)
              .accessibilityLabel("Quick Brief, one minute")
              .accessibilityHint("Play a summary of " + item.title)
              .accessibilityIdentifier("listen.quickBrief.\(i)")
          }
        }
        Button { store.selected = item } label: {
          Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
        }.accessibilityLabel("Story options").accessibilityHint(item.title)
      }
    }
  }
  private func source(_ item: ListenStory, compact: Bool = false) -> some View {
    let duration = (store.profile.daily ?? true) ? " · up to 2 min" :
      (item.durationMinutes.map { " · \($0) min" } ?? "")
    let label = compact && (store.profile.daily ?? true) ? " · ≤2m" : duration
    return Text(item.publisher + label)
      .accessibilityLabel(item.publisher + duration)
      .font(.caption).foregroundStyle(Color.listenDetail)
  }

  private var briefLabel: some View {
    HStack(spacing: 4) {
      Image(systemName: "play.fill").font(.caption2)
      Text("Quick Brief").font(.caption.bold())
    }
    .foregroundStyle(Color.listenAccent)
    .padding(.horizontal, 9).padding(.vertical, 5)
    .background(Color.listenChip, in: Capsule())
    .frame(minHeight: 46).contentShape(Rectangle())
  }

  var studio: some View {
    VStack(alignment: .leading, spacing: 14) {
      if store.profile.daily == false {
        Picker("Format", selection: Binding(get: { store.profile.format ?? "headline" },
                                            set: { store.profile.format = $0 })) {
          Text("Headlines").tag("headline")
          Text("AI briefs").tag("brief")
          Text("Articles").tag("article")
        }.modifier(ListenPickerStyle())
        Picker("Stories", selection: Binding(get: { store.profile.count ?? 5 }, set: {
          store.profile.count = $0
          store.profile.minutes = 0
          store.profile.limit = 0
        })) {
          ForEach([3, 5, 8], id: \.self) { Text("\($0) stories").tag($0) }
        }
        if store.profile.minutes > 0 { Text("Time limit · \(store.profile.minutes) min") }
      }

      Toggle("AI story artwork", isOn: $store.artworkEnabled)
        .accessibilityIdentifier("listen.artwork")
      Text("When enabled, OpenAI receives eligible story headlines and keywords to illustrate your lineup. Images are cached for seven days.").font(.caption).foregroundStyle(Color.listenDetail)
      Divider()
        Button("What changed since yesterday?") {
          store.run("Comparing editions") {
            store.changes = try await store.studio(["action": "changes"]).changes ?? []
            store.message = "\(store.changes.count) new or updated stories across your feeds."
          }
        }
        Button("Prioritize stories for upcoming meetings") {
          store.run("Matching meetings") {
            store.calendar = try await store.studio(["action": "calendar"]).ids ?? []
            store.message = "\(store.calendar.count) matches. Today’s recorded mix stays fixed."
          }
        }
        TextField("Station name", text: $name)
        Button("Save as station") {
          store.run("Saving station") {
            try await store.send(
              "/studio",
              ["action": "saveStation", "name": name, "profile": try store.profileJSON()])
            name = ""
            store.message = "Station saved in Library."
          }
        }.disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
        if !store.profile.topics.contains(where: { $0.hasPrefix("custom:") }) {
          ShareLink(item: store.profile.share) { Text("Share topics, focus, sources and duration") }
        }
        TextField("Paste a NexDo station code", text: $code).textInputAutocapitalization(.never)
          .autocorrectionDisabled()
        Button("Preview station") {
          do {
            try store.profile.apply(code.trimmingCharacters(in: .whitespacesAndNewlines))
            store.profile.daily = false
            code = ""
          } catch { store.message = error.localizedDescription }
        }
    }.textFieldStyle(.roundedBorder).listenPanel()
  }
}
struct ListenTopicList: View {
  @Binding var selected: [String]
  let options: [String]
  var body: some View {
    ForEach(options, id: \.self) { id in
      Toggle(
        ListenCatalog.label(id),
        isOn: Binding(
          get: { selected.contains(id) },
          set: { enabled in
            selected.removeAll { $0 == id }
            if enabled { selected.append(id) }
          }))
    }
  }
}
struct ListenSettings: View {
  @ObservedObject var store: ListenStore
  @State private var prompt = ""
  @State private var original: ListenProfile?
  @State private var clear = false
  var body: some View {
    NavigationStack {
      Form {
        ListenNotice(store: store)
        Section("Describe your ideal station") {
          TextField("Weekday AI headlines for small businesses", text: $prompt, axis: .vertical)
          Button("Preview with OpenAI") { store.configure("preview", prompt: prompt) }.disabled(
            prompt.isEmpty || prompt.count > 1200)
          Text(
            "Preview shares your request and current preferences with OpenAI. Review the fields before saving."
          ).font(.caption)
        }
        Section("Playlist") {
          Picker("Language", selection: $store.profile.language) {
            ForEach(ListenCatalog.languages, id: \.self) { Text($0) }
          }
          Stepper(
            "Custom minutes: \(store.profile.minutes)", value: $store.profile.minutes, in: 0...60)
          Stepper("Story limit: \(store.profile.limit)", value: $store.profile.limit, in: 0...30)
          Text("Zero uses the story count. Daily Mix is limited to five stories and ten minutes.")
            .font(.caption)
          Picker("Routine", selection: $store.profile.routine) {
            ForEach(["On demand", "Daily", "Weekdays", "Weekends"], id: \.self) { Text($0) }
          }
          if store.profile.routine != "On demand" {
            TextField("Time (HH:mm)", text: $store.profile.time)
          }
        }
        Section("Topics") {
          ListenTopicList(
            selected: $store.profile.topics,
            options: ListenCatalog.topics
              + (store.catalog?.interests ?? []).filter { $0.hasPrefix("custom:") })
        }
        preferences
        Button("Clear saved preferences", role: .destructive) { clear = true }
          .confirmationDialog("Clear saved preferences?", isPresented: $clear) {
            Button("Clear", role: .destructive) { store.configure("clear") }
          }
      }.navigationTitle("Personalize radio").navigationBarTitleDisplayMode(.inline)
        .onAppear { original = store.profile }.interactiveDismissDisabled()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel") {
              if let original { store.profile = original }
              store.showProfile = false
            }.disabled(store.busy != nil)
          }
          ToolbarItem(placement: .confirmationAction) {
            Button("Save") { store.configure("save") }.disabled(
              store.profile.topics.isEmpty || store.busy != nil)
          }
        }
    }
  }
  var preferences: some View {
    Section("Preferences") {
      TextField("Specific interests", text: $store.profile.focus)
      TextField("Professional role", text: $store.profile.role)
      TextField("Knowledge level", text: $store.profile.level)
      TextField("Explanation style", text: $store.profile.style)
      TextField("Preferred sources", text: $store.profile.sources)
      TextField("Blocked publishers", text: $store.profile.blocked)
      TextField("Exclude", text: $store.profile.avoid)
      TextField("Allow exceptions for", text: $store.profile.exceptions)
      TextField("Geographic focus", text: $store.profile.regions)
    }
  }
}

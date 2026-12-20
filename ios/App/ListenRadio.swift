import SwiftUI

struct ListenHero: View {
  @ObservedObject var store: ListenStore
  var body: some View {
    let daily = store.profile.daily ?? true
    let rows = store.lineup
    let storyCount = rows.count == 1 ? "1 story" : "\(rows.count) stories"
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Label("MY AI RADIO", systemImage: "waveform").font(.caption.bold())
        Spacer()
        Button("Tune radio", systemImage: "slider.horizontal.3") {
          store.tab = "My AI Radio"
          store.showProfile = true
        }.labelStyle(.iconOnly).font(.title2)
      }
      Text(daily ? "Daily Mix" : "Your playlist").font(.largeTitle.bold())
      Text(
        daily
          ? "Coral & Ash · \(storyCount) · Up to 10 min"
          : "\(storyCount) · " + (store.profile.mode ?? "Everyday")
      ).font(.subheadline)
      if let first = rows.first {
        Text(first.title).font(.headline).lineLimit(3)
      } else {
        Text("Choose more topics or refresh your picks.")
      }
      HStack {
        Button("Play all", systemImage: "play.fill") { store.radio() }.buttonStyle(
          .borderedProminent
        ).tint(.white).foregroundStyle(.indigo).disabled(rows.isEmpty)
        if store.tab != "My AI Radio" {
          Button("See lineup") { store.tab = "My AI Radio" }.buttonStyle(.bordered).tint(.white)
        }
      }
      if daily || store.profile.format == "brief" || store.profile.format == "article" {
        Text(
          "AI playback shares story text and preferences with OpenAI. New recordings use voice minutes."
        ).font(.caption).opacity(0.9)
      }
    }.padding(20).frame(maxWidth: .infinity, alignment: .leading).foregroundStyle(.white)
      .background(
        LinearGradient(
          colors: [
            Color(red: 0.12, green: 0.09, blue: 0.36), Color(red: 0.35, green: 0.18, blue: 0.72),
          ], startPoint: .topLeading, endPoint: .bottomTrailing),
        in: RoundedRectangle(cornerRadius: 24))
  }
}
struct ListenRadio: View {
  @ObservedObject var store: ListenStore
  @State private var name = ""
  @State private var code = ""
  @State private var schedule = false
  var body: some View {
    ListenHero(store: store)
    VStack(alignment: .leading, spacing: 12) {
      Picker(
        "Playlist",
        selection: Binding(get: { store.profile.daily ?? true }, set: { store.profile.daily = $0 })
      ) {
        Text("Daily Mix").tag(true)
        Text("Custom").tag(false)
      }.pickerStyle(.segmented)
      if store.profile.daily == false {
        Picker(
          "Format",
          selection: Binding(
            get: { store.profile.format ?? "headline" }, set: { store.profile.format = $0 })
        ) {
          Text("Headlines").tag("headline")
          Text("AI briefs").tag("brief")
          Text("Articles").tag("article")
        }.pickerStyle(.segmented)
        Picker(
          "Stories",
          selection: Binding(
            get: { store.profile.count ?? 5 },
            set: {
              store.profile.count = $0
              store.profile.minutes = 0
              store.profile.limit = 0
            })
        ) {
          ForEach([3, 5, 8], id: \.self) { Text("\($0) stories").tag($0) }
        }
        if store.profile.minutes > 0 { Text("Time limit · \(store.profile.minutes) min") }
      }
      Picker(
        "Mode",
        selection: Binding(
          get: { store.profile.mode ?? "Everyday" }, set: { store.profile.mode = $0 })
      ) {
        ForEach(["Everyday", "Driving", "Workout"], id: \.self) { Text($0) }
      }.pickerStyle(.segmented)
      HStack {
        Button("Personalize") { store.showProfile = true }
        Spacer()
        Button("Save mix") { store.configure("save") }.buttonStyle(.borderedProminent)
      }
      if store.profile.routine != "On demand" {
        Button("Schedule \(store.profile.routine) at \(store.profile.time)") { schedule = true }
          .confirmationDialog(
            "Add a recurring Listen reminder to Tasks at \(store.profile.time) in your account time zone?",
            isPresented: $schedule, titleVisibility: .visible
          ) { Button("Add reminder") { store.reminder() } }
      }
    }.listenPanel()
    studio
    Text("Lineup").font(.title2.bold())
    let rows = store.lineup
    ForEach(Array(rows.enumerated()), id: \.element.id) { i, item in
      VStack(alignment: .leading, spacing: 8) {
        if let change = store.changes.first(where: { $0.id == item.id }) {
          Text(change.label).font(.caption.bold()).foregroundStyle(.indigo)
          if let previous = change.previous { Text(previous).font(.footnote) }
        }
        HStack {
          Button {
            store.radio(i)
          } label: {
            Image(systemName: "play.circle.fill").font(.title)
            Text(item.title).font(.headline).multilineTextAlignment(.leading).foregroundStyle(
              .primary)
          }
          Spacer()
          Button("Story options", systemImage: "ellipsis.circle") { store.selected = item }
            .labelStyle(.iconOnly)
        }
        Text(item.publisher).font(.caption)
      }.listenPanel()
    }
  }
  var studio: some View {
    DisclosureGroup("Radio studio") {
      VStack(alignment: .leading, spacing: 14) {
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
      }.textFieldStyle(.roundedBorder).padding(.top)
    }.listenPanel()
  }
}
struct ListenTopics: View {
  @ObservedObject var store: ListenStore
  @State private var topics = [String]()
  @State private var language = "Any language"
  @State private var custom = ""
  var body: some View {
    NavigationStack {
      Form {
        ListenNotice(store: store)
        Picker("Original language", selection: $language) {
          ForEach(ListenCatalog.languages, id: \.self) { Text($0) }
        }
        Section("Follow topics") {
          ListenTopicList(
            selected: $topics,
            options: ListenCatalog.topics + topics.filter { $0.hasPrefix("custom:") })
        }
        Section("Custom interests · up to five") {
          TextField("e.g. Solar energy", text: $custom)
          Button("Add interest") {
            let label =
              "custom:" + custom.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
            guard !topics.contains(where: { $0.lowercased() == label.lowercased() }) else { return }
            topics.append(label)
            custom = ""
          }.disabled(
            !(2...60).contains(custom.trimmingCharacters(in: .whitespaces).count)
              || topics.filter { $0.hasPrefix("custom:") }.count >= 5)
        }
      }.navigationTitle("Your interests").navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel") { store.showTopics = false }
          }
          ToolbarItem(placement: .confirmationAction) {
            Button("Save") { store.saveTopics(topics, language) }.disabled(
              topics.isEmpty || store.busy != nil)
          }
        }.onAppear {
          topics = store.catalog?.interests ?? []
          language = store.catalog?.language ?? "Any language"
        }
    }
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

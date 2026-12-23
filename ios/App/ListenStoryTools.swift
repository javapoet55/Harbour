import SwiftUI

struct ListenStoryTools: View {
  @ObservedObject var store: ListenStore
  let item: ListenStory
  @State private var question = ""
  @State private var language = "English"
  @State private var note = ""
  @State private var answer: ListenStore.Result?
  @State private var confirm = false
  @State private var length = QuickBriefLength.standard
  var body: some View {
    NavigationStack {
      Form {
        ListenNotice(store: store)
        Section(item.publisher) {
          Text(item.title).font(.headline)
          if let url = item.link {
            Link("Read original", destination: url)
            ShareLink(item: url)
          }
          HStack {
            Button("More like this") { vote("more") }
            Spacer()
            Button("Less like this") { vote("less") }
          }.buttonStyle(.borderless)
        }
        if item.eligible { insights }
        Section("Save for later") {
          TextField("Notes", text: $note, axis: .vertical)
          Button("Save to vault") {
            store.run("Saving") {
              try await store.send("/studio", ["action": "vault", "id": item.id, "note": note])
              store.message = "Saved to Library."
            }
          }
          Button("Create task") { confirm = true }
            .confirmationDialog(
              "Add a review task with this title, link and note?", isPresented: $confirm,
              titleVisibility: .visible
            ) {
              Button("Add to Tasks", action: addTask)
            }
        }
      }.navigationTitle("Story tools").navigationBarTitleDisplayMode(.inline).toolbar {
        Button("Done") { store.selected = nil }
      }
    }
  }
  private func addTask() {
    let description = "\(item.publisher) · \(item.url)\n\(note)"
    let title = "Review " + item.title
    let fields: [String: String] = [
      "title": String(title.prefix(160)),
      "notes": String(description.prefix(4000)),
      "idempotencyKey": "listen:" + item.id,
    ]
    store.run("Creating task") { try await store.task(fields) }
  }
  func vote(_ direction: String) {
    store.run("Updating recommendations") {
      try await store.send("/studio", ["action": "vote", "id": item.id, "direction": direction])
      try await store.discovery()
      store.message = "Feedback saved."
    }
  }
  func insight(_ task: String) {
    store.run("Reading sources") {
      var body: [String: Any] = [
        "action": "insight", "id": item.id, "task": task, "language": language,
      ]
      if task == "ask" { body["question"] = question }
      if task == "why" { body["lens"] = store.profile.lens }
      answer = try await store.studio(body)
    }
  }
  var insights: some View {
    Section("Insights") {
      Text(
        "AI tools send article text, questions and relevant profile preferences to OpenAI. Usage limits apply."
      ).font(.caption)
      Picker("Quick Brief length", selection: $length) {
        ForEach(QuickBriefLength.allCases, id: \.self) { option in
          Text(option.label).tag(option)
        }
      }.modifier(ListenPickerStyle())
      Text("AI narration uses voice minutes.").font(.caption).foregroundStyle(Color.listenDetail)
      Button("AI Quick Brief · " + length.label) {
        var track = store.track(item, mode: "brief")
        track.briefLength = length
        track.key = length.playbackKey(for: item.id)
        store.selected = nil
        store.player.play([track])
      }
      Picker("Language", selection: $language) {
        ForEach(Array(ListenCatalog.languages.dropFirst()), id: \.self) { Text($0) }
      }
      Button("Why it matters") { insight("why") }
      Button("Compare sources") { insight("compare") }
      Button("Translate") { insight("translate") }
      TextField("Ask about this story", text: $question, axis: .vertical)
      Button("Ask") { insight("ask") }.disabled(question.isEmpty || question.count > 500)
      if let text = answer?.text {
        Text(text).textSelection(.enabled)
        Button("Play answer") {
          store.player.play([
            .init(title: item.title, lang: language, key: UUID().uuidString, text: text)
          ])
          store.selected = nil
        }
        ForEach(answer?.sources ?? [], id: \.url) { source in
          if let url = ListenStory.link(source.url) { Link(source.publisher, destination: url) }
        }
      }
    }
  }
}

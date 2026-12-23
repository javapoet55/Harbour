import SwiftUI

struct ListenTopics: View {
  @ObservedObject var store: ListenStore
  @State private var builtIn: [String]
  @State private var interests: [ListenInterest]
  @State private var language: String
  @State private var editing: ListenInterest?
  @State private var removing: ListenInterest?

  init(store: ListenStore) {
    self.store = store
    let ids = store.catalog?.interests ?? []
    _builtIn = State(initialValue: ids.filter { ListenCatalog.topics.contains($0) })
    _interests = State(initialValue: ids.filter { $0.hasPrefix("custom:") }.map { id in
      store.catalog?.interestSources?.first { $0.id == id } ?? ListenInterest(id: id)
    })
    _language = State(initialValue: store.catalog?.language ?? "Any language")
  }

  var body: some View {
    NavigationStack {
      List {
        if store.busy != nil || store.message != nil { ListenNotice(store: store) }
        Section {
          ForEach(interests) { item in
            Button { editing = item } label: {
              HStack(spacing: 12) {
                Image(systemName: "newspaper.fill").foregroundStyle(Color.listenAccent)
                  .frame(width: 40, height: 40).background(Color.listenChip, in: Circle())
                VStack(alignment: .leading, spacing: 4) {
                  Text(ListenCatalog.label(item.id)).font(.headline).foregroundStyle(.primary)
                  Text(summary(item)).font(.subheadline).foregroundStyle(Color.listenDetail)
                }
                Spacer()
                Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Color.listenDetail)
              }.contentShape(Rectangle()).padding(.vertical, 4)
            }.buttonStyle(.plain).accessibilityHint("Edit websites and keywords")
              .accessibilityIdentifier("interest.edit." + item.id)
              .swipeActions {
                Button("Remove", role: .destructive) { removing = item }
              }
          }
          if interests.count < ListenInterest.limit {
            Button { editing = ListenInterest(id: "") } label: {
              Label("Add custom interest", systemImage: "plus.circle.fill")
                .font(.body.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 44)
                .foregroundStyle(.white)
                .background(LinearGradient.listenRadio, in: Capsule())
            }.buttonStyle(.plain).accessibilityIdentifier("interest.add")
          }
        } header: {
          HStack {
            Text("Custom interests").font(.headline)
            Spacer()
            Text("\(interests.count) of \(ListenInterest.limit)").font(.subheadline.bold()).monospacedDigit()
              .foregroundStyle(Color.listenAccent).padding(.horizontal, 10).padding(.vertical, 4)
              .background(Color.listenChip, in: Capsule())
          }.foregroundStyle(Color.primary).textCase(nil).padding(.bottom, 6)
        } footer: {
          VStack(alignment: .leading, spacing: 6) {
            Text(interests.count == ListenInterest.limit
              ? "All five slots are in use. Edit or remove an interest to make changes."
              : "Choose websites and keywords for each interest. Daily Picks looks for fresh articles, news and videos every six hours.")
            Text("NexDo shares custom searches with OpenAI and Google News. Leave out personal details.")
          }
        }
        Section {
          Picker(selection: $language) {
            ForEach(ListenCatalog.languages, id: \.self) { Text($0) }
          } label: { Label("Language", systemImage: "globe") }
        }
        Section {
          ForEach(ListenCatalog.topics, id: \.self) { id in
            let selected = builtIn.contains(id)
            Button {
              if selected { builtIn.removeAll { $0 == id } } else { builtIn.append(id) }
            } label: {
              HStack {
                Text(ListenCatalog.label(id)).foregroundStyle(.primary)
                Spacer()
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                  .font(.title2).foregroundStyle(selected ? Color.listenAccent : Color.secondary.opacity(0.6))
              }.frame(minHeight: 36).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
          }
        } header: {
          Text("Built-in topics").font(.headline).foregroundStyle(Color.primary).textCase(nil)
        } footer: {
          Text("Follow as many as you like. These topics don’t use custom slots.")
        }
      }
      .disabled(store.busy != nil)
      .navigationTitle("Your interests").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { store.showTopics = false }.disabled(store.busy != nil)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save") { store.saveTopics(builtIn, interests, language) }
            .disabled((builtIn.isEmpty && interests.isEmpty) || store.busy != nil)
            .accessibilityIdentifier("interest.save")
        }
      }
      .sheet(item: $editing) { item in
        InterestEditor(store: store, item: item, others: interests.filter { $0.id != item.id }.map(\.id)) { updated in
          if let index = interests.firstIndex(where: { $0.id == item.id }) {
            interests[index] = updated
          } else { interests.append(updated) }
        } remove: { interests.removeAll { $0.id == item.id } }
      }
      .confirmationDialog("Remove this interest and its sources?", isPresented: Binding(
        get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible
      ) {
        Button("Remove interest", role: .destructive) { interests.removeAll { $0.id == removing?.id } }
      }
      .interactiveDismissDisabled(store.busy != nil)
    }.tint(Color.listenAccent)
  }

  private func summary(_ item: ListenInterest) -> String {
    let sites = item.urls.map { String($0.dropFirst(8)) }
    return item.hasFilters ? (sites + item.keywords).joined(separator: " · ") : "All sources · Add websites or keywords"
  }
}

private struct InterestEditor: View {
  let store: ListenStore
  @State private var request: SuggestionRequest?
  let item: ListenInterest
  let others: [String]
  let apply: (ListenInterest) -> Void
  let remove: () -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var name: String
  @State private var websites: String
  @State private var terms: String
  @State private var error: String?
  @State private var confirm = false
  private enum Field: Hashable { case name, urls, keywords }
  @FocusState private var focused: Field?

  init(store: ListenStore, item: ListenInterest, others: [String], apply: @escaping (ListenInterest) -> Void,
       remove: @escaping () -> Void) {
    self.store = store
    self.item = item
    self.others = others
    self.apply = apply
    self.remove = remove
    _name = State(initialValue: ListenCatalog.label(item.id))
    _websites = State(initialValue: item.urls.joined(separator: "\n"))
    _terms = State(initialValue: item.keywords.joined(separator: ", "))
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          TextField("e.g. Space exploration", text: $name)
            .accessibilityIdentifier("interest.name")
            .focused($focused, equals: .name)
        } header: {
          Text("Interest name")
        } footer: {
          Text("Tap AI to share just the interest name with OpenAI for suggestions.")
        }
        Section {
          TextField("nasa.gov\nspace.com", text: $websites, axis: .vertical)
            .lineLimit(2...6).keyboardType(.URL).textInputAutocapitalization(.never)
            .autocorrectionDisabled().accessibilityLabel("Website URLs").accessibilityIdentifier("interest.urls")
            .focused($focused, equals: .urls)
        } header: {
          suggestionHeader(.websites)
        } footer: {
          Text("Up to 10 public sites or sections, one per line. Leave blank for trusted sources. Include youtube.com for videos.")
        }
        Section {
          TextField("Lunar lander, Artemis", text: $terms, axis: .vertical).lineLimit(2...5)
            .accessibilityLabel("Keywords").accessibilityIdentifier("interest.keywords")
            .focused($focused, equals: .keywords)
        } header: {
          suggestionHeader(.keywords)
        } footer: {
          Text("Up to 10 phrases, separated by commas. A headline must contain all words in at least one phrase.")
        }
        if !item.id.isEmpty {
          Button("Remove interest", role: .destructive) { confirm = true }
            .accessibilityIdentifier("interest.remove")
            .confirmationDialog("Remove this interest and its sources?", isPresented: $confirm, titleVisibility: .visible) {
              Button("Remove interest", role: .destructive) { remove(); dismiss() }
            }
        }
      }
      .scrollDismissesKeyboard(.interactively)
      .navigationTitle(item.id.isEmpty ? "New interest" : "Edit interest").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") {
            do {
              let next = try ListenInterest.make(name: name, websites: websites, terms: terms, others: others)
              apply(next)
              dismiss()
            } catch { self.error = error.localizedDescription }
          }.disabled(ListenInterest.clean(name).isEmpty).accessibilityIdentifier("interest.done")
        }
        ToolbarItemGroup(placement: .keyboard) {
          Spacer()
          Button("Hide keyboard", systemImage: "keyboard.chevron.compact.down") { focused = nil }
        }
      }
      .sheet(item: $request) { choice in
        InterestSuggestions(request: choice, store: store) { entries in
          if choice.field == .websites { websites = entries.joined(separator: "\n") }
          else { terms = entries.joined(separator: ", ") }
        }
      }
      .alert("Check your interest", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
        Button("OK") { error = nil }
      } message: { Text(error ?? "") }
    }
  }

  private func suggestionHeader(_ field: ListenInterest.Field) -> some View {
    HStack {
      Label(field == .websites ? "Websites" : "Keywords",
        systemImage: field == .websites ? "link" : "number")
      Spacer()
      Button {
        focused = nil
        do {
          let draft = try ListenInterest.make(name: name, websites: field == .websites ? websites : "",
            terms: field == .keywords ? terms : "", others: others)
          guard draft.existing(field).count < ListenInterest.fieldLimit else {
            error = "Remove an entry to make room for more \(field.rawValue)."
            return
          }
          request = SuggestionRequest(field: field, draft: draft)
        } catch { self.error = error.localizedDescription }
      } label: {
        Label("AI", systemImage: "sparkles").font(.subheadline.bold())
          .padding(.horizontal, 12).padding(.vertical, 6)
          .foregroundStyle(.white).background(Color.listenViolet, in: Capsule())
          .frame(minWidth: 44, minHeight: 44)
      }
      .buttonStyle(.plain).disabled(ListenInterest.clean(name).isEmpty)
      .accessibilityIdentifier("interest.suggest." + field.rawValue)
      .accessibilityLabel("Suggest \(field.rawValue) with OpenAI")
      .accessibilityHint("Shares only the interest name. Review suggestions before adding them.")
    }.textCase(nil)
  }
}

private struct SuggestionRequest: Identifiable {
  let id = UUID()
  let field: ListenInterest.Field
  let draft: ListenInterest
}

private struct InterestSuggestions: View {
  let request: SuggestionRequest
  let store: ListenStore
  let add: ([String]) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var results = [String]()
  @State private var selected = Set<String>()
  @State private var failure: String?
  @State private var attempt = 0

  private var field: ListenInterest.Field { request.field }
  private var remaining: Int { ListenInterest.fieldLimit - request.draft.existing(field).count }
  private var name: String { ListenCatalog.label(request.draft.id) }

  var body: some View {
    NavigationStack {
      Group {
        if let failure {
          ContentUnavailableView {
            Label("Suggestions unavailable", systemImage: "sparkles")
          } description: { Text(failure) } actions: {
            Button("Try again") { self.failure = nil; attempt += 1 }.buttonStyle(.bordered)
          }
        } else if results.isEmpty {
          ProgressView("Finding \(field.rawValue) for \(name)…")
        } else {
          List {
            Section {
              ForEach(results, id: \.self) { value in
                let checked = selected.contains(value)
                Button {
                  if checked { selected.remove(value) } else { selected.insert(value) }
                } label: {
                  HStack {
                    Text(verbatim: value).foregroundStyle(.primary)
                    Spacer()
                    Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                      .font(.title2).foregroundStyle(checked ? Color.listenAccent : Color.secondary)
                  }.frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).disabled(!checked && selected.count >= remaining)
                .accessibilityAddTraits(checked ? .isSelected : [])
              }
            } header: {
              VStack(alignment: .leading, spacing: 6) {
                Text(name).font(.headline).foregroundStyle(.primary)
                HStack {
                  Text("\(selected.count) selected · \(remaining) available")
                  Spacer()
                  Button(selected.isEmpty ? "Select top \(min(remaining, results.count))" : "Clear") {
                    selected = selected.isEmpty ? Set(results.prefix(remaining)) : []
                  }.buttonStyle(.borderless)
                }
              }.textCase(nil)
            } footer: {
              Text("Your existing entries stay in place. Review OpenAI’s suggestions before saving.")
            }
          }
        }
      }
      .navigationTitle(field == .websites ? "Suggested websites" : "Suggested keywords")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Add \(selected.count)") {
            add(request.draft.existing(field) + results.filter { selected.contains($0) })
            dismiss()
          }.disabled(selected.isEmpty).accessibilityIdentifier("interest.applySuggestions")
        }
      }
      .task(id: attempt) {
        struct Reply: Decodable, Sendable { let suggestions: [String] }
        do {
          let reply: Reply = try await store.post("/profile",
            ["action": "suggest", "field": field.rawValue, "name": name])
          try Task.checkCancellation()
          let values = request.draft.choices(reply.suggestions, for: field)
          if values.isEmpty {
            failure = "There are no new suggestions for this interest."
          } else {
            selected = Set(values.prefix(remaining))
            results = values
          }
        } catch {
          if !Task.isCancelled { failure = error.localizedDescription }
        }
      }
    }.tint(Color.listenAccent)
  }
}

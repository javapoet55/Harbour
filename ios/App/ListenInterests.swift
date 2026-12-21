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
                Image(systemName: "newspaper.fill").foregroundStyle(.indigo)
                  .frame(width: 40, height: 40).background(Color.indigo.opacity(0.1), in: Circle())
                VStack(alignment: .leading, spacing: 4) {
                  Text(ListenCatalog.label(item.id)).font(.headline).foregroundStyle(.primary)
                  Text(summary(item)).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                }
                Spacer()
                Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(.secondary)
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
                .background(LinearGradient(colors: [.indigo, Color(red: 0.36, green: 0.18, blue: 0.78)],
                  startPoint: .leading, endPoint: .trailing), in: Capsule())
            }.buttonStyle(.plain).accessibilityIdentifier("interest.add")
          }
        } header: {
          HStack {
            Text("Custom interests").font(.headline)
            Spacer()
            Text("\(interests.count) of \(ListenInterest.limit)").font(.subheadline.bold()).monospacedDigit()
              .foregroundStyle(.indigo).padding(.horizontal, 10).padding(.vertical, 4)
              .background(Color.indigo.opacity(0.1), in: Capsule())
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
                  .font(.title2).foregroundStyle(selected ? Color.indigo : Color.secondary.opacity(0.6))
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
        InterestEditor(item: item, others: interests.filter { $0.id != item.id }.map(\.id)) { updated in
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
    }.tint(.indigo)
  }

  private func summary(_ item: ListenInterest) -> String {
    let sites = item.urls.map { String($0.dropFirst(8)) }
    return item.hasFilters ? (sites + item.keywords).joined(separator: " · ") : "All sources · Add websites or keywords"
  }
}

private struct InterestEditor: View {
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
  @FocusState private var focused: Bool

  init(item: ListenInterest, others: [String], apply: @escaping (ListenInterest) -> Void,
       remove: @escaping () -> Void) {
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
        Section("Interest name") {
          TextField("e.g. Space exploration", text: $name)
            .accessibilityIdentifier("interest.name")
        }
        Section {
          TextField("nasa.gov\nspace.com", text: $websites, axis: .vertical)
            .lineLimit(2...6).keyboardType(.URL).textInputAutocapitalization(.never)
            .autocorrectionDisabled().accessibilityLabel("Website URLs").accessibilityIdentifier("interest.urls")
        } header: {
          Label("Websites", systemImage: "link")
        } footer: {
          Text("Up to 5 public sites or sections, one per line. Leave blank to search across trusted sources. Include youtube.com for YouTube videos when limiting sites.")
        }
        Section {
          TextField("Lunar lander, Artemis", text: $terms, axis: .vertical).lineLimit(2...5)
            .accessibilityLabel("Keywords").accessibilityIdentifier("interest.keywords")
        } header: {
          Label("Keywords", systemImage: "number")
        } footer: {
          Text("Up to 10 phrases, separated by commas. Headlines must match at least one.")
        }
        if !item.id.isEmpty {
          Button("Remove interest", role: .destructive) { confirm = true }
            .accessibilityIdentifier("interest.remove")
            .confirmationDialog("Remove this interest and its sources?", isPresented: $confirm, titleVisibility: .visible) {
              Button("Remove interest", role: .destructive) { remove(); dismiss() }
            }
        }
      }
      .focused($focused)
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
          Button("Hide keyboard", systemImage: "keyboard.chevron.compact.down") { focused = false }
        }
      }
      .alert("Check your interest", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
        Button("OK") { error = nil }
      } message: { Text(error ?? "") }
    }
  }
}

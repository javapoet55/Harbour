import SwiftUI

enum TripPanel: String, Identifiable {
  case cart = "In store"
  case family = "Family"
  case again = "Buy again"
  case recipe = "Recipes"
  case budget = "Budget & cart"
  var id: String { rawValue }
}
struct TripHistory: Decodable, Sendable {
  var suggestions: [GroceryItem] = []
  var estimates: [String: Int] = [:]
  var spending = 0
  var savings: Int?
  var deals: [String: Int]?
  var prices: [String: Int] { estimates.merging(deals ?? [:]) { _, deal in deal } }
}
struct FamilyCommand: Encodable {
  var action: String
  var email: String?
  var role: String?
  var target: String?
  var alerts: Bool?
}
extension ShoppingStore {
  @discardableResult
  func family(_ id: String, _ command: FamilyCommand) async throws -> String? {
    let body = ShoppingEnvelope(operation: "family", id: id, revision: nil, input: command)
    let result: ShoppingResult = try await api.request(
      "/api/shopping", method: "POST", body: JSONEncoder().encode(body))
    await refresh()
    return result.invitationEmail
  }
}
struct ShoppingInvitations: View {
  @ObservedObject var store: ShoppingStore
  var body: some View {
    ForEach(store.invites) { invite in
      VStack(alignment: .leading) {
        Text("\(invite.name) invited you to \(invite.title)").font(.headline)
        Text(invite.role == "edit" ? "Can edit" : "View only").foregroundStyle(.secondary)
        HStack {
          ForEach(["Accept", "Decline"], id: \.self) { title in
            Button(title) {
              Task {
                do { try await store.family(invite.id, .init(action: title.lowercased())) } catch {
                  store.error = error.localizedDescription
                }
              }
            }
          }
        }.buttonStyle(.bordered)
      }
    }
  }
}
private func money(_ cents: Int) -> String {
  (Double(cents) / 100).formatted(.currency(code: "USD"))
}
struct TripSummary: View {
  let list: GroceryList
  let history: TripHistory
  var compact = false
  @Environment(\.dynamicTypeSize) private var textSize
  var body: some View {
    let totals = CartTotals(items: list.items, estimates: history.prices)
    VStack(alignment: .leading, spacing: compact ? 3 : 7) {
      HStack {
        Text("Estimated total")
        Spacer()
        Text(money(totals.total) + (list.budgetCents.map { " / " + money($0) } ?? ""))
        Image(systemName: "chevron.right").font(.caption)
      }.font(.headline)
      if let budget = list.budgetCents, budget > 0 {
        ProgressView(value: min(1, Double(totals.total) / Double(budget))).tint(
          totals.total > budget ? .orange : .nexdoIndigo)
        Text(
          money(abs(budget - totals.total))
            + (totals.total > budget ? " over budget" : " under budget")
        ).font(.subheadline)
      }
      Text("In cart \(money(totals.cart))  ·  Left \(money(totals.left))").font(.subheadline)
      if totals.missing + totals.estimated > 0 {
        let details = "\(totals.missing) unpriced excluded · \(totals.estimated) estimated from history or offers"
        Text(compact ? "\(totals.missing) unpriced · \(totals.estimated) estimated" : details)
          .font(.caption).foregroundStyle(.secondary)
          .lineLimit(compact && !textSize.isAccessibilitySize ? 1 : nil)
          .minimumScaleFactor(0.85)
          .accessibilityLabel(details)
      }
    }.padding(.horizontal, 14).padding(.vertical, compact ? 8 : 14).background(
      Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18))
  }
}
private struct TripWatch: Decodable, Sendable {
  var list: GroceryList?
  var removed: Bool?
}
private struct RecipePreview: Decodable, Sendable {
  let items: [GroceryItem]
  let alreadyListed: [String]?
}
private struct RecipeRequest: Encodable {
  let dietary: String, cuisine: String
  let prompt: String, servings: Int, listName: String, itemNames: [String], consent: Bool
}
private struct CartPatch: Codable, Equatable, Sendable {
  let id: String, name: String, size: String, brand: String?, barcode: String?, original: String
  var checked: Bool, newQuantity: String
  var checkChanged = false
}
struct TripTools: View {
  @ObservedObject var store: ShoppingStore
  @Binding var list: GroceryList
  @Binding var panel: TripPanel?
  @Binding var history: TripHistory
  @Binding var hasPending: Bool
  var account: String?
  var blocked: Bool
  var save: (GroceryList) -> Void
  var complete: () -> Void
  var share: () -> Void
  var removed: () -> Void
  @Environment(\.scenePhase) private var phase
  @State private var message = ""
  @State private var offline = false
  @State private var retry = 0
  @State private var pending: [CartPatch] = []
  @State private var ready = false
  @State private var finishAfterDismiss = false
  @State private var discard = false
  @State private var order = GroceryItem.categories
  @State private var input = ""
  @State private var budget = ""
  @State private var prices: [String: String] = [:]
  @State private var servings = 4
  @State private var selected = Set<String>()
  @State private var rows: [GroceryItem] = []
  @State private var dietary = ""
  @State private var cuisine = ""
  @State private var listed: [String] = []
  @State private var scale = RecipeScale()
  @State private var showRecipeInfo = false
  @State private var recipeSession = UUID()
  @State private var voice = false
  @State private var shareAfterDismiss = false
  @State private var invitationStatus = ""
  @State private var busy = false
  @State private var edit = true
  @State private var base = 0
  @State private var notice = ""
  private var owner: Bool { list.role == nil || list.role == "owner" }
  private var editable: Bool { list.role != "view" && list.completedAt == nil }
  private var orderKey: String {
    "aisles." + (account ?? "") + "." + (list.storePlaceId ?? list.storeName ?? list.id)
  }
  private var file: URL {
    URL.applicationSupportDirectory.appendingPathComponent(
      "cart-" + (account ?? "") + "-" + list.id + ".json")
  }
  private var shown: GroceryList {
    var next = list
    for index in next.items.indices {
      if let p = pending.first(where: { $0.id == next.items[index].id }) {
        next.items[index].checked = p.checked
        next.items[index].quantity = p.newQuantity
      }
    }
    return next
  }
  private var syncID: String {
    "\(phase)-\(blocked)-\(store.busy)-\(retry)-\(list.revision)-\(panel == .cart)-\(ready)"
  }
  var body: some View {
    VStack(alignment: .leading) {
      Button {
        panel = .budget
      } label: {
        TripSummary(list: shown, history: history, compact: true)
      }.buttonStyle(.plain)
      if !notice.isEmpty { Button(notice + "  ×") { notice = "" } }
      if offline || list.offline == true {
        Button("Offline · Retry sync") { retry += 1 }.tint(.orange)
      }
      if hasPending { Button("\(pending.count) pending · Resume shopping") { panel = .cart } }
      let due = history.suggestions.filter { $0.due == true }.count
      if due > 0 && editable { Button("\(due) staples due · Buy again") { panel = .again } }
    }.buttonStyle(.borderless)
      .task(id: account) {
        guard account != nil, !ready else { return }
        if let data = try? Data(contentsOf: file),
          let edits = try? JSONDecoder().decode([CartPatch].self, from: data), !edits.isEmpty
        {
          pending = edits
          hasPending = true
          panel = .cart
        }
        order = UserDefaults.standard.stringArray(forKey: orderKey) ?? GroceryItem.categories
        ready = true
      }
      .task(id: syncID) {
        if panel != .cart { await syncLoop() }
      }
      .task(id: list.items.map { $0.id + ($0.chosenOffer?.id ?? "") }) { await loadHistory() }
      .fullScreenCover(isPresented: Binding(
        get: { panel == .cart }, set: { if !$0 && panel == .cart { panel = nil } }
      ), onDismiss: {
        if finishAfterDismiss { finishAfterDismiss = false; complete() }
      }) {
        cart
          .task(id: syncID) { if panel == .cart { await syncLoop() } }
          .task(id: "\(list.id)-\(list.revision)-\(list.needsPhotos)-\(list.offline == true)") {
            guard list.needsPhotos else { return }
            let id = list.id
            let photos = await store.loadPhotos(id)
            if !Task.isCancelled, list.id == id { list = list.withPhotos(photos) }
          }
      }
      .sheet(item: Binding<TripPanel?>(
        get: { panel == .cart ? nil : panel }, set: { if panel != .cart { panel = $0 } }
      ), onDismiss: {
        if shareAfterDismiss {
          shareAfterDismiss = false
          share()
        }
      }) { kind in
        NavigationStack {
          Form {
            if !message.isEmpty { Text(message).foregroundStyle(.red) }
            switch kind {
            case .cart: EmptyView()
            case .family: family
            case .budget: budgetForm
            case .again, .recipe: review(kind)
            }
          }.navigationTitle(kind.rawValue).navigationBarTitleDisplayMode(.inline)
            .toolbar {
              ToolbarItem(placement: .cancellationAction) { Button("Close") { panel = nil } }
            }
        }.onAppear {
          input = ""
          invitationStatus = ""
          message = ""
          recipeSession = UUID()
          dietary = ""
          cuisine = ""
          listed = []
          base = list.revision
          budget = list.budgetCents.map { String(Double($0) / 100) } ?? ""
          prices = Dictionary(
            uniqueKeysWithValues: list.items.map {
              ($0.id, $0.priceCents.map { String(Double($0) / 100) } ?? "")
            })
          rows = kind == .again ? history.suggestions : []
          selected = Set(rows.filter { $0.due == true }.map(\.id))
        }
      }
  }
  private func loadHistory() async {
    let body = ShoppingEnvelope(
      operation: "insights", id: list.id, revision: nil, input: [String: String]())
    do {
      let data: TripHistory = try await store.api.request(
        "/api/shopping", method: "POST", body: JSONEncoder().encode(body))
      if !Task.isCancelled {
        history = data
        if panel == .again && rows.isEmpty {
          rows = data.suggestions
          selected = Set(rows.filter { $0.due == true }.map(\.id))
        }
      }
    } catch { if panel == .again { message = error.localizedDescription } }
  }
  // A full-screen presentation can suspend the presenting view's tasks.
  // Only the visible view owns the sync loop.
  private func syncLoop() async {
    guard ready, phase == .active, !store.busy, !blocked else { return }
    if !pending.isEmpty { try? await Task.sleep(for: .milliseconds(350)) }
    while !Task.isCancelled {
      await poll()
      try? await Task.sleep(for: .seconds(panel == .cart ? 4 : 12))
    }
  }
  private func poll() async {
    let original = list.revision
    do {
      let response: TripWatch
      if pending.isEmpty {
        let revision = list.members == nil || list.offline == true ? -1 : original
        response = try await store.api.request(
          "/api/shopping?watch=\(list.id)&revision=\(revision)")
      } else {
        let body = ShoppingEnvelope(operation: "cart", id: list.id, revision: nil, input: pending)
        response = try await store.api.request(
          "/api/shopping", method: "POST", body: JSONEncoder().encode(body))
      }
      guard !Task.isCancelled, original == list.revision, !store.busy else { return }
      offline = false
      if response.removed == true {
        panel = nil
        await store.refresh()
        removed()
        return
      }
      if let next = response.list {
        if next.alerts == true, let change = next.changes?.first, change.revision > original,
          change.message.hasPrefix("added ")
        {
          notice = change.actor + " " + change.message
        }
        let cartUpdate = !pending.isEmpty
        if cartUpdate {
          message = ""
          persist([])
        }
        list = cartUpdate || (original == next.revision && list.offline != true) ? next.withPhotos(list.photos) : next
        store.lists = GroceryList.placed(list, in: store.lists)
        store.persistTrips()
      }
    } catch {
      guard !Task.isCancelled else { return }
      offline = error is URLError
      if case APIError.server(403, _) = error {
        persist([])
        panel = nil
        await store.refresh()
        removed()
        return
      }
      if !offline { message = error.localizedDescription }
    }
  }
  private func persist(_ edits: [CartPatch]) {
    do {
      try FileManager.default.createDirectory(
        at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
      try JSONEncoder().encode(edits).write(to: file, options: [.atomic, .completeFileProtection])
      pending = edits
      hasPending = !edits.isEmpty
      retry += 1
    } catch { message = "Could not save offline edits." }
  }
  private func change(_ item: GroceryItem, quantity: String? = nil) {
    var p =
      pending.first { $0.id == item.id }
      ?? CartPatch(
        id: item.id, name: item.name, size: item.size, brand: item.brand, barcode: item.barcode,
        original: item.quantity, checked: item.checked, newQuantity: item.quantity)
    if let quantity {
      p.newQuantity = quantity
    } else {
      p.checked.toggle()
      p.checkChanged = true
    }
    persist(pending.filter { $0.id != item.id } + [p])
  }
  private var cart: some View {
    InStoreView(
      list: shown, history: history, order: order, editable: ready && editable,
      owner: owner, canFinish: ready && !hasPending && !offline && list.offline != true && !blocked,
      close: { panel = nil }, finish: { finishAfterDismiss = true; panel = nil },
      moveFirst: { category in
        order = [category] + order.filter { $0 != category }
        UserDefaults.standard.set(order, forKey: orderKey)
      }, change: change
    ) {
      if !message.isEmpty { Text(message).foregroundStyle(.red) }
      if offline || list.offline == true || hasPending {
        Button("\(offline || list.offline == true ? "Offline · " : "")\(pending.count) pending · Retry") {
          retry += 1
        }.tint(.orange)
      }
      if hasPending && !message.isEmpty {
        Button("Discard pending edits", role: .destructive) { discard = true }.confirmationDialog(
          "Discard cart edits?", isPresented: $discard
        ) {
          Button("Discard", role: .destructive) {
            persist([])
            message = ""
          }
        }
      }
    }
  }
  private func command(_ value: FamilyCommand) {
    run {
      invitationStatus = ""
      let delivery = try await store.family(list.id, value)
      if value.action == "invite" {
        switch delivery {
        case "sent": invitationStatus = "Invitation sent by email and available in My Lists."
        case "limited": invitationStatus = "Invitation in My Lists. Email limit reached. Try again later."
        case "unavailable": invitationStatus = "Invitation in My Lists. Email could not be sent. Try again later."
        default: invitationStatus = "Invitation available in My Lists."
        }
      }
      if let current = store.lists.first(where: { $0.id == list.id }) { list = current }
      input = ""
      retry += 1
    }
  }
  @ViewBuilder private var family: some View {
    if owner {
      Section("Invite a NexDo member") {
        TextField("Verified email", text: $input).keyboardType(.emailAddress).autocorrectionDisabled().disabled(busy)
          .textInputAutocapitalization(.never)
        Toggle(edit ? "Can edit" : "View only", isOn: $edit)
        Text(
          "Invitations appear in My Lists. Editors can change items included in scheduled emails."
        ).font(.caption)
        Button("Send invitation") {
          command(.init(action: "invite", email: input.trimmingCharacters(in: .whitespacesAndNewlines), role: edit ? "edit" : "view"))
        }.disabled(input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy)
        if !invitationStatus.isEmpty { Text(invitationStatus).font(.callout) }
        Button("Share text or read-only link") {
          shareAfterDismiss = true
          panel = nil
        }
      }
    }
    Section("Members") {
      ForEach(list.members ?? []) { m in
        HStack {
          Text(String(m.name.prefix(1))).bold().frame(width: 34, height: 34).background(
            Color.nexdoIndigo.opacity(0.15), in: Circle())
          Text(m.name)
          Spacer()
          Text(
            (m.role == "owner" ? "Owner" : m.role == "edit" ? "Can edit" : "View only")
              + (m.accepted ? "" : " · Pending")
          ).font(.caption)
          if owner && m.role != "owner" {
            Menu {
              Button(m.role == "edit" ? "Make viewer" : "Make editor") {
                command(
                  .init(action: "role", role: m.role == "edit" ? "view" : "edit", target: m.id))
              }
              Button("Remove", role: .destructive) {
                command(.init(action: "remove", target: m.id))
              }
            } label: {
              Image(systemName: "ellipsis.circle")
            }
          }
        }
      }
      Toggle(
        "Alerts while this list is open",
        isOn: Binding(
          get: { list.alerts ?? true }, set: { command(.init(action: "alerts", alerts: $0)) }))
    }
    Section("Recent activity") {
      ForEach(list.changes ?? [], id: \.revision) { change in
        Text(change.actor + " " + change.message)
      }
    }
  }
  private func run(_ action: @escaping @MainActor () async throws -> Void) {
    guard !busy else { return }
    busy = true
    message = ""
    Task {
      defer { busy = false }
      do { try await action() } catch { message = error.localizedDescription }
    }
  }
  @ViewBuilder private var budgetForm: some View {
    TripSummary(list: list, history: history)
    Text("Recorded this month · " + money(history.spending))
    if let savings = history.savings, savings > 0 {
      Text("Potential savings · " + money(savings) + " (one per selected offer)").foregroundStyle(
        .green)
    }
    TextField("Trip budget ($)", text: $budget).keyboardType(.decimalPad).disabled(!owner)
    Section("Unit prices ($)") {
      ForEach(list.items) { item in
        HStack {
          Text(item.name + " × " + item.quantity)
          Spacer()
          TextField(
            history.prices[item.id].map { "~" + money($0) } ?? "Add price",
            text: Binding(get: { prices[item.id] ?? "" }, set: { prices[item.id] = $0 })
          ).keyboardType(.decimalPad).multilineTextAlignment(.trailing).frame(width: 110).disabled(
            !editable)
        }
      }
    }
    if editable { Button("Save prices") { savePrices() }.disabled(offline || list.offline == true) }
  }
  private func savePrices() {
    guard base == list.revision else {
      message = "List changed. Reopen to review."
      return
    }
    func cents(_ text: String) -> Int? {
      guard let value = Double(text), value.isFinite, value >= 0, value < 1_000_000,
        abs(value * 100 - (value * 100).rounded()) < 0.00001
      else { return nil }
      return Int((value * 100).rounded())
    }
    var next = list
    guard budget.isEmpty || (cents(budget) ?? 0) > 0 else {
      message = "Check your budget."
      return
    }
    next.budgetCents = cents(budget)
    for index in next.items.indices {
      let text = prices[next.items[index].id] ?? ""
      guard text.isEmpty || cents(text) != nil else {
        message = "Check unit prices."
        return
      }
      next.items[index].priceCents = cents(text)
    }
    panel = nil
    save(next)
  }
  @ViewBuilder private func review(_ kind: TripPanel) -> some View {
    if kind == .recipe {
      Section {
        TextField("Dish name, recipe text or public URL", text: $input, axis: .vertical).lineLimit(
          1...5)
        Stepper("\(servings) servings", value: $servings, in: 1...12)
        Button("Dictate", systemImage: "mic") { voice = true }
          .sheet(isPresented: $voice) {
            ShoppingVoiceView(store: store) { items in
              input = items.map(\.name).joined(separator: ", ")
            }
          }
        TextField("Cuisine or region (optional)", text: $cuisine)
        TextField("Dietary preferences (optional)", text: $dietary)
        if busy {
          ProgressView("Generating ingredients…")
        } else {
          HStack {
            Button("Generate ingredients") { recipe() }
              .fontWeight(.bold)
              .disabled(input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Spacer()
            Button {
              showRecipeInfo = true
            } label: {
              Image(systemName: "info.circle")
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
            }
            .accessibilityLabel("How recipe sharing works")
            .alert("Recipe sharing", isPresented: $showRecipeInfo) {
              Button("OK", role: .cancel) {}
            } message: {
              Text("Generate ingredients shares your dish, recipe or link, servings and preferences with OpenAI for this request only. Review the ingredients before adding them to your list.")
            }
          }
          .buttonStyle(.borderless)
        }
      }
      .disabled(busy)
      .onChange(of: [input, cuisine, dietary]) {
        rows = []
        listed = []
        selected = []
        message = ""
      }.onChange(of: servings) {
        for index in rows.indices {
          if let updated = scale.quantity(id: rows[index].id, servings: servings) {
            rows[index].quantity = updated
          }
        }
      }
      if !listed.isEmpty {
        Text("Already on your list: " + listed.joined(separator: ", "))
      }
      if !rows.isEmpty {
        Text("Review ingredients · Check labels for allergens. Numeric quantities scale with servings.")
          .font(.footnote)
      }
    } else {
      Button("Due only") { selected = Set(rows.filter { $0.due == true }.map(\.id)) }
      if rows.isEmpty { Text("No new items from completed trips.") }
    }
    if !rows.isEmpty {
      Button(selected.count == rows.count ? "Clear all" : "Select all") {
        selected = selected.count == rows.count ? [] : Set(rows.map(\.id))
      }
      ForEach($rows) { $row in
        HStack {
          Button {
            if selected.contains(row.id) {
              selected.remove(row.id)
            } else {
              selected.insert(row.id)
            }
          } label: {
            HStack {
              Image(systemName: selected.contains(row.id) ? "checkmark.circle.fill" : "circle")
              VStack(alignment: .leading) {
                Text([row.brand, row.name, row.size].compactMap { $0 }.joined(separator: " ")).font(
                  .headline)
                if let days = row.days {
                  Text("\(days) days ago" + (row.interval.map { " · every \($0) days" } ?? ""))
                    .font(.caption)
                } else {
                  Text(selected.contains(row.id) ? "Tap if you have it" : "Have it").font(.caption)
                }
              }
            }
          }.buttonStyle(.plain)
          Spacer()
          TextField("Qty", text: Binding(
            get: { row.quantity },
            set: { value in
              row.quantity = value
              if kind == .recipe { scale.record(id: row.id, quantity: value, servings: servings) }
            })).multilineTextAlignment(.trailing).frame(width: 70)
        }
      }
      Button("Add \(selected.count) to list") {
        guard base == list.revision else {
          message = "List changed. Reopen to review."
          return
        }
        var next = list
        next.items += rows.filter { selected.contains($0.id) }
        guard next.items.count <= 300,
          rows.filter({ selected.contains($0.id) }).allSatisfy({ !$0.quantity.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && $0.quantity.count <= 40 })
        else {
          message = "Check quantities and the 300 item limit."
          return
        }
        panel = nil
        save(next)
      }.disabled(selected.isEmpty || busy || offline || list.offline == true)
    }
  }
  private func recipe() {
    let session = recipeSession
    let body = RecipeRequest(
      dietary: dietary, cuisine: cuisine, prompt: input, servings: servings, listName: list.title,
      itemNames: list.items.map(\.name), consent: true)
    run {
      let result: RecipePreview = try await store.api.request(
        "/api/shopping/recommendations", method: "POST", body: JSONEncoder().encode(body))
      guard session == recipeSession, panel == .recipe, body.prompt == input,
            body.servings == servings, body.dietary == dietary, body.cuisine == cuisine else { return }
      listed = result.alreadyListed ?? []
      rows = result.items
      scale = RecipeScale()
      for item in rows {
        scale.record(id: item.id, quantity: item.quantity, servings: servings)
      }
      selected = Set(rows.map(\.id))
      if rows.isEmpty && listed.isEmpty { message = "No ingredients found. Try another dish or recipe." }
    }
  }
}

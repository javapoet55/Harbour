import AVFoundation
import SwiftUI

@MainActor
private final class ListSearch: ObservableObject {
  @Published var query = ""
  @Published var error = ""
  @Published private(set) var listening = false
  private let input = DeviceTaskSpeechInput(shopping: true)
  private var session = UUID()
  private var timeout: Task<Void, Never>?

  func stop(_ message: String = "") {
    session = UUID()
    timeout?.cancel()
    if listening { input.cancel() }
    listening = false
    error = message
  }

  func toggle(consent: Bool) {
    if listening {
      stop()
      return
    }
    guard consent else {
      stop("Enable shopping transcription in Settings or type your search.")
      return
    }
    error = ""
    listening = true
    let id = session
    timeout = Task { [weak self, input] in
      guard await AVAudioApplication.requestRecordPermission(), !Task.isCancelled,
        await input.authorize()
      else {
        if self?.session == id {
          self?.stop("Allow microphone and speech access or type your search.")
        }
        return
      }
      guard self?.session == id else { return }
      input.begin(preferPhone: true, shortAnswer: true) { [weak self] event in
        guard let self, self.session == id else { return }
        switch event {
        case .words(let text, let final):
          self.query = text.trimmingCharacters(
            in: .punctuationCharacters.union(.whitespacesAndNewlines))
          if final { self.stop() }
        case .speechEnded: self.input.endAudio()
        case .failed(let message): self.stop(message)
        case .unrecognized: self.stop("No speech recognized. Try again or type your search.")
        case .waitingForSound, .ready, .activity: break
        }
      }
      try? await Task.sleep(for: .seconds(15))
      if self?.session == id { self?.stop() }
    }
  }
}

private let emerald = Color(red: 0, green: 0.44, blue: 0.28)

struct InStoreView<Status: View>: View {
  let list: GroceryList
  let history: TripHistory
  let order: [String]
  let editable, owner, canFinish: Bool
  let close, finish: () -> Void
  let moveFirst: (String) -> Void
  let change: (GroceryItem, String?) -> Void
  @ViewBuilder let status: () -> Status
  @Environment(\.scenePhase) private var phase
  @Environment(\.colorScheme) private var scheme
  @ScaledMetric(relativeTo: .footnote) private var subtotalSize: CGFloat = 13 * 1.2
  @AppStorage("shopping.liveTranscriptionEnabled") private var consent = true
  @StateObject private var search = ListSearch()
  @State private var inCart = false
  @State private var awake = false
  @State private var priorIdle = false
  @State private var details = false
  @FocusState private var typing: Bool
  private var dark: Bool { scheme == .dark }
  private var green: Color { dark ? .mint : emerald }
  private var surface: Color { Color(uiColor: .secondarySystemGroupedBackground) }
  private var base: Color { dark ? .black : Color(red: 0.93, green: 0.945, blue: 0.96) }
  private var count: Int { list.items.filter(\.checked).count }
  private var matches: [GroceryItem] { list.items.matchingShoppingQuery(search.query) }

  var body: some View {
    VStack(spacing: 0) {
      navigation
      ScrollViewReader { proxy in
        ScrollView {
          LazyVStack(spacing: 12, pinnedViews: .sectionHeaders) {
            header
            Section {
              status()
              cards
            } header: {
              filters.id("search")
            }
          }.padding(.horizontal, 12).padding(.bottom, 14)
        }
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: typing) { _, active in
          if active { withAnimation { proxy.scrollTo("search", anchor: .top) } }
        }
        .onChange(of: inCart) { _, _ in proxy.scrollTo("search", anchor: .top) }
      }
      if owner && !typing {
        Button(action: finish) {
          Label("Complete shopping", systemImage: "cart").font(.title3.bold())
            .frame(maxWidth: .infinity, minHeight: 52).foregroundStyle(.white)
            .background(emerald, in: RoundedRectangle(cornerRadius: 20))
        }.disabled(!canFinish).opacity(canFinish ? 1 : 0.6)
          .padding(.horizontal, 14).padding(.vertical, 8).background(surface)
      }
    }
    .background(
      LinearGradient(
        colors: [dark ? emerald.opacity(0.45) : Color(red: 0.77, green: 0.98, blue: 0.89), base],
        startPoint: .top, endPoint: UnitPoint(x: 0.5, y: 0.33)
      ).ignoresSafeArea()
    )
    .onAppear { priorIdle = UIApplication.shared.isIdleTimerDisabled }
    .onChange(of: awake) { _, value in UIApplication.shared.isIdleTimerDisabled = priorIdle || value
    }
    .onChange(of: phase) { _, value in if value == .background { search.stop() } }
    .onDisappear {
      search.stop()
      UIApplication.shared.isIdleTimerDisabled = priorIdle
    }
    .onChange(of: search.query) { _, query in
      if query.isEmpty {
        inCart = false
      } else if !matches.contains(where: { $0.checked == inCart }), let match = matches.first {
        inCart = match.checked
      }
    }
    .sheet(isPresented: $details) {
      TripSummary(list: list, history: history).padding().presentationDetents([.medium])
        .presentationDragIndicator(.visible)
    }
  }

  private var navigation: some View {
    HStack {
      Button("Close", action: close).padding(.horizontal, 16).frame(minHeight: 40)
        .background(surface.opacity(0.75), in: Capsule())
      Spacer()
      Menu {
        Toggle("Keep screen awake", systemImage: "sun.max", isOn: $awake)
        Button("Price details", systemImage: "receipt") {
          search.stop()
          details = true
        }
      } label: {
        Image(systemName: "ellipsis").frame(width: 50, height: 40)
          .background(surface.opacity(0.75), in: Capsule())
      }.accessibilityLabel("More options")
    }.font(.headline).foregroundStyle(green).padding(.horizontal, 19).padding(.vertical, 5)
  }

  private var header: some View {
    let progress = Double(count) / Double(max(1, list.items.count))
    let totals = CartTotals(items: list.items, estimates: [:])
    return HStack(alignment: .bottom, spacing: 0) {
      VStack(alignment: .leading, spacing: 9) {
        Text("In store").font(.system(size: 43, weight: .bold)).tracking(-1.5)
        Text("\(count) of \(list.items.count) in cart").font(.title3.bold())
        HStack(spacing: 6) {
          GeometryReader { geo in
            Capsule().fill(green.opacity(0.22))
              .overlay(alignment: .leading) {
                Capsule().fill(emerald).frame(width: geo.size.width * progress)
              }
          }.frame(height: 9)
          Text(progress, format: .percent.precision(.fractionLength(0))).font(.subheadline.bold())
        }.foregroundStyle(green)
        Button {
          search.stop()
          details = true
        } label: {
          HStack(spacing: 4) {
            let amount = (Double(totals.total) / 100).formatted(.currency(code: "USD"))
            Text("Subtotal \(amount)")
              .font(.system(size: subtotalSize, weight: .medium))
            Image(systemName: "chevron.right").font(.caption2.bold())
          }.foregroundStyle(green)
        }
      }.lineLimit(1).minimumScaleFactor(0.7).padding(.leading, 9)
      Image("instore-bag").resizable().scaledToFit()
        .containerRelativeFrame(.horizontal) { width, _ in min(168, width * 0.385) }
        .accessibilityHidden(true)
    }.frame(minHeight: 150, alignment: .bottom)
  }

  private var filters: some View {
    let results = matches
    let checked = results.filter(\.checked).count
    return VStack(spacing: 18) {
      HStack(spacing: 10) {
        Image(systemName: "magnifyingglass").font(.title3)
        TextField(
          "Search your list",
          text: Binding(
            get: { search.query },
            set: {
              search.stop()
              search.query = $0
            })
        )
        .focused($typing).foregroundStyle(Color.primary).submitLabel(.search)
        .autocorrectionDisabled()
        if !search.query.isEmpty {
          Button {
            search.stop()
            search.query = ""
          } label: {
            Image(systemName: "xmark.circle.fill")
          }
          .accessibilityLabel("Clear search")
        }
        Button {
          typing = false
          search.toggle(consent: consent)
        } label: {
          Image(systemName: search.listening ? "stop.circle.fill" : "mic").font(.title3)
            .foregroundStyle(search.listening ? green : .secondary).frame(width: 44, height: 46)
        }.accessibilityLabel(search.listening ? "Stop listening" : "Search by voice")
      }.foregroundStyle(.secondary).padding(.leading, 16).padding(.trailing, 4)
        .background(surface, in: Capsule()).shadow(color: .black.opacity(0.04), radius: 6, y: 4)
      if !search.error.isEmpty { Text(search.error).font(.footnote) }
      HStack(spacing: 0) {
        tab("To get (\(results.count - checked))", false)
        tab("In cart (\(checked))", true)
      }.padding(4).overlay(Capsule().stroke(surface, lineWidth: 2))
    }.padding(.horizontal, 4).padding(.vertical, 6).background(base.opacity(0.94))
  }

  private func tab(_ label: String, _ selected: Bool) -> some View {
    Button {
      inCart = selected
      typing = false
    } label: {
      Text(label).font(.headline).foregroundStyle(inCart == selected ? Color.white : .primary)
        .frame(maxWidth: .infinity, minHeight: 38).background(
          inCart == selected ? emerald : .clear, in: Capsule())
    }.accessibilityAddTraits(inCart == selected ? .isSelected : [])
  }

  @ViewBuilder private var cards: some View {
    let groups = Dictionary(grouping: matches.filter { $0.checked == inCart }, by: \.category)
    let categories =
      GroceryItem.categoryOptions(list.items, startingWith: order).filter { groups[$0] != nil }
    if categories.isEmpty {
      Text(
        search.query.isEmpty
          ? (inCart ? "Your cart is empty" : "All items in cart") : "No matching items"
      )
      .foregroundStyle(.secondary).padding()
    }
    ForEach(categories, id: \.self) { category in
      VStack(spacing: 0) {
        HStack {
          Group {
            if category == "Meat & Seafood" || category == "Other" {
              Image(category == "Other" ? "instore-bulb" : "instore-meat")
                .resizable().scaledToFit().frame(width: 27, height: 27)
            } else {
              Image(systemName: aisleIcon(category)).font(.title2)
            }
          }.foregroundStyle(green)
            .frame(width: 42, height: 40).background(
              green.opacity(0.1), in: RoundedRectangle(cornerRadius: 14))
          Text(category).font(.headline)
          Spacer()
          Button {
            moveFirst(category)
          } label: {
            Label("Move first", systemImage: "arrow.up").font(.subheadline.weight(.medium))
              .foregroundStyle(green)
          }.accessibilityLabel("Move \(category) first")
        }.frame(minHeight: 57)
        ForEach(groups[category] ?? []) { item in
          Divider()
          row(item).disabled(!editable)
        }
      }.padding(.horizontal, 13).background(surface, in: RoundedRectangle(cornerRadius: 20))
    }
  }

  private func row(_ item: GroceryItem) -> some View {
    HStack(spacing: 4) {
      Button {
        change(item, nil)
      } label: {
        HStack(spacing: 7) {
          InStorePhoto(item: item).equatable()
          VStack(alignment: .leading, spacing: 5) {
            Text(item.name).font(.headline)
            Text(item.amountLabel).font(.subheadline).foregroundStyle(.secondary)
          }.frame(maxWidth: .infinity, alignment: .leading)
        }.contentShape(Rectangle())
      }.buttonStyle(.plain).accessibilityValue(item.checked ? "In cart" : "Needed")
      if editable, let n = Int(item.quantity), (1...10000).contains(n) {
        HStack(spacing: 0) {
          quantityButton(item, n, -1)
          Divider().frame(height: 20)
          quantityButton(item, n, 1)
        }.background(Capsule().fill(Color.secondary.opacity(0.12)).frame(height: 32))
      }
      Button {
        change(item, nil)
      } label: {
        Image(systemName: item.checked ? "checkmark.square.fill" : "square")
          .font(.system(size: 31)).foregroundStyle(green).frame(width: 44, height: 44)
      }.accessibilityLabel((item.checked ? "Remove from cart " : "Add to cart ") + item.name)
    }.frame(minHeight: 84).padding(.vertical, 2)
  }

  private func quantityButton(_ item: GroceryItem, _ n: Int, _ delta: Int) -> some View {
    Button {
      change(item, String(n + delta))
    } label: {
      Image(systemName: delta < 0 ? "minus" : "plus").foregroundStyle(Color.primary).frame(
        width: 44, height: 44)
    }.disabled(!(1...10000).contains(n + delta)).accessibilityLabel(
      (delta < 0 ? "Decrease " : "Increase ") + item.name)
  }

  private func aisleIcon(_ category: String) -> String {
    switch category {
    case "Produce": "leaf"
    case "Dairy & Eggs": "water"
    case "Bakery": "birthday.cake"
    case "Frozen": "snowflake"
    case "Drinks": "cup.and.saucer"
    case "Household": "house"
    default: "basket"
    }
  }
}

private struct InStorePhoto: View, Equatable {
  let item: GroceryItem
  private var asset: String? {
    let name = item.name.lowercased()
    if name.contains("chicken thigh") { return "instore-chicken" }
    if name.contains("garlic") { return "instore-garlic" }
    return GroceryArtwork(item: item).asset
  }
  var body: some View {
    Group {
      if let encoded = item.imageData, let data = Data(base64Encoded: encoded),
        let photo = UIImage(data: data)
      {
        Image(uiImage: photo).resizable().scaledToFit()
      } else if let asset {
        Image(asset).resizable().scaledToFit()
      } else {
        Image(systemName: "basket").font(.title).foregroundStyle(emerald)
          .frame(width: 60, height: 60).background(
            emerald.opacity(0.08), in: RoundedRectangle(cornerRadius: 14))
      }
    }.frame(width: Int(item.quantity) == nil ? 90 : 70, height: 72)
      .clipShape(RoundedRectangle(cornerRadius: 10)).accessibilityHidden(true)
  }
}

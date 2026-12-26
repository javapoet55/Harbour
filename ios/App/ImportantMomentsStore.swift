import SwiftUI
import UserNotifications
import AuthenticationServices

struct MomentsSnapshot: Decodable, Sendable {
    struct Account: Decodable, Sendable { let email, status: String }
    let moments: [ImportantMoment]
    let emailAccount: Account?
    let emailConfigured, automaticEmailEnabled: Bool
}
struct MomentEnvelope<T: Encodable>: Encodable { let operation: String; var input: T?; var id: String? }
struct MomentOK: Decodable, Sendable {}
@MainActor final class MomentNotificationRoute: ObservableObject {
    static let shared = MomentNotificationRoute()
    @Published var pending: String?
    /// Counts remote notifications that arrive while the app is open.
    @Published var pushes = 0
    var owner: String?
    func receive(_ id: String, owner: String) { self.owner = owner; pending = id }
}
@MainActor final class ImportantMomentsStore: ObservableObject {
    @Published private(set) var scheduleRevision = 0
    @Published var snapshot: MomentsSnapshot? { didSet { scheduleRevision += 1 } }
    @Published var error: String?
    @Published var loading = false
    @Published var busy = false
    @Published var lastSynced: Date?
    @Published var reminderAuthorization: UNAuthorizationStatus = .notDetermined
    @Published var reminderStatusLoaded = false
    @Published var enablingReminders = false
    var reminderStatusText: String {
        guard reminderStatusLoaded else { return "Checking notification permission…" }
        switch reminderAuthorization {
        case .authorized: return "Wish reminders are enabled"
        case .provisional: return "Wish reminders are enabled quietly"
        case .ephemeral: return "Wish reminders are temporarily enabled"
        case .denied: return "Wish reminders are off in your phone's Settings"
        case .notDetermined: return "Allow notifications to enable wish reminders"
        @unknown default: return "Check notification permission in your phone's Settings"
        }
    }
    func updateReminderStatus() async {
        reminderAuthorization = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        reminderStatusLoaded = true
    }
    /// Request once, contextually on the Moments screen; never override a denial.
    func prepareDefaultReminders() async {
        await updateReminderStatus()
        if reminderAuthorization == .notDetermined { await enableWishReminders() }
    }
    func enableWishReminders() async {
        guard !enablingReminders else { return }
        enablingReminders = true
        defer { enablingReminders = false }
        do {
            try await authorizeNotifications()
            await replaceNotifications()
        } catch { self.error = error.localizedDescription }
    }
    @Published var route: ImportantMoment?
    @Published var showingNotificationInbox = false
    var routedPlanID: String?
    private let notificationAuthorization: (@Sendable () async throws -> Void)?
    private let api: APIClient
    private var owner: String?
    private var generation = UUID()
    init(api: APIClient, notificationAuthorization: (@Sendable () async throws -> Void)? = nil) { self.api = api; self.notificationAuthorization = notificationAuthorization }
    var moments: [ImportantMoment] { snapshot?.moments ?? [] }
    var plans: [WishDeliveryPlan] { moments.flatMap { $0.drafts.flatMap { $0.plans ?? [] } }.sorted { $0.date < $1.date } }
    var today: [ImportantMoment] { moments.filter { m in
        m.enabled && m.nextOccurrence == MomentDates.day(Date(), zone: m.timeZoneID) && (MomentDates.parseInstant(m.snoozedUntil ?? "") ?? .distantPast) <= Date() && !m.drafts.flatMap({$0.plans ?? []}).contains(where: { $0.status == "SENT" && MomentDates.day($0.date, zone: $0.timeZoneID) == m.nextOccurrence })
    } }
    func activate(_ userID: String?) async {
        let key = userID.map(TaskActionCoordinator.ownerKey)
        if owner != key { owner = key; generation = UUID(); snapshot = nil; route = nil; showingNotificationInbox = false; routedPlanID = nil; error = nil; lastSynced = nil; lastRefreshFailed = false; cardCache.removeAll(); await clearNotifications() }
        if key != nil { await refresh() }
    }
    private var lastRefreshFailed = false
    /// Called every minute while the app is open; reads only when something can have changed (see `MomentRefresh`).
    func refreshIfDue(now: Date = Date()) async {
        guard lastRefreshFailed || snapshot == nil || MomentRefresh.isDue(moments, lastRead: lastSynced, now: now) else { return }
        await refresh()
    }
    func refresh() async {
        guard owner != nil, !loading else { return }; let token = generation
        loading = true; defer { loading = false }
        let started = Date()
        await updateReminderStatus()
        do {
            let result: MomentsSnapshot = try await api.request("/api/moments", timeout: 20)
            guard token == generation else { return }; snapshot = result; lastSynced = started; error = nil; lastRefreshFailed = false
            await replaceNotifications()
            resolveRoute()
        } catch { if token == generation { lastRefreshFailed = true; self.error = "Couldn’t refresh Important Moments. \(error.localizedDescription)" } }
    }
    func resolveRoute() {
        let pending = MomentNotificationRoute.shared
        guard let id = pending.pending, let owner, pending.owner == owner else { return }
        // A foreground refresh or cold launch may still be loading. Never consume the tap early.
        guard snapshot != nil else { return }
        pending.pending = nil
        routedPlanID = id
        if let moment = moments.first(where: { $0.id == id || $0.drafts.contains { $0.plans?.contains { $0.id == id } == true } }) {
            route = moment
        } else {
            showingNotificationInbox = true
        }
    }
    func request<T: Encodable, R: Decodable & Sendable>(_ operation: String, _ input: T, id: String? = nil) async throws -> R {
        guard owner != nil else { throw APIError.signedOut }
        let token = generation
        let result: R = try await api.request("/api/moments", method: "POST", body: JSONEncoder().encode(MomentEnvelope(operation: operation, input: input, id: id)), timeout: operation == "greetingArtwork" ? 150 : 50)
        guard token == generation else { throw APIError.signedOut }
        return result
    }
    /// One live Manage Moment model per moment, so Manage Moment and every greeting card section edit the same
    /// wish instead of separate snapshots. Held weakly: once no screen shows it, the next one starts from fresh data.
    private final class WeakFestivalModel { weak var value: ManageFestivalModel?; init(_ value: ManageFestivalModel) { self.value = value } }
    private var festivalModels: [String: WeakFestivalModel] = [:]
    func festivalModel(for group: MomentDisplayGroup) -> ManageFestivalModel {
        if let live = group.moments.lazy.compactMap({ self.festivalModels[$0.id]?.value }).first { return live }
        let fresh = group.moments.map { moment in moments.first { $0.id == moment.id } ?? moment }
        let current = MomentDisplayGroup.groups(fresh).first { $0.moments.contains { $0.id == group.moments[0].id } } ?? group
        let model = ManageFestivalModel(group: current, store: self)
        festivalModels = festivalModels.filter { $0.value.value != nil }
        for moment in group.moments { festivalModels[moment.id] = WeakFestivalModel(model) }
        return model
    }
    // The saved greeting card that automatic emails include (PUT/GET/DELETE /api/moments/{id}/card).
    private let cardCache = GreetingCardCache()
    func uploadCard(momentIDs: [String], encode: @Sendable (GreetingCardEncoding) async throws -> Data) async throws {
        guard owner != nil else { throw APIError.signedOut }
        let token = generation
        _ = try await GreetingCardClient(api: api).upload(momentIDs: momentIDs, encode: encode)
        guard token == generation else { throw APIError.signedOut }
    }
    func deleteCard(momentIDs: [String]) async throws {
        guard owner != nil else { throw APIError.signedOut }
        let token = generation
        for id in momentIDs { try await GreetingCardClient(api: api).delete(momentID: id) }
        guard token == generation else { throw APIError.signedOut }
    }
    /// The moment's saved card image, from the cache when its sha256 is unchanged.
    func storedCard(for moment: ImportantMoment) async -> Data? {
        guard owner != nil, let card = moment.card else { return nil }
        let token = generation
        let data = try? await cardCache.image(for: card, momentID: moment.id, client: GreetingCardClient(api: api))
        return token == generation ? data : nil
    }
    func perform(_ action: () async throws -> Void) async {
        guard !busy else { return }; busy = true; error = nil; defer { busy = false }
        do { try await action(); await refresh() } catch { self.error = error.localizedDescription }
    }
    @discardableResult func save(_ input: MomentInput, id: String? = nil) async throws -> String {
        struct Saved: Decodable, Sendable { let moment: ImportantMoment }
        let result: Saved = try await request("save", input, id: id)
        // Publish the authoritative save result before any list refresh or notification work.
        var updated = moments.filter { $0.id != result.moment.id }
        updated.append(result.moment)
        snapshot = MomentsSnapshot(moments: updated, emailAccount: snapshot?.emailAccount,
            emailConfigured: snapshot?.emailConfigured ?? false,
            automaticEmailEnabled: snapshot?.automaticEmailEnabled ?? false)
        return result.moment.id
    }
    func planAction(_ plan: WishDeliveryPlan, action: String, date: Date? = nil, zone: String? = nil) async throws {
        var input = ["id":plan.id,"action":action]
        if let date { input["scheduledAtUTC"] = ISO8601DateFormatter().string(from: date) }; if let zone { input["timeZoneID"] = zone }
        let _: MomentOK = try await request("plan", input)
    }
    func visibility(_ moment: ImportantMoment, enabled: Bool, snooze: Bool = false) async throws {
        struct Input: Encodable { let id: String; let enabled: Bool; let snoozedUntil: String? }
        let _: MomentOK = try await request("visibility", Input(id: moment.id, enabled: enabled, snoozedUntil: snooze ? ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600)) : nil))
    }
    func deleteData() async throws { let _: MomentOK = try await api.request("/api/moments", method: "DELETE"); snapshot = nil; await clearNotifications() }
    func authorizeNotifications() async throws {
        if let notificationAuthorization {
            try await notificationAuthorization()
            reminderAuthorization = .authorized
            reminderStatusLoaded = true
            return
        }
        let center = UNUserNotificationCenter.current()
        await updateReminderStatus()
        if reminderAuthorization == .notDetermined {
            _ = try await center.requestAuthorization(options: [.alert, .sound])
            await updateReminderStatus()
        }
        guard [.authorized, .provisional, .ephemeral].contains(reminderAuthorization) else {
            throw TaskActionServiceError.notificationsDenied
        }
    }
    private static let notificationPrefix = "nexdo.moment."
    private func clearNotifications() async {
        let c = UNUserNotificationCenter.current()
        c.removePendingNotificationRequests(withIdentifiers: await c.pendingNotificationRequests().filter { $0.identifier.hasPrefix(Self.notificationPrefix) }.map(\.identifier))
        await clearDeliveredNotifications()
    }
    private func clearDeliveredNotifications() async {
        let c = UNUserNotificationCenter.current()
        let shown = await c.deliveredNotifications().filter { $0.request.identifier.hasPrefix(Self.notificationPrefix) }.map { $0.request.identifier }
        if !shown.isEmpty { c.removeDeliveredNotifications(withIdentifiers: shown) }
    }
    /// Makes the scheduled reminders match the moments. When they already do, nothing is scheduled again.
    private func replaceNotifications() async {
        guard let owner else { return }; let token = generation
        let center = UNUserNotificationCenter.current()
        await clearDeliveredNotifications()
        let pending = await center.pendingNotificationRequests()
        let scheduled = pending.filter { $0.identifier.hasPrefix(Self.notificationPrefix) }
        let authorization = await center.notificationSettings().authorizationStatus
        guard token == generation else { return }
        guard authorization == .authorized || authorization == .provisional else {
            if !scheduled.isEmpty { center.removePendingNotificationRequests(withIdentifiers: scheduled.map(\.identifier)) }
            return
        }
        // Reserve space for existing task reminders; iOS permits only 64 pending requests.
        let available = max(0, 60 - (pending.count - scheduled.count))
        let reminders = MomentReminder.upcoming(moments, now: Date())
        let wanted = reminders.prefix(available)
        // Fired reminders have already left the pending list.
        if wanted.map({ $0.signature(owner: owner) }).sorted() != scheduled.map({ $0.content.userInfo["momentReminder"] as? String ?? "" }).sorted() {
            if !scheduled.isEmpty { center.removePendingNotificationRequests(withIdentifiers: scheduled.map(\.identifier)) }
            for (index, item) in wanted.enumerated() {
                guard token == generation else { return }
                let content = UNMutableNotificationContent(); content.title = "Important Moment"; content.body = item.body; content.sound = .default
                content.userInfo = ["momentID": item.id, "momentOwner": owner, "momentReminder": item.signature(owner: owner)]
                do { try await center.add(UNNotificationRequest(identifier: Self.notificationPrefix + String(index), content: content, trigger: UNTimeIntervalNotificationTrigger(timeInterval: max(1,item.date.timeIntervalSinceNow), repeats: false))) }
                catch { self.error = "A wish reminder could not be scheduled. Enable notifications and refresh." }
            }
        }
        if reminders.count > available { error = "Only the next \(available) wish reminders fit on this device. Reopen Nexdo to refresh later reminders." }
    }
}
@MainActor final class MomentEmailOAuth: NSObject, ObservableObject, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? ASPresentationAnchor() }
    func connect(_ store: ImportantMomentsStore) async throws {
        struct Link: Decodable, Sendable { let url: String }
        let link: Link = try await store.request("connectEmail", [String:String]())
        guard let url = URL(string: link.url) else { throw APIError.invalidResponse }
        session = ASWebAuthenticationSession(url: url, callbackURLScheme: "nexdo") { callback, _ in
            Task { @MainActor in
                defer { self.session = nil }
                guard let ticket = MomentEmailOAuth.ticket(from: callback) else { store.error = "Email connection cancelled or failed. Try connecting again."; return }
                do { let _: MomentOK = try await store.request("connectEmailConfirm", ["ticket": ticket]); await store.refresh() }
                catch { store.error = error.localizedDescription }
            }
        }
        session?.presentationContextProvider = self; session?.prefersEphemeralWebBrowserSession = true
        if session?.start() != true { throw TaskActionServiceError.unavailable }
    }
    /// The server saves Gmail only after this signed-in app confirms the ticket from `nexdo://moments-email?status=confirm&ticket=…`.
    static func ticket(from callback: URL?) -> String? {
        guard let callback, callback.host == "moments-email",
              let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems,
              items.first(where: { $0.name == "status" })?.value == "confirm",
              let ticket = items.first(where: { $0.name == "ticket" })?.value, !ticket.isEmpty else { return nil }
        return ticket
    }
}

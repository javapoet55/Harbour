import Combine
import SwiftUI

/// This build's Nexdo server, from the API_BASE_URL build setting (Info.plist `NexdoAPIBaseURL`):
/// Debug → https://app-dev.nexdoapp.com, Release → https://app.nexdoapp.com. There is deliberately no
/// fallback server: a build without a valid value stops here with the reason.
enum AppEnvironment {
    static let apiBaseURL: URL = {
        do { return try APIEnvironment.baseURL(from: Bundle.main.infoDictionary ?? [:]) }
        catch { fatalError("Nexdo server address: \(error)") }
    }()
    static func shoppingTrip(_ id: String) -> URL? {
        guard id.range(of: #"^shopping-(task|event)-[a-f0-9]{64}$"#, options: .regularExpression) != nil else { return nil }
        return web("/shopping/agent?list=" + String(id.suffix(64)))
    }
    /// A page on the same server, e.g. `/notifications`.
    static func web(_ path: String) -> URL { APIEnvironment.webURL(path, base: apiBaseURL) }
}

@main
struct NexdoApp: App {
    init() {
        AppPerformance.start()
        // Remove the retired Build 124 on-device greeting, including on an in-place update.
        if let file = AskWelcomeCache.device?.file.appendingPathExtension("task-local-v1") {
            try? FileManager.default.removeItem(at: file)
        }
        AppReviewPromptStore.shared.recordFirstLaunch()
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-reset-install-introduction") {
            UserDefaults.standard.removeObject(forKey: "nexdo.installIntroductionCompleted")
        }
        #endif
        NexdoAnalytics.configureIfAvailable()
        NexdoCrashReporting.configure()
    }
    @UIApplicationDelegateAdaptor(TaskActionAppDelegate.self) private var actionDelegate
    @AppStorage(AppAppearance.storageKey) private var appearance: AppAppearance = .system
    var body: some Scene {
        WindowGroup {
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-account-ui-test") {
                AccountTestHost()
            } else {
                RootView().preferredColorScheme(appearance.colorScheme)
            }
            #else
            RootView().preferredColorScheme(appearance.colorScheme)
            #endif
        }
    }
}

/// Views read this through `@Environment(AppModel.self)`, and each is redrawn only for the values it reads.
@MainActor @Observable
final class AppModel {
    var profile: Profile? {
        didSet {
            guard let oldValue else { return }
            if oldValue.id != profile?.id {
                clearLaunchData()
                withdrawConsent()
            } else if oldValue.timeZone != profile?.timeZone {
                // Live task timestamps are absolute. Only the restored copy and
                // the calendar projection depend on the prior local day.
                launchCache?.clear()
                hasActiveRows = false
                if usingSnapshot { tasks = []; usingSnapshot = false }
                cancelScheduleReads()
                scheduleIntelligence = nil
                agenda = nil
            }
        }
    }
    // Each module's guide belongs to this sign-in, not to a presentation of Wellness.
    var seenWellnessGuides: Set<String> = []
    private(set) var voiceUsage: VoiceUsage?
    private(set) var calendarConnections: [CalendarConnection] = []
    private(set) var calendarConnectionsLoaded = false
    private(set) var calendarConnectionsError: String?
    @ObservationIgnored private var calendarConnectionGeneration = UUID()
    private(set) var protectedTime: ProtectedTimeProposal?
    private(set) var protectingTime = false
    private(set) var persistentNext: ProactiveNextResponse?
    @ObservationIgnored private var nextRefresh: Task<Void, Never>?
    @ObservationIgnored private var nextGeneration = UUID()

    func invalidateNextAction() {
        nextRefresh?.cancel(); nextRefresh = nil; nextGeneration = UUID(); persistentNext = nil; protectedTime = nil
    }
    func refreshNextAction() {
        invalidateNextAction()
        guard let owner = profile?.id else { return }
        let generation = nextGeneration
        nextRefresh = Task { [weak self] in
            do {
                try await Task.sleep(for: .milliseconds(350))
                guard let self else { return }
                let result: ProactiveNextResponse = try await self.api.request("/api/schedule-intelligence", method: "POST", body: JSONEncoder().encode(["operation": "next-action"]), timeout: 20)
                guard !Task.isCancelled, self.profile?.id == owner, self.nextGeneration == generation else { return }
                self.persistentNext = result
                if let protected: ProtectedTimeResponse = try? await self.api.request("/api/protected-time", timeout: 20),
                   !Task.isCancelled, self.profile?.id == owner, self.nextGeneration == generation { self.protectedTime = protected.proposal }
            } catch { /* Never keep a stale recommendation after a failed refresh. */ }
        }
    }
    func protectedTimeLabel(_ proposal: ProtectedTimeProposal) -> String {
        guard let date = ServerDate.parse(proposal.startAt) else { return proposal.startAt }
        let formatter = DateFormatter(); formatter.dateStyle = .medium; formatter.timeStyle = .short
        formatter.timeZone = TimeZone(identifier: profile?.timeZone ?? TimeZone.current.identifier)
        return formatter.string(from: date)
    }
    func respondToProtectedTime(_ proposal: ProtectedTimeProposal, accept: Bool) async {
        guard !protectingTime else { return }
        protectingTime = true
        defer { protectingTime = false }
        struct Receipt: Decodable, Sendable { let warnings: [String] }
        do {
            let receipt: Receipt = try await api.request("/api/protected-time", method: "POST", body: JSONEncoder().encode([
                "action": accept ? "accept" : "dismiss", "taskId": proposal.taskId,
                "startAt": proposal.startAt, "expectedUpdatedAt": proposal.expectedUpdatedAt
            ]))
            protectedTime = nil
            if accept { await refresh() }
            if !receipt.warnings.isEmpty { error = receipt.warnings.joined(separator: "\n") }
        } catch { self.error = error.localizedDescription }
        refreshNextAction()
    }
    func dismissPersistentNext() {
        guard let id = persistentNext?.contextActionId else { return }
        let owner = profile?.id
        invalidateNextAction()
        Task {
            do {
                let _: EmptyResponse = try await api.request("/api/schedule-intelligence", method: "POST", body: JSONEncoder().encode(["operation": "dismiss-next-action", "contextActionId": id]))
                if profile?.id == owner { invalidateNextAction() }
            } catch { /* Card remains hidden locally. */ }
        }
    }
    /// A user-requested schedule change automatically accepts advisory conflicts once.
    private func scheduleRequest<T: Decodable & Sendable>(_ path: String, method: String, body: Data?) async throws -> T {
        let owner = profile?.id
        do { return try await api.request(path, method: method, body: body) }
        catch APIError.scheduleWarning {
            try Task.checkCancellation()
            guard let owner, profile?.id == owner else { throw APIError.signedOut }
            var payload = (try body.map { try JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
            payload["allowScheduleConflict"] = true
            return try await api.request(path, method: method, body: JSONSerialization.data(withJSONObject: payload))
        }
    }

    private struct EmptyResponse: Decodable, Sendable {}

    var tasks: [NexdoTask] = [] { didSet { taskChanges.send(tasks); saveLaunchData() } }
    @ObservationIgnored private let launchCache: LaunchCache?
    @ObservationIgnored private var hasActiveRows = false
    @ObservationIgnored private var usingSnapshot = false
    @ObservationIgnored private var deferredHistory: TaskHistoryState?
    @ObservationIgnored private var needsHistory = false
    @ObservationIgnored private var projectRefresh: Task<Void, Never>?

    private func clearLaunchData() {
        projectRefresh?.cancel()
        projectRefresh = nil
        launchCache?.clear()
        hasActiveRows = false
        usingSnapshot = false
        deferredHistory = nil
        needsHistory = false
        taskHistory = nil
        taskHistoryKnown = false
        taskHistoryPending = false
        taskLoadID = nil
        tasksLoading = false
        taskRevision += 1
        cancelScheduleReads()
        scheduleIntelligence = nil
        tasks = []
        agenda = nil
    }

    private func saveLaunchData() {
        guard let launchCache, hasActiveRows, let profile,
              profile.timeZone == TimeZone.autoupdatingCurrent.identifier else { return }
        let day = CalendarDates(timeZone: profile.timeZone).key(Date())
        let current = agenda?.timeZone == profile.timeZone && agenda?.range.days.first == day
        launchCache.save(LaunchSnapshot(owner: profile.id, origin: api.baseURL, zone: profile.timeZone,
            day: day, tasks: tasks.filter { !$0.isDone && $0.status != "CANCELLED" }, agenda: current ? agenda : nil))
    }

    private func restoreLaunchData(_ saved: LaunchSnapshot?) {
        guard let saved, let profile, saved.owner == profile.id, saved.origin == api.baseURL,
              saved.zone == profile.timeZone, saved.zone == TimeZone.autoupdatingCurrent.identifier,
              saved.day == CalendarDates(timeZone: saved.zone).key(Date()) else {
            launchCache?.clear()
            return
        }
        usingSnapshot = true
        taskHistoryPending = true
        tasks = saved.tasks
        if let value = saved.agenda, value.timeZone == saved.zone, value.range.days.first == saved.day {
            agendaWasRead = true
            agenda = value
            agendaWasRead = false
        }
        hasActiveRows = true
    }
    /// Every assignment, equal or not, beginning with the current list.
    @ObservationIgnored let taskChanges = CurrentValueSubject<[NexdoTask], Never>([])
    /// Only open tasks are known so far this session: totals that include finished ones are not ready to show.
    private(set) var taskHistoryPending = false
    @ObservationIgnored private var taskHistory: TaskHistory?
    @ObservationIgnored private var taskHistoryKnown = false
    var projects: [NexdoProject] = []
    var projectsLoading = false
    var projectsLoaded = false
    var projectsError: String?
    var unassignedTaskCount = 0
    var projectMutationBusy = false
    @ObservationIgnored private var projectRevision = 0
    @ObservationIgnored private var projectLoadID: UUID?
    var taskQuery = TaskQuery()
    var tasksLoading = false
    var tasksLoadFailed = false
    var agenda: Agenda? { didSet { agendaChanges.send(agendaWasRead ? .read : .edited); saveLaunchData() } }
    enum AgendaChange { case read, edited }
    @ObservationIgnored let agendaChanges = PassthroughSubject<AgendaChange, Never>()
    @ObservationIgnored private var agendaWasRead = false
    var scheduleIntelligence: ScheduleIntelligenceResponse?
    private(set) var intelligenceLoading = false
    private(set) var intelligenceError: String?
    var weather: WeatherResponse?
    var turn: AssistantTurn? {
        didSet { taskReadback = nil }
    }
    var lastAssistantPrompt: String?
    var focusSession: NativeFocusSession? { didSet { focusChanges.send() } }
    @ObservationIgnored let focusChanges = PassthroughSubject<Void, Never>()
    var busy = false
    var error: String?
    @ObservationIgnored var askWelcomeCache = AskWelcomeCache.device
    // Called only from an explicit action that explains OpenAI data sharing.
    func allowAskByVoice() {
        guard profile != nil else { return }
        aiConsent = true
        voiceConsent = true
    }

    var voiceConsent = false
    var aiConsent = false
    private(set) var lastSignedInFirstName = UserDefaults.standard.string(forKey: "nexdo.lastSignedInFirstName")
    @ObservationIgnored private var contextID: String?
    @ObservationIgnored private var taskReadback: AskTaskReadback?
    func isTaskFollowUp(_ text: String) -> Bool {
        guard let turn, turn.confirmation == nil, AskTaskReadback.request(text) != nil else { return false }
        return taskReadback != nil || (turn.contextActionId != nil &&
            (turn.visual.tasks?.isEmpty == false || turn.visual.sections?.contains { $0.title.localizedCaseInsensitiveContains("task") } == true))
    }
    @ObservationIgnored private var assistantGeneration = UUID()

    // A reply (including a 401) belongs only to the account and grant that sent it.
    // Re-enabling sharing must never revive an earlier request.
    private func assistantResponse<T: Sendable>(shoppingShareOnce: Bool = false, _ send: () async throws -> T) async throws -> T {
        try await sessionResponse(allowed: aiConsent || shoppingShareOnce, send)
    }

    private func sessionResponse<T: Sendable>(allowed: @autoclosure () -> Bool = true, _ send: () async throws -> T) async throws -> T {
        guard allowed(), let owner = profile?.id else { throw CancellationError() }
        try Task.checkCancellation()
        let generation = assistantGeneration
        let result: Result<T, Error>
        do { result = .success(try await send()) }
        catch { result = .failure(error) }
        try Task.checkCancellation()
        guard allowed(), generation == assistantGeneration, profile?.id == owner else {
            throw CancellationError()
        }
        return try result.get()
    }

    @ObservationIgnored private var profileRevision = 0
    @ObservationIgnored private var photoSaveInProgress = false
    @ObservationIgnored private var focusCompletion: Task<Void, Never>?
    // Only the live app opts into Keychain persistence. Preview clients stay ephemeral.
    var momentAPI: APIClient { api }
    private let api: APIClient
    private let weatherClient = WeatherClient()
    private let weatherLocation = WeatherLocationProvider()
    @ObservationIgnored private var timeZoneRefresh: Task<Void, Never>?
    @ObservationIgnored private var taskLoadID: UUID?
    private(set) var taskRevision = 0
    @ObservationIgnored private var supplementaryRefresh: Task<Void, Never>?
    @ObservationIgnored private var supplementaryID: UUID?
    @ObservationIgnored private var intelligenceRefresh: Task<Void, Never>?
    @ObservationIgnored private var intelligenceID: UUID?
    @ObservationIgnored private var intelligenceLoadedAt: Date?
    /// Changes closer together than this end in one reading of the schedule. An unbroken run still gets one now and then.
    private static let settling: TimeInterval = 0.5
    private static let longestSettling: TimeInterval = 3
    @ObservationIgnored private var unsettledSince: Date?
    /// Counts the minutes the app stays open. Views that show the current time or day read it to be redrawn.
    private(set) var minute = 0
    func minutePassed() {
        minute &+= 1
        refreshDayIfNeeded()
        refreshNextAction()
    }

    init(api: APIClient = try! APIClient(baseURL: AppEnvironment.apiBaseURL), launchCache: LaunchCache? = nil) {
        self.launchCache = launchCache
        self.api = api
    }
    private struct Ignore: Decodable, Sendable {}

    func perform(errorMessage: String? = nil, presentFailure: Bool = true, _ action: () async throws -> Void) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do { try await action() }
        catch is CancellationError { return }
        catch APIError.signedOut { await reset(); error = "Please sign in again. Your session ended or the credentials were incorrect." }
        catch {
            guard presentFailure else { return }
            self.error = errorMessage ?? (tasksLoadFailed ? "Couldn’t load your tasks. Please refresh to try again." : error.localizedDescription)
        }
    }
    /// Returns the account to verify when the server requires the emailed code before signing in.
    func login(email: String, password: String) async -> PendingEmailVerification? {
        let address = email.trimmingCharacters(in: .whitespacesAndNewlines)
        var pending: PendingEmailVerification?
        await perform {
            do {
                let _: Ignore = try await api.request("/api/auth/login", method: "POST", body: JSONEncoder().encode(["email": address, "password": password]), treatUnauthorizedAsSignedOut: false)
            } catch APIError.emailNotVerified(_, let proof) {
                pending = PendingEmailVerification(email: address, reason: .signInRequiresVerification, verificationProof: proof)
                return
            }
            try await finishAuthentication()
        }
        return pending
    }
    func signupChallengeURL(state: String) async throws -> URL? {
        struct Config: Decodable { let required: Bool; let siteKey: String }
        let config: Config = try await api.request("/api/auth/signup-config", treatUnauthorizedAsSignedOut: false)
        guard config.required else { return nil }
        guard !config.siteKey.isEmpty, var parts = URLComponents(url: api.baseURL, resolvingAgainstBaseURL: false) else { throw CalendarConnectError.unavailable }
        parts.path = "/signup-challenge"
        parts.queryItems = [URLQueryItem(name: "state", value: state)]
        guard let url = parts.url else { throw CalendarConnectError.unavailable }
        return url
    }
    func signupAccountExists(email: String) async throws -> Bool {
        struct Result: Decodable { let exists: Bool }
        let result: Result = try await api.request("/api/auth/account-exists", method: "POST", body: JSONEncoder().encode(["email": email]), treatUnauthorizedAsSignedOut: false)
        return result.exists
    }
    func register(name: String, email: String, password: String, turnstileToken: String? = nil) async throws -> PendingEmailVerification? {
        busy = true
        defer { busy = false }
        struct Input: Encodable { let name: String; let email: String; let password: String; let turnstileToken: String? }
        let input = Input(name: name, email: email, password: password, turnstileToken: turnstileToken)
        let response: RegistrationResponse = try await api.request("/api/auth/register", method: "POST", body: JSONEncoder().encode(input), treatUnauthorizedAsSignedOut: false)
        guard response.emailVerificationRequired == true else { try await finishAuthentication(); return nil }
        return PendingEmailVerification(email: response.email, reason: response.emailSent == false ? .codeNotSent : .codeSent, verificationProof: response.verificationProof)
    }
    /// A correct code starts the session, so the profile loads straight after.
    func verifyEmail(email: String, code: String, verificationProof: String? = nil) async throws {
        struct Input: Encodable { let email: String; let code: String; let verificationProof: String? }
        let _: Ignore = try await api.request("/api/auth/verify-email", method: "POST", body: JSONEncoder().encode(Input(email: email, code: code, verificationProof: verificationProof)), treatUnauthorizedAsSignedOut: false)
        try await finishAuthentication()
    }
    func resendVerificationCode(email: String) async throws -> String {
        let response: CodeDeliveryResponse = try await api.request("/api/auth/verify-email/resend", method: "POST", body: JSONEncoder().encode(["email": email]), treatUnauthorizedAsSignedOut: false)
        return response.message
    }
    func requestPasswordReset(email: String) async -> Bool {
        var sent = false
        await perform {
            let _: PasswordResetResponse = try await api.request("/api/auth/password-reset/request", method: "POST", body: JSONEncoder().encode(["email": email]), treatUnauthorizedAsSignedOut: false)
            sent = true
        }
        return sent
    }
    func confirmPasswordReset(email: String, code: String, password: String) async -> Bool {
        var changed = false
        await perform {
            struct Input: Encodable { let email: String; let code: String; let password: String }
            let _: Ignore = try await api.request("/api/auth/password-reset/confirm", method: "POST", body: JSONEncoder().encode(Input(email: email, code: code, password: password)), treatUnauthorizedAsSignedOut: false)
            changed = true
            // Match Change password: return signed-in users to login after a reset.
            if profile != nil { await reset() }
        }
        return changed
    }
    func loginWithApple(authorizationCode: String, rawNonce: String, givenName: String?, familyName: String?) async {
        await perform {
            struct Input: Encodable { let authorizationCode: String; let rawNonce: String; let givenName: String?; let familyName: String? }
            let input = Input(authorizationCode: authorizationCode, rawNonce: rawNonce, givenName: givenName, familyName: familyName)
            let _: Ignore = try await api.request("/api/auth/apple", method: "POST", body: JSONEncoder().encode(input), treatUnauthorizedAsSignedOut: false)
            try await finishAuthentication()
        }
    }
    func reloadProfile() async throws {
        let revision = profileRevision
        let userID = profile?.id
        let response: ProfileResponse = try await api.request("/api/me", timeout: 15)
        guard !Task.isCancelled, profileRevision == revision, profile?.id == userID, !photoSaveInProgress else { return }
        guard response.user.id == userID else { throw APIError.signedOut }
        var refreshed = response.user
        refreshed.photo = profile?.photo
        profile = refreshed
        rememberProfileName()
    }
    // Follow the device's location-based system zone, including daylight saving time.
    func synchronizeDeviceTimeZone(checkServer: Bool = false) async throws {
        guard let owner = profile?.id else { return }
        let deviceZone = TimeZone.autoupdatingCurrent.identifier
        // A different signed-in device may have changed the account while suspended.
        if checkServer { try await reloadProfile() }
        try Task.checkCancellation()
        guard profile?.id == owner, let previous = profile?.timeZone else { throw APIError.signedOut }
        guard previous != deviceZone else { return }
        struct ZoneReceipt: Decodable, Sendable { var profile: Profile? }
        let revision = profileRevision
        let receipt: ZoneReceipt = try await api.request("/api/settings", method: "PATCH", body: JSONEncoder().encode(["timeZone": deviceZone, "expectedOwner": owner, "previousZone": previous]), timeout: 15)
        guard profile?.id == owner else { throw APIError.signedOut }
        if var saved = receipt.profile, revision == profileRevision, profile?.timeZone == previous {
            guard saved.id == owner, saved.timeZone == deviceZone else { throw APIError.invalidResponse }
            saved.photo = profile?.photo
            saved.nextAction = profile?.nextAction
            saved.shoppingAgentEnabled = profile?.shoppingAgentEnabled
            profileRevision += 1
            profile = saved
            rememberProfileName()
        } else {
            try await reloadProfile() // Backward-compatible server or overlapping settings write.
        }
        guard profile?.id == owner, profile?.timeZone == deviceZone else { throw APIError.invalidResponse }
    }
    func saveProfileSettings(_ input: ProfileSettingsInput) async throws {
        let _: Ignore = try await api.request("/api/settings", method: "PATCH", body: JSONEncoder().encode(input), timeout: 15)
        try await reloadProfile()
        refreshSupplementaryData()
    }
    func saveProfilePhoto(_ photo: String?) async throws {
        guard let userID = profile?.id else { throw APIError.signedOut }
        guard !photoSaveInProgress else { throw ProfilePhotoError.saving }
        photoSaveInProgress = true
        defer {
            // Also invalidate reads that started while the upload was pending.
            profileRevision += 1
            photoSaveInProgress = false
        }
        profileRevision += 1
        let revision = profileRevision
        let previous = profile?.photo
        profile?.photo = photo
        do {
            let body = try JSONSerialization.data(withJSONObject: ["photo": photo as Any? ?? NSNull()])
            let receipt: ProfilePhotoReceipt = try await api.request("/api/settings", method: "PATCH", body: body, timeout: 30)
            guard profile?.id == userID, profileRevision == revision else { throw CancellationError() }
            if let saved = receipt.profile {
                guard saved.id == userID, saved.photo == photo else { throw ProfilePhotoError.unconfirmed }
            } else {
                // Older servers return only {ok:true}. Confirm that they really
                // persisted the photo instead of silently ignoring the field.
                let saved: ProfileResponse = try await api.request("/api/me", timeout: 15)
                guard saved.user.id == userID, saved.user.photo == photo else { throw ProfilePhotoError.unconfirmed }
            }
            guard profile?.id == userID, profileRevision == revision else { throw CancellationError() }
            profile?.photo = photo
        } catch {
            if profile?.id == userID, profileRevision == revision { profile?.photo = previous }
            throw error
        }
    }
    // Avatar reads are independent of startup and schedule refreshes.
    private var photoReadAt: Date?
    private var readingPhoto = false
    func loadAvatar() async {
        guard let owner = profile?.id, !readingPhoto, !photoSaveInProgress,
              photoReadAt.map({ Date().timeIntervalSince($0) >= 300 }) ?? true else { return }
        readingPhoto = true
        defer { readingPhoto = false }
        let revision = profileRevision
        guard let receipt: ProfilePhotoReceipt = try? await api.request("/api/me/photo", timeout: 15),
              let saved = receipt.profile, saved.id == owner, profile?.id == owner,
              revision == profileRevision, !Task.isCancelled else { return }
        photoReadAt = Date()
        if profile?.photo != saved.photo { profile?.photo = saved.photo }
    }
    private struct ProfilePhotoReceipt: Decodable, Sendable {
        struct Saved: Decodable, Sendable { let id: String; let photo: String? }
        let profile: Saved?
    }
    private enum ProfilePhotoError: LocalizedError {
        case saving, unconfirmed
        var errorDescription: String? {
            switch self {
            case .saving: "A photo is already being saved. Please wait."
            case .unconfirmed: "The server did not confirm your new photo. Please try again."
            }
        }
    }
    // ASWebAuthenticationSession runs outside this app's ephemeral cookie jar,
    // so the start route is authorized with a short-lived token fetched here
    // over the authenticated API session instead.
    func calendarConnectURL(provider: String = "google") async throws -> URL {
        struct Issued: Decodable, Sendable { let token: String }
        let issued: Issued = try await api.request("/api/calendar/oauth/\(provider)/connect-token", method: "POST")
        guard !issued.token.isEmpty,
              var components = URLComponents(url: api.baseURL, resolvingAgainstBaseURL: false) else {
            throw CalendarConnectError.unavailable
        }
        components.path = "/api/calendar/oauth/\(provider)/start"
        components.queryItems = [URLQueryItem(name: "native", value: "1"), URLQueryItem(name: "connect_token", value: issued.token)]
        guard let url = components.url else { throw CalendarConnectError.unavailable }
        return url
    }
    enum CalendarConnectError: LocalizedError {
        case unavailable
        var errorDescription: String? { "Nexdo could not start the calendar connection. Please try again." }
    }
    @discardableResult
    func loadCalendarConnections() async -> Bool {
        struct Response: Decodable, Sendable { let connections: [CalendarConnection] }
        let owner = profile?.id
        let generation = UUID()
        calendarConnectionGeneration = generation
        do {
            let response: Response = try await api.request("/api/calendar/connections", timeout: 15)
            guard !Task.isCancelled, profile?.id == owner, calendarConnectionGeneration == generation else { return false }
            calendarConnections = response.connections
            calendarConnectionsError = nil
            calendarConnectionsLoaded = true
            return true
        } catch {
            guard !Task.isCancelled, profile?.id == owner, calendarConnectionGeneration == generation else { return false }
            // A transient refresh failure must not erase existing connected accounts.
            calendarConnectionsError = "Could not refresh calendar connections. Please try again."
            return false
        }
    }
    func setCalendarWrites(id: String, enabled: Bool) async throws -> String {
        struct Input: Encodable, Sendable { let id: String; let writeEnabled: Bool }
        let _: Ignore = try await api.request("/api/calendar/connections", method: "PATCH", body: JSONEncoder().encode(Input(id: id, writeEnabled: enabled)))
        await loadCalendarConnections()
        return enabled ? "Nexdo can now add your scheduled tasks and events to this calendar." : "Nexdo will no longer add events to this calendar."
    }
    func disconnectCalendar(id: String) async throws -> String {
        guard let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) else { throw CalendarConnectError.unavailable }
        let _: Ignore = try await api.request("/api/calendar/connections?id=\(encoded)", method: "DELETE")
        await loadCalendarConnections()
        refreshSupplementaryData()
        return "Calendar disconnected. Imported events were removed with the connection."
    }
    func syncProfileCalendars() async throws -> String {
        struct Sync: Decodable, Sendable {
            struct Result: Decodable, Sendable { let error: String? }
            let results: [Result]
        }
        let result: Sync = try await api.request("/api/calendar/sync", method: "POST")
        await loadCalendarConnections()
        if result.results.contains(where: { $0.error != nil }) { return "Some calendars could not synchronize. Check their connections in calendar settings." }
        refreshSupplementaryData()
        return result.results.isEmpty ? "No calendars connected yet." : "Calendars synchronized."
    }

    enum Startup { case checking, retry, ready }
    private(set) var startup: Startup = .checking

    func restoreSignIn() async {
        guard startup != .ready, !busy else { return }
        startup = .checking
        busy = true
        defer { busy = false }
        do {
            if try await api.restoreSession() {
                async let cached = launchCache?.read()
                try await loadProfile()
                restoreLaunchData(await cached)
            } else { launchCache?.clear() }
        } catch APIError.signedOut {
            await reset()
        } catch {
            // Connectivity and locked Keychain errors must not sign the user out.
            startup = .retry; return
        }
        startup = .ready
        // The server has confirmed the account, so the app opens now. Tasks and the time zone follow in a
        // task of their own: the caller belongs to the launch screen and is cancelled with it.
        guard let owner = profile?.id else { return }
        tasksLoading = true
        Task { await finishRestoring(owner: owner) }
    }

    private func finishRestoring(owner: String) async {
        do {
            // The server files tasks under days in the account's zone, so a move comes first.
            try await synchronizeDeviceTimeZone()
        } catch APIError.signedOut {
            if profile?.id == owner { await reset() }
            return
        } catch {
            // Retain the server zone on failure. Never restore a snapshot for another zone.
            if profile?.id == owner { self.error = error.localizedDescription }
        }
        guard profile?.id == owner else { return }
        do {
            refreshSupplementaryData()
            try await loadTasks(deferHistory: true)
        }
        catch APIError.signedOut { if profile?.id == owner { await reset() } }
        catch { if profile?.id == owner { self.error = error.localizedDescription } }
        // A read already under way answers for this one.
        if taskLoadID == nil { tasksLoading = false }
    }

    func abandonRestore() async {
        await reset()
        startup = .ready
    }

    private func finishAuthentication() async throws {
        try await loadProfile {
            do { try await api.saveSession() }
            catch {
                await api.forgetSavedSession()
                self.error = "Signed in for now. NexDo couldn’t save your session in Keychain. You may need to sign in again after restarting."
            }
        }
        try await synchronizeDeviceTimeZone()
        try await load()
    }
    private func loadProfile(accepted: () async -> Void = {}) async throws {
        let response: ProfileResponse = try await api.request("/api/me", timeout: 15)
        await accepted()
        seenWellnessGuides.removeAll()
        photoReadAt = nil
        profile = response.user
        rememberProfileName()
    }
    private func rememberProfileName() {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-account-ui-test") { return }
        #endif
        lastSignedInFirstName = ProfileName.firstName(from: profile?.name ?? "")
        if let lastSignedInFirstName {
            UserDefaults.standard.set(lastSignedInFirstName, forKey: "nexdo.lastSignedInFirstName")
        } else {
            UserDefaults.standard.removeObject(forKey: "nexdo.lastSignedInFirstName")
        }
    }
    func load() async throws {
        // Non-task services must not hold the task spinner or fail a task refresh.
        refreshSupplementaryData()
        try await loadTasks()
    }

    /// Open tasks first, shown at once; then finished ones, unless those already held are still right. Until the new
    /// history is ready the previous one stays in the list.
    private func loadTasks(deferHistory: Bool = false) async throws {
        guard taskLoadID == nil else { return }
        let deferUntilRequested = deferredHistory != nil
        let requestID = UUID()
        let userID = profile?.id
        var revision = taskRevision
        taskLoadID = requestID
        tasksLoading = true
        tasksLoadFailed = false
        defer {
            if taskLoadID == requestID { taskLoadID = nil; tasksLoading = false }
        }
        func wanted() -> Bool { profile?.id == userID && taskLoadID == requestID }
        do {
            for _ in 0..<3 {
                revision = taskRevision
                let previous = tasks
                let keys = previous.lazy.compactMap(\.syncVersion).prefix(160).joined(separator: ",")
                let response: TasksResponse = try await api.request("/api/tasks?scope=active", timeout: 15,
                    taskVersions: keys.isEmpty ? "initial" : keys)
                // A response captured before a save must not erase the returned task.
                guard wanted() else { return }
                if revision != taskRevision {
                    if taskHistoryPending && !taskHistoryKnown { continue }
                    return
                }
                let active = try response.activeRows(reusing: previous)
                usingSnapshot = false
                hasActiveRows = true
                deferredHistory = nil
                guard let state = response.history else {
                    // An older server answers with the complete list.
                    taskHistory = nil
                    showTasks(active)
                    return
                }
                if let saved = taskHistory, saved.state == state {
                    showTasks(TaskList.merged(active: active, history: saved.tasks))
                    return
                }
                taskHistoryPending = !taskHistoryKnown
                tasks = TaskList.merged(active: active, history: TaskList.finished(tasks))
                if (deferHistory || deferUntilRequested) && !needsHistory {
                    if state.total == 0 { showTasks(active) }
                    else { deferredHistory = state }
                    return
                }
                guard let history = try await readTaskHistory(active: Set(active.map(\.id)), state: state, wanted: wanted) else { return }
                taskHistory = history
                if revision == taskRevision {
                    showTasks(TaskList.merged(active: active, history: history.tasks))
                    return
                }
                // A save overtook the history. The list already shows it; only a first history is still missing.
                if taskHistoryKnown { return }
            }
        } catch {
            guard wanted() else { return }
            if Task.isCancelled || revision != taskRevision { return }
            tasksLoadFailed = true
            throw error
        }
    }
    // The Tasks tab can arrive before or after the active response.
    func requestTaskHistory() async {
        needsHistory = true
        guard let state = deferredHistory, taskLoadID == nil, let owner = profile?.id else { return }
        let id = UUID(), revision = taskRevision
        taskLoadID = id
        tasksLoading = true
        defer { if taskLoadID == id { taskLoadID = nil; tasksLoading = false } }
        func wanted() -> Bool { profile?.id == owner && taskLoadID == id }
        do {
            let active = tasks.filter { !$0.isDone && $0.status != "CANCELLED" }
            guard let history = try await readTaskHistory(active: Set(active.map(\.id)), state: state, wanted: wanted), wanted() else { return }
            if revision != taskRevision {
                taskLoadID = nil
                try await loadTasks()
                return
            }
            taskHistory = history
            deferredHistory = nil
            showTasks(TaskList.merged(active: active, history: history.tasks))
        } catch APIError.signedOut { if wanted() { await reset() } }
        catch { if wanted() && !Task.isCancelled { tasksLoadFailed = true } }
    }

    private func showTasks(_ complete: [NexdoTask]) {
        taskHistoryKnown = true
        taskHistoryPending = false
        tasks = complete
    }

    private func readTaskHistory(active: Set<String>, state: TaskHistoryState, wanted: () -> Bool) async throws -> TaskHistory? {
        if let saved = taskHistory, let old = saved.state, old.labels == state.labels, let latest = old.latest {
            guard let (rows, now) = try await taskHistoryPages(since: latest, wanted: wanted) else { return nil }
            if let updated = saved.updated(with: rows, active: active, state: now) { return updated }
        }
        var history: TaskHistory?
        // A task finished between two pages can slip past both; the count tells, and a second reading finds it.
        for _ in 0..<2 where history?.state == nil {
            guard let (rows, now) = try await taskHistoryPages(since: nil, wanted: wanted) else { return nil }
            history = TaskHistory(reading: rows, active: active, state: now)
        }
        return history
    }
    private func taskHistoryPages(since: String?, wanted: () -> Bool) async throws -> (rows: [NexdoTask], state: TaskHistoryState)? {
        var rows: [NexdoTask] = [], state: TaskHistoryState?, cursor: String?
        repeat {
            var parts = URLComponents()
            parts.path = "/api/tasks"
            parts.queryItems = [URLQueryItem(name: "scope", value: "history"), URLQueryItem(name: "limit", value: "500")]
            if let since { parts.queryItems?.append(URLQueryItem(name: "since", value: since)) }
            if let cursor { parts.queryItems?.append(URLQueryItem(name: "cursor", value: cursor)) }
            guard let path = parts.string else { throw APIError.invalidResponse }
            let page: TasksResponse = try await api.request(path, timeout: 15)
            guard wanted() else { return nil }
            guard let now = page.history, page.nextCursor == nil || page.nextCursor != cursor else { throw APIError.invalidResponse }
            rows += page.tasks
            state = state ?? now
            cursor = page.nextCursor
        } while cursor != nil
        return state.map { (rows, $0) }
    }

    func refreshTasks() async {
        guard !busy else { return }
        do { try await loadTasks() }
        catch APIError.signedOut { await reset(); error = "Your session expired. Please sign in again." }
        catch { /* Retain tasks and show the inline retry state, without a global alert. */ }
    }

    // A foreground app can remain open across local midnight without a scene change.
    // Retry on the next minute if a read was offline or raced a task mutation.
    func refreshDayIfNeeded(now: Date = Date()) {
        guard let profile, !busy else { return }
        let day = CalendarDates(timeZone: profile.timeZone).key(now)
        let staleAgenda = agenda.map { $0.range.days.first != day } ?? false
        let staleAnalysis = scheduleIntelligence.map { $0.today.day != day } ?? false
        guard staleAgenda || staleAnalysis || (agenda == nil && scheduleIntelligence == nil) else { return }
        if staleAnalysis { invalidateScheduleIntelligence() }
        refreshSupplementaryData()
    }

    /// A confirmed calendar write supersedes both cached representations and
    /// any pre-write requests. Keep unrelated rows visible even when offline.
    func calendarDidChange(eventID: String? = nil, replacement: CalendarEvent? = nil) {
        cancelScheduleReads()
        invalidateScheduleIntelligence()
        if let eventID, let old = agenda {
            agenda = old.replacingEvent(id: eventID, with: replacement)
        }
        refreshSupplementaryData()
    }

    private func cancelScheduleReads() {
        supplementaryRefresh?.cancel()
        supplementaryRefresh = nil
        supplementaryID = nil
        cancelIntelligenceRead()
    }

    // Only schedule reads depend on the account zone. Tasks can load immediately.
    private func refreshScheduleAfterTimeZoneSync(checkServer: Bool) {
        guard let owner = profile?.id else { return }
        timeZoneRefresh?.cancel()
        timeZoneRefresh = Task { [weak self] in
            guard let self, !Task.isCancelled, self.profile?.id == owner else { return }
            do {
                try await self.synchronizeDeviceTimeZone(checkServer: checkServer)
            } catch APIError.signedOut {
                guard !Task.isCancelled, self.profile?.id == owner else { return }
                self.timeZoneRefresh = nil
                await self.reset()
                self.error = "Your session expired. Please sign in again."
                return
            } catch {
                // Keep the last known zone and retry on the next refresh.
            }
            guard !Task.isCancelled, self.profile?.id == owner else { return }
            self.cancelScheduleReads()
            self.refreshSupplementaryData()
        }
    }

    func refreshToday() async {
        guard !busy, let owner = profile?.id else { return }
        await refresh(waitForTimeZone: true)
        guard profile?.id == owner else { return }
        await supplementaryRefresh?.value
    }

    /// After a change, the reading waits for more of them and replaces one that began before it.
    private func refreshSupplementaryData(afterChange: Bool = false) {
        if afterChange { supplementaryRefresh?.cancel(); supplementaryRefresh = nil; supplementaryID = nil }
        guard supplementaryID == nil, let userID = profile?.id else { return }
        let requestID = UUID()
        supplementaryID = requestID
        supplementaryRefresh = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.supplementaryID == requestID {
                    self.supplementaryID = nil
                    self.supplementaryRefresh = nil
                }
            }
            async let agendaUpdate: Void = self.refreshAgenda(userID: userID, requestID: requestID, settling: afterChange)
            async let intelligenceUpdate: Void = self.refreshScheduleIntelligence()
            _ = await (agendaUpdate, intelligenceUpdate)
        }
    }

    @ObservationIgnored private var scheduleReads = 0
    func takeScheduleReads() -> Int {
        defer { scheduleReads = 0 }
        return scheduleReads
    }

    private func refreshAgenda(userID: String, requestID: UUID, settling: Bool) async {
        if settling { do { try await Task.sleep(for: .seconds(Self.settling)) } catch { return } }
        let revision = taskRevision
        scheduleReads += 1
        let previous = agenda
        if let value: Agenda = try? await api.request("/api/agenda?days=5", timeout: 15,
            agendaVersion: previous?.syncVersion ?? "initial", unchanged: previous),
           !Task.isCancelled, supplementaryID == requestID, profile?.id == userID, taskRevision == revision {
            if let version = value.syncVersion, previous?.syncVersion == version { return }
            agendaWasRead = true
            agenda = value
            agendaWasRead = false
        }
    }

    /// Calendar can refresh its analysis independently of slower optional services.
    /// Concurrent callers share a request; mutations cancel obsolete results.
    /// For a screen coming back into view: only when the last analysis is missing or half a minute old.
    func refreshScheduleIntelligenceIfStale() async {
        if scheduleIntelligence != nil, let at = intelligenceLoadedAt, Date().timeIntervalSince(at) < 30 { return }
        await refreshScheduleIntelligence()
    }

    func refreshScheduleIntelligence() async {
        if intelligenceRefresh == nil { readScheduleIntelligence() }
        await intelligenceRefresh?.value
    }

    /// Something the analysis depends on changed. What is shown goes at once; the new one is read when a burst of
    /// changes pauses, so completing five tasks in a row reads it once, after the fifth.
    private func scheduleDidChange() {
        invalidateScheduleIntelligence()
        let now = Date(), first = unsettledSince ?? now
        unsettledSince = first
        readScheduleIntelligence(after: max(0, min(Self.settling, Self.longestSettling - now.timeIntervalSince(first))))
    }

    private func readScheduleIntelligence(after delay: TimeInterval = 0) {
        guard let userID = profile?.id else { return }
        let id = UUID()
        intelligenceID = id
        intelligenceLoading = true
        intelligenceError = nil
        let refresh = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.intelligenceID == id {
                    self.intelligenceID = nil
                    self.intelligenceRefresh = nil
                    self.intelligenceLoading = false
                }
            }
            if delay > 0 { do { try await Task.sleep(for: .seconds(delay)) } catch { return } }
            self.unsettledSince = nil
            let revision = self.taskRevision
            do {
                let value: ScheduleIntelligenceResponse = try await self.api.request("/api/schedule-intelligence?scope=today", timeout: 30)
                guard !Task.isCancelled, self.profile?.id == userID, self.intelligenceID == id, self.taskRevision == revision else { return }
                guard value.today.day == ServerDate.day(ISO8601DateFormatter().string(from: Date()), timeZone: value.today.timeZone) else { throw APIError.invalidResponse }
                self.scheduleIntelligence = value
                self.intelligenceLoadedAt = Date()
            } catch {
                guard !Task.isCancelled, self.profile?.id == userID, self.intelligenceID == id else { return }
                if case APIError.signedOut = error {
                    await self.reset()
                    self.error = "Your session expired. Please sign in again."
                } else {
                    self.intelligenceError = "Couldn’t update schedule intelligence. Please try again."
                }
            }
        }
        intelligenceRefresh = refresh
    }

    private func cancelIntelligenceRead() {
        intelligenceRefresh?.cancel()
        intelligenceRefresh = nil
        intelligenceID = nil
        intelligenceLoading = false
    }

    private func invalidateScheduleIntelligence() {
        taskReadback = nil
        cancelIntelligenceRead()
        intelligenceError = nil
        scheduleIntelligence = nil
    }

    func loadWeatherForecast(requestPermission: Bool = true) async throws -> WeatherResponse {
        let userID = profile?.id
        do {
            let coordinate = try await weatherLocation.locate(requestPermission: requestPermission)
            let value = try await weatherClient.forecast(latitude: coordinate.latitude, longitude: coordinate.longitude)
            try Task.checkCancellation()
            guard profile?.id == userID else { throw CancellationError() }
            weather = value
            return value
        } catch {
            if profile?.id == userID { weather = nil }
            throw error
        }
    }
    func calendarAgenda(from: String, days: Int) async throws -> Agenda {
        do { return try await api.request("/api/agenda?from=\(from)&days=\(days)") }
        catch APIError.signedOut { await reset(); throw APIError.signedOut }
    }
    func refresh(waitForTimeZone: Bool = false) async {
        guard !busy, profile != nil else { return }
        refreshScheduleAfterTimeZoneSync(checkServer: true)
        let owner = profile?.id
        if waitForTimeZone { await timeZoneRefresh?.value }
        guard profile?.id == owner else { return }
        await refreshTasks()
    }
    func schedulingWarnings(start: Date, end: Date, kind: String, repeatFrequency: String = "none", repeatUntil: Date = Date(), weekdays: [Int] = []) async throws -> [String] {
        struct Result: Decodable, Sendable { let warnings: [String] }
        let owner = profile?.id
        let format = ISO8601DateFormatter()
        var payload: [String: Any] = ["startAt": format.string(from: start), "endAt": format.string(from: end), "kind": kind]
        if repeatFrequency != "none" {
            let date = DateFormatter(); date.calendar = Calendar(identifier: .gregorian); date.locale = Locale(identifier: "en_US_POSIX"); date.timeZone = TimeZone(identifier: profile?.timeZone ?? "") ?? .current; date.dateFormat = "yyyy-MM-dd"
            payload["repeat"] = ["frequency": repeatFrequency, "until": date.string(from: repeatUntil), "weekdays": weekdays]
        }
        let result: Result = try await api.request("/api/availability", method: "POST", body: JSONSerialization.data(withJSONObject: payload), timeout: 25)
        guard profile?.id == owner else { throw APIError.signedOut }
        return result.warnings
    }

    func createCalendarEvent(title: String, notes: String, location: String, start: Date, end: Date, requestID: UUID, repeatFrequency: String = "none", repeatUntil: Date = Date(), weekdays: [Int] = []) async throws {
        let owner = profile?.id
        let format = ISO8601DateFormatter()
        var payload: [String: Any] = ["requestId": requestID.uuidString, "title": title, "notes": notes, "location": location, "startAt": format.string(from: start), "endAt": format.string(from: end)]
        if repeatFrequency != "none" {
            let dateFormat = DateFormatter(); dateFormat.calendar = Calendar(identifier: .gregorian); dateFormat.locale = Locale(identifier: "en_US_POSIX"); dateFormat.timeZone = TimeZone(identifier: profile?.timeZone ?? "") ?? .current; dateFormat.dateFormat = "yyyy-MM-dd"
            payload["repeat"] = ["frequency": repeatFrequency, "until": dateFormat.string(from: repeatUntil), "weekdays": weekdays]
        }
        let body = try JSONSerialization.data(withJSONObject: payload)
        let result: VoiceToolResponse = try await scheduleRequest("/api/calendar/events", method: "POST", body: body)
        guard result.success else { throw APIError.invalidResponse }
        if profile?.id == owner { calendarDidChange() }
    }

    func spokenCalendarPlan(_ text: String, pending: String?) async throws -> SpokenCalendarPlan {
        struct Input: Encodable { let consent = true; let scope = "calendar"; let transcript: String; let pending: String? }
        guard aiConsent, voiceConsent, profile != nil else { throw APIError.signedOut }
        try Task.checkCancellation()
        let input = Input(transcript: text, pending: pending)
        return try await assistantResponse {
            try await api.request("/api/voice/task-plan", method: "POST", body: JSONEncoder().encode(input), timeout: 30)
        }
    }

    func spokenTaskPlan(_ text: String, pending: String?, last: NexdoTask?) async throws -> SpokenTaskPlan {
        struct Last: Encodable { let title: String; let scheduledAt: String?; let durationMin: Int }
        struct Input: Encodable { let consent = true; let realtime = true; let transcript: String; let pending: String?; let last: Last? }
        guard aiConsent, voiceConsent, let owner = profile?.id else { throw APIError.signedOut }
        try await synchronizeDeviceTimeZone()
        guard profile?.id == owner, aiConsent, voiceConsent, !Task.isCancelled else { throw CancellationError() }
        let input = Input(transcript: text, pending: pending, last: last.map {
            Last(title: $0.title, scheduledAt: $0.startAt, durationMin: $0.durationMin)
        })
        return try await assistantResponse {
            try await api.request("/api/voice/task-plan", method: "POST", body: JSONEncoder().encode(input), timeout: 30)
        }
    }

    func voiceTaskSession(calendarOnly: Bool = false, foodContext: FoodVoiceContext? = nil) async throws -> VoiceTaskSession {
        guard aiConsent && voiceConsent else { throw APIError.response(403) }
        try await synchronizeDeviceTimeZone()
        var body: [String: Any] = ["consent": true, "scope": foodContext != nil ? "food" : calendarOnly ? "calendar" : "general"]
        if let foodContext { body["foodContext"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(foodContext)) }
        return try await api.request("/api/realtime/task-session", method: "POST", body: JSONSerialization.data(withJSONObject: body), timeout: 25)
    }

    func voiceTranscriptionSession() async throws -> VoiceTaskSession {
        guard aiConsent && voiceConsent else { throw APIError.response(403) }
        return try await api.request("/api/realtime/transcription-session", method: "POST", body: JSONEncoder().encode(["consent": true]), timeout: 25)
    }

    @discardableResult
    func refreshVoiceUsage() async -> Bool {
        guard let owner = profile?.id,
              let usage: VoiceUsage = try? await api.request("/api/voice/usage", timeout: 15),
              profile?.id == owner else { return false }
        voiceUsage = usage
        return true
    }

    func executionPage(category: String, cursor: String, compact: Bool, analyticsDays: Int = 30) async throws -> ExecutionPage {
        var parts = URLComponents()
        parts.path = "/api/execution-center"
        parts.queryItems = [URLQueryItem(name: "limit", value: compact ? "1" : "25")]
        if !compact && cursor.isEmpty { parts.queryItems?.append(URLQueryItem(name: "analyticsDays", value: String(analyticsDays))) }
        if !category.isEmpty { parts.queryItems?.append(URLQueryItem(name: "category", value: category)) }
        if !cursor.isEmpty { parts.queryItems?.append(URLQueryItem(name: "cursor", value: cursor)) }
        return try await api.request(parts.string ?? "/api/execution-center")
    }

    func loadTaskAgent(taskID: String) async throws -> TaskAgentEnvelope {
        try await api.request("/api/tasks/\(taskID)/agent")
    }
    func updateTaskAgent(taskID: String, action: String, version: Int, key: String?, answer: String?, budget: String, constraints: String, candidateID: String?) async throws -> TaskAgentEnvelope {
        struct Input: Encodable { let action: String; let version: Int; let key: String?; let answer: String?; let budget: String; let constraints: String; let candidateId: String? }
        let response: TaskAgentEnvelope = try await api.request("/api/tasks/\(taskID)/agent", method: "POST", body: JSONEncoder().encode(Input(action: action, version: version, key: key, answer: answer, budget: budget, constraints: constraints, candidateId: candidateID)))
        NotificationCenter.default.post(name: .taskAgentChanged, object: taskID)
        return response
    }

    func recordVoiceTokens(_ receipt: VoiceTokenReceipt) async {
        let owner = profile?.id
        guard owner != nil, let body = try? JSONEncoder().encode(receipt) else { return }
        struct Receipt: Decodable { let recorded: Bool }
        // Retry the same provider ID; the server stores it only once.
        for attempt in 0..<3 {
            guard profile?.id == owner else { return }
            do {
                let _: Receipt = try await api.request("/api/voice/tokens", method: "POST", body: body, timeout: 15)
                return
            } catch {
                if attempt < 2 { try? await Task.sleep(for: .seconds(attempt + 1)) }
            }
        }
    }

    func recordVoiceUsage(sessionID:UUID,duration:TimeInterval) async {
        guard duration>0 else{return}
        struct Input:Encodable {let sessionId:String;let durationSeconds:Double}
        let owner=profile?.id
        if let usage:VoiceUsage=try? await api.request("/api/voice/usage",method:"POST",body:JSONEncoder().encode(Input(sessionId:sessionID.uuidString,durationSeconds:duration)),timeout:15),profile?.id==owner {voiceUsage=usage}
    }

    func executeVoiceTool(name: String, arguments: Data, sessionID: UUID, callID: String, calendarOnly: Bool = false, foodOnly: Bool = false, projectID: String? = nil) async throws -> Data {
        guard aiConsent && voiceConsent, let userID = profile?.id else { throw APIError.signedOut }
        let args = try JSONSerialization.jsonObject(with: arguments)
        var payload: [String: Any] = ["consent": true, "scope": foodOnly ? "food" : calendarOnly ? "calendar" : "general", "sessionId": sessionID.uuidString, "callId": callID, "name": name, "arguments": args]
        if let projectID, name == "create_task" || name == "create_reminder" {
            payload["projectId"] = projectID
        }
        let body = try JSONSerialization.data(withJSONObject: payload)
        if foodOnly {
            let response: FoodVoiceLookupResponse = try await api.request("/api/realtime/tool", method: "POST", body: body, timeout: 30)
            guard profile?.id == userID, aiConsent, voiceConsent else { throw APIError.signedOut }
            return try JSONEncoder().encode(response)
        }
        let response: VoiceToolResponse
        do {
            response = try await api.request("/api/realtime/tool", method: "POST", body: body, timeout: 30)
        } catch {
            guard !Task.isCancelled, profile?.id == userID, aiConsent, voiceConsent,
                  name == "create_task" || name == "create_calendar_event" else { throw error }
            switch error {
            case APIError.server(let status, _) where status >= 500, APIError.response(let status) where status >= 500: break
            case is URLError, is DecodingError, APIError.invalidResponse: break
            default: throw error
            }
            // Older servers reject this strict extra field. Never replay a creation.
            payload["verifyOnly"] = true
            response = try await api.request("/api/realtime/tool", method: "POST",
                body: JSONSerialization.data(withJSONObject: payload), timeout: 10)
        }
        guard profile?.id == userID, aiConsent, voiceConsent else { throw APIError.signedOut }
        // Only reconcile this account. A dismissed voice screen does not discard a saved task.
        if profile?.id == userID, response.success, let task = response.task {
            replaceTask(task)
            if name == "delete_task" { tasks.removeAll { $0.id == task.id } }
        }
        if profile?.id == userID, response.success, name == "create_calendar_event" { await refresh() }
        return try JSONEncoder().encode(response)
    }

    func saveTask(id: String?, title: String, notes: String, duration: Int, scheduledAt: Date? = nil, projectId: String? = nil, submissionID: String? = nil) async -> Bool {
        var saved = false
        await perform(errorMessage: "Couldn’t update your task. Refresh to check its current state before retrying.") {
            let input = TaskSaveInput(title: title, notes: notes, durationMin: duration, isNew: id == nil, scheduledAt: scheduledAt, projectId: projectId, idempotencyKey: submissionID)
            let response: TaskResponse = try await scheduleRequest(id.map { "/api/tasks/\($0.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)!)" } ?? "/api/tasks", method: id == nil ? "POST" : "PATCH", body: JSONEncoder().encode(input))
            accept(response)
            tasksLoadFailed = false
            if id == nil { taskQuery.revealCreatedTask(scheduledAt: scheduledAt, timeZone: profile?.timeZone ?? TimeZone.current.identifier) }
            saved = true
        }
        return saved
    }
    func saveClarifiedStep(_ task: NexdoTask, title: String) async -> Bool {
        var saved = false
        await perform {
            let body = try TaskDraft(task: task).addingNextStep(title)
            let response: TaskResponse = try await scheduleRequest("/api/tasks/\(task.id)", method: "PATCH", body: body)
            if !accept(response) { try await loadTasks() }
            saved = true
        }
        return saved
    }
    func complete(_ task: NexdoTask) async {
        await perform(errorMessage: "Couldn’t update your task. Refresh to check its current state before retrying.") {
            let response: TaskResponse = try await scheduleRequest("/api/tasks/\(task.id)", method: "PATCH", body: JSONEncoder().encode(["status": task.isDone ? "PLANNED" : "COMPLETED"]))
            let complete = accept(response)
            refreshSupplementaryData(afterChange: true)
            if !complete { try await loadTasks() }
        }
    }
    private struct TaskResponse: Decodable, Sendable {
        let task: NexdoTask
        var focus: FocusReceipt?
        /// The task is exactly as the list shows it, so nothing needs reloading. Absent from older servers.
        var full: Bool?
        /// The occurrence that completing a repeating task created.
        var next: NexdoTask?
    }
    private struct FocusReceipt: Decodable, Sendable {
        let minutes: Int
        let workSessionId: String?
        let focusToken: String
    }

    /// Shows a saved task. True when the answer was complete and the list needs no reloading.
    @discardableResult private func accept(_ response: TaskResponse) -> Bool {
        let full = response.full == true
        replaceTask(response.task, full: full, next: full ? response.next : nil)
        return full
    }

    private func replaceTask(_ incoming: NexdoTask, full: Bool = false, next: NexdoTask? = nil) {
        let old = tasks.first { $0.id == incoming.id }
        reconcileProjectCounts([(old, incoming)] + (next.map { [(nil, $0)] } ?? []))
        taskRevision += 1
        var updated = incoming
        if let old, !full {
            // Mutation responses omit relations; keep them until canonical retrieval.
            if updated.category == nil { updated.category = old.category }
            if updated.subtasks == nil { updated.subtasks = old.subtasks }
            if updated.recurrence == nil { updated.recurrence = old.recurrence }
        }
        var list = tasks
        if let index = list.firstIndex(where: { $0.id == updated.id }) { list[index] = updated }
        else { list.append(updated) }
        if let next { list.removeAll { $0.id == next.id }; list.append(next) }
        tasks = full ? TaskList.ordered(list) : list
        if let old = agenda {
            agenda = Agenda(timeZone: old.timeZone, range: old.range,
                tasks: old.tasks.contains(where: { $0.id == updated.id }) ? old.tasks.map { $0.id == updated.id ? updated : $0 } : old.tasks + [updated], events: old.events,
                overdue: old.overdue.compactMap { $0.id == updated.id ? (updated.isDone ? nil : updated) : $0 })
        }
        scheduleDidChange()
    }

    /// Unlike an individual edit, a batch cannot silently approve a conflict
    /// for a later task the user never reviewed.
    func rescheduleOverdue(_ batch: [NexdoTask], startingAt start: Date) async throws {
        guard !busy, let owner = profile?.id else { throw TaskEditError.busy }
        busy = true
        defer { busy = false }
        var next = start
        for task in batch {
            guard profile?.id == owner, !Task.isCancelled else { throw CancellationError() }
            let original = TaskDraft(task: task)
            var draft = original
            draft.schedule = next
            do {
                guard let body = try draft.scheduleBody(comparedTo: original) else { continue }
                let response: TaskResponse = try await api.request("/api/tasks/\(task.id)", method: "PATCH", body: body)
                guard profile?.id == owner else { throw CancellationError() }
                accept(response)
                next = next.addingTimeInterval(Double(max(1, task.durationMin)) * 60)
            } catch {
                guard profile?.id == owner, !Task.isCancelled else { throw CancellationError() }
                throw BatchScheduleFailure(task: task.title, retryAt: next, reason: error.localizedDescription)
            }
        }
    }

    struct BatchScheduleFailure: Error {
        let task: String
        let retryAt: Date
        let reason: String
    }

    func saveTaskDetails(task: NexdoTask, draft: TaskDraft, original: TaskDraft) async throws {
        guard !busy else { throw TaskEditError.busy }
        guard draft.isValid else { throw TaskEditError.invalid }
        busy = true
        defer { busy = false }
        let body = try draft.detailsBody(comparedTo: original)
        if body != Data("{}".utf8) {
            let response: TaskResponse = try await scheduleRequest("/api/tasks/\(task.id)", method: "PATCH", body: body)
            // Refresh the edited task from the canonical list. Some API deployments
            // return a pre-update snapshot for PATCH, including priority changes.
            if !accept(response), let response: TasksResponse = try? await api.request("/api/tasks", timeout: 15),
               let canonical = response.tasks.first(where: { $0.id == task.id }) {
                replaceTask(canonical)
            }
        }
        if let schedule = try draft.scheduleBody(comparedTo: original) {
            do {
                let response: TaskResponse = try await scheduleRequest("/api/tasks/\(task.id)", method: "PATCH", body: schedule)
                // Scheduling is persisted separately from the task metadata.
                // The PATCH response may be a pre-relation snapshot, so fetch
                // the canonical task before returning to deadline lists.
                if !accept(response), let canonical: TasksResponse = try? await api.request("/api/tasks", timeout: 15),
                   let updated = canonical.tasks.first(where: { $0.id == task.id }) {
                    replaceTask(updated)
                }
            } catch is CancellationError { throw CancellationError() }
            catch { throw TaskEditError.schedule }
        }
    }

    func executeEmailSnapshot(_ taskID: String) async throws -> ExecuteEmailSnapshot {
        try await api.request("/api/execute-email?taskId=\(taskID)")
    }
    func executeEmailRequest<T: Encodable, R: Decodable & Sendable>(_ input: T) async throws -> R {
        try await api.request("/api/execute-email", method: "POST", body: JSONEncoder().encode(input))
    }

    func loadFollowUp(_ taskID: String) async throws -> FollowUpEnvelope {
        try await api.request("/api/tasks/\(taskID)/preparation")
    }
    func saveFollowUp(_ taskID: String, value: FollowUpEnvelope) async throws -> FollowUpEnvelope {
        try await api.request("/api/tasks/\(taskID)/preparation", method: "PUT", body: JSONEncoder().encode(value))
    }
    func scheduleFollowUp(_ task: NexdoTask, at date: Date) async throws {
        guard date > Date() else { throw APIError.server(400, "Choose a future follow-up time.") }
        struct Input: Encodable { let startAt: String; let durationMin: Int }
        let response: TaskResponse = try await scheduleRequest("/api/tasks/\(task.id)", method: "PATCH",
            body: JSONEncoder().encode(Input(startAt: ISO8601DateFormatter().string(from: date), durationMin: task.durationMin)))
        accept(response)
    }

    func changeTaskStatus(_ task: NexdoTask, status: String) async throws {
        guard !busy else { throw TaskEditError.busy }
        if focusSession?.taskID == task.id && ["COMPLETED", "CANCELLED"].contains(status) { try await finishFocus() }
        busy = true
        defer { busy = false }
        let response: TaskResponse = try await scheduleRequest("/api/tasks/\(task.id)", method: "PATCH", body: JSONEncoder().encode(["status": status]))
        let complete = accept(response)
        if status == "CANCELLED" {
            tasks.removeAll { $0.id == task.id }
            if let old = agenda {
                agenda = Agenda(timeZone: old.timeZone, range: old.range, tasks: old.tasks.filter { $0.id != task.id },
                                events: old.events, overdue: old.overdue.filter { $0.id != task.id })
            }
            refreshSupplementaryData()
            return
        }
        // Completion can create the next occurrence; use the existing task retrieval.
        if !complete, task.recurrence != nil && status == "COMPLETED" {
            if let response: TasksResponse = try? await api.request("/api/tasks") { tasks = response.tasks }
        }
    }

    // These fixed scheduler reads never request an AI explanation or grant
    // permission to Ask AI. Keep the account and request generation checks.
    func recommendDoNow(minutes: Int? = nil) async throws -> DoNowRecommendation {
        if let minutes, !(1...480).contains(minutes) { throw APIError.invalidResponse }
        let prompt = minutes.map { "I have \($0) minutes free. What should I do?" } ?? "What should I do next?"
        let response: DoNowResponse = try await sessionResponse() {
            try await api.request("/api/assistant", method: "POST", body: JSONEncoder().encode(AssistantRequest(transcript: prompt)))
        }
        guard let recommendation = response.executive, recommendation.nextAction != nil else { throw APIError.invalidResponse }
        return recommendation
    }

    func startRecommendedFocus(_ choice: DoNowRecommendation.Choice) async throws {
        guard let task = tasks.first(where: { $0.id == choice.taskId }) else {
            throw APIError.server(409, "Your tasks changed. Refresh Tasks and try again.")
        }
        try await startFocus(task, minutes: choice.focusMinutes, fromRecommendation: true)
    }

    func startFocus(_ task: NexdoTask, minutes requestedMinutes: Int = 25, fromRecommendation: Bool = false) async throws {
        guard !busy else { throw TaskEditError.busy }
        if focusSession != nil && !fromRecommendation { try await finishFocus() }
        busy = true
        defer { busy = false }
        let started = Date()
        let body = try JSONSerialization.data(withJSONObject: ["status": "IN_PROGRESS", "focusMinutes": requestedMinutes, "fromRecommendation": fromRecommendation])
        let response: TaskResponse = try await scheduleRequest("/api/tasks/\(task.id)", method: "PATCH", body: body)
        accept(response)
        // Older API deployments return the updated task without a focus receipt.
        // The Pomodoro remains useful locally and must not fail after a successful status update.
        let receipt = response.focus
        let minutes = receipt?.minutes ?? requestedMinutes
        let end = started.addingTimeInterval(Double(minutes * 60))
        focusSession = NativeFocusSession(taskID: task.id, title: task.title,
            endsAt: end, workSessionID: receipt?.workSessionId,
            token: receipt?.focusToken ?? UUID().uuidString, serverBacked: receipt != nil)
        focusCompletion?.cancel()
        let token = focusSession!.token
        let delay = max(0, end.timeIntervalSinceNow)
        focusCompletion = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            // Wait for any user mutation; never overlap two writes in the shared store.
            while self?.busy == true {
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
            }
            guard let self, self.focusSession?.token == token else { return }
            do { try await self.finishFocus() }
            catch { self.error = "Couldn’t save your focus time. Use Finish to retry." }
        }
    }

    func finishFocus() async throws {
        guard !busy else { throw TaskEditError.busy }
        guard let session = focusSession else { return }
        if !session.serverBacked {
            focusCompletion?.cancel(); focusCompletion = nil
            focusSession = nil
            return
        }
        busy = true
        defer { busy = false }
        var body: [String: Any] = ["focusAction": "finish", "focusToken": session.token,
            "endedAt": ISO8601DateFormatter().string(from: min(Date(), session.endsAt))]
        if let id = session.workSessionID { body["workSessionId"] = id }
        let _: Ignore = try await scheduleRequest("/api/tasks/\(session.taskID)", method: "PATCH", body: JSONSerialization.data(withJSONObject: body))
        focusSession = nil
    }

    /// Uses the same authenticated cookie session as task and assistant requests.
    func transcribeVoice(_ audio: Data) async throws -> String {
        guard aiConsent, voiceConsent else { throw VoiceUploadError.consentRequired }
        let upload = try VoiceUpload(audio: audio)
        do {
            let result: VoiceTranscript = try await assistantResponse {
                try await api.request("/api/transcribe", method: "POST", body: upload.body, contentType: upload.contentType)
            }
            try Task.checkCancellation()
            guard aiConsent, voiceConsent else { throw VoiceUploadError.consentRequired }
            return try result.validatedText()
        } catch APIError.signedOut {
            await reset()
            throw APIError.signedOut
        }
    }

    func spokenTaskAudio(for text: String) async throws -> Data {
        struct Input: Encodable { let consent = true; let text: String }
        guard aiConsent, voiceConsent, let owner = profile?.id, profile?.preference?.voiceEnabled != false
        else { throw VoiceUploadError.consentRequired }
        try Task.checkCancellation()
        let data = try await assistantResponse {
            try await api.requestData("/api/voice/task-reply", method: "POST",
                body: JSONEncoder().encode(Input(text: text)), timeout: 20, expectedMimeType: "audio/wav")
        }
        try Task.checkCancellation()
        guard profile?.id == owner, aiConsent, voiceConsent, profile?.preference?.voiceEnabled != false
        else { throw CancellationError() }
        return data
    }

    /// `ahead`: requested before it is needed, so an ended session is left for the request that needs it to report.
    func speechAudio(for text: String, ahead: Bool = false) async throws -> Data {
        guard aiConsent, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw VoiceUploadError.consentRequired }
        do {
            let data = try await assistantResponse {
                try await api.requestData("/api/speech", method: "POST", body: JSONEncoder().encode(["text": text]), timeout: 50, expectedMimeType: "audio/mpeg")
            }
            try Task.checkCancellation()
            guard aiConsent else { throw VoiceUploadError.consentRequired }
            return data
        }
        catch APIError.signedOut { if !ahead { await reset() }; throw APIError.signedOut }
    }

    @discardableResult
    func askShopping(_ text: String, context: ShoppingRecommendationContext, shareOnce: Bool = false) async -> Bool {
        guard aiConsent || shareOnce, !busy, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        var succeeded=false
        await perform(errorMessage:"Shopping recommendations are unavailable. Please try again.") {
            struct Input:Encodable{let prompt:String;let listName:String;let itemNames:[String]}
            let input=Input(prompt:text,listName:context.listName,itemNames:context.itemNames)
            let result: AssistantTurn = try await assistantResponse(shoppingShareOnce: shareOnce) {
                try await api.request("/api/shopping/recommendations",method:"POST",body:JSONEncoder().encode(input),timeout:40)
            }
            turn=result;lastAssistantPrompt=text;contextID=nil;succeeded=true
        }
        return succeeded
    }
    func ask(_ text: String, accept: Bool? = nil, fromVoice: Bool = false) async -> Bool {
        guard aiConsent, !busy, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.count <= 4000 else { return false }
        if accept == nil, contextID == nil, profile != nil, let previous = turn,
           let request = AskTaskReadback.request(text), var list = taskReadback,
           let answer = list.answer(request) {
            turn = AssistantTurn(createdTaskId: nil, spoken: answer,
                visual: .init(summary: answer, sections: nil, tasks: previous.visual.tasks, next: answer),
                contextActionId: nil, confirmation: nil, executive: nil)
            taskReadback = list
            lastAssistantPrompt = text
            return true
        }
        let proposal = turn?.confirmation?.actionId
        if accept != nil && proposal == nil { return false }
        var succeeded = false
        // Voice owns its retry UI. A root alert would surface after the cover closes.
        // Authentication failures still go through the shared signed-out handler.
        await perform(errorMessage: "Nexdo couldn’t complete that request. Please try again.", presentFailure: !fromVoice) {
            let request = AssistantRequest(transcript: text, contextActionId: contextID, confirmActionId: accept == true ? proposal : nil, rejectActionId: accept == false ? proposal : nil)
            let result: AssistantTurn = try await assistantResponse {
                // Use the same authenticated, timezone-aware list as Today. Older
                // assistant responses can contain only a count and no task card.
                if accept == nil, proposal == nil, AskTaskReadback.asksToday(text) {
                    let owner = profile?.id
                    let generation = assistantGeneration
                    await refreshScheduleIntelligenceIfStale()
                    try Task.checkCancellation()
                    guard profile?.id == owner, assistantGeneration == generation, aiConsent else { throw CancellationError() }
                    if intelligenceError == nil, let today = scheduleIntelligence?.today,
                       let answer = AskTaskReadback.todayTurn(today) { return answer }
                }
                return try await api.request("/api/assistant", method: "POST", body: JSONEncoder().encode(request))
            }
            turn = result; lastAssistantPrompt = text; contextID = result.contextActionId
            if accept == nil, let list = AskTaskReadback(result, question: text) {
                let summary = result.spoken.isEmpty ? result.visual.summary : result.spoken
                turn = AssistantTurn(createdTaskId: nil, spoken: list.includingNames(in: summary),
                    visual: result.visual, contextActionId: result.contextActionId, confirmation: nil, executive: nil)
                if result.contextActionId == nil { taskReadback = list }
            }
            succeeded = true
            if accept == true || result.createdTaskId != nil {
                scheduleDidChange()
                refreshSupplementaryData(afterChange: true)
                try await loadTasks()
            }
        }
        return succeeded
    }
    func weeklySummary(start: String) async throws -> WeeklySummary {
        try await api.request("/api/weekly-summary?start=\(start)", timeout: 30)
    }
    func weeklySummaryTasks(for summary: WeeklySummary) async throws -> WeeklySummary.TaskGroups {
        if let groups = summary.taskGroups { return groups }
        let response: TasksResponse = try await api.request("/api/tasks", timeout: 15)
        return try summary.taskGroups(from: response.tasks)
    }
    func withdrawConsent() {
        askWelcomeCache?.checking.clear()
        askWelcomeCache?.clear()
        assistantGeneration = UUID()
        voiceConsent = false
        aiConsent = false
        turn = nil
        lastAssistantPrompt = nil
        contextID = nil
    }
    func reset() async {
        launchCache?.clear()
        projectRefresh?.cancel()
        if let owner = profile?.id { BriefAlert.clear(owner) }
        BriefAlertRoute.shared.destination = nil
        timeZoneRefresh?.cancel(); timeZoneRefresh = nil
        withdrawConsent()
        seenWellnessGuides.removeAll()
        calendarConnectionGeneration = UUID()
        calendarConnections = []; calendarConnectionsLoaded = false; calendarConnectionsError = nil
        if let owner = profile?.id { await PomodoroStore.cancelAlerts(owner: owner) }
        profileRevision += 1
        projectRevision += 1; projectLoadID = nil; projects = []; projectsLoaded = false; projectsLoading = false; projectsError = nil; unassignedTaskCount = 0
        invalidateScheduleIntelligence()
        taskLoadID = nil; tasksLoading = false; taskRevision += 1
        taskHistory = nil; taskHistoryKnown = false; taskHistoryPending = false; unsettledSince = nil
        supplementaryRefresh?.cancel(); supplementaryRefresh = nil; supplementaryID = nil
        await api.clearSession()
        focusCompletion?.cancel(); focusCompletion = nil
        focusSession = nil
        taskQuery = TaskQuery(); tasksLoadFailed = false; profile = nil; voiceUsage = nil; tasks = []; agenda = nil; scheduleIntelligence = nil; weather = nil
    }
    func bugReportHistory(status: BugReportStatus, cursor: String?) async throws -> BugReportHistoryPage {
        var query = URLComponents()
        query.path = "/api/feedback/bugs"
        query.queryItems = [URLQueryItem(name: "status", value: status.rawValue)]
        if let cursor { query.queryItems?.append(URLQueryItem(name: "cursor", value: cursor)) }
        guard let path = query.string else { throw APIError.invalidResponse }
        return try await api.request(path)
    }

    func submitBugReport(_ input: BugReportInput) async throws -> BugReportReceipt {
        try await api.request("/api/feedback/bugs", method: "POST", body: JSONEncoder().encode(input))
    }

    func submitFeedback(id: UUID, title: String, description: String, stars: Int) async throws {
        struct Input: Encodable { let id: String; let title: String; let description: String; let stars: Int }
        let _: Ignore = try await api.request("/api/feedback", method: "POST",
            body: JSONEncoder().encode(Input(id: id.uuidString, title: title, description: description, stars: stars)))
    }
    func changePassword(current: String, new: String, confirmation: String) async throws {
        struct Input: Encodable { let currentPassword: String; let newPassword: String; let confirmPassword: String }
        let _: Ignore = try await api.request("/api/auth/change-password", method: "POST",
            body: JSONEncoder().encode(Input(currentPassword: current, newPassword: new, confirmPassword: confirmation)))
        await reset()
    }
    func logout() async {
        guard !busy else { return }
        busy = true
        // Remove persisted access before a possibly slow or offline logout request.
        await api.forgetSavedSession()
        let _: Ignore? = try? await api.request("/api/auth/logout", method: "POST")
        await reset(); busy = false
    }
    func deleteAccount() async throws {
        let _: Ignore = try await api.request("/api/account", method: "DELETE")
        await reset()
        // A deleted account should not be greeted by name on the sign-in screen.
        lastSignedInFirstName = nil
        UserDefaults.standard.removeObject(forKey: "nexdo.lastSignedInFirstName")
    }
}


extension AppModel {
    func refreshProjects() async {
        projectRefresh?.cancel()
        projectRefresh = nil
        guard let userID = profile?.id else { return }
        let id = UUID(); projectLoadID = id
        let revision = projectRevision
        projectsLoading = true; projectsError = nil
        defer { if projectLoadID == id { projectsLoading = false; projectLoadID = nil } }
        do {
            let response: ProjectsResponse = try await api.request("/api/projects", timeout: 15)
            guard !Task.isCancelled, profile?.id == userID, projectLoadID == id, projectRevision == revision else { return }
            projects = response.projects; unassignedTaskCount = response.unassignedTaskCount; projectsLoaded = true
        } catch {
            guard !Task.isCancelled, profile?.id == userID, projectLoadID == id, projectRevision == revision else { return }
            if case APIError.signedOut = error { await reset(); self.error = "Your session expired. Please sign in again." }
            else { projectsError = "Couldn’t refresh folders. Check your connection and try again." }
        }
    }
    func saveProject(id: String?, name: String, color: String) async throws {
        guard !projectMutationBusy else { throw TaskEditError.busy }
        guard ProjectQuery.validName(name) else { throw TaskEditError.invalid }
        let userID = profile?.id
        projectMutationBusy = true
        defer { projectMutationBusy = false }
        let response: ProjectResponse = try await api.request(id.map { "/api/projects/\($0)" } ?? "/api/projects", method: id == nil ? "POST" : "PATCH", body: JSONEncoder().encode(ProjectInput(name: name.trimmingCharacters(in: .whitespacesAndNewlines), color: color)))
        guard profile?.id == userID else { return }
        projectRevision += 1
        if let index = projects.firstIndex(where: { $0.id == response.project.id }) { projects[index] = response.project }
        else { projects.append(response.project) }
        projectsLoaded = true; projectsError = nil
        Task { await refreshProjects() }
    }
    func deleteProject(_ project: NexdoProject) async throws {
        guard !projectMutationBusy, !busy else { throw TaskEditError.busy }
        let userID = profile?.id
        projectMutationBusy = true
        defer { projectMutationBusy = false }
        let _: Ignore = try await api.request("/api/projects/\(project.id)", method: "DELETE")
        guard profile?.id == userID else { return }
        projectRevision += 1; taskRevision += 1
        unassignedTaskCount += projects.first(where: { $0.id == project.id })?.totalTaskCount ?? 0
        projects.removeAll { $0.id == project.id }
        func unassign(_ task: NexdoTask) -> NexdoTask { var result = task; if result.projectId == project.id { result.projectId = nil; result.syncVersion = nil }; return result }
        tasks = tasks.map(unassign)
        if let old = agenda { agenda = Agenda(timeZone: old.timeZone, range: old.range, tasks: old.tasks.map(unassign), events: old.events, overdue: old.overdue.map(unassign)) }
        invalidateScheduleIntelligence()
        Task { await refreshProjects(); await refreshScheduleIntelligence() }
    }
    private func reconcileProjectCounts(_ changes: [(old: NexdoTask?, new: NexdoTask)]) {
        projectRevision += 1
        func apply(_ task: NexdoTask, delta: Int) {
            guard task.status != "CANCELLED" else { return }
            if let id = task.projectId, let index = projects.firstIndex(where: { $0.id == id }) {
                projects[index].totalTaskCount = max(0, projects[index].totalTaskCount + delta)
                if task.isDone { projects[index].completedTaskCount = max(0, projects[index].completedTaskCount + delta) }
            } else if task.projectId == nil { unassignedTaskCount = max(0, unassignedTaskCount + delta) }
        }
        for change in changes {
            if let old = change.old { apply(old, delta: -1) }
            apply(change.new, delta: 1)
        }
        projectRefresh?.cancel()
        let revision = projectRevision
        projectRefresh = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(Self.settling)) } catch { return }
            guard let self, !Task.isCancelled, self.projectRevision == revision else { return }
            self.projectRefresh = nil
            await self.refreshProjects()
        }
    }
}

extension Notification.Name {
    static let taskAgentChanged = Notification.Name("nexdo.taskAgentChanged")
}

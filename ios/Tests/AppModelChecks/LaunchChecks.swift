import Foundation

/// Opening the app with a saved session: `bash ios/scripts/check-task-refresh.sh LaunchChecks`.
private struct Reply: Sendable { var status = 200; var body = "{}"; var delay = 0.0 }
private final class Server: @unchecked Sendable {
    private let lock = NSLock()
    private var handler: @Sendable (URLRequest) -> Reply = { _ in Reply() }
    private var seen: [String] = []
    func configure(_ handler: @escaping @Sendable (URLRequest) -> Reply) { lock.withLock { self.handler = handler; seen = [] } }
    func reply(_ request: URLRequest) -> Reply {
        let handle = lock.withLock { seen.append("\(request.httpMethod ?? "GET") \(request.url?.path ?? "")"); return handler }
        return handle(request)
    }
    var requests: [String] { lock.withLock { seen } }
}
private final class ServerProtocol: URLProtocol, @unchecked Sendable {
    static let server = Server()
    private let lock = NSLock()
    private var stopped = false
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let reply = Self.server.reply(request)
        DispatchQueue.global().asyncAfter(deadline: .now() + reply.delay) { [self] in
            guard !lock.withLock({ stopped }) else { return }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: [:])!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(reply.body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }
    override func stopLoading() { lock.withLock { stopped = true } }
}
private final class Saved: SessionStore, @unchecked Sendable {
    private let lock = NSLock()
    private var data: Data?
    init(_ data: Data?) { self.data = data }
    func read() throws -> Data? { lock.withLock { data } }
    func write(_ data: Data) throws { lock.withLock { self.data = data } }
    func remove() { lock.withLock { data = nil } }
}

@main struct LaunchChecks {
    static let origin = URL(string: "https://nexdo.test")!
    static func expect(_ condition: @autoclosure () -> Bool, _ message: String) { precondition(condition(), message) }
    static func me(_ zone: String) -> String { #"{"user":{"id":"qa","name":"QA","email":"qa@example.test","timeZone":"\#(zone)"}}"# }
    @MainActor static func until(_ what: String, _ done: () -> Bool) async throws {
        for _ in 0..<300 where !done() { try await Task.sleep(for: .milliseconds(10)) }
        expect(done(), "Timed out: \(what)")
    }
    @MainActor fileprivate static func model(cache: LaunchCache? = nil) throws -> (AppModel, Saved) {
        let cookie = HTTPCookie(properties: [.name: "harbor_session", .value: "test", .domain: "nexdo.test", .path: "/", .secure: "TRUE", .expires: Date().addingTimeInterval(86_400), HTTPCookiePropertyKey("HttpOnly"): "TRUE"])!
        let saved = Saved(try JSONEncoder().encode(SavedSession(cookie, origin: origin)!))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ServerProtocol.self]
        return (AppModel(api: try APIClient(baseURL: origin, configuration: configuration, store: saved), launchCache: cache), saved)
    }
    @MainActor static func main() async throws {
        let zone = TimeZone.autoupdatingCurrent.identifier, elsewhere = zone == "Asia/Tokyo" ? "Europe/Paris" : "Asia/Tokyo"
        let task = #"{"tasks":[{"id":"one","title":"One","status":"PLANNED","priority":"NORMAL","durationMin":30}]}"#

        // The app opens on the profile. Tasks arrive after it, and say so while they load.
        ServerProtocol.server.configure { request in
            switch request.url!.path {
            case "/api/me": return Reply(body: me(zone), delay: 0.1)
            case "/api/tasks": return Reply(body: task, delay: 0.6)
            default: return Reply(status: 500, delay: 0.2)
            }
        }
        var (account, _) = try model()
        var start = Date()
        await account.restoreSignIn()
        print("open, same time zone: \(Int(Date().timeIntervalSince(start) * 1000)) ms")
        expect(account.startup == .ready && account.profile?.id == "qa", "The app did not open")
        expect(Date().timeIntervalSince(start) < 0.5, "Opening waited for the tasks")
        expect(account.tasksLoading && account.tasks.isEmpty, "An empty task list was not marked as loading")
        try await until("tasks") { !account.tasks.isEmpty }
        try await until("loading ends") { !account.tasksLoading }

        // After travelling, the account's zone moves before the tasks are read, without holding the app back.
        final class Zone: @unchecked Sendable { let lock = NSLock(); var value = ""; func set(_ v: String) { lock.withLock { value = v } }; func get() -> String { lock.withLock { value } } }
        let current = Zone(); current.set(elsewhere)
        ServerProtocol.server.configure { request in
            switch request.url!.path {
            case "/api/me": return Reply(body: me(current.get()), delay: 0.1)
            case "/api/settings": current.set(zone); return Reply(delay: 0.1)
            case "/api/tasks": return Reply(body: task, delay: 0.6)
            default: return Reply(status: 500, delay: 0.2)
            }
        }
        (account, _) = try model()
        start = Date()
        await account.restoreSignIn()
        print("open, new time zone: \(Int(Date().timeIntervalSince(start) * 1000)) ms")
        try await until("tasks after a move") { !account.tasks.isEmpty }
        expect(account.profile?.timeZone == zone, "The account kept the old time zone")
        let order = ServerProtocol.server.requests.filter { $0 != "GET /api/agenda" && $0 != "GET /api/schedule-intelligence" }
        expect(order == ["GET /api/me", "PATCH /api/settings", "GET /api/me", "GET /api/tasks"], "Requests were \(order)")

        // New servers return the saved profile in the guarded PATCH.
        ServerProtocol.server.configure { request in
            switch request.url!.path {
            case "/api/me": return Reply(body: me(elsewhere))
            case "/api/settings": return Reply(body: me(zone).replacingOccurrences(of: "\"user\"", with: "\"profile\""))
            case "/api/tasks": return Reply(body: task)
            default: return Reply(status: 503)
            }
        }
        (account, _) = try model()
        await account.restoreSignIn()
        try await until("settings receipt") { !account.tasks.isEmpty }
        let travel = ServerProtocol.server.requests.filter { $0 != "GET /api/agenda" && $0 != "GET /api/schedule-intelligence" }
        expect(travel == ["GET /api/me", "PATCH /api/settings", "GET /api/tasks"], "Unexpected travel reads: \(travel)")

        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        let cache = LaunchCache(file: file)
        let day = CalendarDates(timeZone: zone).key(Date())
        let first = #"{"tasks":[{"id":"one","title":"Cached","status":"PLANNED","priority":"NORMAL","durationMin":30,"syncVersion":"a"}],"activeVersions":["a"],"history":{"total":1,"labels":"x"}}"#
        let agenda = #"{"timeZone":"\#(zone)","range":{"days":["\#(day)"]},"tasks":[],"overdue":[],"events":[],"syncVersion":"v1"}"#
        ServerProtocol.server.configure { request in
            switch request.url!.path {
            case "/api/me": return Reply(body: me(zone))
            case "/api/tasks": return Reply(body: first)
            case "/api/agenda": return Reply(body: agenda)
            default: return Reply(status: 503)
            }
        }
        (account, _) = try model(cache: cache)
        await account.restoreSignIn()
        try await until("first sync") { account.agenda != nil && !account.tasksLoading }
        expect(account.taskHistoryPending && ServerProtocol.server.requests.filter { $0 == "GET /api/tasks" }.count == 1, "Launch fetched history")
        ServerProtocol.server.configure { request in
            switch request.url!.path {
            case "/api/me": return Reply(body: me(zone), delay: 0.1)
            case "/api/tasks":
                if request.url!.query?.contains("scope=history") == true {
                    return Reply(body: #"{"tasks":[{"id":"two","title":"Done","status":"COMPLETED","priority":"NORMAL","durationMin":30}],"history":{"total":1,"labels":"x"}}"#)
                }
                precondition(request.value(forHTTPHeaderField: "X-Nexdo-Task-Versions") == "a")
                return Reply(body: #"{"tasks":[],"activeVersions":["a"],"history":{"total":1,"labels":"x"}}"#, delay: 0.6)
            case "/api/agenda":
                precondition(request.value(forHTTPHeaderField: "X-Nexdo-Agenda-Version") == "v1")
                return Reply(status: 304, body: "")
            default: return Reply(status: 503)
            }
        }
        (account, _) = try model(cache: cache)
        start = Date()
        await account.restoreSignIn()
        let elapsed = Int(Date().timeIntervalSince(start) * 1000)
        print("Cached tasks and agenda at restore: \(elapsed) ms")
        expect(account.tasks.first?.title == "Cached" && account.agenda != nil && account.tasksLoading, "Did not restore before network")
        try await until("delta") { !account.tasksLoading }
        expect(!account.tasksLoadFailed && account.tasks.count == 1 && account.agenda != nil, "Unchanged rows lost")
        await account.requestTaskHistory()
        expect(account.tasks.count == 2 && !account.taskHistoryPending, "History missing on demand")
        await account.reset()
        let removed = await cache.read()
        expect(removed == nil, "Logout left cached rows")

        for (owner, tz, server, date) in [
            ("other", zone, origin, day), ("qa", elsewhere, origin, day),
            ("qa", zone, URL(string: "https://dev.nexdo.test")!, day), ("qa", zone, origin, "2000-01-01")
        ] {
            let rows = try JSONDecoder().decode(TasksResponse.self, from: Data(first.utf8))
            cache.save(LaunchSnapshot(owner: owner, origin: server, zone: tz, day: date, tasks: rows.tasks, agenda: nil))
            ServerProtocol.server.configure { $0.url!.path == "/api/me" ? Reply(body: me(zone)) : Reply(status: 503) }
            (account, _) = try model(cache: cache)
            await account.restoreSignIn()
            expect(account.tasks.isEmpty, "Reused a different owner, server, day or zone")
            try await until("rejected snapshot") { !account.tasksLoading }
        }

        // Failing to load tasks leaves the app open with its retry message.
        ServerProtocol.server.configure { $0.url!.path == "/api/me" ? Reply(body: me(zone)) : Reply(status: 503) }
        (account, _) = try model()
        await account.restoreSignIn()
        try await until("failure") { account.tasksLoadFailed && !account.tasksLoading }
        expect(account.startup == .ready && account.profile != nil && account.error != nil, "A failed task load closed the app or was not reported")

        // A session that has ended leads to sign-in and is forgotten, whichever request finds out.
        for path in ["/api/me", "/api/tasks"] {
            ServerProtocol.server.configure { $0.url!.path == path ? Reply(status: 401) : Reply(body: me(zone)) }
            let (ended, saved) = try model()
            await ended.restoreSignIn()
            try await until("sign-out after \(path)") { ended.profile == nil }
            try await until("session forgotten after \(path)") { (try? saved.read()) == nil }
            expect(ended.startup == .ready && !ended.tasksLoading, "Sign-in was not offered after \(path)")
        }

        // Offline is not signed out.
        ServerProtocol.server.configure { _ in Reply(status: 503) }
        let (offline, kept) = try model()
        await offline.restoreSignIn()
        expect(offline.startup == .retry && (try? kept.read()) != nil, "A server error signed the person out")
        print("Launch checks passed")
    }
}

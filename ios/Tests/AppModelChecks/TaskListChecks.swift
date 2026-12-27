import Foundation
import Observation

/// Reading, saving and completing tasks: `bash ios/scripts/check-task-refresh.sh TaskListChecks`.
private final class Server: @unchecked Sendable {
    struct Row { var id, status: String; var due: String?; var updated: Int; var repeats = false }
    private let lock = NSLock()
    private var rows: [Row] = [], clock = 0, seen: [String] = []
    // What the server under test does.
    var scopes = true, full = true, labels = "a", failHistory = false, historyDelay = 0.0, pageSize = 2
    var owner = "qa"
    func locked<T>(_ body: (Server) throws -> T) rethrows -> T { try lock.withLock { try body(self) } }
    func seed(_ values: [(String, String, String?)]) { lock.withLock { rows = values.map { clock += 1; return Row(id: $0.0, status: $0.1, due: $0.2, updated: clock) } } }
    func change(_ id: String, _ status: String?) {
        lock.withLock {
            clock += 1
            guard let index = rows.firstIndex(where: { $0.id == id }) else { return }
            if let status { rows[index].status = status; rows[index].updated = clock } else { rows.remove(at: index) }
        }
    }
    func repeats(_ id: String) { lock.withLock { rows[rows.firstIndex { $0.id == id }!].repeats = true } }
    var requests: [String] { lock.withLock { seen } }
    func forget() { lock.withLock { seen = [] } }
    func count(_ prefix: String) -> Int { requests.filter { $0.hasPrefix(prefix) }.count }

    private static func date(_ n: Int) -> String { String(format: "2026-12-01T00:%02d:%02d.000Z", n / 60, n % 60) }
    private static func json(_ row: Row, relations: Bool = true) -> [String: Any] {
        var value: [String: Any] = ["id": row.id, "title": row.id, "status": row.status, "priority": "NORMAL", "durationMin": 30]
        value["dueAt"] = row.due
        if relations { value["subtasks"] = [Any](); value["category"] = ["id": "c", "name": "Home"] }
        if relations && row.repeats { value["recurrence"] = ["frequency": "DAILY", "interval": 1] }
        return value
    }
    private static func order(_ a: Row, _ b: Row) -> Bool {
        a.status != b.status ? a.status < b.status : (a.due ?? "9") != (b.due ?? "9") ? (a.due ?? "9") < (b.due ?? "9") : a.updated < b.updated
    }
    /// The complete list as an older server sends it.
    var complete: [String] { lock.withLock { rows.sorted(by: Self.order).map { "\($0.id):\($0.status)" } } }

    func reply(_ request: URLRequest) -> (status: Int, body: Any, delay: Double) {
        lock.withLock {
            let url = request.url!, method = request.httpMethod ?? "GET"
            seen.append("\(method) \(url.path)" + (url.query.map { "?\($0)" } ?? ""))
            let query = Dictionary(uniqueKeysWithValues: (URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []).map { ($0.name, $0.value ?? "") })
            let finished = rows.filter { ["COMPLETED", "CANCELLED"].contains($0.status) }.sorted { $0.updated > $1.updated }
            let state: [String: Any] = ["total": finished.count, "latest": finished.first.map { Self.date($0.updated) } as Any? ?? NSNull(), "labels": labels]
            if url.path == "/api/tasks", method == "GET" {
                if scopes, query["scope"] == "active" {
                    return (200, ["tasks": rows.filter { !["COMPLETED", "CANCELLED"].contains($0.status) }.sorted(by: Self.order).map { Self.json($0) }, "history": state], 0.01)
                }
                if scopes, query["scope"] == "history" {
                    if failHistory { return (503, [String: Any](), historyDelay) }
                    precondition(query["limit"] == "500", "Unexpected page size")
                    var list = finished.filter { query["since"] == nil || Self.date($0.updated) >= query["since"]! }
                    if let cursor = query["cursor"] { list = list.filter { Self.date($0.updated) < cursor } }
                    let page = list.prefix(pageSize)
                    return (200, ["tasks": page.map { Self.json($0) }, "history": state, "nextCursor": list.count > pageSize ? Self.date(page.last!.updated) as Any : NSNull()], historyDelay)
                }
                return (200, ["tasks": rows.sorted(by: Self.order).map { Self.json($0) }], 0.01)
            }
            if url.path.hasPrefix("/api/tasks/"), method == "PATCH", let index = rows.firstIndex(where: { $0.id == url.lastPathComponent }) {
                let body = (try? JSONSerialization.jsonObject(with: Self.body(request))) as? [String: Any] ?? [:]
                clock += 1; rows[index].updated = clock
                if let status = body["status"] as? String { rows[index].status = status }
                let saved = rows[index]
                var answer: [String: Any] = ["task": Self.json(saved, relations: full)]
                if full { answer["full"] = true }
                if saved.repeats && saved.status == "COMPLETED" {
                    clock += 1
                    let next = Row(id: saved.id + "-next", status: "PLANNED", due: "2026-12-30T00:00:00.000Z", updated: clock, repeats: true)
                    rows.append(next)
                    if full { answer["next"] = Self.json(next) }
                }
                return (200, answer, 0.03)
            }
            if url.path == "/api/agenda" {
                return (200, ["timeZone": "UTC", "range": ["days": [String]()], "tasks": rows.filter { $0.status == "PLANNED" }.map { Self.json($0) }, "events": [Any](), "overdue": [Any]()], 0.02)
            }
            if url.path == "/api/schedule-intelligence" {
                let day = ServerDate.day(ISO8601DateFormatter().string(from: Date()), timeZone: "UTC")!
                return (200, ["today": ["day": day, "timeZone": "UTC", "commitments": 0, "appointments": 0, "tasks": rows.filter { $0.status == "PLANNED" }.count, "overdue": 0,
                    "availableMinutes": 60, "timeline": [Any](), "attention": [Any](), "recommendation": ["title": "t", "explanation": "e", "kind": "task"]] as [String: Any]], 0.05)
            }
            if url.path == "/api/projects" { return (200, ["projects": [Any](), "unassignedTaskCount": 0], 0.01) }
            return (503, [String: Any](), 0.01)
        }
    }
    private static func body(_ request: URLRequest) -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open(); defer { stream.close() }
        var data = Data(), buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable { let n = stream.read(&buffer, maxLength: 4096); if n <= 0 { break }; data.append(buffer, count: n) }
        return data
    }
}
private final class ServerProtocol: URLProtocol, @unchecked Sendable {
    /// By host: an earlier model still settling must not reach a later one’s server.
    nonisolated(unsafe) private static var servers: [String: Server] = [:]
    private static let serversLock = NSLock()
    static func add(_ server: Server) -> URL {
        serversLock.withLock {
            let host = "nexdo\(servers.count).test"
            servers[host] = server
            return URL(string: "https://\(host)")!
        }
    }
    private let lock = NSLock()
    private var stopped = false
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let (status, value, delay) = Self.serversLock.withLock({ Self.servers[request.url!.host!]! }).reply(request)
        let body = try! JSONSerialization.data(withJSONObject: value)
        DispatchQueue.global().asyncAfter(deadline: .now() + delay) { [self] in
            guard !lock.withLock({ stopped }) else { return }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: [:])!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: body)
            client?.urlProtocolDidFinishLoading(self)
        }
    }
    override func stopLoading() { lock.withLock { stopped = true } }
}

@main struct TaskListChecks {
    static func expect(_ condition: @autoclosure () -> Bool, _ message: String) { precondition(condition(), message) }
    @MainActor static func until(_ what: String, _ done: () -> Bool) async throws {
        for _ in 0..<300 where !done() { try await Task.sleep(for: .milliseconds(10)) }
        expect(done(), "Timed out: \(what)")
    }
    @MainActor static func ids(_ model: AppModel) -> [String] { model.tasks.map { "\($0.id):\($0.status)" } }
    private static let sample: [(String, String, String?)] = [
        ("old", "COMPLETED", "2026-11-01T00:00:00.000Z"), ("gone", "CANCELLED", nil), ("older", "COMPLETED", "2026-10-01T00:00:00.000Z"), ("undated", "COMPLETED", nil), ("last", "COMPLETED", "2026-11-20T00:00:00.000Z"),
        ("a", "PLANNED", "2026-12-28T00:00:00.000Z"), ("b", "PLANNED", nil), ("c", "INBOX", "2026-12-27T00:00:00.000Z")]
    @MainActor fileprivate static func start(_ change: (Server) -> Void = { _ in }) throws -> (AppModel, Server) {
        let server = Server()
        server.seed(sample); change(server)
        let url = ServerProtocol.add(server)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ServerProtocol.self]
        let model = AppModel(api: try APIClient(baseURL: url, configuration: configuration))
        model.profile = Profile(id: "qa", name: "QA", email: "qa@example.test", timeZone: "UTC")
        return (model, server)
    }

    @MainActor static func main() async throws {
        try await reading()
        try await races()
        try await saving()
        try await bursts()
        observation()
        print("Task list checks passed")
    }

    @MainActor static func reading() async throws {
        // Open tasks show first; the list is complete, and in the old order, once the history has arrived.
        var (model, server) = try start { $0.historyDelay = 0.15 }
        let first = Task { @MainActor in await model.refreshTasks() }
        try await until("open tasks") { !model.tasks.isEmpty }
        expect(ids(model) == ["c:INBOX", "a:PLANNED", "b:PLANNED"], "Open tasks were \(ids(model))")
        expect(model.taskHistoryPending && model.tasksLoading, "Totals looked final before the history arrived")
        await first.value
        expect(ids(model) == server.complete && !model.taskHistoryPending && !model.tasksLoading, "\(ids(model)) is not \(server.complete)")
        expect(server.count("GET /api/tasks?scope=history") == 3, "Five finished tasks in pages of two take three requests")

        // Nothing changed: one small request.
        server.forget(); await model.refreshTasks()
        expect(server.requests == ["GET /api/tasks?scope=active"], "An unchanged history was read again: \(server.requests)")

        // One more finished: only what changed is read, and the previous history stays visible meanwhile.
        server.change("a", "COMPLETED"); server.forget()
        var fewest = Int.max
        let watch = model.taskChanges.sink { fewest = min(fewest, TaskList.finished($0).count) }
        await model.refreshTasks()
        watch.cancel()
        expect(fewest == 5, "The history shrank to \(fewest) while the new one loaded")
        expect(ids(model) == server.complete, "A finished task was lost")
        expect(server.requests.count == 2 && server.requests[1].contains("since="), "\(server.requests)")

        // Reopened and deleted tasks, and renamed folders, still end in the exact list.
        for step in ["reopen", "delete", "rename"] {
            switch step {
            case "reopen": server.change("old", "PLANNED")
            case "delete": server.change("gone", nil)
            default: server.locked { $0.labels = "b" }
            }
            await model.refreshTasks()
            expect(ids(model) == server.complete, "\(step): \(ids(model)) is not \(server.complete)")
        }

        // A failed history keeps the open tasks and everything already shown, and says so.
        server.locked { $0.failHistory = true }; server.change("c", "COMPLETED")
        await model.refreshTasks()
        expect(model.tasksLoadFailed && !model.tasksLoading && !model.taskHistoryPending, "A failed history was not reported")
        expect(TaskList.finished(model.tasks).count == 4 && model.tasks.contains { $0.id == "b" }, "A failed history lost tasks: \(ids(model))")
        server.locked { $0.failHistory = false }
        await model.refreshTasks()
        expect(!model.tasksLoadFailed && ids(model) == server.complete, "Retry did not recover")

        (model, server) = try start { $0.failHistory = true }
        await model.refreshTasks()
        expect(model.tasks.count == 3 && model.tasksLoadFailed && model.taskHistoryPending, "The first history failure lost the open tasks or hid itself")

        // An older server ignores the scope: one request, the list exactly as sent.
        (model, server) = try start { $0.scopes = false }
        await model.refreshTasks()
        expect(ids(model) == server.complete && server.requests.count == 1 && !model.taskHistoryPending, "An older server was not understood")
        print("PASS: open tasks first, history paged, reused, updated, repaired; failures and older servers")
    }

    @MainActor static func races() async throws {
        // A task completed while the first history loads is neither undone nor counted twice, and the history still arrives.
        var (model, server) = try start { $0.historyDelay = 0.15 }
        let load = Task { @MainActor in await model.refreshTasks() }
        try await until("open tasks") { !model.tasks.isEmpty }
        await model.complete(model.tasks.first { $0.id == "a" }!)
        expect(model.tasks.first { $0.id == "a" }?.isDone == true, "The completion was not shown at once")
        await load.value
        expect(ids(model) == server.complete && !model.taskHistoryPending, "\(ids(model)) is not \(server.complete)")

        // Signing out while it loads: nothing of the old account appears.
        (model, server) = try start { $0.historyDelay = 0.15 }
        let stale = Task { @MainActor in await model.refreshTasks() }
        try await until("open tasks") { !model.tasks.isEmpty }
        await model.reset()
        model.profile = Profile(id: "other", name: "Other", email: "other@example.test", timeZone: "UTC")
        await stale.value
        expect(model.tasks.isEmpty && !model.tasksLoading && !model.taskHistoryPending, "Another account saw the first one’s tasks")
        print("PASS: saves and account changes during a history read")
    }

    @MainActor static func saving() async throws {
        for full in [true, false] {
            let (model, server) = try start { $0.full = full; $0.repeats("a") }
            await model.refreshTasks()
            // Details and schedule are two saves.
            let task = model.tasks.first { $0.id == "b" }!
            let original = TaskDraft(task: task)
            var draft = original
            draft.title = "b"; draft.notes = "More"; draft.schedule = Date(timeIntervalSince1970: 4_100_000_000)
            server.forget()
            try await model.saveTaskDetails(task: task, draft: draft, original: original)
            print("  saving details and schedule, \(full ? "new" : "older") server: \(server.count("PATCH")) saves, \(server.count("GET /api/tasks")) task reads")
            expect(server.count("PATCH") == 2 && server.count("GET /api/tasks") == (full ? 0 : 2), "\(server.requests)")
            expect(model.tasks.first { $0.id == "b" }?.category != nil, "Saving lost the category")

            server.forget()
            try await model.changeTaskStatus(model.tasks.first { $0.id == "a" }!, status: "COMPLETED")
            expect(ids(model) == server.complete, "\(ids(model)) is not \(server.complete)")
            expect(server.count("GET /api/tasks") == (full ? 0 : 1), "\(server.requests)")
        }
        print("PASS: complete answers replace reloading; older servers are reloaded as before")
    }

    @MainActor static func bursts() async throws {
        let many = (0..<5).map { ("t\($0)", "PLANNED", String?.some("2026-12-2\($0)T00:00:00.000Z")) }
        let (model, server) = try start { $0.seed(many + [("rest", "PLANNED", nil)]) }
        await model.refreshTasks()
        await model.refreshScheduleIntelligence()
        expect(model.scheduleIntelligence?.today.tasks == 6, "Unexpected analysis")
        server.forget()
        for index in 0..<5 {
            await model.complete(model.tasks.first { $0.id == "t\(index)" }!)
            expect(model.scheduleIntelligence == nil && model.intelligenceLoading, "An outdated analysis stayed on screen")
        }
        try await until("analysis") { !model.intelligenceLoading }
        try await Task.sleep(for: .milliseconds(700))
        print("  completing five in a row: \(server.count("GET /api/schedule-intelligence")) analysis, \(server.count("GET /api/agenda")) agenda, \(server.count("GET /api/tasks")) task reads")
        expect(server.count("GET /api/projects") == 1, "Expected one folder refresh: \(server.requests)")
        expect(server.count("GET /api/schedule-intelligence") == 1 && server.count("GET /api/agenda") == 1 && server.count("GET /api/tasks") == 0, "\(server.requests)")
        expect(model.scheduleIntelligence?.today.tasks == 1 && model.agenda?.tasks.map(\.id) == ["rest"], "The last completion is missing from the result")
        expect(ids(model) == server.complete, "\(ids(model)) is not \(server.complete)")

        // An unbroken run is not put off for ever.
        server.forget()
        let end = Date().addingTimeInterval(4.2)
        while Date() < end {
            await model.complete(model.tasks.first { $0.id == "rest" }!)
            try await Task.sleep(for: .milliseconds(200))
        }
        expect(server.count("GET /api/schedule-intelligence") >= 1, "Constant changes kept the analysis waiting")
        try await until("analysis") { !model.intelligenceLoading }
        print("PASS: a burst of completions ends in one reading of the latest state")
    }

    /// A view reading one value is not redrawn for another.
    @MainActor static func observation() {
        final class Flag: @unchecked Sendable { var fired = false }
        let model = AppModel(api: try! APIClient(baseURL: URL(string: "https://nexdo.test")!))
        func redraws(_ read: () -> Void, on change: () -> Void) -> Bool {
            let flag = Flag()
            withObservationTracking(read) { flag.fired = true }
            change(); return flag.fired
        }
        expect(!redraws({ _ = model.tasks; _ = model.profile }, on: { model.voiceConsent = true }), "An unrelated change redrew the task list")
        expect(redraws({ _ = model.tasks }, on: { model.tasks = [] }), "A new list did not redraw")
        expect(redraws({ _ = model.minute }, on: { model.minutePassed() }), "The clock did not redraw")
        model.profile = Profile(id: "a", name: "", email: "", timeZone: "UTC"); model.voiceConsent = true
        model.profile = Profile(id: "b", name: "", email: "", timeZone: "UTC")
        expect(!model.voiceConsent, "Consent followed the phone to another account")
        print("PASS: views are redrawn for what they read")
    }
}

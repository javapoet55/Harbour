import Foundation

private struct Reply: Sendable {
    var status = 200
    var body = "{}"
    var headers: [String: String] = [:]
    var delay: Double = 0
    var failure: URLError.Code? = nil
}
private final class MockState: @unchecked Sendable {
    private let lock = NSLock()
    private var handler: @Sendable (URLRequest) -> Reply = { _ in Reply() }
    private var requests: [URLRequest] = []
    func configure(_ handler: @escaping @Sendable (URLRequest) -> Reply) {
        lock.withLock { self.handler = handler; requests = []; scheduleReads = 0 }
    }
    func reply(_ request: URLRequest) -> Reply {
        let handle = lock.withLock { requests.append(request); return handler }
        return handle(request)
    }
    private var scheduleReads = 0
    func recordScheduleRead() { lock.withLock { scheduleReads += 1 } }
    func writes(_ path: String) -> Int {
        lock.withLock { requests.filter { $0.url?.path == path }.count - scheduleReads }
    }
    func count(_ path: String, query: String? = nil) -> Int {
        lock.withLock { requests.filter { $0.url?.path == path && (query == nil || $0.url?.query == query) }.count }
    }
}
private final class MockProtocol: URLProtocol, @unchecked Sendable {
    static let state = MockState()
    private let lock = NSLock()
    private var stopped = false
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let reply = Self.state.reply(request)
        DispatchQueue.global().asyncAfter(deadline: .now() + reply.delay) { [self] in
            guard !lock.withLock({ stopped }) else { return }
            if let failure = reply.failure {
                client?.urlProtocol(self, didFailWithError: URLError(failure))
                return
            }
            let response = HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: reply.headers)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(reply.body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }
    override func stopLoading() { lock.withLock { stopped = true } }
}

private final class SpeechFixture: TaskSpeechInput, @unchecked Sendable {
    private let lock = NSLock()
    private var callback: (@MainActor @Sendable (TaskSpeechEvent) -> Void)?
    private var flushes = 0
    var endCount: Int { lock.withLock { flushes } }
    func authorize() async -> Bool { true }
    var holdReady = false
    private var phone = false
    var prefersPhone: Bool { lock.withLock { phone } }
    func begin(preferPhone: Bool, shortAnswer: Bool, _ receive: @escaping @MainActor @Sendable (TaskSpeechEvent) -> Void) {
        lock.withLock { callback = receive; phone = preferPhone }
        if holdReady { Task { @MainActor in receive(.waitingForSound) }; return }
        Task { @MainActor in receive(.ready(input: preferPhone ? "iPhone mic" : "Bluetooth mic")) }
    }
    @MainActor func emit(_ event: TaskSpeechEvent) { lock.withLock { callback }?(event) }
    func endAudio() { lock.withLock { flushes += 1 } }
    func cancel() {} // Deliberately keep callbacks to simulate late results.
}

@MainActor private final class SpeechExecutor: VoiceToolExecuting {
    let account: AppModel
    let calendarOnly: Bool
    init(_ account: AppModel, calendarOnly: Bool = false) { self.account = account; self.calendarOnly = calendarOnly }
    func execute(name: String, arguments: Data, sessionID: UUID, callID: String) async throws -> Data {
        try await account.executeVoiceTool(name: name, arguments: arguments, sessionID: sessionID, callID: callID, calendarOnly: calendarOnly)
    }
}

@main
struct TaskRefreshChecks {
    @MainActor static func model() throws -> AppModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [MockProtocol.self]
        let api = try APIClient(baseURL: URL(string: "https://nexdo.test")!, configuration: configuration)
        let model = AppModel(api: api)
        model.profile = Profile(id: "qa", name: "QA", email: "qa@example.test", timeZone: "America/Los_Angeles")
        return model
    }
    static func expect(_ condition: @autoclosure () -> Bool, _ message: String) {
        precondition(condition(), message)
    }
    static func body(_ request: URLRequest) -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open(); defer { stream.close() }
        var data = Data(); var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }
    static var accountReply: String { #"{"user":{"id":"qa","name":"QA","email":"qa@example.test","timeZone":"\#(TimeZone.autoupdatingCurrent.identifier)"}}"# }
    @MainActor static func main() async throws {
        // A hanging/failing optional service must not keep Tasks loading.
        MockProtocol.state.configure { request in
            if request.url?.path == "/api/tasks" {
                expect(request.timeoutInterval == 15, "Task reads need a bounded timeout")
                return Reply(body: "{\"tasks\":[]}", delay: 0.02)
            }
            // The account's time zone decides which day tasks belong to, so this read is not optional.
            if request.url?.path == "/api/me" {
                return Reply(body: accountReply)
            }
            return Reply(status: 500, delay: 1)
        }
        let first = try model()
        let start = Date()
        await first.refresh()
        expect(Date().timeIntervalSince(start) < 0.5, "Task refresh waited for optional services")
        expect(!first.tasksLoading && !first.busy && !first.tasksLoadFailed && first.error == nil, "Refresh did not settle independently")
        expect(MockProtocol.state.count("/api/tasks") == 1, "Slow timezone check skipped tasks")
        await first.reset()
        print("PASS: task refresh finishes before slow optional services")

        // A profile read or timezone write outage must not suppress fresh task data.
        for failedPath in ["/api/me", "/api/settings"] {
            let account = try model()
            let other = TimeZone.autoupdatingCurrent.identifier == "Asia/Tokyo" ? "America/Los_Angeles" : "Asia/Tokyo"
            MockProtocol.state.configure { request in
                switch request.url?.path {
                case "/api/tasks":
                    return Reply(body: #"{"tasks":[{"id":"fresh","title":"Fresh","status":"PLANNED","priority":"NORMAL","durationMin":30}]}"#)
                case "/api/me" where failedPath != "/api/me":
                    return Reply(body: #"{"user":{"id":"qa","name":"QA","email":"qa@example.test","timeZone":"\#(other)"}}"#)
                default: return Reply(status: 500)
                }
            }
            await account.refreshToday()
            expect(MockProtocol.state.count(failedPath) == 1, "Missing timezone failure fixture")
            expect(account.tasks.first?.id == "fresh" && !account.tasksLoadFailed && !account.tasksLoading, "Timezone failure blocked tasks")
            expect(account.profile?.id == "qa" && account.error == nil, "Timezone failure interrupted the session")
            await account.reset()
            print("PASS: Today loads fresh tasks when \(failedPath) fails")
        }

        // Inline failure retains data, and a subsequent retry clears the error.
        let second = try model()
        let retained = NexdoTask(id: "retained", title: "Keep me", status: "PLANNED", priority: "NORMAL", durationMin: 30, notes: nil, startAt: nil, dueAt: nil)
        second.tasks = [retained]
        MockProtocol.state.configure { _ in Reply(status: 500) }
        await second.refreshTasks()
        expect(second.tasks.first?.id == "retained" && second.tasksLoadFailed && !second.tasksLoading && second.error == nil, "Failure lost tasks or raised a blocking alert")
        MockProtocol.state.configure { _ in Reply(body: "{\"tasks\":[]}") }
        await second.refreshTasks()
        expect(!second.tasksLoadFailed && !second.tasksLoading, "Retry did not clear loading/error")
        await second.reset()
        print("PASS: failed task read retains data; retry settles")

        // Duplicate loads coalesce; an old GET cannot erase a successful POST.
        MockProtocol.state.configure { request in
            if request.httpMethod == "POST" {
                let input = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                let at = input["startAt"] as! String
                let payload: [String: Any] = ["task": ["id": "created", "title": input["title"]!, "notes": "", "status": "PLANNED", "priority": "NORMAL", "durationMin": 30, "startAt": at, "dueAt": at]]
                return Reply(body: String(data: try! JSONSerialization.data(withJSONObject: payload), encoding: .utf8)!)
            }
            return Reply(body: "{\"tasks\":[]}", delay: 0.3)
        }
        let third = try model()
        let pending = Task { await third.refreshTasks() }
        try await Task.sleep(for: .milliseconds(50))
        await third.refreshTasks()
        expect(MockProtocol.state.count("/api/tasks") == 1, "Duplicate task requests were started")
        let saved = await third.saveTask(id: nil, title: "New task", notes: "", duration: 30)
        expect(saved && third.taskQuery.date == .today, "Create must reveal Today")
        expect(third.taskQuery.results(third.tasks, timeZone: "America/Los_Angeles").first?.id == "created", "Created task not visible today")
        await pending.value
        expect(third.tasks.first?.id == "created", "Old task response erased a successful creation")
        expect(MockProtocol.state.count("/api/agenda") == 0, "Task save/refresh fetched unrelated data")
        await third.reset()
        print("PASS: Today creation, duplicate refresh protection, stale GET protection")

        MockProtocol.state.configure { _ in Reply(failure: .timedOut) }
        let timedOut = try model()
        await timedOut.refreshTasks()
        expect(!timedOut.tasksLoading && !timedOut.busy && timedOut.tasksLoadFailed && timedOut.error == nil, "Timeout left a spinner or blocking dialog")
        await timedOut.reset()
        print("PASS: timed-out task request clears spinner and permits retry")

        // The observed legacy login redirect is an expired session, not a spinner loop.
        MockProtocol.state.configure { _ in Reply(status: 307, headers: ["Location": "/login"]) }
        let fourth = try model()
        await fourth.refreshTasks()
        expect(fourth.profile == nil && !fourth.tasksLoading && fourth.error != nil, "Login redirect did not end expired session")
        print("PASS: same-origin login redirect ends expired session")

        MockProtocol.state.configure { _ in Reply(status: 307, headers: ["Location": "https://elsewhere.test/login"]) }
        let fifth = try model()
        await fifth.refreshTasks()
        expect(fifth.profile != nil && fifth.tasksLoadFailed, "External redirect was treated as trusted login")
        expect(MockProtocol.state.count("/login") == 0, "Redirect was followed")
        await fifth.reset()
        print("PASS: external redirect is never followed")

        let refreshing = try model()
        let emptyDay = #"{"timeZone":"America/Los_Angeles","range":{"days":["2026-12-19"]},"tasks":[],"events":[],"overdue":[]}"#
        let preDelete = emptyDay.replacingOccurrences(of: #""events":[]"#, with: #""events":[{"id":"old","title":"Old","startAt":"2026-12-19T20:00:00Z","endAt":"2026-12-19T21:00:00Z"}]"#)
        refreshing.agenda = try JSONDecoder().decode(Agenda.self, from: Data(preDelete.utf8))
        MockProtocol.state.configure { request in
            if request.url?.path == "/api/agenda" { return Reply(body: preDelete, delay: 0.3) }
            if request.url?.path == "/api/tasks" { return Reply(body: #"{"tasks":[]}"#) }
            return Reply(status: 503)
        }
        try await refreshing.load()
        try await Task.sleep(for: .milliseconds(50))
        expect(MockProtocol.state.count("/api/agenda") == 1, "Missing pre-delete request")
        MockProtocol.state.configure { request in
            if request.url?.path == "/api/agenda" { return Reply(body: emptyDay, delay: 0.08) }
            if request.url?.path == "/api/tasks" { return Reply(body: #"{"tasks":[]}"#) }
            return Reply(status: 503)
        }
        refreshing.calendarDidChange(eventID: "old")
        expect(refreshing.agenda?.events.isEmpty == true, "Deleted event still visible")
        try await Task.sleep(for: .milliseconds(400))
        expect(refreshing.agenda?.events.isEmpty == true, "Late agenda resurrected an event")
        await refreshing.reset()
        print("PASS: calendar deletion supersedes a stale in-flight agenda")

        let batch = try model()
        batch.tasks = ["one", "two"].map { id in
            NexdoTask(id: id, title: id, status: "PLANNED", priority: "NORMAL", durationMin: 30,
                      notes: nil, startAt: "2020-01-01T12:00:00Z", dueAt: nil)
        }
        let slot = Date(timeIntervalSince1970: 4_100_000_000)
        MockProtocol.state.configure { _ in
            Reply(status: 409, body: #"{"error":"Conflict","code":"SCHEDULE_WARNING","warnings":["Busy slot"]}"#)
        }
        do {
            try await batch.rescheduleOverdue(batch.tasks, startingAt: slot)
            preconditionFailure("Batch approved a conflict")
        } catch let failure as AppModel.BatchScheduleFailure {
            expect(failure.reason.contains("Busy slot") && failure.retryAt == slot, "Conflict or slot lost")
            expect(MockProtocol.state.count("/api/tasks/one") == 1, "Silently retried a conflict")
            expect(MockProtocol.state.count("/api/tasks/two") == 0, "Batch continued after conflict")
        }
        MockProtocol.state.configure { request in
            guard request.url?.path == "/api/tasks/one" else { return Reply(status: 503) }
            return Reply(body: #"{"task":{"id":"one","title":"one","status":"PLANNED","priority":"NORMAL","durationMin":30,"startAt":"2099-12-03T16:53:20Z"}}"#)
        }
        do {
            try await batch.rescheduleOverdue(batch.tasks, startingAt: slot)
            preconditionFailure("Second write failed but batch reported success")
        } catch let failure as AppModel.BatchScheduleFailure {
            expect(failure.retryAt == slot.addingTimeInterval(1800), "Retry would overlap prior save")
            expect(OverdueTasks.results(batch.tasks).map(\.id) == ["two"], "First saved task would be replayed")
        }
        await batch.reset()
        print("PASS: bulk conflicts and recovery from partial failure")

        try await checkAskTaskList()
        try await checkAskMicrophone()
        try await checkCalendarMicrophone(overlap: false)
        for phrase in ["No thanks", "Please wrap up my calendar session"] {
            try await checkCalendarMicrophone(overlap: false, earlyExit: phrase)
        }
        try await checkCalendarMicrophone(overlap: true)
        try await checkCalendarMicrophone(overlap: true, approve: true)
        for answer in ["second", "11:30 AM", "11.30 a.m.", "Can we start half an hour later?", "presence", "partial"] {
            try await checkCalendarMicrophone(overlap: true, move: answer)
        }
        for count in [0, 2] { try await checkCalendarMicrophone(overlap: false, expectedCopies: count) }
        try await checkAssistantSession()
        try await checkSpokenTask()
        for scenario in ["recoverBackground", "done", "pause", "duringSave", "silent", "micRetry", "keyboard", "cancel", "latePartial", "conflict", "conflictChoice", "conflictClock", "conflictNatural", "conflictTime", "conflictAgain", "conflictOverride", "conflictAudio", "noise", "switchInput", "keyboardDone", "emptyFinal", "finalOnly", "partialOnly", "fragmentPause", "repeatTask", "noWords", "continuedSpeech", "noMore", "doneForNow", "yesMore", "nextMore", "cancelFarewell", "failedFarewell", "clarifyNo", "secondTask"] {
            try await checkVoiceTurn(scenario)
        }
    }

    @MainActor static func checkCalendarMicrophone(overlap: Bool, approve: Bool = false, expectedCopies: Int = 1, earlyExit: String? = nil, move: String? = nil) async throws {
        let record = #"{"id":"evt","title":"Dentist","startAt":"2099-01-01T19:00:00.000Z","endAt":"2099-01-01T19:30:00.000Z"}"#
        let saved = move == nil ? record : record.replacingOccurrences(of: "19:30:", with: "20:00:").replacingOccurrences(of: "19:00:", with: "19:30:")
        let account = try model()
        account.profile = Profile(id: "qa", name: "QA Tester", email: "qa@example.test", timeZone: "America/Los_Angeles")
        account.aiConsent = true
        account.voiceConsent = true
        let mic = SpeechFixture()
        let session = SpokenTaskSession(input: mic)
        func wait(_ until: () -> Bool) async throws {
            for _ in 0..<200 {
                if until() { return }
                try await Task.sleep(for: .milliseconds(10))
            }
            preconditionFailure("Calendar mic stalled at \(session.status)")
        }
        MockProtocol.state.configure { request in
            switch request.url?.path {
            case "/api/voice/usage":
                return Reply(body: #"{"month":"2026-12","usedSeconds":15,"limitMinutes":100,"remainingSeconds":5985,"asOf":"2026-12-24"}"#)
            case "/api/voice/task-plan":
                let payload = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                expect(payload["scope"] as? String == "calendar" && payload["realtime"] == nil, "Wrong planning scope")
                if payload["transcript"] as? String == "Can we start half an hour later?" {
                    expect((payload["pending"] as? String)?.contains("2099-01-01T19:30:00Z") == true, "Missing Calendar context")
                    return Reply(body: #"{"action":"review","title":"Changed title","startAt":"2099-01-01T19:30:00Z","endAt":"2099-01-01T22:00:00Z"}"#)
                }
                if payload["transcript"] as? String == "Please wrap up my calendar session" {
                    return Reply(body: #"{"action":"finish"}"#)
                }
                expect(payload["transcript"] as? String == "Dentist" && payload["audio"] == nil, "Only send text")
                return Reply(body: #"{"action":"review","title":"Dentist","startAt":"2099-01-01T11:00:00-08:00","endAt":"2099-01-01T11:30:00-08:00","location":"Suite 4"}"#)
            case "/api/realtime/tool":
                let payload = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                expect(payload["scope"] as? String == "calendar", "Calendar save used the wrong scope")
                if payload["name"] as? String == "get_schedule" {
                    return Reply(body: #"{"success":true,"tasks":[],"events":[{"startAt":"2099-01-01T19:00:00Z","endAt":"2099-01-01T19:30:00Z"}]}"#)
                }
                expect(payload["name"] as? String == "create_calendar_event", "Calendar attempted to write a task")
                let args = payload["arguments"] as! [String: Any]
                expect(args["location"] as? String == "Suite 4", "Wrong event")
                if move != nil && MockProtocol.state.count("/api/realtime/tool") == 3 {
                    expect(args["title"] as? String == "Dentist", "Changed event title")
                    expect(args["startAt"] as? String == "2099-01-01T19:30:00Z" && args["endAt"] as? String == "2099-01-01T20:00:00Z", "Wrong revised time")
                    expect(args["allowScheduleConflict"] == nil, "Never override a new conflict")
                    return Reply(body: #"{"success":true,"event":\#(saved)}"#)
                }
                if approve && MockProtocol.state.count("/api/realtime/tool") == 3 {
                    expect(args["allowScheduleConflict"] as? Bool == true, "Lost spoken approval")
                    return Reply(body: #"{"success":true,"event":\#(record)}"#)
                }
                expect(args["allowScheduleConflict"] == nil, "Implicit approval")
                if !overlap { return Reply(body: #"{"success":true,"event":\#(record)}"#) }
                if move != nil && move != "second" && move != "11:30 AM" {
                    return Reply(body: #"{"success":false,"duplicate":true}"#)
                }
                return Reply(body: #"{"success":false,"requiresConfirmation":true,"warnings":["Overlap"]}"#)
            case "/api/voice/task-reply":
                let payload = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                if overlap && MockProtocol.state.count("/api/voice/task-reply") == 2 {
                    let text = payload["text"] as? String ?? ""
                    expect(text.contains("10:30") && text.contains("11:30") && (text.contains("first or second") || text.contains("already")), "Missing spoken alternatives")
                }
                if payload["text"] as? String == "You’re all set. Bye, QAaaa!" {
                    return Reply(body: "hold-farewell", headers: ["Content-Type": "audio/wav"])
                }
                return Reply(body: "fixture", headers: ["Content-Type": "audio/wav"])
            case "/api/tasks" where request.httpMethod == "GET": return Reply(status: 503)
            case "/api/agenda":
                let rows = [saved, saved.replacingOccurrences(of: "evt", with: "second")].prefix(expectedCopies).joined(separator: ",")
                return Reply(body: #"{"timeZone":"America/Los_Angeles","range":{"days":["2099-01-01"]},"tasks":[],"events":[\#(rows)],"overdue":[]}"#)
            case "/api/schedule-intelligence": return Reply(status: 503)
            case "/api/me": return Reply(body: accountReply)
            default: preconditionFailure("Unexpected Calendar voice route: \(request.url!.path)")
            }
        }
        var dismissed = false
        await session.start(model: account, executor: SpeechExecutor(account, calendarOnly: true), calendarOnly: true) { dismissed = true }
        func verifyFarewell(_ phrase: String) async throws {
            mic.emit(.words(phrase, final: true))
            try await wait { VoicePlayback.heldFarewell != nil }
            expect(!dismissed && session.phase == .closing && !session.capturing, "Calendar must wait for goodbye audio")
            VoicePlayback.heldFarewell?(true)
            expect(dismissed && !session.capturing, "Calendar should close after playback")
        }
        try await wait { session.capturing }
        expect(session.reply == "Hi QA! What event would you like to add?", "Missing Calendar greeting")
        expect(MockProtocol.state.count("/api/voice/task-reply") == 1 && MockProtocol.state.count("/api/realtime/tool") == 0, "Greeting should play once without creating events")
        if let earlyExit {
            try await verifyFarewell(earlyExit)
            expect(MockProtocol.state.count("/api/realtime/tool") == 0, "Unexpected Calendar write")
            await account.reset()
            print("PASS: Calendar farewell before save - \(earlyExit)")
            return
        }
        mic.emit(.words("Dentist", final: true))
        mic.emit(.words("Dentist", final: true))
        if expectedCopies != 1 {
            try await wait { session.error != nil }
            expect(session.reply.isEmpty && MockProtocol.state.count("/api/voice/task-reply") == 1, "False save confirmation")
            expect(MockProtocol.state.count("/api/realtime/tool") == 1, "Repeated an uncertain save")
            await account.reset()
            print("PASS: Calendar withheld confirmation for \(expectedCopies) matches")
            return
        }
        if !overlap {
            try await wait { session.reply.contains("Dentist") && session.capturing }
            expect(session.appointment == nil && session.conflict == nil, "Unexpected manual review")
            expect(MockProtocol.state.count("/api/realtime/tool") == 1, "Duplicate automatic save")
            try await verifyFarewell("No")
            await account.reset()
            print("PASS: Calendar automatic save, resume and personalized goodbye")
            return
        }
        try await wait { session.appointment != nil }
        expect(MockProtocol.state.count("/api/voice/task-plan") == 1, "Duplicate turn")
        expect(MockProtocol.state.count("/api/realtime/tool") == 2, "Expected one save attempt and one schedule read")
        try await wait { session.conflict != nil }
        expect((session.conflict == "Overlap" || session.duplicateAppointment) && session.appointment?.location == "Suite 4", "Lost appointment on conflict")
        if let move {
            try await wait { session.capturing }
            expect(session.alternatives == ["2099-01-01T18:30:00Z", "2099-01-01T19:30:00Z"], "Incorrect option order")
            if move == "presence" || move == "11.30 a.m." {
                mic.emit(.unrecognized)
                try await Task.sleep(for: .seconds(9))
                expect(session.capturing && MockProtocol.state.count("/api/voice/task-reply") == 2, "Premature check-in")
                try await wait { session.reply == "Hi QA, are you there?" && session.capturing }
                if move == "presence" {
                    mic.emit(.words("Yes", final: true))
                    try await wait { session.capturing && session.reply.contains("already") }
                    expect(MockProtocol.state.count("/api/realtime/tool") == 2, "Check-in approved a save")
                } else {
                    try await Task.sleep(for: .seconds(14))
                    expect(session.capturing && !dismissed, "Closed before 15 seconds")
                }
                mic.emit(.words("11.30 a.m.", final: true))
            } else if move == "partial" {
                mic.emit(.words("Save anyway", final: false))
                mic.emit(.unrecognized)
                try await wait { session.capturing && session.reply.contains("different time") }
                expect(MockProtocol.state.count("/api/realtime/tool") == 2, "Partial approval")
                mic.emit(.words("11:30 AM", final: true))
            } else {
                mic.emit(.words(move, final: true))
                if move.hasPrefix("Can we") {
                    try await wait { session.capturing && session.reply.contains("Should I save") }
                    expect(MockProtocol.state.count("/api/realtime/tool") == 2, "Planner wrote without confirmation")
                    mic.emit(.words("Yes", final: true))
                }
            }
            try await wait { session.reply.contains("Dentist") && session.capturing }
            expect(MockProtocol.state.count("/api/realtime/tool") == 3, "Duplicate revised event")
            session.stop()
            await account.reset()
            print("PASS: Calendar spoken reschedule via \(move)")
            return
        }
        if approve {
            try await wait { session.capturing }
            mic.emit(.words("Save anyway", final: true))
            session.confirmAppointment()
            try await wait { session.reply.contains("Dentist") && session.capturing }
            expect(MockProtocol.state.count("/api/realtime/tool") == 3, "Duplicate conflict approval")
            // The normal dashboard refresh also reads the agenda. Only count the event-day check.
            let day = CalendarDates(timeZone: "America/Los_Angeles").key(ServerDate.parse("2099-01-01T19:00:00.000Z")!)
            expect(MockProtocol.state.count("/api/agenda", query: "from=\(day)&days=1") == 1, "Expected a single save verification")
            session.stop()
            await account.reset()
            print("PASS: Spoken approval and simultaneous button tap save just once")
            return
        }
        session.stop()
        session.confirmAppointment()
        expect(MockProtocol.state.count("/api/realtime/tool") == 2, "Duplicate save or automatic conflict override")
        await account.reset()
        print("PASS: Calendar mic, screened draft, automatic save and conflict review")
    }

    @MainActor static func checkAskTaskList() async throws {
        for hasID in [false, true] {
            let account = try model()
            account.profile = Profile(id: "qa", name: "QA", email: "qa@example.test", timeZone: "UTC")
            account.allowAskByVoice()
            let question = "How many work tasks do I have today?"
            MockProtocol.state.configure { request in
                let payload = try! JSONSerialization.jsonObject(with: body(request)) as! [String: String]
                if payload["transcript"] == question {
                    let id = hasID ? #","contextActionId":"task-read""# : ""
                    return Reply(body: #"{"spoken":"You have 2 tasks for today.","visual":{"summary":"Two tasks","tasks":["Call Sam","Send invoice"]}"# + id + "}")
                }
                expect(hasID && payload == ["transcript": "What are those?", "contextActionId": "task-read"], "Missing or incorrect list context")
                return Reply(body: #"{"spoken":"Call Sam. Send invoice.","visual":{"summary":"Both tasks"},"contextActionId":"task-read"}"#)
            }
            let initial = await account.ask(question)
            expect(initial && account.turn?.spoken == "You have 2 tasks for today. Call Sam. Send invoice.", "Task names were not spoken")
            expect(account.isTaskFollowUp("What are those?") && !account.isTaskFollowUp("What is the sky?"), "Follow-up classification")
            let followed = await account.ask("What are those?")
            expect(followed && account.turn?.spoken == "Call Sam. Send invoice.", "Lost task list")
            expect(MockProtocol.state.count("/api/assistant") == (hasID ? 2 : 1), "A context-free follow-up was sent")
            account.turn = nil
            expect(!account.isTaskFollowUp("What are those?"), "List survived clearing the conversation")
        }
        print("PASS: Ask task names and follow-up with and without a server context ID")
    }

    @MainActor static func checkAskMicrophone() async throws {
        let account = try model()
        account.profile = Profile(id: "qa", name: "QA", email: "qa@example.test", timeZone: TimeZone.autoupdatingCurrent.identifier)
        account.aiConsent = true
        let mic = SpeechFixture()
        let session = SpokenTaskSession(input: mic)
        var dismissed = false
        func wait(_ until: () -> Bool) async throws {
            for _ in 0..<200 {
                if until() { return }
                try await Task.sleep(for: .milliseconds(10))
            }
            preconditionFailure("Ask mic stalled at \(session.status)")
        }
        MockProtocol.state.configure { request in
            switch request.url?.path {
            case "/api/voice/usage":
                return Reply(body: #"{"month":"2026-12","usedSeconds":15,"limitMinutes":100,"remainingSeconds":5985,"asOf":"2026-12-24"}"#)
            case "/api/assistant":
                let payload = try! JSONSerialization.jsonObject(with: body(request)) as! [String: String]
                if payload["transcript"] == "What is due today?" {
                    return Reply(body: #"{"spoken":"One task.","visual":{"summary":"One task."},"contextActionId":"ctx"}"#)
                }
                expect(payload == ["transcript": "Move it to tomorrow", "contextActionId": "ctx"], "Follow-up lost context or approved a change")
                return Reply(body: #"{"spoken":"Review this change.","visual":{"summary":"Review"},"confirmation":{"actionId":"plan","prompt":"Move it?"}}"#)
            case "/api/speech":
                let payload = try! JSONSerialization.jsonObject(with: body(request)) as! [String: String]
                expect(["One task.", "Review this change."].contains(payload["text"]), "Unexpected speech request")
                return Reply(body: "hold-farewell", headers: ["Content-Type": "audio/mpeg"])
            default: preconditionFailure("Ask microphone used an unexpected route: \(request.url!.path)")
            }
        }
        await session.start(model: account, executor: SpeechExecutor(account), askMode: true, replyVoice: .standard) { dismissed = true }
        expect(session.phase == .idle && MockProtocol.state.count("/api/voice/usage") == 0, "Voice requires consent")
        account.aiConsent = false
        account.allowAskByVoice()
        mic.holdReady = true
        expect(account.aiConsent && account.voiceConsent, "Ask mic opt-in permits immediate startup")
        await session.start(model: account, executor: SpeechExecutor(account), askMode: true, replyVoice: .standard) { dismissed = true }
        try await wait { session.status == "Speak now…" }
        expect(!session.capturing && MockProtocol.state.count("/api/assistant") == 0, "Silence must not start recognition or submit")
        mic.holdReady = false
        mic.emit(.ready(input: "iPhone mic"))
        try await wait { session.capturing }
        mic.emit(.words("What is due today?", final: true))
        mic.emit(.words("What is due today?", final: true))
        try await wait { VoicePlayback.heldFarewell != nil }
        expect(!session.capturing && session.reply == "One task.", "Never record the spoken answer")
        let interrupted = VoicePlayback.heldFarewell
        session.interruptReply()
        interrupted?(true)
        try await wait { session.capturing }
        mic.emit(.words("Move it to tomorrow", final: true))
        try await wait { VoicePlayback.heldFarewell != nil }
        VoicePlayback.heldFarewell?(true)
        expect(dismissed && !session.capturing && account.turn?.confirmation?.actionId == "plan", "Return proposal for review")
        expect(MockProtocol.state.count("/api/assistant") == 2 && MockProtocol.state.count("/api/speech") == 2, "Duplicate turn")
        // A playback error must leave the answer visible. Closing during a
        // subsequent reply must invalidate both playback and dictation callbacks.
        await session.start(model: account, executor: SpeechExecutor(account), askMode: true, replyVoice: .standard) {}
        try await wait { session.capturing }
        mic.emit(.words("What is due today?", final: true))
        try await wait { VoicePlayback.heldFarewell != nil }
        VoicePlayback.heldFarewell?(false)
        VoicePlayback.heldFarewell = nil
        try await wait { session.capturing }
        expect(session.reply == "One task." && session.error != nil, "Failed audio lost the text answer")
        mic.emit(.failed("No microphone audio."))
        try await wait { session.capturing }
        expect(session.reply == "One task." && MockProtocol.state.count("/api/assistant") == 3, "Mic recovery lost or replayed the last answer")
        mic.emit(.failed("No microphone audio."))
        expect(session.canUseKeyboard && session.reply == "One task.", "Silent follow-up should retain the answer with keyboard access")
        await session.start(model: account, executor: SpeechExecutor(account), askMode: true, replyVoice: .standard) {}
        try await wait { session.capturing }
        mic.emit(.words("What is due today?", final: true))
        try await wait { VoicePlayback.heldFarewell != nil }
        let stalePlayback = VoicePlayback.heldFarewell
        session.stop()
        stalePlayback?(true)
        mic.emit(.words("Move it to tomorrow", final: true))
        expect(session.phase == .idle && MockProtocol.state.count("/api/assistant") == 4, "Closed voice session restarted")
        for closeEarly in [false, true] {
            MockProtocol.state.configure { request in
                switch request.url?.path {
                case "/api/voice/usage":
                    return Reply(body: #"{"month":"2026-12","usedSeconds":15,"limitMinutes":100,"remainingSeconds":5985,"asOf":"2026-12-24"}"#)
                case "/api/assistant": return Reply(status: 503, delay: closeEarly ? 0.3 : 0)
                default: preconditionFailure("Unexpected Ask failure route")
                }
            }
            expect(account.error == nil, "Unexpected alert before Ask")
            await session.start(model: account, executor: SpeechExecutor(account), askMode: true) {}
            try await wait { session.capturing }
            mic.emit(.words("Explain photosynthesis", final: true))
            try await wait { MockProtocol.state.count("/api/assistant") == 1 }
            if !closeEarly {
                try await wait { session.phase == .idle && session.error != nil }
                expect(session.canUseKeyboard && session.recoveryText == "Explain photosynthesis", "Missing inline retry")
            }
            session.stop()
            try await wait { !account.busy }
            expect(account.error == nil, "Ask voice leaked an alert after dismissal")
        }
        print("PASS: Ask voice failure stays inline and pending dismissal stays quiet")
        // Exercise the actual voice turn pipeline from final on-device words
        // through Today, spoken reply text, next listen and local follow-up.
        let day = CalendarDates(timeZone: "UTC").key(Date())
        let names = "Call Sam. Send invoice."
        let first = "You have 2 open tasks for today. " + names
        MockProtocol.state.configure { request in
            switch request.url?.path {
            case "/api/voice/usage":
                return Reply(body: #"{"month":"2026-12","usedSeconds":15,"limitMinutes":100,"remainingSeconds":5985,"asOf":"2026-12-24"}"#)
            case "/api/schedule-intelligence":
                expect(request.url?.query == "scope=today", "Read outside Today")
                return Reply(body: """
                {"today":{"day":"\(day)","timeZone":"UTC","commitments":2,"appointments":0,"tasks":2,
                "overdue":0,"availableMinutes":300,"attention":[],"timeline":[
                {"kind":"task","id":"1","sourceId":"1","title":"Call Sam","startAt":"\(day)T00:00:00Z","allDay":true,"past":false,"deadlineOnly":false},
                {"kind":"task","id":"2","sourceId":"2","title":"Send invoice","startAt":"\(day)T00:00:00Z","allDay":true,"past":false,"deadlineOnly":false}],
                "recommendation":{"title":"Plan","explanation":"Today","kind":"plan"}}}
                """)
            case "/api/voice/task-reply":
                let payload = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                expect([first, names].contains(payload["text"] as? String ?? ""), "Task names missing from spoken audio request")
                return Reply(body: "hold-farewell", headers: ["Content-Type": "audio/wav"])
            default: preconditionFailure("Unexpected direct task readback request")
            }
        }
        await session.start(model: account, executor: SpeechExecutor(account), askMode: true, replyVoice: .realtime) {}
        try await wait { session.capturing }
        for (phrase, answer) in [("HOW MANY TASKS I HAVE FOR TODAY", first), ("What are those?", names)] {
            mic.emit(.words(phrase, final: true))
            try await wait { VoicePlayback.heldFarewell != nil && session.phase == .assistantSpeaking }
            expect(session.reply == answer, "Task readback and spoken text disagree")
            VoicePlayback.heldFarewell?(true)
            VoicePlayback.heldFarewell = nil
            try await wait { session.capturing }
        }
        expect(MockProtocol.state.count("/api/schedule-intelligence") == 1 &&
               MockProtocol.state.count("/api/voice/task-reply") == 2, "Expected two spoken answers for one Today read")
        session.stop()
        account.turn = nil
        print("PASS: exact Ask question and follow-up speak both task names and resume input")
        for phrase in ["I am done", "That’s all!", "Bye", "Thank you", "Thank you, I am done, Bye", "Thanks!"] {
            let standard = phrase == "Thanks!"
            dismissed = false
            MockProtocol.state.configure { request in
                switch request.url?.path {
                case "/api/voice/usage":
                    return Reply(body: #"{"month":"2026-12","usedSeconds":15,"limitMinutes":100,"remainingSeconds":5985,"asOf":"2026-12-24"}"#)
                case "/api/speech" where standard:
                    let payload = try! JSONSerialization.jsonObject(with: body(request)) as! [String: String]
                    expect(payload == ["text": "Bye, QA!"], "Unexpected Standard farewell")
                    return Reply(body: "hold-farewell", headers: ["Content-Type": "audio/mpeg"])
                case "/api/voice/task-reply" where !standard:
                    let payload = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                    expect(payload["consent"] as? Bool == true && payload["text"] as? String == "Bye, QAaaa!" && payload.count == 2, "Unexpected Realtime payload")
                    return Reply(body: "hold-farewell", headers: ["Content-Type": "audio/wav"])
                default: preconditionFailure("Goodbye invoked another API")
                }
            }
            var home = false
            await session.start(model: account, executor: SpeechExecutor(account), askMode: true, replyVoice: standard ? .standard : .realtime, onGoodbye: { home = true }) { dismissed = true }
            try await wait { session.capturing }
            mic.emit(.words("Thank you", final: false))
            mic.emit(.words(phrase, final: true))
            try await wait { VoicePlayback.heldFarewell != nil }
            mic.emit(.words("Duplicate", final: true))
            expect(session.phase == .closing && !session.capturing && !dismissed && !home, "Mic must close before farewell")
            VoicePlayback.heldFarewell?(true)
            expect(home && dismissed && session.phase == .idle && MockProtocol.state.count(standard ? "/api/speech" : "/api/voice/task-reply") == 1, "Goodbye must end once")
        }
        MockProtocol.state.configure { request in
            switch request.url?.path {
            case "/api/voice/usage":
                return Reply(body: #"{"month":"2026-12","usedSeconds":15,"limitMinutes":100,"remainingSeconds":5985,"asOf":"2026-12-24"}"#)
            case "/api/voice/task-reply":
                let data = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                let line = data["text"] as? String
                expect(["Hi QA, are you there?", "Four."].contains(line ?? ""), "Unexpected Ask check-in text")
                return Reply(body: line == "Four." ? "fixture" : "hold-farewell", headers: ["Content-Type":"audio/wav"])
            case "/api/assistant":
                let data = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                expect(data["transcript"] as? String == "What is two plus two?", "Silence submitted to assistant")
                return Reply(body: #"{"spoken":"Four.","visual":{"summary":"Four."}}"#)
            default: preconditionFailure("Unexpected check-in route")
            }
        }
        dismissed = false
        await session.start(model: account, executor: SpeechExecutor(account), askMode: true) { dismissed = true }
        try await wait { session.capturing }
        for turn in 0...1 {
            mic.emit(.unrecognized)
            try await Task.sleep(for: .seconds(9))
            expect(session.capturing && !dismissed, "Premature Ask check-in")
            try await wait { VoicePlayback.heldFarewell != nil && session.reply == "Hi QA, are you there?" }
            try await Task.sleep(for: .seconds(2))
            expect(!session.capturing, "Listening during check-in audio")
            VoicePlayback.heldFarewell?(true)
            VoicePlayback.heldFarewell = nil
            try await wait { session.capturing }
            try await Task.sleep(for: .seconds(14))
            expect(!dismissed && session.capturing, "Ask closed before the reply window ended")
            if turn == 0 {
                mic.emit(.words("What is two plus two?", final: true))
                try await wait { session.reply == "Four." && session.capturing }
            } else {
                try await wait { dismissed }
                expect(!session.capturing && MockProtocol.state.count("/api/assistant") == 1, "Silent Ask restarted or submitted")
            }
        }
        print("PASS: Ask AI check-in at 10 seconds, 15 seconds after playback, late question and silent dismissal")
        let welcomeCache = AskWelcomeCache(file: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
        defer { welcomeCache.clear(); welcomeCache.checking.clear() }
        account.askWelcomeCache = welcomeCache
        MockProtocol.state.configure { request in
            switch request.url?.path {
            case "/api/voice/usage":
                return Reply(body: #"{"month":"2026-12","usedSeconds":15,"limitMinutes":100,"remainingSeconds":5985,"asOf":"2026-12-24"}"#)
            case "/api/voice/task-reply":
                let payload = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                expect(["Hi QA, how may I help you?", "Checking…"].contains(payload["text"] as? String ?? "") && payload["consent"] as? Bool == true, "Incorrect welcome")
                return Reply(body: "RIFF0000WAVE" + String(repeating: "0", count: 64), headers: ["Content-Type": "audio/wav"])
            default: preconditionFailure("Unexpected greeting API")
            }
        }
        for _ in 0..<2 {
            let fresh = SpokenTaskSession(input: SpeechFixture())
            await fresh.start(model: account, executor: SpeechExecutor(account), askMode: true) {}
            try await wait { fresh.capturing }
            try await wait { welcomeCache.checking.load(owner: account.profile!.id, line: "Checking…") != nil }
            expect(fresh.reply == "Hi QA, how may I help you?", "Missing cached Ask greeting")
            fresh.stop()
            await fresh.start(model: account, executor: SpeechExecutor(account), askMode: true) {}
            try await wait { fresh.capturing }
            fresh.stop()
        }
        expect(MockProtocol.state.count("/api/voice/task-reply") == 2, "Welcome and Checking must each be generated once")
        expect(MockProtocol.state.count("/api/voice/usage") == 4, "Local clip bypassed allowance checks")
        MockProtocol.state.configure { _ in
            Reply(body: #"{"month":"2026-12","usedSeconds":6000,"limitMinutes":100,"remainingSeconds":0,"asOf":"2026-12-24"}"#)
        }
        await session.start(model: account, executor: SpeechExecutor(account), askMode: true, replyVoice: .realtime) {}
        expect(session.limitReached && !session.capturing, "Ask must respect the monthly voice allowance")
        await account.reset()
        expect(!FileManager.default.fileExists(atPath: welcomeCache.file.path), "Greeting survived sign out")
        expect(!FileManager.default.fileExists(atPath: welcomeCache.checking.file.path), "Checking survived sign out")
        print("PASS: personalized Marin welcome, local replay, allowance and sign out")
        print("PASS: Ask AI mic consent, local dictation, screened turns, playback, follow-up, approval and voice allowance")
    }

    @MainActor static func checkVoiceTurn(_ scenario: String) async throws {
        let account = try model()
        account.profile = Profile(id: "qa", name: "QA", email: "qa@example.test", timeZone: "America/Los_Angeles")
        account.aiConsent = true
        account.voiceConsent = true
        let planning = "/api/voice/task-plan", saving = "/api/realtime/tool", audio = "/api/voice/task-reply"
        MockProtocol.state.configure { request in
            switch request.url?.path {
            case audio:
                let data = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                let spoken = data["text"] as? String ?? ""
                if MockProtocol.state.count(audio) == 1 {
                    expect(spoken == "Hi QA! What task can I create for you? Please include the due date and time.", "Expected the original personalized Realtime greeting")
                }
                expect(!spoken.contains("Costco") && !spoken.contains("Buy bread"), "Keep task details on screen only")
                if ["conflictChoice", "conflictClock", "conflictNatural"].contains(scenario) && MockProtocol.state.count(audio) == 2 {
                    expect(spoken.contains("first or second") && spoken.contains("7:00") && spoken.contains("8:00"), "Missing spoken task choices")
                }
                if scenario.hasPrefix("conflict") && spoken.contains("overlaps") {
                    expect(spoken.contains("calendar event") && spoken.contains("due date and time"), "Missing conflict explanation or time question")
                    if scenario == "conflictAudio" { return Reply(status: 502) }
                }
                if spoken.hasSuffix("Anything else to add?") {
                    expect(spoken == "Saved. Anything else to add?", "Expected the reusable confirmation")
                }
                if data["text"] as? String == "You’re all set. Bye, QAaaa!" {
                    if scenario == "failedFarewell" { return Reply(status: 502) }
                    return Reply(body: "hold-farewell", headers: ["Content-Type": "audio/wav"])
                }
                return Reply(body: "fixture", headers: ["Content-Type": "audio/wav"])
            case planning:
                let data = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                if scenario.hasPrefix("conflict"), data["pending"] != nil {
                    if scenario == "conflictNatural" {
                        expect((data["pending"] as? String)?.contains("2099-01-02T16:00:00Z") == true, "Missing proposed times")
                        return Reply(body: #"{"action":"create","title":"Costco milk","durationMin":60,"scheduledAt":"2099-01-02T16:00:00Z"}"#)
                    }
                    expect(data["last"] == nil && data["pending"] as? String == "Add a task to Costco milk", "Wrong task context")
                    expect(data["transcript"] as? String == "tomorrow at 4 PM", "Incomplete date and time")
                    return Reply(body: #"{"action":"create","title":"Costco milk","durationMin":60,"scheduledAt":"2099-01-02T16:00:00Z"}"#)
                }
                if scenario == "repeatTask" {
                    expect(data["pending"] == nil, "A discarded fragment must not carry into the next task")
                    if data["transcript"] as? String == "Adal" {
                        return Reply(body: #"{"action":"clarify","resetPending":true,"question":"Could you repeat the full task?"}"#)
                    }
                }
                if scenario == "doneForNow", data["transcript"] as? String == "I'm done for now" {
                    return Reply(body: #"{"action":"finish"}"#)
                }
                if scenario == "clarifyNo" {
                    return Reply(body: #"{"action":"clarify","question":"Which time would you prefer?"}"#)
                }
                if scenario == "secondTask", data["transcript"] as? String == "Buy bread" {
                    return Reply(body: #"{"action":"create","title":"Buy bread","durationMin":30}"#)
                }
                let expected = scenario == "finalOnly" ? "Buy groceries tomorrow at 5 PM" : "Costco milk"
                expect(data["transcript"] as? String == expected, "Expected latest transcript")
                if scenario.hasPrefix("conflict") {
                    return Reply(body: #"{"action":"create","title":"Costco milk","durationMin":30,"scheduledAt":"2099-01-02T15:30:00Z"}"#)
                }
                return Reply(body: #"{"action":"create","title":"Costco milk","durationMin":30}"#)
            case saving:
                let payload = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                let args = payload["arguments"] as! [String: Any]
                if payload["name"] as? String == "get_schedule" {
                    MockProtocol.state.recordScheduleRead()
                    return Reply(body: #"{"success":true,"tasks":[],"events":[{"startAt":"2099-01-02T15:30:00Z","endAt":"2099-01-02T16:00:00Z"}]}"#)
                }
                let start = args["scheduledAt"] as! String
                if scenario == "secondTask", args["title"] as? String == "Buy bread" {
                    return Reply(body: #"{"success":true,"task":{"id":"qa2","startAt":"\#(start)","title":"Buy bread","status":"PLANNED","priority":"NORMAL","durationMin":30}}"#)
                }
                if scenario.hasPrefix("conflict") {
                    expect(args["title"] as? String == "Costco milk" && args["durationMin"] as? Int == 30, "Lost task details")
                    if args["allowScheduleConflict"] as? Bool == true {
                        expect(scenario == "conflictOverride", "Unexpected overlap approval")
                    } else if start != "2099-01-02T16:00:00Z" || scenario == "conflictAgain" {
                        return Reply(body: #"{"success":false,"requiresConfirmation":true,"warnings":["Schedule overlap"]}"#)
                    }
                }
                return Reply(body: #"{"success":true,"task":{"id":"qa1","startAt":"\#(start)","title":"Costco milk","status":"PLANNED","priority":"NORMAL","durationMin":30}}"#, delay: 0.12)
            default: return Reply(status: 500)
            }
        }
        let mic = SpeechFixture()
        let session = SpokenTaskSession(input: mic)
        var dismissed = false
        func wait(_ until: () -> Bool) async throws {
            for _ in 0..<500 {
                if until() { return }
                try await Task.sleep(for: .milliseconds(10))
            }
            preconditionFailure("Timed out in \(scenario) at \(session.status)")
        }
        await session.start(model: account, executor: SpeechExecutor(account)) { dismissed = true }
        try await wait { session.phase == .listening }
        expect(MockProtocol.state.count(audio) == 1, "Missing task greeting in \(scenario), count=\(MockProtocol.state.count(audio))")
        expect(mic.prefersPhone && session.microphone == "iPhone mic", "Use phone by default")
        switch scenario {
        case "conflictChoice", "conflictClock", "conflictNatural", "conflictTime", "conflictAgain", "conflictOverride", "conflictAudio":
            mic.emit(.words("Costco milk", final: true))
            try await wait { session.conflict != nil && session.phase == (scenario == "conflictAudio" ? .idle : .listening) && MockProtocol.state.count(audio) == 2 }
            expect(session.conflict?.contains("due date and time") == true, "Missing time prompt")
            expect(account.tasks.isEmpty, "Conflict silently saved")
            if scenario == "conflictAudio" {
                session.retryTaskTime()
                try await wait { session.phase == .listening }
                mic.emit(.words("cancel", final: true))
                try await wait { dismissed }
            } else if ["conflictChoice", "conflictClock", "conflictNatural"].contains(scenario) {
                expect(session.alternatives == ["2099-01-02T15:00:00Z", "2099-01-02T16:00:00Z"], "Wrong task openings")
                expect(session.conflict?.contains("first or second") == true, "Missing displayed choices")
                if scenario == "conflictChoice" {
                    mic.emit(.unrecognized)
                    try await Task.sleep(for: .seconds(9))
                    expect(session.capturing && MockProtocol.state.count(audio) == 2, "Early check-in")
                    try await wait { session.capturing && session.reply == "Hi QA, are you there?" }
                    try await Task.sleep(for: .seconds(14))
                    expect(session.capturing && !dismissed, "Late time refused")
                    mic.emit(.words("second", final: true))
                } else if scenario == "conflictClock" {
                    mic.emit(.words("8.00 AM", final: true))
                } else {
                    mic.emit(.words("Half an hour later", final: true))
                    try await wait { session.capturing && session.conflict?.contains("Should I schedule") == true }
                    expect(MockProtocol.state.writes(saving) == 1, "Inferred time saved too soon")
                    mic.emit(.words("Yes", final: true))
                }
                try await wait { session.tasks.count == 1 && session.capturing }
                expect(session.tasks.first?.startAt == "2099-01-02T16:00:00Z", "Wrong task time")
            } else if scenario == "conflictOverride" {
                mic.emit(.words("save anyway", final: true))
                try await wait { session.phase == .listening }
                expect(MockProtocol.state.writes(saving) == 1, "Voice approved an overlap")
                session.confirmConflict()
                session.confirmConflict()
                try await wait { session.tasks.count == 1 && session.capturing }
            } else {
                mic.emit(.words("tomorrow at 4", final: true))
                try await wait { session.phase == .listening }
                expect(MockProtocol.state.writes(saving) == 1, "Guessed AM or PM")
                mic.emit(.words("PM", final: false))
                expect(MockProtocol.state.count(planning) == 1, "Partial time submitted")
                mic.emit(.words("PM", final: true))
                mic.emit(.words("PM", final: true))
                if scenario == "conflictAgain" {
                    try await wait { session.phase == .listening && session.conflict != nil }
                    mic.emit(.words("cancel", final: true))
                    try await wait { dismissed }
                } else {
                    try await wait { session.tasks.count == 1 && session.capturing }
                    expect(session.conflict == nil && session.tasks.first?.startAt == "2099-01-02T16:00:00Z", "Wrong revised time")
                }
            }
            expect(MockProtocol.state.writes(saving) == (scenario == "conflictAudio" ? 1 : 2), "Duplicate task submission")
            expect(account.tasks.count == (["conflictTime", "conflictOverride", "conflictChoice", "conflictClock", "conflictNatural"].contains(scenario) ? 1 : 0), "Unexpected task count")
            session.stop()
            await account.reset()
            print("PASS: voice turn \(scenario)")
            return
        case "noMore", "doneForNow", "cancelFarewell", "failedFarewell", "yesMore", "nextMore", "secondTask":
            mic.emit(.words("Costco milk", final: true))
            try await wait { session.tasks.count == 1 && session.capturing }
            expect(session.reply.hasPrefix("I’ve added “Costco milk” for ") && session.reply.hasSuffix("Anything else to add?"), "Expected the follow-up after a confirmed save")
            if scenario == "yesMore" || scenario == "nextMore" {
                mic.emit(.words(scenario == "nextMore" ? "Next" : "Yes, please!", final: true))
                try await wait { session.capturing }
                expect(!dismissed && session.reply == "Of course. What would you like to add?", "Yes or Next must invite another task")
            } else if scenario == "secondTask" {
                mic.emit(.words("Buy bread", final: true))
                try await wait { session.capturing && session.tasks.count == 2 }
                expect(session.reply.hasSuffix("Anything else to add?"), "Ask again after the second save")
            } else {
                let answer = scenario == "noMore" ? "No." : "No, thank you!"
                mic.emit(.words(scenario == "doneForNow" ? "I'm done for now" : answer, final: true))
                mic.emit(.words("No.", final: true))
                if scenario == "failedFarewell" {
                    try await wait { dismissed }
                } else {
                    try await wait { VoicePlayback.heldFarewell != nil }
                    expect(!dismissed && session.phase == .closing && session.reply == "You’re all set. Bye, QA!", "Wait for audio before ending")
                    let complete = VoicePlayback.heldFarewell
                    if scenario == "cancelFarewell" { session.stop() }
                    complete?(true)
                    expect(dismissed == (scenario != "cancelFarewell"), "Stale or missing farewell completion")
                }
                expect(!session.capturing && MockProtocol.state.count(audio) == 3, "No mic restart or duplicate farewell")
            }
        case "clarifyNo":
            mic.emit(.words("Buy milk at six", final: true))
            try await wait { session.capturing }
            mic.emit(.words("No", final: true))
            try await wait { session.capturing }
            expect(!dismissed && session.tasks.isEmpty && session.reply == "Which time would you prefer?", "A clarification is not a follow-up")
        case "finalOnly":
            mic.emit(.activity)
            mic.emit(.speechEnded)
            mic.emit(.speechEnded)
            expect(mic.endCount == 1 && session.phase == .processing, "End input once without a partial or a tap")
            mic.emit(.words("Buy groceries tomorrow at 5 PM", final: true))
            mic.emit(.words("Buy groceries tomorrow at 5 PM", final: true))
            try await wait { session.tasks.count == 1 && session.capturing }
            expect(MockProtocol.state.count(audio) == 2, "Expected spoken confirmation")
        case "fragmentPause":
            mic.emit(.words("Adal", final: false))
            mic.emit(.speechEnded)
            try await Task.sleep(for: .milliseconds(1150))
            expect(mic.endCount == 0 && session.capturing, "Give an opening fragment time to resolve")
            mic.emit(.activity)
            mic.emit(.words("Costco milk", final: true))
            try await wait { session.tasks.count == 1 && session.capturing }
        case "repeatTask":
            mic.emit(.words("Adal", final: true))
            try await wait { session.capturing && session.reply == "Could you repeat the full task?" }
            expect(session.tasks.isEmpty && session.error == nil, "Repeat without a save or an outage")
            mic.emit(.words("Costco milk", final: true))
            try await wait { session.tasks.count == 1 && session.capturing }
        case "partialOnly":
            mic.emit(.words("Costco milk", final: false))
            try await wait { session.tasks.count == 1 && session.capturing }
            expect(mic.endCount == 1, "A missing final result should not stall a spoken turn")
        case "continuedSpeech":
            mic.emit(.words("Costco", final: false))
            for _ in 0..<5 {
                try await Task.sleep(for: .milliseconds(260))
                mic.emit(.activity)
            }
            expect(mic.endCount == 0, "Keep listening while the user is speaking")
            mic.emit(.speechEnded)
            mic.emit(.words("Costco milk", final: true))
            try await wait { session.tasks.count == 1 && session.capturing }
        case "noWords":
            mic.emit(.speechEnded)
            mic.emit(.words("", final: true))
            try await wait { session.capturing }
            mic.emit(.unrecognized)
            expect(session.canUseKeyboard, "An empty result must never reach the planner")
        case "noise":
            mic.emit(.activity)
            try await Task.sleep(for: .milliseconds(1450))
            expect(session.capturing && mic.endCount == 0, "Noise alone should not end a turn")
            mic.emit(.failed("No words recognized from the iPhone mic."))
            expect(session.canUseKeyboard, "No-speech error must allow keyboard dictation")
        case "emptyFinal":
            mic.emit(.words("", final: true))
            try await wait { session.capturing }
            mic.emit(.unrecognized)
            expect(session.canUseKeyboard, "Empty final must allow keyboard dictation")
        case "switchInput":
            session.switchMicrophone()
            try await wait { session.phase == .listening }
            expect(!mic.prefersPhone && session.microphone == "Bluetooth mic", "Switched microphone missing")
            mic.emit(.words("Costco", final: false))
            expect(session.transcript == "Costco" && mic.endCount == 0, "Live words must be visible before submission")
            session.switchMicrophone()
            expect(!mic.prefersPhone, "Do not discard an active transcript")
            mic.emit(.words("Costco milk", final: true))
            try await wait { session.tasks.count == 1 && session.capturing }
        case "keyboardDone":
            mic.emit(.failed("No speech"))
            session.submitKeyboard("Costco milk", closeAfterSave: true) { dismissed = true }
            session.done()
            try await wait { dismissed }
            expect(session.tasks.count == 1, "Done must save a dictated draft once")
        case "cancel":
            mic.emit(.words("Costco", final: false))
            session.stop()
            mic.emit(.words("Costco milk", final: true))
        case "keyboard":
            session.submitKeyboard("Too early") { dismissed = true }
            expect(session.capturing, "Keyboard cannot submit over a live microphone")
            mic.emit(.failed("No sound was captured."))
            try await wait { session.canUseKeyboard }
            session.submitKeyboard("  ") { dismissed = true }
            expect(session.canUseKeyboard && !dismissed, "An empty draft cannot submit")
            session.submitKeyboard("Costco milk") { dismissed = true }
            session.submitKeyboard("Costco milk") { dismissed = true }
            mic.emit(.words("Old turn", final: true))
            try await wait { session.tasks.count == 1 && session.capturing }
            expect(!session.canUseKeyboard && MockProtocol.state.count(audio) == 2, "Expected one spoken confirmation")
        case "micRetry":
            mic.emit(.failed("The microphone is still silent."))
            try await wait { session.phase == .idle }
            expect(MockProtocol.state.count(planning) == 0, "Silent input must not be planned")
            await session.start(model: account, executor: SpeechExecutor(account)) { dismissed = true }
            try await wait { session.phase == .listening }
            expect(MockProtocol.state.count(audio) == 1, "Retry must not repeat the greeting")
            mic.emit(.activity)
            session.done()
            session.done()
            expect(mic.endCount == 1, "The recovered turn should finish only once")
            mic.emit(.words("Costco milk", final: true))
            try await wait { dismissed }
        case "silent":
            session.done()
            mic.emit(.failed("The recording was silent."))
            try await wait { session.error != nil }
            expect(!dismissed && session.phase == .idle, "Expected a visible retry")
        case "recoverBackground":
            mic.emit(.words("Costco", final: false))
            try await wait { session.transcript == "Costco" }
            session.backgrounded()
            expect(session.canUseKeyboard && session.recoveryText == "Costco", "Keep interrupted words for review")
            expect(MockProtocol.state.writes(saving) == 0, "Never save a partial background turn")
            session.submitKeyboard("Costco milk") { dismissed = true }
            try await wait { session.capturing && session.tasks.count == 1 }
        case "pause":
            mic.emit(.activity)
            mic.emit(.words("Costco", final: false))
            try await wait { mic.endCount == 1 }
            mic.emit(.words("Costco milk", final: true))
            try await wait { session.phase == .listening && session.tasks.count == 1 }
            expect(MockProtocol.state.count(audio) == 2, "Missing confirmation")
        case "duringSave":
            mic.emit(.words("Costco milk", final: true))
            try await wait { MockProtocol.state.writes(saving) == 1 }
            session.done()
            try await wait { dismissed }
        case "latePartial":
            mic.emit(.words("Costco milk", final: false))
            try await wait { mic.endCount == 1 }
            mic.emit(.failed("Final unavailable"))
            try await wait { session.tasks.count == 1 && session.capturing }
        default:
            session.done()
            session.done()
            expect(!dismissed && mic.endCount == 1, "Done must wait and flush once")
            mic.emit(.words("Costco", final: false))
            mic.emit(.words("Costco milk", final: true))
            mic.emit(.words("Costco milk", final: true))
            try await wait { dismissed || (session.conflict != nil && session.capturing) }
            if scenario == "conflict" { expect(!dismissed && session.conflict != nil, "Conflict must await approval") }
        }
        let sends = ["silent", "cancel", "noise", "emptyFinal", "noWords", "clarifyNo"].contains(scenario) ? 0 : (scenario == "secondTask" ? 2 : 1)
        let plans = ["clarifyNo", "repeatTask"].contains(scenario) ? 2 : sends
        expect(MockProtocol.state.count(planning) == plans && MockProtocol.state.writes(saving) == sends, "Missing or duplicate submission")
        expect(account.tasks.count == (scenario == "conflict" ? 0 : sends), "Unexpected save")
        session.stop()
        await account.reset()
        print("PASS: voice turn \(scenario)")
    }

    @MainActor static func checkSpokenTask() async throws {
        let account = try model()
        account.profile = Profile(id: "qa", name: "QA", email: "qa@example.test", timeZone: TimeZone.autoupdatingCurrent.identifier)
        let path = "/api/voice/task-plan"
        MockProtocol.state.configure { request in
            switch request.url?.path {
            case path:
                let data = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                expect(data["consent"] as? Bool == true && data["realtime"] as? Bool == true && data["transcript"] as? String == "Costco milk", "Expected text and consent")
                return Reply(body: #"{"action":"create","title":"Costco milk","scheduledAt":null,"durationMin":30,"question":""}"#)
            case "/api/realtime/tool":
                let data = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                expect(data["projectId"] as? String == "folder" && data["name"] as? String == "create_task", "Wrong tool or folder")
                return Reply(body: #"{"success":true,"task":{"id":"one","title":"Costco milk","projectId":"folder","status":"PLANNED","priority":"NORMAL","durationMin":30}}"#)
            case "/api/voice/task-reply":
                let data = try! JSONSerialization.jsonObject(with: body(request)) as! [String: Any]
                expect(data["consent"] as? Bool == true && data["text"] as? String == "Added Costco milk.", "Expected screened reply")
                return Reply(body: "fixture", headers: ["Content-Type":"audio/wav"])
            default: return Reply(status: 500)
            }
        }
        account.aiConsent = true
        do {
            _ = try await account.spokenTaskPlan("Costco milk", pending: nil, last: nil)
            preconditionFailure("Voice consent must be required")
        } catch APIError.signedOut {}
        do {
            _ = try await account.spokenTaskAudio(for: "Hello")
            preconditionFailure("Greeting requires voice consent")
        } catch VoiceUploadError.consentRequired {}
        expect(MockProtocol.state.count(path) == 0 && MockProtocol.state.count("/api/voice/task-reply") == 0, "Unexpected voice request")
        account.voiceConsent = true
        let plan = try await account.spokenTaskPlan("Costco milk", pending: nil, last: nil)
        let input = try plan.mutation(lastID: nil)
        _ = try await account.executeVoiceTool(name: input.tool, arguments: JSONEncoder().encode(input),
                                               sessionID: UUID(), callID: "test", projectID: "folder")
        expect(account.tasks.count == 1 && TaskThumbnail.resolve(account.tasks[0].title) == .item("🥛"), "Missing milk task")
        let data = try await account.spokenTaskAudio(for: "Added Costco milk.")
        expect(data == Data("fixture".utf8) && MockProtocol.state.count("/api/realtime/tool") == 1, "Expected one save and audio")
        MockProtocol.state.configure { request in
            if request.url?.path == "/api/voice/task-reply" {
                return Reply(status: 429, body: #"{"error":"Monthly minutes used","code":"VOICE_MONTHLY_LIMIT_REACHED"}"#)
            }
            return Reply(status: 429, body: #"{"error":"Daily task requests used","code":"AI_DAILY_LIMIT_REACHED"}"#)
        }
        do {
            _ = try await account.spokenTaskAudio(for: "Hello")
            preconditionFailure("Expected a monthly voice limit")
        } catch {
            expect((error as? APIError)?.taskVoiceLimitMessage == "Monthly minutes used", "Lost audio limit")
        }
        do {
            _ = try await account.spokenTaskPlan("Costco milk", pending: nil, last: nil)
            preconditionFailure("Expected a daily planning limit")
        } catch {
            expect((error as? APIError)?.taskVoiceLimitMessage == "Daily task requests used", "Lost plan limit")
        }
        print("PASS: spoken task plan and audio requests preserve 429 explanations")
        await account.reset()
        print("PASS: screened voice, task creation, thumbnail and audio response")
    }

    @MainActor static func checkAssistantSession() async throws {
        var failures: [String] = []
        // Wait until the request reaches the local URLProtocol before invalidating it.
        for shopping in [false, true] {
            let path = shopping ? "/api/shopping/recommendations" : "/api/assistant"
            let context = ShoppingRecommendationContext(listName: "QA", itemNames: ["Rice"])
            let scenarios = ["off", "current", "withdraw", "regrant", "switch", "expired", "timeout", "cancel", "unauthorized", "sameProfile"]
            for scenario in scenarios + (shopping ? ["shoppingOnce", "shoppingOnceWithdraw"] : []) {
                let shareOnce = scenario.hasPrefix("shoppingOnce")
                let account = try model()
                account.aiConsent = scenario != "off" && !shareOnce
                let payload = #"{"spoken":"QA","visual":{"summary":"QA"},"contextActionId":"qa-context"}"#
                MockProtocol.state.configure { _ in
                    Reply(status: ["expired", "unauthorized"].contains(scenario) ? 401 : 200, body: payload, delay: 0.15,
                          failure: scenario == "timeout" ? .timedOut : nil)
                }
                let pending = Task { @MainActor in
                    if shopping { return await account.askShopping("QA", context: context, shareOnce: shareOnce) }
                    return await account.ask("QA")
                }
                if scenario != "off" {
                    for _ in 0..<200 where MockProtocol.state.count(path) == 0 {
                        try await Task.sleep(for: .milliseconds(5))
                    }
                    expect(MockProtocol.state.count(path) == 1, "Expected a single request")
                }
                switch scenario {
                case "cancel": pending.cancel()
                case "sameProfile":
                    account.profile = Profile(id: "qa", name: "Updated", email: "qa@example.test", timeZone: "UTC")
                case "withdraw", "shoppingOnceWithdraw": account.withdrawConsent()
                case "regrant": account.withdrawConsent(); account.aiConsent = true
                case "switch", "expired":
                    account.profile = Profile(id: "other", name: "Other", email: "other@example.test", timeZone: "UTC")
                default: break
                }
                let success = await pending.value
                let expected = scenario == "current" || scenario == "sameProfile" || scenario == "shoppingOnce"
                let correct = success == expected && (account.turn != nil) == expected
                    && (account.lastAssistantPrompt != nil) == expected && !account.busy
                    && (!shareOnce || (!account.aiConsent && !account.voiceConsent))
                    && (scenario != "off" || MockProtocol.state.count(path) == 0)
                    && (scenario != "expired" || account.profile?.id == "other")
                    && (scenario != "unauthorized" || account.profile == nil)
                    && (scenario != "timeout" || (account.error != nil && account.profile?.id == "qa"))
                    && (scenario != "switch" || (!account.aiConsent && account.error == nil))
                print("\(correct ? "PASS" : "FAIL"): \(path) \(scenario)")
                if !correct { failures.append("\(path) \(scenario)") }
            }
        }
        expect(failures.isEmpty, "Unexpected assistant results: \(failures)")
    }
}

#if DEBUG
import Foundation

/// Isolated in-memory transport for simulator QA. Never sends preview data to a server.
final class ProjectsPreviewProtocol: URLProtocol, @unchecked Sendable {
    private static let store = Store()
    private final class Store: @unchecked Sendable {
        let lock = NSLock()
        var projects: [[String: Any]] = zip(["Nexdo mobile app", "Orlando roofing", "Personal", "Home"], ProjectQuery.palette).enumerated().map { index, pair in
            ["id": "p\(index)", "name": pair.0, "color": pair.1, "createdAt": "2026-09-08T12:00:00Z", "updatedAt": "2026-09-08T12:00:00Z"]
        }
        var tasks: [[String: Any]] = [
            ["id": "t1", "title": "Review mobile app", "status": "PLANNED", "priority": "HIGH", "durationMin": 30, "projectId": "p0"],
            ["id": "t2", "title": "Ship bug fixes", "status": "COMPLETED", "priority": "NORMAL", "durationMin": 30, "projectId": "p0"],
            ["id": "t3", "title": "Book roofing call", "status": "PLANNED", "priority": "NORMAL", "durationMin": 30, "projectId": "p1"],
            ["id": "t4", "title": "Unassigned task", "status": "PLANNED", "priority": "NORMAL", "durationMin": 30]
        ]
        var failed = false
        var followed = ["ai"]
        var sources = [[String: Any]]()
        var edition: String?
        var savedStations = Set<String>()
        func projection(_ project: [String: Any]) -> [String: Any] {
            var result = project
            let members = tasks.filter { ($0["projectId"] as? String) == (project["id"] as? String) && ($0["status"] as? String) != "CANCELLED" }
            result["totalTaskCount"] = members.count
            result["completedTaskCount"] = members.filter { $0["status"] as? String == "COMPLETED" }.count
            return result
        }
        private func silentAudio(seconds: UInt32) -> Data {
            // Silent PCM fixture for pause, resume and seek on slow simulators. No network access or synthesized speech.
            var audio = Data("RIFF".utf8)
            func append(_ n: UInt32) {
                var little = n.littleEndian
                withUnsafeBytes(of: &little) { audio.append(contentsOf: $0) }
            }
            let size: UInt32 = seconds * 16000
            append(36 + size)
            audio.append(contentsOf: "WAVEfmt ".utf8)
            append(16); append(0x00010001); append(8000); append(16000); append(0x00100002)
            audio.append(contentsOf: "data".utf8)
            append(size)
            audio.append(Data(count: Int(size)))
            return audio
        }
        func respond(_ request: URLRequest) -> (Int, Any) {
            lock.lock(); defer { lock.unlock() }
            let path = request.url!.path; let method = request.httpMethod ?? "GET"
            // Opt-in fixture for the Today card screenshot; the preview transport stays offline.
            if path == "/api/live-brief", method == "GET",
               ProcessInfo.processInfo.arguments.contains("-today-design-preview"),
               ProcessInfo.processInfo.arguments.contains("-meera-thumbnail-preview") {
                return (200, ["enabled": true, "persona": "meera", "owner": "preview"])
            }
            var data = request.httpBody ?? Data()
            if let stream = request.httpBodyStream {
                stream.open(); defer { stream.close() }
                var buffer = [UInt8](repeating: 0, count: 4096)
                while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; data.append(buffer, count: count) }
            }
            let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
            if path == "/api/listen/stations" {
                if method == "POST", let url = request.url,
                   let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
                   let id = query.first(where: { $0.name == "id" })?.value {
                    if query.contains(URLQueryItem(name: "saved", value: "true")) { savedStations.insert(id) }
                    else { savedStations.remove(id) }
                    return (200, ["ok": true])
                }
                let picks = [
                    ("Global shares rise ahead of inflation data", "Reuters"),
                    ("Researchers test solar energy catalysts", "Nature"),
                    ("Inside the next wave of AI agents", "The Verge"),
                    ("Smaller chips, faster AI models", "Wired"),
                    ("How AI is changing search", "MIT News")
                ].enumerated().map { index, pair in
                    ["id": String(repeating: String(index + 1), count: 64), "title": pair.0,
                     "publisher": pair.1, "url": "https://example.org/story/\(index)",
                     "kind": "article", "language": "English", "category": "ai", "publishedAt": "2026-12-23"]
                }
                var podcast = picks[0]
                podcast["kind"] = "audio"
                return (200, ["owner": "projects-preview", "saved": Array(savedStations),
                              "groups": ["morning": picks, "breaking": [podcast], "weekly": [picks[2]]]])
            }
            if path == "/api/listen/discovery", method == "POST" {
                if body["action"] as? String == "videoBookmarks" {
                    let key = "projects-preview.videoBookmarks"
                    var saved = UserDefaults.standard.array(forKey: key) as? [[String: Any]] ?? []
                    let operation = body["operation"] as? String
                    if operation == "remove" { saved.removeAll { $0["id"] as? String == body["videoId"] as? String } }
                    let additions = (body["videos"] as? [[String: Any]]) ?? [body["video"] as? [String: Any]].compactMap { $0 }
                    for item in additions where !saved.contains(where: { $0["id"] as? String == item["id"] as? String }) {
                        saved.insert(item, at: 0)
                    }
                    UserDefaults.standard.set(saved, forKey: key)
                    return (200, ["owner": "projects-preview", "videos": saved])
                }
                if body["action"] as? String == "videos", body["category"] as? String == "ai" {
                    return (200, ["status": "ready", "videos": [[
                        "id": "sample00001", "title": "A closer look at AI chips", "channel": "Sample News",
                        "views": 95000, "likes": 4200, "publishedAt": Date().addingTimeInterval(-432000).ISO8601Format()
                    ], [
                        "id": "sample00002", "title": "SEBI सबको खुश कर दिया", "channel": "Sample News",
                        "views": 95000, "likes": 4200, "publishedAt": Date().addingTimeInterval(-3600).ISO8601Format()
                    ]]])
                }
                if body["action"] as? String == "interestSettings",
                   let ids = body["interests"] as? [String], let settings = body["interestSources"] as? [[String: Any]] {
                    followed = ids
                    sources = settings
                    return (200, ["ok": true])
                }
                if body["action"] as? String == "refresh", let id = body["category"] as? String, followed.contains(id) {
                    edition = id
                    return (200, ["status": "SUCCESS"])
                }
                return (400, ["error": "Invalid settings"])
            }
            if path == "/api/listen/discovery", method == "GET" {
                let titles = ProcessInfo.processInfo.arguments.contains("-lineup-long-headlines")
                    ? ["Whoop wants its AI agent to talk to your doctor – here’s how",
                       "The best tech gifts for travel fans — from headphones to instant cameras to smarter charging",
                       "What Frank Herbert’s Dune warns about AI’s founder-kings and the future of the industry",
                       "OpenAI Public Benefit Impact Report 2026",
                       "Robotics startups introduce new tools for industrial manufacturing"]
                    : ["A morning walk in the park", "The city opens a new garden"]
                let stories = titles.enumerated().map { index, title in
                    ["id": String(repeating: String(index), count: 64), "title": title,
                     "publisher": "Sample News", "url": "https://example.org/story/\(index)",
                     "kind": "article", "language": "English", "category": "ai", "publishedAt": "2026-12-20"]
                }
                var feeds: [[String: Any]] = [["category": "ai", "items": stories]]
                if let edition, let rule = sources.first(where: { $0["id"] as? String == edition }),
                   rule["urls"] as? [String] == ["https://nasa.gov"], rule["keywords"] as? [String] == ["Artemis"] {
                    var story = stories[1]
                    story["title"] = "Artemis mission update"
                    story["publisher"] = "NASA"
                    story["url"] = "https://nasa.gov/news/artemis"
                    story["category"] = edition
                    feeds.append(["category": edition, "items": [story]])
                }
                return (200, ["owner": "projects-preview", "feeds": feeds,
                              "interests": followed, "interestSources": sources, "language": "English", "saved": []])
            }
            if path == "/api/listen/reader", method == "POST", body["mode"] as? String == "article" {
                if body["id"] as? String == String(repeating: "0", count: 64), !failed {
                    failed = true
                    return (422, ["error": "This article could not be read. Open the original on the publisher’s site."])
                }
                return (200, ["owner": "projects-preview", "text": String(repeating: "The new garden is open to the public. ", count: 14)])
            }
            if path == "/api/speech", method == "POST", body["text"] as? String == String(repeating: "The new garden is open to the public. ", count: 14).trimmingCharacters(in: .whitespaces) {
                return (200, silentAudio(seconds: 45))
            }
            if path == "/api/listen/reader", method == "POST", body["mode"] as? String == "brief",
               body["seconds"] as? Int == 60, body["id"] as? String == String(repeating: "1", count: 64) {
                return (200, ["owner": "projects-preview", "text": "Travel tech roundup.",
                              "seconds": 60, "mp3": silentAudio(seconds: 60).base64EncodedString()])
            }
            if path == "/api/realtime/task-session", method == "POST" {
                return (503, ["error": "Voice service unavailable in the simulator test."])
            }
            if path == "/api/projects", method == "GET" { return (200, ["projects": projects.map(projection), "unassignedTaskCount": tasks.filter { $0["projectId"] == nil || $0["projectId"] is NSNull }.count]) }
            if path == "/api/projects", method == "POST" {
                if ProcessInfo.processInfo.arguments.contains("-projects-fail-first-save"), !failed { failed = true; return (503, ["error": "Sample connection interrupted. Try again."]) }
                var value = body; value["id"] = UUID().uuidString; value["createdAt"] = "2026-09-09T12:00:00Z"; value["updatedAt"] = "2026-09-09T12:00:00Z"
                projects.append(value); return (201, ["project": projection(value)])
            }
            if path.hasPrefix("/api/projects/"), let index = projects.firstIndex(where: { $0["id"] as? String == request.url!.lastPathComponent }) {
                if method == "PATCH" { projects[index].merge(body) { _, new in new }; return (200, ["project": projection(projects[index])]) }
                if method == "DELETE" {
                    let id = projects.remove(at: index)["id"] as? String
                    for index in tasks.indices where tasks[index]["projectId"] as? String == id { tasks[index].removeValue(forKey: "projectId") }
                    return (200, ["ok": true])
                }
            }
            if path == "/api/tasks", method == "GET" { return (200, ["tasks": tasks]) }
            if path == "/api/tasks", method == "POST" {
                var value = body; value["id"] = UUID().uuidString; value["status"] = "PLANNED"; value["priority"] = "NORMAL"; value["durationMin"] = body["durationMin"] ?? 30
                tasks.append(value); return (201, ["task": value])
            }
            if path.hasPrefix("/api/tasks/"), method == "PATCH", let index = tasks.firstIndex(where: { $0["id"] as? String == request.url!.lastPathComponent }) {
                if ProcessInfo.processInfo.arguments.contains("-today-fail-first-completion"),
                   body["status"] as? String == "COMPLETED", !failed {
                    failed = true
                    return (400, ["error": "Sample save failed. Try again."])
                }
                tasks[index].merge(body) { _, new in new }; return (200, ["task": tasks[index]])
            }
            if path == "/api/agenda" { return (200, ["timeZone": "America/Los_Angeles", "range": ["days": []], "tasks": tasks, "events": [], "overdue": []]) }
            return (503, ["error": "Not available in the isolated Projects preview."])
        }
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let (status, value) = Self.store.respond(request)
        let mime = value is Data ? "audio/mpeg" : "application/json"
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": mime])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: (value as? Data) ?? (try! JSONSerialization.data(withJSONObject: value)))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
    static func seedTasks(_ tasks: [NexdoTask]) {
        store.lock.withLock {
            store.tasks = tasks.map { task in
                var row: [String: Any] = ["id": task.id, "title": task.title, "status": task.status,
                                          "priority": task.priority, "durationMin": task.durationMin]
                row["startAt"] = task.startAt
                row["dueAt"] = task.dueAt
                return row
            }
        }
    }

    @MainActor static func model() -> AppModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ProjectsPreviewProtocol.self]
        let model = AppModel(api: try! APIClient(baseURL: URL(string: "https://projects-preview.test")!, configuration: configuration))
        model.profile = Profile(id: "projects-preview", name: "Sri", email: "preview@example.com", timeZone: "America/Los_Angeles")
        return model
    }
}
#endif

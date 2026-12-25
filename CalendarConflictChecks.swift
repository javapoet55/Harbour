import Foundation
// Test doubles for the app shell and hardware. Compile the PR's unmodified
// SpokenTaskSession and SpokenTaskPlan against deterministic speech events.
protocol ObservableObject {}
@propertyWrapper struct Published<T> { var wrappedValue: T }
struct Logger { let subsystem, category: String; func info(_ message: String) {} }
enum APIError: Error { case invalidResponse, server(Int,String), response(Int) }
enum VoiceTaskValidationError: Error { case invalid }
enum ProfileName { static func firstName(from s: String) -> String? { s } }
enum ServerDate { static func parse(_ s: String) -> Date? { ISO8601DateFormatter().date(from:s) } }
enum AppVoice { static let volume = 1.0 }
enum VoicePhase { case idle, connecting, listening, userSpeaking, processing, toolExecution, assistantSpeaking, closing, paused }
struct NexdoTask: Decodable { let id, title: String; let startAt: String? }
enum SpeechText { static func chunks(_ s:String)->[String] { [s] } }
struct Pref { var voiceEnabled = true }
struct Profile { let id = "test", name = "Test", timeZone = "UTC"; var preference: Pref? = Pref() }
struct Usage { let remainingSeconds = 60, limitMinutes = 10 }
struct Turn { let spoken = "", summary = ""; var visual: Turn { self }; var confirmation: Bool? }
struct Query { func revealCreatedTask(scheduledAt: Date?, timeZone: String) {} }
@MainActor final class AppModel {
    var aiConsent = true, voiceConsent = true, changed = 0, plans = 0
    var profile: Profile? = Profile()
    let voiceUsage: Usage? = Usage(), turn: Turn? = nil, taskQuery = Query()
    var prompts: [String] = []
    func calendarDidChange() { changed += 1 }
    func ask(_ s:String) async -> Bool { fatalError() }
    func synchronizeDeviceTimeZone() async throws {}
    func refreshVoiceUsage() async -> Bool { true }
    func spokenTaskPlan(_ s:String,pending:String?,last:NexdoTask?) async throws -> SpokenTaskPlan { fatalError() }
    func spokenCalendarPlan(_ s:String,pending:String?) async throws -> SpokenCalendarPlan {
        plans += 1
        return SpokenCalendarPlan(action:.review,title:"Shopping",startAt:"2099-01-01T11:00:00Z",endAt:"2099-01-01T11:30:00Z",location:nil,notes:nil,question:nil)
    }
    func speechAudio(for s:String) async throws -> Data { fatalError() }
    func spokenTaskAudio(for s:String) async throws -> Data { prompts.append(s); return Data(s.utf8) }
}
@MainActor final class VoicePlayback {
    static var finish: ((Bool)->Void)?
    func play(_ data:Data, onComplete:@escaping (Bool)->Void) { Self.finish = onComplete }
    func stop() { Self.finish = nil }
}
typealias Receive = @MainActor @Sendable (TaskSpeechEvent) -> Void
final class Mic: TaskSpeechInput, @unchecked Sendable {
    var receive: Receive?
    var short = false
    func authorize() async -> Bool { true }
    func begin(preferPhone:Bool,shortAnswer:Bool,_ receive:@escaping Receive) { self.receive = receive; short = shortAnswer }
    func endAudio() {}
    func cancel() { receive = nil }
}
@MainActor protocol VoiceToolExecuting {
    func execute(name:String,arguments:Data,sessionID:UUID,callID:String) async throws -> Data
}
@MainActor final class TestCalendar: VoiceToolExecuting {
    var keys:[String] = []
    var payloads = [[String:Any]]()
    func execute(name:String,arguments:Data,sessionID:UUID,callID:String) async throws -> Data {
        let a = try JSONSerialization.jsonObject(with:arguments) as! [String:Any]
        precondition(name == "create_calendar_event" && a["title"] as? String == "Shopping")
        keys.append(sessionID.uuidString + callID)
        payloads.append(["consent":true,"scope":"calendar","sessionId":sessionID.uuidString,"callId":callID,"name":name,"arguments":a])
        if keys.count == 1 {
            precondition(a["allowScheduleConflict"] == nil)
            return Data(#"{"success":false,"requiresConfirmation":true,"warnings":["Busy"]}"#.utf8)
        }
        precondition(keys.count == 2 && keys[0] == keys[1] && a["allowScheduleConflict"] as? Bool == true)
        return Data(#"{"success":true}"#.utf8)
    }
}
@main @MainActor struct Check {
    static func until(_ ready: () -> Bool) async {
        for _ in 0..<200 {
            if ready() { return }
            try? await Task.sleep(for:.milliseconds(5))
        }
        fatalError("Timed out waiting for voice session")
    }
    static func main() async {
        for action in ["save", "cancel", "again", "unclear", "late", "failed audio", "failed recognition", "consent revoked", "manual"] {
            let mic = Mic(), app = AppModel(), calendar = TestCalendar()
            let session = SpokenTaskSession(input:mic)
            var closed = false
            await session.start(model:app,executor:calendar,calendarOnly:true) { closed = true }
            mic.receive?(.ready(input:"test"))
            mic.receive?(.words("Go shopping tomorrow at eleven for 30 minutes",final:true))
            await until { session.appointment != nil }
            session.confirmAppointment()
            await until { VoicePlayback.finish != nil }
            precondition(app.prompts == [CalendarConflictChoice.prompt] && mic.receive == nil && calendar.keys.count == 1)
            VoicePlayback.finish?(action != "failed audio")
            if action == "failed audio" {
                precondition(mic.receive == nil && session.conflict != nil && calendar.keys.count == 1)
            } else {
                let reply = mic.receive!
                precondition(mic.short)
                reply(.ready(input:"test"))
                reply(.words("Save anyway", final:false))
                precondition(calendar.keys.count == 1)
                switch action {
                case "save": reply(.words("Save anyway",final:true))
                case "manual": session.confirmAppointment()
                case "again": reply(.words("Dictate again",final:true))
                case "cancel": reply(.words("Cancel",final:true))
                case "late": session.stop()
                case "failed recognition": reply(.failed("Silence"))
                case "consent revoked": app.voiceConsent = false
                default:
                    reply(.words("Do not save anyway",final:true))
                    await until { app.prompts.count == 2 }
                    VoicePlayback.finish?(true)
                    mic.receive?(.ready(input:"test"))
                    mic.receive?(.words("Maybe",final:true))
                    precondition(session.conflict != nil && mic.receive == nil)
                }
                reply(.words("Save anyway",final:true))
                try? await Task.sleep(for:.milliseconds(50))
                let saved = action == "save" || action == "manual"
                precondition(app.changed == (saved ? 1 : 0) && calendar.keys.count == (saved ? 2 : 1))
                precondition(closed == (action == "cancel") && app.plans == 1)
                if action == "again" { precondition(!mic.short && mic.receive != nil && session.appointment == nil) }
            }
            if action == "save", let path = ProcessInfo.processInfo.environment["CALENDAR_FIXTURE"] {
                try! JSONSerialization.data(withJSONObject:calendar.payloads).write(to: URL(fileURLWithPath:path))
            }
            session.stop()
            print("PASS: " + action)
        }
    }
}

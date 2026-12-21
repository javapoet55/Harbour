import Foundation
import Testing
@testable import NexdoCore

@Test func spokenTaskMeterDistinguishesSilenceTapsAndSpeech() {
    var meter = TaskVoiceSignal()
    #expect(meter.sample(time: 0, average: -160, peak: -160) == .none)
    #expect(meter.sample(time: 0.1, average: -160, peak: -160) == .ready)
    #expect(meter.sample(time: 4, average: -160, peak: -160) == .silent)
    #expect(!meter.hasSignal)
    #expect(meter.sample(time: 4.1, average: -30, peak: -10) == .none)
    #expect(meter.sample(time: 4.2, average: -80, peak: -70) == .none)
    #expect(meter.sample(time: 4.3, average: -48, peak: -35) == .none)
    #expect(meter.sample(time: 4.4, average: -45, peak: -35) == .speech)
    #expect(meter.hasSignal)
}

@Test func spokenTaskLimitsPreserveServerExplanationsAndSeparatePlaybackFailures() {
    let message = "You’ve used all 100 voice minutes this month."
    #expect(APIError.server(429, message).taskVoiceLimitMessage == message)
    #expect(APIError.response(429).taskVoiceLimitMessage?.contains("temporarily limited") == true)
    #expect(APIError.server(429, " ").taskVoiceLimitMessage == APIError.response(429).taskVoiceLimitMessage)
    #expect(APIError.server(502, "Unavailable").taskVoiceLimitMessage == nil)
    #expect(APIError.invalidResponse.taskVoiceLimitMessage == nil)
}

@Test func spokenCreationKeepsStoreAndNeverAcceptsAnIDOrConflictOverride() throws {
    let json = #"{"action":"create","title":"Costco milk","durationMin":30,"taskId":"other","allowScheduleConflict":true}"#
    let plan = try JSONDecoder().decode(SpokenTaskPlan.self, from: Data(json.utf8))
    let now = Date(timeIntervalSince1970: 500)
    let input = try plan.mutation(lastID: "previous", now: now)
    #expect(input.title == "Costco milk")
    #expect(input.taskId == nil && input.allowScheduleConflict == nil)
    #expect(input.tool == "create_task")
    #expect(input.scheduledAt.flatMap(ServerDate.parse) == now.addingTimeInterval(60))
}
@Test func spokenCorrectionOnlyTargetsThisSessionAndPreservesTheScheduleByDefault() throws {
    let edit = SpokenTaskPlan(action: .correct, title: "Walmart eggs", durationMin: 30, scheduledAt: nil, question: nil)
    #expect(throws: VoiceTaskValidationError.self) { try edit.mutation(lastID: nil) }
    let input = try edit.mutation(lastID: "saved")
    #expect(input.taskId == "saved" && input.tool == "update_task" && input.scheduledAt == nil)
}
@Test func invalidOrNonMutatingVoicePlansNeverSave() {
    for action in [SpokenTaskPlan.Action.finish, .clarify] {
        let plan = SpokenTaskPlan(action: action, title: "Task", durationMin: 30, scheduledAt: nil, question: nil)
        #expect(throws: VoiceTaskValidationError.self) { try plan.mutation(lastID: "saved") }
    }
    for date in ["yesterday", "2001-03-01T11:00:00Z"] {
        let plan = SpokenTaskPlan(action: .create, title: "Task", durationMin: 30, scheduledAt: date, question: nil)
        #expect(throws: VoiceTaskValidationError.self) { try plan.mutation(lastID: nil) }
    }
}

@Test func spokenTaskGreetingUsesOnlyFirstNameOncePerPresentation() throws {
    for (name, first) in [("  John  Smith ", "John"), ("Anne-Marie Li", "Anne-Marie"), ("José Reyes", "José"),
                          ("李 明", "李"), ("", "there"), ("someone@example.org", "there"), ("123", "there")] {
        var welcome = SpokenTaskWelcome()
        let greeting = welcome.take(profileName: name)
        let line = try #require(greeting)
        #expect(line.hasPrefix("Hi \(first)! What task can I create for you?"))
        #expect(line.contains("date and time"))
        let retry = welcome.take(profileName: name)
        #expect(retry == nil)
    }
}

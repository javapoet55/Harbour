import Foundation
import Testing
@testable import NexdoCore

@Test func calendarConflictOnlyAcceptsAnExplicitStandaloneOverride() {
    #expect(CalendarConflictChoice("  Yes, save it anyway! ") == .save)
    #expect(CalendarConflictChoice("Save anyway.") == .save)
    #expect(CalendarConflictChoice("Dictate again") == .dictateAgain)
    #expect(CalendarConflictChoice("Change the time") == .dictateAgain)
    #expect(CalendarConflictChoice("Cancel.") == .cancel)
    #expect(CalendarConflictChoice("Don’t save") == .cancel)
    for words in ["", "yes", "okay", "save", "do not save anyway", "save anyway or cancel",
                  "save anyway at noon", CalendarConflictChoice.prompt, CalendarConflictChoice.retry] {
        #expect(CalendarConflictChoice(words) == .unclear)
    }
}

@Test func spokenTaskMissingFramesRetryOnlyBeforeFirstRealSample() {
    for short in [false, true] {
        var engine = TaskVoiceSignal(shortAnswer: short)
        #expect(engine.startupTimeout == 1.5)
        #expect(engine.startupFailure == .restart)
        #expect(engine.sample(seconds: 0.1, rms: 0.00001, peak: 0.00003) == .ready)
        #expect(engine.startupFailure == .none)
        var fallback = TaskVoiceSignal(retry: true, shortAnswer: short)
        #expect(fallback.startupTimeout == 6)
        #expect(fallback.startupFailure == .silent)
        #expect(fallback.sample(seconds: 5.9, rms: 0, peak: 0) == .none)
        #expect(fallback.sample(seconds: 0.1, rms: 0.00001, peak: 0.00003) == .ready)
        #expect(fallback.startupFailure == .none)
    }
}

@Test func spokenTaskChecksRealSamplesBeforeListeningAndRetriesSilenceOnce() {
    var mic = TaskVoiceSignal()
    #expect(mic.sample(seconds: 0, rms: 1, peak: 1) == .none)
    #expect(mic.sample(seconds: 1, rms: 0, peak: 0) == .none)
    #expect(mic.sample(seconds: 0.5, rms: 0, peak: 0) == .restart)
    var retry = TaskVoiceSignal(retry: true)
    #expect(retry.sample(seconds: 4, rms: 0, peak: 0) == .none)
    #expect(retry.sample(seconds: 2, rms: 0, peak: 0) == .silent)
}

@Test func spokenTaskAcceptsQuietAudioAfterRestartAndIgnoresIsolatedTaps() {
    var mic = TaskVoiceSignal(retry: true)
    #expect(mic.sample(seconds: 4, rms: 0, peak: 0) == .none)
    #expect(mic.sample(seconds: 0.05, rms: 0.00001, peak: 0.00002) == .ready)
    #expect(mic.sample(seconds: 0.05, rms: 0.1, peak: 0.4) == .none)
    #expect(mic.sample(seconds: 5, rms: 0, peak: 0) == .none)
    #expect(mic.sample(seconds: 0.08, rms: 0.005, peak: 0.02) == .none)
    #expect(mic.sample(seconds: 0.08, rms: 0.005, peak: 0.02) == .speech)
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

@Test func followUpAnswersMatchStandaloneRepliesOnly() {
    for text in ["No", "NO.", "No, thanks!", "Nope", "No thank you", "That’s all", "Nothing else."] {
        #expect(TaskFollowUpAnswer(text) == .decline)
    }
    for text in ["Yes", "Yeah!", "Yes, please", "One more"] {
        #expect(TaskFollowUpAnswer(text) == .accept)
    }
    for text in ["Next", "NEXT, please!", "Next task", "Please next task."] {
        #expect(TaskFollowUpAnswer(text) == .next)
    }
    for text in ["Next Tuesday", "Next, buy milk", "Next task is lunch", "No, make that noon", "Yes, buy milk", "Call Noah", "Buy no sugar cereal", "Finish slides", ""] {
        #expect(TaskFollowUpAnswer(text) == .other)
    }
}

@Test func aShortNoEndsAudioOnlyInAnAnswerTurn() {
    for short in [false, true] {
        var mic = TaskVoiceSignal(shortAnswer: short)
        _ = mic.sample(seconds: 0.05, rms: 0.00001, peak: 0.00002)
        _ = mic.sample(seconds: 0.20, rms: 0.12, peak: 0.21)
        let event = mic.sample(seconds: 0.95, rms: 0.00001, peak: 0.00002)
        #expect(event == (short ? .pause : .none))
    }
}

@Test func spokenTaskUsesTheAccountDayForConfirmations() throws {
    let now = try #require(ServerDate.parse("2026-12-23T03:21:00Z"))
    let date = try #require(ServerDate.parse("2026-12-23T03:22:00Z"))
    let later = try #require(ServerDate.parse("2026-12-23T08:05:00Z"))
    let zone = "America/Los_Angeles"
    #expect(SpokenTaskConfirmation.when(date, timeZone: zone, now: now).hasPrefix("today at "))
    #expect(SpokenTaskConfirmation.when(later, timeZone: zone, now: now).hasPrefix("tomorrow at "))
    #expect(SpokenTaskConfirmation.when(later, timeZone: "UTC", now: now).hasPrefix("today at "))
}

@Test func calendarVoiceNeverUsesTaskDefaultsOrPlannerConflictApproval() throws {
    let raw = #"{"action":"review","title":"Dentist","location":"Suite 4","startAt":"2099-01-01T11:00:00-08:00","endAt":"2099-01-01T11:30:00-08:00","allowScheduleConflict":true}"#
    func parse(_ text: String) throws -> SpokenCalendarPlan {
        try JSONDecoder().decode(SpokenCalendarPlan.self, from: Data(text.utf8))
    }
    let event = try parse(raw).appointment()
    #expect(event.title == "Dentist" && event.location == "Suite 4")
    #expect(event.allowScheduleConflict == nil)
    let args = try JSONSerialization.jsonObject(with: JSONEncoder().encode(event)) as? [String: String]
    #expect(args?["startAt"] == "2099-01-01T11:00:00-08:00")
    #expect(args?["scheduledAt"] == nil && args?["taskId"] == nil)
    #expect(throws: Error.self) { try parse(raw.replacingOccurrences(of: "review", with: "create")) }
    #expect(throws: Error.self) { try parse(raw.replacingOccurrences(of: "review", with: "clarify")).appointment() }
    #expect(throws: Error.self) { try parse(raw.replacingOccurrences(of: "11:30", with: "10:30")).appointment() }
    #expect(throws: Error.self) { try parse(raw).appointment(now: .distantFuture) }
    #expect(throws: Error.self) { try parse(#"{"action":"review","title":"Dentist"}"#).appointment() }
}

@Test func calendarVoiceShowsEndDateOnlyAcrossLocalMidnight() throws {
    let event = SpokenCalendarPlan.Appointment(title: "Shopping", startAt: "2026-12-25T23:00:00Z",
        endAt: "2026-12-26T00:30:00Z", location: "", notes: "")
    let end = try #require(ServerDate.parse(event.endAt))
    let pacific = try #require(TimeZone(identifier: "America/Los_Angeles"))
    let utc = try #require(TimeZone(secondsFromGMT: 0))
    let localEnd = end.formatted(Date.FormatStyle(date: .omitted, time: .shortened, timeZone: pacific))
    let utcEnd = end.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, timeZone: utc))
    #expect(event.displayRange(in: pacific)?.hasSuffix(" – " + localEnd) == true)
    #expect(event.displayRange(in: utc)?.hasSuffix(" – " + utcEnd) == true)
}

@Test func pausesDependOnMeaningAndContext() {
    for text in ["Buy milk tomorrow at", "actually…", "haircut with", "on Friday and", "um"] {
        #expect(SpokenTurn(text).unfinished)
        #expect(SpokenTurn(text).pauseMS(expectingAnswer: true) == 2300)
    }
    #expect(SpokenTurn("Buy milk tomorrow at six").pauseMS(expectingAnswer: false) == 1900)
    #expect(SpokenTurn("Buy milk at 6 PM").pauseMS(expectingAnswer: false) == 950)
    #expect(SpokenTurn("P.M.").pauseMS(expectingAnswer: true) == 450)
    #expect(SpokenTurn("I’m done for now!").endsSession)
    for phrase in ["No, make it noon", "No", "Cancel my appointment", "Stop talking", "Say goodbye to Alex"] {
        #expect(!SpokenTurn(phrase).endsSession)
    }
}
@Test func preservesPriorDraftUntilClarificationSucceeds() {
    var draft = SpokenDraft()
    let progress0 = draft.clarify("Read book tomorrow at 11:30", question: "AM or PM?")
    #expect(progress0)
    #expect(draft.field == .period)
    draft.misses = 1
    let progress1 = !draft.clarify("what", question: "AM or PM?")
    #expect(progress1)
    #expect(draft.pending == "Read book tomorrow at 11:30")
    let progress2 = draft.clarify("PM", question: "Which day?")
    #expect(progress2)
    #expect(draft.misses == 0)
    #expect(draft.pending == "Read book tomorrow at 11:30 PM")
}

@Test func interruptionRejectsSpeakerEcho() {
    let output = "Saved. Anything else to add?"
    for echo in ["Saved", "Anything else", output, "um", ""] {
        #expect(!SpokenTurn(echo).interrupts(output))
    }
    #expect(SpokenTurn("No, I meant Tuesday").interrupts(output))
    #expect(SpokenTurn("Stop talking").interrupts(output))
}

@Test func revisedSlotDropsApprovalAndKeepsLocation() throws {
    let answer = try #require(SpokenTurn("The second one, but make it 45 minutes.").option(count: 2))
    #expect(answer.index == 1)
    let initial = SpokenCalendarPlan.Appointment(title: "Haircut with Alex", startAt: "2099-01-01T15:00:00Z",
        endAt: "2099-01-01T15:30:00Z", location: "Main Street", notes: "", allowScheduleConflict: true)
    let event = try #require(initial.moving(to: "2099-01-01T16:00:00Z", minutes: answer.minutes))
    #expect(event.endAt == "2099-01-01T16:45:00Z")
    #expect(event.location == initial.location)
    #expect(event.allowScheduleConflict == nil)
    #expect(SpokenTurn("second one").option(count: 1) == nil)
    #expect(SpokenTurn("no, not the first one").option(count: 2) == nil)
}

@Test func phaseThreeRecallIsLocalBoundedAndNeverAWrite() {
    var memory = VoiceTurnMemory()
    #expect(memory.recall(SpokenTurn("repeat that")) == nil)
    memory.remember("Call Alex", id: "a")
    memory.remember("Haircut", id: "b")
    #expect(memory.recall(SpokenTurn("What was the second one?")) == "Haircut")
    memory.remember("Call Kim", id: "a")
    #expect(memory.recall(SpokenTurn("What did you add?")) == "Haircut Call Kim")
    #expect(memory.recall(SpokenTurn("Move the second one")) == nil)
    for n in 1...9 { memory.remember(String(n), id: String(n)) }
    #expect(memory.recall(SpokenTurn("repeat the first one")) == "2")
    #expect(memory.recall(SpokenTurn("repeat that")) == "9")
}

@Test func phaseThreeStopsWithoutShorteningFragments() {
    #expect(SpokenTurn("wait").quickReply)
    #expect(!SpokenTurn("tomorrow at").quickReply)
    #expect(SpokenTurn("actually").interrupts("Saved. Anything else?"))
    #expect(!SpokenTurn("wait").interrupts("Please wait"))
}

@Test func matchingAppointmentAsksForAnotherTimeWithoutOfferingAnOverride() {
    let options = CalendarConflictChoice.duplicatePrompt(times: ["3:30 PM", "4:30 PM"], retry: false)
    #expect(options.contains("already") && options.contains("3:30 PM or 4:30 PM"))
    for line in [options, CalendarConflictChoice.duplicatePrompt(times: [], retry: false),
                 CalendarConflictChoice.duplicatePrompt(times: [], retry: true)] {
        #expect(line.contains("time") && line.contains("cancel"))
        #expect(!line.contains("save anyway"))
    }
}

@Test func matchingAppointmentAcceptsOnlyANewExplicitClockOnTheOriginalDay() throws {
    let zone = try #require(TimeZone(identifier: "America/Los_Angeles"))
    let event = SpokenCalendarPlan.Appointment(title: "Go for shopping", startAt: "2026-12-25T16:00:00-08:00",
        endAt: "2026-12-25T16:45:00-08:00", location: "Market", notes: "Bring bags", allowScheduleConflict: true)
    let now = try #require(ServerDate.parse("2026-12-25T15:03:00-08:00"))
    for words in ["5:30 PM", "5.30 pm", "5.30p.m.", "at 5:30 p.m.", "Make it 5:30 PM instead."] {
        let moved = try #require(event.movingAfterDuplicate(words, in: zone, now: now))
        #expect(moved.startAt == "2026-12-26T01:30:00Z" && moved.endAt == "2026-12-26T02:15:00Z")
        #expect(moved.allowScheduleConflict == nil && moved.title == event.title)
        #expect(moved.notes == event.notes && moved.location == event.location)
    }
    #expect(event.movingAfterDuplicate("7.30 pm", in: zone, now: now)?.startAt == "2026-12-26T03:30:00Z")
    #expect(AskReplyVoice.calendarCheckIn("Sri Kumar") == "Hi Sri, are you there?")
    #expect(AskReplyVoice.calendarCheckIn("a@example.com") == "Hi there, are you there?")
    #expect(event.movingAfterDuplicate("five PM", in: zone, now: now)?.startAt == "2026-12-26T01:00:00Z")
    for words in ["yes", "save anyway", "4 PM", "3 pm", "5", "5:30", "cancel", "not 5 PM", "5 PM tomorrow"] {
        #expect(event.movingAfterDuplicate(words, in: zone, now: now) == nil)
    }
}

@Test func askReplyVoiceComparisonAndSignOff() {
    #expect(AskReplyVoice.standard.forReply("Hello") == .standard)
    #expect(AskReplyVoice.realtime.forReply(String(repeating: "a", count: 500)) == .realtime)
    #expect(AskReplyVoice.realtime.forReply(String(repeating: "🛒", count: 251)) == .standard)
    #expect(AskReplyVoice.farewell(" Sri Kumar ") == "Bye, Sri!")
    #expect(AskReplyVoice.farewell("qa@example.test") == "Bye!")
    #expect(AskReplyVoice.farewell("") == "Bye!")
    #expect(AskReplyVoice.taskFarewell(" Sri Kumar ") == "You’re all set. Bye, Sri!")
    #expect(AskReplyVoice.taskFarewell("") == "You’re all set. Bye!")
    #expect(AskReplyVoice.taskFarewell("qa@example.test") == "You’re all set. Bye!")
    for phrase in ["I am done.", "I'm done", "That’s all", "That is all", "Bye!"] {
        #expect(SpokenTurn(phrase).endsSession)
    }
    for phrase in ["I am done with my meeting", "Remind me to say bye", "That's all I need to buy"] {
        #expect(!SpokenTurn(phrase).endsSession)
    }
}

@Test func askWelcomeCacheIsBoundToNameAccountAndAudio() throws {
    let cache = AskWelcomeCache(file: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    defer { cache.clear() }
    let line = AskReplyVoice.greeting("  Sri Kumar")
    #expect(line == "Hi Sri, how may I help you?")
    #expect(AskReplyVoice.greeting("qa@example.test") == "Hi there, how may I help you?")
    let audio = Data("RIFF0000WAVE".utf8) + Data(repeating: 0, count: 64)
    cache.save(audio, owner: "a", line: line)
    #expect(cache.load(owner: "a", line: line) == audio)
    #expect(cache.load(owner: "b", line: line) == nil)
    cache.save(audio, owner: "a", line: line)
    #expect(cache.load(owner: "a", line: AskReplyVoice.greeting("New Name")) == nil)
    cache.save(audio, owner: "a", line: line)
    try Data(contentsOf: cache.file).dropLast().write(to: cache.file)
    #expect(cache.load(owner: "a", line: line) == nil)
    cache.save(Data("bad".utf8), owner: "a", line: line)
    #expect(cache.load(owner: "a", line: line) == nil)
}

@Test func askThanksClosesOnlyForCompleteSignOffs() {
    for phrase in ["Thank you.", "Thanks!", "Thank you, I am done, Bye.", "Okay, thank you!",
                   "That’s all. Thank you so much!", "I’m done, thanks", "Thank you, goodbye"] {
        #expect(SpokenTurn(phrase).endsAskSession)
    }
    for phrase in ["Thank you, can you check tomorrow?", "Thanks for the tip", "Thank you notes",
                   "Remind me to say thank you", "Bye for now but first check my tasks", "Okay", ""] {
        #expect(!SpokenTurn(phrase).endsAskSession)
    }
    #expect(!SpokenTurn("Thank you").endsSession)
}

@Test func calendarEveningConflictChecksWholeDurationAndFocus() throws {
    let event = SpokenCalendarPlan.Appointment(title: "Meet Mark", startAt: "2026-12-30T03:00:00Z",
        endAt: "2026-12-30T03:30:00Z", location: "", notes: "")
    let now = try #require(ServerDate.parse("2026-12-30T02:10:00Z"))
    let zone = try #require(TimeZone(identifier: "America/Los_Angeles"))
    let window = try #require(NearbyCalendarTimes(event, zone: zone, now: now))
    let data = Data(#"{"success":true,"tasks":[{"startAt":"2026-12-30T03:45:00Z","durationMin":30}],"events":[{"startAt":"2026-12-30T03:00:00Z","endAt":"2026-12-30T03:30:00Z"}]}"#.utf8)
    #expect(window.suggestions(data, focusUntil: nil, now: now) == ["2026-12-30T02:30:00Z", "2026-12-30T04:15:00Z"])
    let focus = try #require(ServerDate.parse("2026-12-30T02:50:00Z"))
    #expect(window.suggestions(data, focusUntil: focus, now: now) == ["2026-12-30T04:15:00Z", "2026-12-30T04:45:00Z"])
    for response in [#"{"success":false}"#, #"{"success":true,"tasks":[],"events":[]}"#, #"{"success":true,"tasks":[],"events":[],"truncated":true}"#] {
        #expect(window.suggestions(Data(response.utf8), focusUntil: nil, now: now).isEmpty)
    }
}

@Test func warmFarewellPreservesDisplayedName() {
    let caption = AskReplyVoice.taskFarewell("Sri Kumar")
    #expect(caption == "You’re all set. Bye, Sri!")
    #expect(AskReplyVoice.warmFarewell(caption, name: "Sri Kumar") == "You’re all set. Bye, Sriiii!")
    #expect(AskReplyVoice.warmFarewell("Bye, Sam!", name: "Sam") == "Byee, Sam!")
    #expect(AskReplyVoice.warmFarewell("Bye!", name: "qa@example.com") == "Bye!")
}

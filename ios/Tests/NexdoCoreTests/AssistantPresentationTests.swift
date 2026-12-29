import Foundation
import Testing
@testable import NexdoCore

@Test func todayBriefingCountsOnlyMatchExactSummary() {
    let counts = BriefContent.todayCommitmentCounts(title: "Today At A Glance", item: "1 calendar appointments · 5 open tasks")
    #expect(counts?.appointments == 1)
    #expect(counts?.tasks == 5)
    let zero = BriefContent.todayCommitmentCounts(title: "Today at a glance", item: "0 calendar appointments · 0 open tasks")
    #expect(zero?.appointments == 0)
    #expect(zero?.tasks == 0)
    #expect(BriefContent.todayCommitmentCounts(title: "Today at a glance", item: "1 calendar appointment · 1 open task")?.tasks == 1)
    #expect(BriefContent.todayCommitmentCounts(title: "Tomorrow at a glance", item: "1 calendar appointments · 5 open tasks") == nil)
    #expect(BriefContent.todayCommitmentCounts(title: "Today at a glance", item: "416 free minutes within your remaining working hours") == nil)
    #expect(BriefContent.todayCommitmentCounts(title: "Today at a glance", item: "Review 1 calendar appointments · 5 open tasks") == nil)
}

@Test func preservesGroundedSectionOrderAndCounts() throws {
    let data = Data(#"{"spoken":"Briefing","visual":{"summary":"Your 5-day plan is ready.","sections":[{"title":"At a glance","items":["Today: 2 Calendar appointments and 3 tasks.","Next 5 days: 4 Calendar appointments and 6 open tasks."]},{"title":"Deadlines & schedule","items":["No conflicts."]},{"title":"Top 3 focus items","items":["1. Review proposal"]},{"title":"Overdue","items":["Nothing overdue."]}]}}"#.utf8)
    let turn = try JSONDecoder().decode(AssistantTurn.self, from: data)
    #expect(turn.displaySections.map(\.title) == ["At a glance", "Deadlines & schedule", "Top 3 focus items", "Overdue"])
    #expect(turn.displaySections[0].items[0] == "Today: 2 Calendar appointments and 3 tasks.")
}

@Test func legacyResponseRetainsActualDataWithoutInventedCounts() throws {
    let data = Data(#"{"spoken":"Here are your tasks.","visual":{"summary":"Your requested 7-day plan.","appointments":["Calendar review at 9 AM"],"tasks":["Review proposal"],"overdue":["Send update"],"next":"Start with the update."}}"#.utf8)
    let turn = try JSONDecoder().decode(AssistantTurn.self, from: data)
    #expect(turn.visual.summary == "Your requested 7-day plan.")
    #expect(turn.displaySections.map(\.title) == ["Calendar appointments", "Tasks", "Overdue", "AI Response"])
    #expect(turn.displaySections[1].items == ["Review proposal"])
}

@Test func typedAnswerOmitsIntroductorySummary() throws {
    let data = Data(#"{"spoken":"You have one task tomorrow.","visual":{"summary":"You're asking for a read-only view in your local time zone.","next":"Going to bed — 10:00 PM"}}"#.utf8)
    let turn = try JSONDecoder().decode(AssistantTurn.self, from: data)
    #expect(turn.displaySections.map(\.title) == ["AI Response"])
    #expect(turn.displaySections.flatMap(\.items) == ["Going to bed — 10:00 PM"])
}

@Test func summaryOnlyAnswerRemainsVisible() throws {
    let data = Data(#"{"spoken":"No tasks tomorrow.","visual":{"summary":"No tasks tomorrow."}}"#.utf8)
    let turn = try JSONDecoder().decode(AssistantTurn.self, from: data)
    #expect(turn.displaySections.flatMap(\.items) == ["No tasks tomorrow."])
}

@Test func serverNextStepSectionUsesResponseHeading() throws {
    let data = Data(#"{"spoken":"Answer","visual":{"summary":"Introduction","sections":[{"title":"NEXT STEP","items":["Your answer"]}]}}"#.utf8)
    let turn = try JSONDecoder().decode(AssistantTurn.self, from: data)
    #expect(turn.displaySections.map(\.title) == ["AI Response"])
    #expect(turn.displaySections.flatMap(\.items) == ["Your answer"])
}

@Test func briefingDoesNotTreatEmptyStatementsAsActions() {
    for value in ["none detected", "No tasks are scheduled for today.", "No calendar appointment conflicts are visible.", "There’s no overloaded block showing for today.", "The main risk is drift: without a chosen priority, today can slip by unused.", "1 task calendar link(s) changed outside Nexdo."] {
        #expect(!BriefContent.isUseful(value))
    }
    #expect(BriefContent.isUseful("Review proposal — overdue"))
}

@Test func briefingTaskMatchingRequiresAnActualTitleLead() {
    #expect(!BriefContent.taskTitleMatches("appointment", text: "No calendar appointment conflicts are visible."))
    #expect(!BriefContent.taskTitleMatches("Bill", text: "Bill Payment — scheduled work"))
    #expect(BriefContent.taskTitleMatches("Bill Payment", text: "1. Bill Payment — overdue"))
    #expect(BriefContent.taskTitleMatches("Review proposal", text: "Review proposal is due today."))
}

@Test func briefSectionsCountItemsNotNothingStatements() {
    #expect(BriefContent.itemCount(["Send the report by 4 PM.", "No deadlines appear to fall today."]) == 1)
    #expect(BriefContent.itemCount(["No deadlines appear to fall today.", "There are no other deadlines this week."]) == 0)
    #expect(BriefContent.itemCount(["You have no conflicts today.", "Nothing else needs a decision."]) == 0)
    #expect(BriefContent.itemCount(["1. Contact gutter technician is overdue. Tackle it first.", "2) Review the plumbing quote."]) == 2)
    // A bullet that only starts with a word beginning "no" still counts.
    #expect(BriefContent.itemCount(["Notify Asha about the venue.", "Nova Plumbing replied.", "Nonetheless, call the bank."]) == 3)
}

@Test func askTaskNamesRespectScopeAndDoNotRepeatOrConfirm() throws {
    let turn = try JSONDecoder().decode(AssistantTurn.self, from: Data(#"{"spoken":"You have two tasks today.","visual":{"summary":"Two tasks","sections":[{"title":"Appointments","items":["Private event"]},{"title":"Open tasks","items":["Buy milk","Send invoice"]}]}}"#.utf8))
    let start = Date()
    var list = try #require(AskTaskReadback(turn, question: "What are my tasks?", now: start))
    #expect(list.includingNames(in: turn.spoken) == "You have two tasks today. Buy milk. Send invoice.")
    #expect(list.includingNames(in: "Two tasks. Buy milk. Send invoice.") == "Two tasks. Buy milk. Send invoice.")
    #expect(list.answer(.repeatList) == "Buy milk. Send invoice.")
    #expect(list.answer(.item(1)) == "Send invoice")
    #expect(list.answer(.repeatList, now: start.addingTimeInterval(1801)) == nil)
    #expect(AskTaskReadback.request("Delete those tasks") == nil)
    #expect(AskTaskReadback.request("What are those? Delete them.") == nil)
    let pending = try JSONDecoder().decode(AssistantTurn.self, from: Data(#"{"spoken":"2 tasks.","visual":{"summary":"Review","tasks":["A","B"]},"confirmation":{"actionId":"p","prompt":"Apply?"}}"#.utf8))
    #expect(AskTaskReadback(pending, question: "My tasks?") == nil)
}

@Test func askTaskListSupportsMoreAndRepeat() throws {
    let turn = try JSONDecoder().decode(AssistantTurn.self, from: Data(#"{"spoken":"You have 4 tasks.","visual":{"summary":"Four tasks","tasks":["Call Alex","Email Sam","Water plants","Walk dog"]}}"#.utf8))
    var list = try #require(AskTaskReadback(turn, question: "Tasks today"))
    #expect(list.includingNames(in: turn.spoken).contains("more"))
    #expect(list.answer(.more) == "Walk dog.")
    #expect(list.answer(.more) == "That’s the end of the list.")
    #expect(list.answer(.repeatList)?.contains("Call Alex") == true)
}

@Test func todayQuestionHandlesNaturalDictationWithoutLosingFilters() {
    for question in ["HOW MANY TASKS I HAVE FOR TODAY", "How many tasks do I have today?",
                     "Can you tell me how many tasks I have for today, please?", "How many tasks I’ve got today?"] {
        #expect(AskTaskReadback.asksToday(question))
    }
    for question in ["How many work tasks I have for today?", "Delete my tasks for today",
                     "How many tasks I have for tomorrow?", "What tasks I have for today and next week?"] {
        #expect(!AskTaskReadback.asksToday(question))
    }
}

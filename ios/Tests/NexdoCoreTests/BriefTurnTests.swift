import XCTest
@testable import NexdoCore

final class BriefTurnTests: XCTestCase {
    func testRetryWithNewIDAndReorderedArgumentsIsSilent() throws {
        let turn = BriefTurn()
        let first = try BriefTurn.key(["kind": "tasks", "date": "2026-12-27"])
        let retry = try BriefTurn.key(["date": "2026-12-27", "kind": "tasks"])
        XCTAssertTrue(turn.claimReply())
        turn[first] = "one"
        XCTAssertEqual(turn[retry], "one")
        XCTAssertFalse(turn.claimReply())
        XCTAssertNil(turn[try BriefTurn.key(["kind": "overdue"])])
    }

    func testUserCanRepeatQuestionWithoutReusingOldResults() throws {
        var turn = BriefTurn()
        let key = try BriefTurn.key(["kind": "overdue"])
        XCTAssertTrue(turn.claimReply())
        turn[key] = "ten"
        let previous = turn
        turn = BriefTurn()
        previous[key] = "late result"
        XCTAssertFalse(previous.claimReply())
        XCTAssertNil(turn[key])
        XCTAssertTrue(turn.claimReply())
        XCTAssertFalse(turn.claimReply())
    }

    func testOverdueQuestionReplacesStaleConflictArguments() {
        let turn = BriefTurn()
        turn.appendInput("How many tasks are over")
        turn.appendInput("due?")
        turn.finalizeInput(nil)
        let args = turn.readArguments(["kind": "conflicts", "date": "2026-12-26", "query": "tasks"])
        XCTAssertEqual(args as? [String: String], ["kind": "overdue"])
        turn.finalizeInput("How many scheduling conflicts do I have?")
        XCTAssertFalse(turn.asksOverdue)
        XCTAssertEqual(turn.readArguments(["kind": "conflicts"])["kind"] as? String, "conflicts")
    }

    func testSpecificDueQueryAndIndependentFollowup() {
        let turn = BriefTurn()
        turn.finalizeInput("Which rent tasks are past due?")
        XCTAssertEqual(turn.readArguments(["kind": "tasks", "query": "rent"]) as? [String: String],
                       ["kind": "overdue", "query": "rent"])
        for text in ["Reschedule my overdue tasks", "Do my overdue tasks overlap?", "What is not overdue?"] {
            let next = BriefTurn()
            next.finalizeInput(text)
            XCTAssertFalse(next.asksOverdue)
        }
    }
}

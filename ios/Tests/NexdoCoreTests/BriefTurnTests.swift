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
}

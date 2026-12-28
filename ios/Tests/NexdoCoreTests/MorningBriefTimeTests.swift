import XCTest
#if canImport(UserNotifications)
import UserNotifications
#endif
@testable import NexdoCore

final class MorningBriefTimeTests: XCTestCase {
    #if canImport(UserNotifications)
    func testChangedTimeBuildsDailyLocalNotification() {
        let trigger = MorningBriefTime(minutes: 455).trigger
        XCTAssertTrue(trigger.repeats)
        XCTAssertEqual(trigger.dateComponents.hour, 7)
        XCTAssertEqual(trigger.dateComponents.minute, 35)
        XCTAssertNil(trigger.dateComponents.weekday)
        XCTAssertNil(trigger.dateComponents.timeZone)
    }
    #endif

    func testDailyTime() {
        XCTAssertEqual(MorningBriefTime(minutes: -1).components, DateComponents(hour: 8, minute: 0))
        XCTAssertEqual(MorningBriefTime(minutes: 1440).minutes, 480)
        XCTAssertEqual(MorningBriefTime(minutes: 455).components, DateComponents(hour: 7, minute: 35))
    }

    func testRoundTripAcrossTimeZonesAndSpringForward() throws {
        let day = try Date("2026-03-08T12:00:00Z", strategy: .iso8601)
        for zone in ["America/Los_Angeles", "Asia/Kolkata"] {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = try XCTUnwrap(TimeZone(identifier: zone))
            for minutes in [0, 150, 455, 720, 1439] {
                let time = MorningBriefTime(minutes: minutes)
                let date = time.pickerDate(calendar: calendar, now: day)
                XCTAssertEqual(MorningBriefTime(date: date, calendar: calendar), time)
            }
        }
    }
}

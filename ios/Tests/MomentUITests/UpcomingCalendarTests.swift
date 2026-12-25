import XCTest

@MainActor final class UpcomingCalendarTests: XCTestCase {
    func testUpcomingLight() { verify("day") }
    func testUpcomingDark() { verify("night") }

    private func verify(_ appearance: String) {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-calendar-design-preview", "-nexdo.appearance", appearance]
        app.launch()
        defer { app.terminate() }
        let first = app.buttons["calendar.upcoming.2026-09-07"]
        let second = app.buttons["calendar.upcoming.2026-09-08"]
        XCTAssertTrue(first.waitForExistence(timeout: 15))
        let loaded = NSPredicate(format: "label CONTAINS '3 items'")
        expectation(for: loaded, evaluatedWith: first)
        waitForExpectations(timeout: 10)
        for button in [first, second, app.buttons["calendar.upcoming.2026-09-09"]] {
            XCTAssertEqual(button.value as? String, "Collapsed")
        }
        XCTAssertTrue(second.label.contains("0 items"))
        if !second.isHittable { app.swipeUp() }
        capture(app, appearance + "-closed")
        first.tap()
        XCTAssertEqual(first.value as? String, "Expanded")
        XCTAssertEqual(second.value as? String, "Collapsed")
        XCTAssertTrue(app.staticTexts["Morning walk"].firstMatch.exists)
        capture(app, appearance + "-open")
        first.tap()
        XCTAssertEqual(first.value as? String, "Collapsed")
        second.tap()
        XCTAssertTrue(app.staticTexts["Nothing scheduled. Room to breathe."].waitForExistence(timeout: 4))
        second.tap()
        XCTAssertEqual(second.value as? String, "Collapsed")
    }

    private func capture(_ app: XCUIApplication, _ name: String) {
        let image = XCTAttachment(screenshot: app.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }
}

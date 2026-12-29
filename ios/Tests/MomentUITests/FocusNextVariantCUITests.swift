import XCTest

@MainActor final class FocusNextVariantCUITests: XCTestCase {
    func testLightAppearance() { verify("day") }
    func testDarkAppearance() { verify("night") }

    private func verify(_ appearance: String) {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-focus-next-design-preview", "-nexdo.appearance", appearance]
        app.launch()
        defer { app.terminate() }

        let start = app.buttons["focus-next-start"]
        XCTAssertTrue(start.waitForExistence(timeout: 15))
        XCTAssertTrue(start.isHittable)
        XCTAssertEqual(app.staticTexts["focus-next-title"].label, "Pick up library books")
        XCTAssertTrue(app.staticTexts["Overdue"].exists)
        XCTAssertTrue(app.staticTexts["Other options"].exists)
        XCTAssertTrue(app.buttons["focus-next-alternative"].label.contains("Review documents"))
        let adjust = app.buttons["focus-next-adjust"]
        XCTAssertTrue(adjust.exists)
        XCTAssertLessThan(start.frame.minY, adjust.frame.minY, "Action first: recommendation precedes time controls")

        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "focus-next-variant-c-\(appearance)"
        shot.lifetime = .keepAlways
        add(shot)

        if !adjust.isHittable { app.swipeUp() }
        adjust.tap()
        let minutes = app.textFields["focus-next-minutes"]
        XCTAssertTrue(minutes.waitForExistence(timeout: 5))
        minutes.tap()
        minutes.typeText("30")
        let update = app.buttons["focus-next-update"]
        XCTAssertTrue(update.exists)
        if !update.isHittable { app.swipeUp() }
        update.tap()
        let auto = app.buttons["focus-next-auto"]
        XCTAssertTrue(auto.waitForExistence(timeout: 5))
        if !auto.isHittable { app.swipeUp() }
        auto.tap()
        XCTAssertTrue(auto.waitForNonExistence(timeout: 5))
        XCTAssertTrue(start.waitForExistence(timeout: 5))
        start.tap()
        XCTAssertTrue(start.wait(for: \.label, toEqual: "Continue focus", timeout: 5))
    }

    func testLongTitleWithAccessibilityText() {
        let app = XCUIApplication()
        app.launchArguments = ["-focus-next-design-preview", "-focus-long", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL"]
        app.launch()
        defer { app.terminate() }
        let title = app.staticTexts["focus-next-title"]
        XCTAssertTrue(title.waitForExistence(timeout: 12))
        XCTAssertTrue(title.label.hasSuffix("before closing"))
        XCTAssertGreaterThan(title.frame.height, 110)
        XCTAssertLessThanOrEqual(title.frame.maxX, app.frame.maxX)
        XCTAssertTrue(app.staticTexts["Overdue"].exists)
        let start = app.buttons["focus-next-start"]
        for _ in 0..<4 where !start.isHittable { app.swipeUp() }
        XCTAssertTrue(start.isHittable)
    }

    func testOutsideHoursAndNoMatch() {
        let app = XCUIApplication()
        app.launchArguments = ["-focus-next-design-preview", "-focus-outside"]
        app.launch()
        defer { app.terminate() }
        let quick = app.buttons["focus-next-quick-window"]
        XCTAssertTrue(quick.waitForExistence(timeout: 12))
        XCTAssertTrue(quick.isHittable)
        XCTAssertEqual(app.staticTexts["focus-next-empty-title"].label, "Have time now?")
        XCTAssertTrue(app.staticTexts["Outside working hours"].exists)
        XCTAssertFalse(app.buttons["focus-next-start"].exists)
        XCTAssertTrue(app.buttons["focus-next-adjust"].isHittable)
        quick.tap()
        XCTAssertTrue(app.buttons["focus-next-start"].waitForExistence(timeout: 6))
        XCTAssertEqual(app.staticTexts["focus-next-title"].label, "Pick up library books")
        let auto = app.buttons["focus-next-auto"]
        if !auto.isHittable { app.swipeUp() }
        auto.tap()
        XCTAssertTrue(quick.waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["focus-next-start"].exists)
    }

    func testLoadingRetryAndAlternative() {
        let app = XCUIApplication()
        app.launchArguments = ["-focus-next-design-preview", "-focus-error"]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.descendants(matching: .any)["focus-next-loading"].firstMatch.waitForExistence(timeout: 6))
        let retry = app.buttons["Refresh recommendation"]
        XCTAssertTrue(retry.waitForExistence(timeout: 12))
        retry.tap()
        let other = app.buttons["focus-next-alternative"]
        XCTAssertTrue(other.waitForExistence(timeout: 6))
        other.tap()
        XCTAssertTrue(app.buttons["focus-next-start"].wait(for: \.label, toEqual: "Continue focus", timeout: 5))
        XCTAssertEqual(app.staticTexts["focus-next-title"].label, "Review documents")
    }
}

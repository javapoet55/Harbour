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
        let ready = start.waitForExistence(timeout: 40)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "focus-next-variant-c-\(appearance)"
        shot.lifetime = .keepAlways
        add(shot)
        XCTAssertTrue(ready)
        XCTAssertTrue(start.isHittable)
        XCTAssertEqual(app.staticTexts["focus-next-title"].label, "Pick up library books")
        XCTAssertTrue(app.staticTexts["Overdue"].exists)
        XCTAssertTrue(app.staticTexts["Other options"].exists)
        XCTAssertTrue(app.buttons["focus-next-alternative"].label.contains("Review documents"))
        let adjust = app.buttons["focus-next-adjust"]
        XCTAssertTrue(adjust.exists)
        XCTAssertLessThan(start.frame.minY, adjust.frame.minY, "Action first: recommendation precedes time controls")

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
        XCTAssertFalse(auto.exists)
        XCTAssertTrue(start.waitForExistence(timeout: 5))
    }
}

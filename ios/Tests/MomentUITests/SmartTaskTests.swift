import XCTest

@MainActor final class SmartTaskTests: XCTestCase {
    func testLight() { verify("day") }
    func testDark() { verify("night") }

    private func verify(_ appearance: String) {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-task-details-design-preview", "-nexdo.appearance", appearance]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.buttons["task.panel.schedule"].waitForExistence(timeout: 15))
        let image = XCTAttachment(screenshot: app.screenshot())
        image.name = appearance
        image.lifetime = .keepAlways
        add(image)
        XCTAssertFalse(app.buttons["Save task changes"].exists)
        for key in ["schedule", "next", "steps", "notes", "settings"] {
            let button = app.buttons["task.panel." + key]
            XCTAssertEqual(button.value as? String, "Collapsed")
            if !button.isHittable { app.swipeUp() }
            button.tap()
            XCTAssertEqual(button.value as? String, "Expanded")
            button.tap()
            XCTAssertEqual(button.value as? String, "Collapsed")
        }
        XCTAssertTrue(app.buttons["Mark task complete"].isHittable)
    }
}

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
        XCTAssertTrue(app.buttons["Start a 30-minute focus session"].exists)
        let panels = ["schedule", "notes", "settings", "next", "steps"]
        let positions = panels.map { app.buttons["task.panel." + $0].frame.minY }
        XCTAssertEqual(positions, positions.sorted())
        for key in panels {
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

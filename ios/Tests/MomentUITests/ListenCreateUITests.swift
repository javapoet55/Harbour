import XCTest

/// Runs against the local project preview. Never submit or spend voice minutes.
@MainActor final class ListenCreateUITests: XCTestCase {
  func testStudioLight() { checkStudio(appearance: "day") }
  func testStudioDark() { checkStudio(appearance: "night") }

  private func checkStudio(appearance: String) {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launchArguments = ["-projects-design-preview", "-nexdo.appearance", appearance]
    app.launch()
    defer { app.terminate() }
    let listen = app.buttons["navigation.listen"]
    XCTAssertTrue(listen.waitForExistence(timeout: 15))
    listen.tap()
    let library = app.buttons["Library"]
    XCTAssertTrue(library.waitForExistence(timeout: 8))
    let create = app.buttons["Create"]
    if !create.isHittable { app.buttons["Stations"].swipeLeft() }
    create.tap()

    let summary = app.staticTexts["studio.summary"]
    XCTAssertTrue(summary.waitForExistence(timeout: 5))
    XCTAssertEqual(summary.label, "5 min · Two hosts")
    XCTAssertTrue(app.buttons["studio.pdf"].exists)
    let generate = app.buttons["studio.generate"]
    XCTAssertTrue(generate.waitForExistence(timeout: 5))
    XCTAssertFalse(generate.isEnabled)

    app.buttons["Single narrator"].tap()
    XCTAssertEqual(summary.label, "5 min · Solo")
    let duration = app.sliders["studio.duration"]
    duration.adjust(toNormalizedSliderPosition: 1)
    XCTAssertEqual(summary.label, "10 min · Solo")
    duration.adjust(toNormalizedSliderPosition: 0)
    XCTAssertEqual(summary.label, "2 min · Solo")
    for format in ["Executive briefing", "Deep dive"] {
      app.buttons["studio.moreFormats"].tap()
      let item = app.buttons[format].firstMatch
      XCTAssertTrue(item.waitForExistence(timeout: 3))
      item.tap()
      XCTAssertEqual(summary.label, "2 min · " + format)
    }
    app.buttons["Two-host podcast"].tap()
    XCTAssertEqual(summary.label, "2 min · Two hosts")

    let url = app.textFields["studio.url"]
    url.tap()
    url.typeText("https://example.org/article")
    XCTAssertTrue(generate.isEnabled)
    app.buttons["Clear article URL"].tap()
    XCTAssertFalse(generate.isEnabled)
    if app.keyboards.count > 0 && app.keyboards.buttons["Done"].exists {
      app.keyboards.buttons["Done"].tap()
    }
    let privacy = app.buttons["studio.privacy"]
    if !privacy.isHittable { app.swipeUp() }
    privacy.tap()
    let details = app.staticTexts.matching(
      NSPredicate(format: "label CONTAINS %@", "Your account stores the transcript and audio.")
    ).firstMatch
    XCTAssertTrue(details.waitForExistence(timeout: 3))
    privacy.tap()
    XCTAssertFalse(details.exists)
  }
}

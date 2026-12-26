import XCTest

final class ListenLibraryTests: XCTestCase {
  @MainActor
  func testLibraryLight() { checkLibrary("day") }

  @MainActor
  func testLibraryDark() { checkLibrary("night") }

  @MainActor
  private func checkLibrary(_ style: String) {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launchArguments = ["-projects-design-preview", "-nexdo.appearance", style]
    app.launch()
    defer { app.terminate() }
    let listen = app.buttons["navigation.listen"]
    XCTAssertTrue(listen.waitForExistence(timeout: 15))
    XCTAssertEqual(listen.label, "Discover")
    listen.tap()
    XCTAssertTrue(app.navigationBars["NexDo Discover"].waitForExistence(timeout: 8))
    XCTAssertTrue(app.staticTexts["Watch, Hear, and Personalize."].exists)
    let library = app.buttons["Library"].firstMatch
    XCTAssertTrue(library.waitForExistence(timeout: 8))
    library.tap()
    for id in ["podcasts", "stations", "stories", "create"] {
      XCTAssertTrue(app.buttons["listen.library." + id].waitForExistence(timeout: 6))
    }
    XCTAssertTrue(app.buttons["Browse Daily Picks"].exists)
    XCTAssertTrue(app.buttons["Find a station"].exists)
    let capture = XCTAttachment(screenshot: app.screenshot())
    capture.name = "Library-" + style
    capture.lifetime = .keepAlways
    add(capture)
    app.buttons["listen.library.create"].tap()
    XCTAssertTrue(app.textFields["studio.url"].firstMatch.waitForExistence(timeout: 5))
    library.tap()
    app.buttons["Find a station"].tap()
    XCTAssertTrue(app.buttons["Stations"].firstMatch.isSelected)
    library.tap()
    app.buttons["Browse Daily Picks"].tap()
    XCTAssertTrue(app.buttons["Daily Picks"].firstMatch.isSelected)
  }
}

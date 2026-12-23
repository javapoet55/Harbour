import XCTest

final class ListenLibraryTests: XCTestCase {
  @MainActor
  func testLibraryLight() { checkLibrary("Light") }

  @MainActor
  func testLibraryDark() { checkLibrary("Dark") }

  @MainActor
  private func checkLibrary(_ style: String) {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launchArguments = ["-projects-design-preview", "-AppleInterfaceStyle", style]
    app.launch()
    defer { app.terminate() }
    let listen = app.buttons["navigation.listen"]
    XCTAssertTrue(listen.waitForExistence(timeout: 15))
    listen.tap()
    let library = app.buttons["Library"].firstMatch
    XCTAssertTrue(library.waitForExistence(timeout: 8))
    library.tap()
    for id in ["podcasts", "stations", "stories", "create"] {
      XCTAssertTrue(app.buttons["listen.library." + id].waitForExistence(timeout: 6))
    }
    XCTAssertTrue(app.buttons["Browse Daily Picks"].exists)
    XCTAssertTrue(app.buttons["Find a station"].exists)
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

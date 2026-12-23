import XCTest

@MainActor final class StationShelfUITests: XCTestCase {
  func testListenStationShelf() {
    continueAfterFailure = false
    let app = XCUIApplication()
    for appearance in ["day", "night"] {
      app.launchArguments = ["-projects-design-preview", "-nexdo.appearance", appearance]
      app.launch()
      let listen = app.buttons["navigation.listen"]
      XCTAssertTrue(listen.waitForExistence(timeout: 15))
      listen.tap()
      let tab = app.buttons["Stations"].firstMatch
      XCTAssertTrue(tab.waitForExistence(timeout: 8))
      tab.tap()
      let morning = app.buttons["listen.station.morning"]
      let playAll = app.buttons["Play all articles"]
      XCTAssertTrue(playAll.waitForExistence(timeout: 10))
      XCTAssertTrue(morning.isSelected)
      let firstID = String(repeating: "1", count: 64)
      let story = app.buttons["listen.article." + firstID]
      XCTAssertTrue(story.isHittable)
      let capture = XCTAttachment(screenshot: app.screenshot())
      capture.name = "Stations-" + appearance
      capture.lifetime = .keepAlways
      add(capture)
      let star = app.buttons["listen.station.favorite"]
      star.tap()
      XCTAssertTrue(star.wait(for: \.label, toEqual: "Unsave station", timeout: 5))
      star.tap()
      XCTAssertTrue(star.wait(for: \.label, toEqual: "Save station", timeout: 5))
      app.buttons["listen.station.breaking"].tap()
      XCTAssertFalse(playAll.exists)
      XCTAssertTrue(story.exists)
      app.buttons["listen.station.agents"].tap()
      XCTAssertTrue(app.staticTexts["No picks yet. Pull down to refresh."].exists)
      if !morning.isHittable { app.buttons["listen.station.agents"].swipeRight() }
      morning.tap()
      XCTAssertTrue(playAll.waitForExistence(timeout: 4))
      app.buttons["listen.actions." + firstID].tap()
      XCTAssertTrue(app.buttons["Add to queue"].firstMatch.waitForExistence(timeout: 4))
      XCTAssertTrue(app.buttons["Read article"].firstMatch.exists)
      app.buttons["Add to queue"].firstMatch.tap()
      XCTAssertTrue(app.navigationBars["Now playing"].waitForExistence(timeout: 6))
      app.terminate()
    }
  }
}

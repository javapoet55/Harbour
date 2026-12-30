import XCTest

@MainActor final class VoiceStartupUITests: XCTestCase {
    #if targetEnvironment(simulator)
    func testAskSignOffRestoresVisibleTodayContent() {
        let app = XCUIApplication()
        app.launchArguments = ["-weekly-summary-preview", "-simulate-ask-signoff"]
        continueAfterFailure = false
        app.launch()
        for origin in ["today", "tasks", "today"] {
            let tab = app.buttons["navigation." + origin]
            XCTAssertTrue(tab.waitForExistence(timeout: 12))
            if !tab.isSelected { tab.tap() }
            app.buttons["navigation.askAI"].tap()
            let mic = app.buttons["ask-voice"]
            XCTAssertTrue(mic.waitForExistence(timeout: 6))
            mic.tap()
            let content = app.buttons["quick-access-weekly"]
            XCTAssertTrue(content.waitForExistence(timeout: 10))
            XCTAssertTrue(app.buttons["navigation.today"].wait(for: \.isSelected, toEqual: true, timeout: 5))
            XCTAssertTrue(content.isHittable, "Today was selected but its content was blank")
        }
    }
    #endif

    func testFirstMicrophonePermissionThenReopeningVoiceStaysOnScreen() {
        let app = XCUIApplication()
        app.launchArguments = ["-task-design-preview", "-voice-startup-test"]
        continueAfterFailure = false
        app.resetAuthorizationStatus(for: .microphone)
        app.launch()

        let addVoice = app.buttons["Add by Voice"]
        XCTAssertTrue(addVoice.waitForExistence(timeout: 10))
        addVoice.tap()

        let allowAndStart = app.buttons["Allow and start"]
        XCTAssertTrue(allowAndStart.waitForExistence(timeout: 5))
        XCTAssertEqual(allowAndStart.frame.midX, app.frame.midX, accuracy: 2)
        allowAndStart.tap()

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allowMicrophone = springboard.buttons["Allow"].firstMatch
        XCTAssertTrue(allowMicrophone.waitForExistence(timeout: 10), "Expected the first-time microphone prompt")
        allowMicrophone.tap()

        let fixtureError = app.staticTexts["Voice service unavailable in the simulator test."]
        XCTAssertTrue(fixtureError.waitForExistence(timeout: 10))
        XCTAssertEqual(app.state, .runningForeground)

        app.buttons["Close"].tap()
        XCTAssertTrue(addVoice.waitForExistence(timeout: 5))
        addVoice.tap()
        XCTAssertTrue(fixtureError.waitForExistence(timeout: 10))
        XCTAssertFalse(allowAndStart.exists)
        XCTAssertEqual(app.state, .runningForeground)
    }
}

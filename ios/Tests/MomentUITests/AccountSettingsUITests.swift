import XCTest

@MainActor final class AccountSettingsUITests: XCTestCase {
    func testMyPageMenus() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-account-ui-test", "-account-offline"]
        app.launch()
        XCTAssertTrue(app.buttons["Retry voice usage"].waitForExistence(timeout: 12))
        app.buttons["Edit profile and settings"].tap()
        XCTAssertTrue(app.alerts["Could not update profile"].waitForExistence(timeout: 6))
        app.alerts.buttons["OK"].tap()
        app.buttons["settings.back"].tap()
        XCTAssertTrue(app.navigationBars["My Page"].waitForExistence(timeout: 5))
        app.launchArguments = ["-account-ui-test"]
        app.launch()
        XCTAssertTrue(app.staticTexts["44 min"].waitForExistence(timeout: 12))
        func open(_ label: String) {
            let item = app.buttons[label].firstMatch
            XCTAssertTrue(item.waitForExistence(timeout: 5), label)
            if !item.isHittable { app.swipeUp() }
            item.tap()
        }
        func back(_ label: String) {
            app.navigationBars[label].buttons.firstMatch.tap()
            XCTAssertTrue(app.navigationBars["My Page"].waitForExistence(timeout: 5))
        }
        open("Edit profile and settings")
        open("settings-execute")
        XCTAssertTrue(app.navigationBars["AI Execution Center"].waitForExistence(timeout: 5))
        open("Done")
        for label in ["App Voice", "Profile picture", "Profile and time", "Voice and confirmation", "Notifications and focus", "Calendars & Privacy"] {
            XCTAssertTrue(app.staticTexts[label].waitForExistence(timeout: 4), label)
        }
        let connect = app.buttons["settings-connect-calendar"]
        for _ in 0..<9 { if connect.isHittable { break }; app.swipeUp() }
        connect.tap()
        XCTAssertTrue(app.staticTexts["Connect Your Calendar"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        open("settings.back")
        open("Feedback")
        XCTAssertFalse(app.buttons["feedback.submit"].isEnabled)
        open("feedback.star.4")
        XCTAssertTrue(app.staticTexts["4 out of 5 stars"].exists)
        back("Feedback")
        open("Help")
        let search = app.textFields["help-search"]
        search.tap()
        search.typeText("zzzz-no-topic\n")
        XCTAssertTrue(app.staticTexts["No matching topics"].waitForExistence(timeout: 4))
        open("Reset search")
        back("Help")
        open("Report Bugs")
        open("bug.primary")
        XCTAssertTrue(app.textViews["bug.description"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["bug.primary"].isEnabled)
        app.navigationBars["Report app issue"].buttons["Close"].tap()
        XCTAssertTrue(app.navigationBars["Report app issue"].waitForNonExistence(timeout: 6))
        // The report is presented over the settings sheet. Wait for UIKit to restore hit testing.
        let password = app.buttons["Change password"].firstMatch
        XCTAssertTrue(password.wait(for: \.isHittable, toEqual: true, timeout: 6))
        password.tap()
        XCTAssertTrue(app.secureTextFields["Current password"].waitForExistence(timeout: 5))
        open("change-password-forgot")
        XCTAssertTrue(app.navigationBars["Reset password"].waitForExistence(timeout: 5))
        open("Cancel")
        back("Change password")
        open("Sign out")
        let signOut = app.alerts["Sign out of Nexdo?"]
        XCTAssertTrue(signOut.waitForExistence(timeout: 5))
        signOut.buttons["Cancel"].tap()
        XCTAssertTrue(signOut.waitForNonExistence(timeout: 4))
        XCTAssertTrue(app.navigationBars["My Page"].exists)
        open("Close")
        XCTAssertTrue(app.staticTexts["Closed"].waitForExistence(timeout: 4))
    }
}

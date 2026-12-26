import XCTest
import UIKit

// Run with NEXDO_TEST_BLOOMBERG=1 in the Test action on a signed-in iPhone.
@MainActor final class BloombergDeviceTests: XCTestCase {
    func testPlayback() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["NEXDO_TEST_BLOOMBERG"] == "1")
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        func tap(_ id: String, timeout: TimeInterval = 12) {
            let button = app.buttons[id].firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: timeout), "Missing " + id)
            button.tap()
        }
        tap("navigation.listen", timeout: 60)
        let picks = app.buttons["Daily Picks"].firstMatch
        if picks.waitForExistence(timeout: 3) && picks.isHittable { picks.tap() }
        tap("Videos", timeout: 30)
        tap("Stock Market")
        tap("listen.bloomberg.toggle")
        let web = app.webViews.firstMatch
        XCTAssertTrue(web.waitForExistence(timeout: 45))
        let play = web.buttons.matching(NSPredicate(format: "label BEGINSWITH[c] 'Play'")).firstMatch
        let ready = play.waitForExistence(timeout: 15)
        let poster = try frame(web, "Before Play")
        if ready && play.isHittable {
            play.tap()
        } else {
            web.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }

        // WKWebView does not reliably expose document.title. Require repeated
        // motion in the video itself after the controls have faded away.
        sleep(7)
        var previous = try frame(web, "Initial frame")
        var consecutive = 0
        for index in 1...8 {
            sleep(3)
            let current = try frame(web, "Playback frame " + String(index))
            XCTAssertFalse(app.staticTexts["Live playback unavailable. Try YouTube."].exists)
            let moving = changed(previous, current) > 0.025 && changed(poster, current) > 0.10
            consecutive = moving ? consecutive + 1 : 0
            if consecutive >= 3 { break }
            previous = current
        }
        XCTAssertGreaterThanOrEqual(consecutive, 3, "Expected sustained motion in the Bloomberg player")
        tap("listen.bloomberg.toggle")
        XCTAssertTrue(web.waitForNonExistence(timeout: 5))
    }

    private func frame(_ web: XCUIElement, _ name: String) throws -> [UInt8] {
        let shot = web.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        let source = try XCTUnwrap(shot.image.cgImage)
        // Ignore the YouTube overlays, ticker, spinner and centre Play button.
        let w = CGFloat(source.width), h = CGFloat(source.height)
        let crop = try XCTUnwrap(source.cropping(to: CGRect(x: w * 0.1, y: h * 0.22,
                                                            width: w * 0.8, height: h * 0.56)))
        let context = try XCTUnwrap(CGContext(data: nil, width: 96, height: 40, bitsPerComponent: 8,
                                              bytesPerRow: 96, space: CGColorSpaceCreateDeviceGray(),
                                              bitmapInfo: CGImageAlphaInfo.none.rawValue))
        context.draw(crop, in: CGRect(x: 0, y: 0, width: 96, height: 40))
        return try withExtendedLifetime(context) {
            let data = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
            return (0..<(context.width * context.height)).compactMap { (30..<66).contains($0 % 96) ? nil : data[$0] }
        }
    }

    private func changed(_ a: [UInt8], _ b: [UInt8]) -> Double {
        let count = zip(a, b).filter { abs(Int($0.0) - Int($0.1)) > 15 }.count
        return Double(count) / Double(a.count)
    }
}

import XCTest

@MainActor final class MomentUITests: XCTestCase {
    var app: XCUIApplication!
    @MainActor override func setUp() async throws {
        try await super.setUp()
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-moments-design-preview"]
        app.launch()
        XCTAssertTrue(app.navigationBars["Important Moments"].waitForExistence(timeout: 15))
    }
    func testDarkMomentsCreateScreen() {
        app.terminate()
        app.launchArguments = ["-moments-design-preview", "-nexdo.appearance", "night"]
        app.launch()
        XCTAssertTrue(app.buttons["moments-create-new"].waitForExistence(timeout: 15))
        let list = XCTAttachment(screenshot: app.screenshot()); list.name = "Dark Moments"; list.lifetime = .keepAlways; add(list)
        app.buttons["moments-create-new"].tap()
        XCTAssertTrue(app.buttons["moment-save-top"].waitForExistence(timeout: 10))
        let editor = XCTAttachment(screenshot: app.screenshot()); editor.name = "Dark Moment editor"; editor.lifetime = .keepAlways; add(editor)
    }
    func testPomodoroSetupPauseStopAndHistory() {
        app.terminate(); app.launchArguments = ["-pomodoro-design-preview"]; app.launch()
        XCTAssertTrue(app.buttons["Start Focus Session"].waitForExistence(timeout: 10))
        let setupShot = XCTAttachment(screenshot: app.screenshot()); setupShot.name = "Pomodoro setup"; setupShot.lifetime = .keepAlways; add(setupShot)
        app.buttons["pomodoro-category-coding"].tap()
        XCTAssertTrue(app.buttons["pomodoro-category-coding"].isSelected)
        app.buttons["Start Focus Session"].tap()
        XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 5))
        let timerShot = XCTAttachment(screenshot: app.screenshot()); timerShot.name = "Pomodoro focus"; timerShot.lifetime = .keepAlways; add(timerShot)
        app.buttons["Pause"].tap()
        XCTAssertTrue(app.staticTexts["Paused"].exists)
        app.buttons["Resume"].tap()
        XCTAssertTrue(app.buttons["Pause"].exists)
        app.buttons["Stop"].tap()
        app.buttons["Stop session"].tap()
        XCTAssertTrue(app.staticTexts["Session stopped"].waitForExistence(timeout: 5))
        app.buttons["Session history"].tap()
        XCTAssertTrue(app.buttons["pomodoro-tab-sessions"].waitForExistence(timeout: 5))
        let entry = app.descendants(matching: .any).matching(identifier: "pomodoro-history-entry").firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        XCTAssertTrue(entry.label.contains("Coding"))
        app.buttons["Back to overview"].tap()
        app.buttons["Close dashboard"].tap()
        app.buttons["Start Another Session"].tap()
        XCTAssertTrue(app.buttons["Start Focus Session"].waitForExistence(timeout: 5))
    }

    func testDarkPomodoroDashboardInsightsAndHistory() {
        runPomodoroDashboard(dark: true)
    }
    func testPomodoroDashboardInsightsAndHistory() {
        runPomodoroDashboard(dark: false)
    }
    private func runPomodoroDashboard(dark: Bool) {
        app.terminate(); app.launchArguments = ["-pomodoro-design-preview", "-pomodoro-dashboard-preview", "-nexdo.appearance", dark ? "night" : "day"]; app.launch()
        XCTAssertTrue(app.buttons["pomodoro-tab-overview"].waitForExistence(timeout: 10))
        app.buttons["pomodoro-period-all"].tap()
        XCTAssertTrue(app.staticTexts["3h 5m"].waitForExistence(timeout: 3))
        let overview = XCTAttachment(screenshot: app.screenshot()); overview.name = "Pomodoro dashboard"; overview.lifetime = .keepAlways; add(overview)
        app.buttons["pomodoro-tab-sessions"].tap()
        let entry = app.buttons.matching(identifier: "pomodoro-history-entry").firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 5)); entry.tap()
        XCTAssertTrue(app.navigationBars["Session details"].waitForExistence(timeout: 5))
        app.buttons["Done"].tap()
        let history = XCTAttachment(screenshot: app.screenshot()); history.name = "Pomodoro sessions"; history.lifetime = .keepAlways; add(history)
        app.buttons["pomodoro-tab-insights"].tap()
        XCTAssertTrue(app.staticTexts["Time by Category"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Focus Trend"].exists)
        let insights = XCTAttachment(screenshot: app.screenshot()); insights.name = "Pomodoro insights"; insights.lifetime = .keepAlways; add(insights)
        app.buttons["Back to overview"].tap()
        app.buttons["pomodoro-dashboard-start"].tap()
        XCTAssertTrue(app.buttons["Start Focus Session"].waitForExistence(timeout: 5))
    }
    func testPomodoroDashboardEmptyState() {
        app.terminate(); app.launchArguments = ["-pomodoro-design-preview", "-pomodoro-dashboard-preview", "-pomodoro-empty-preview"]; app.launch()
        XCTAssertTrue(app.staticTexts["No sessions in this period yet."].waitForExistence(timeout: 10))
        app.buttons["pomodoro-tab-insights"].tap()
        XCTAssertTrue(app.staticTexts["No focus time in this period yet."].waitForExistence(timeout: 5))
        app.buttons["pomodoro-tab-sessions"].tap()
        XCTAssertTrue(app.staticTexts["No sessions yet"].waitForExistence(timeout: 5))
    }

    func testPomodoroBreakAndCompletion() {
        app.terminate(); app.launchArguments = ["-pomodoro-design-preview", "-pomodoro-break-preview"]; app.launch()
        XCTAssertTrue(app.staticTexts["Time for a short break!"].waitForExistence(timeout: 10))
        let breakShot = XCTAttachment(screenshot: app.screenshot()); breakShot.name = "Pomodoro break"; breakShot.lifetime = .keepAlways; add(breakShot)
        app.buttons["End Break"].tap()
        XCTAssertTrue(app.staticTexts["Great job!"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["25 min"].exists)
        let completeShot = XCTAttachment(screenshot: app.screenshot()); completeShot.name = "Pomodoro complete"; completeShot.lifetime = .keepAlways; add(completeShot)
    }

    private func assertCompactBriefHeader(_ subtitle: String, firstCard: XCUIElement) {
        let caption = app.staticTexts[subtitle]
        XCTAssertTrue(caption.exists)
        XCTAssertTrue(firstCard.isHittable)
        let gap = firstCard.frame.minY - caption.frame.maxY
        XCTAssertTrue((0...44).contains(gap), "Expected the first card directly below the subtitle, got a gap of \(gap) points")
    }

    func testDailyBriefArrowsOpenDetailPages() {
        app.terminate(); app.launchArguments = ["-daily-brief-design-preview"]; app.launch()
        let priorities = app.buttons["brief-section-0"]
        XCTAssertTrue(priorities.waitForExistence(timeout: 10))
        assertCompactBriefHeader("Here’s what you need to know today.", firstCard: priorities)
        priorities.tap()
        XCTAssertTrue(app.buttons["Back to briefing"].waitForExistence(timeout: 5))
        // Top Priorities keeps only the bullets naming a current task: one, in this fixture.
        XCTAssertTrue(app.staticTexts["1 item to focus on"].exists)
        XCTAssertTrue(app.buttons["Complete Contact gutter technician"].exists)
        XCTAssertTrue(app.staticTexts["Discuss gutter repair and get an estimate."].exists)
        XCTAssertTrue(app.buttons["Add Note"].exists)
        app.buttons["Back to briefing"].tap()
        XCTAssertTrue(priorities.waitForExistence(timeout: 5))
        app.buttons["brief-section-1"].tap()
        XCTAssertTrue(app.staticTexts["1 item to review"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Send the report by 4 PM."].exists)
        XCTAssertFalse(app.buttons["Complete Contact gutter technician"].exists)
        app.buttons["Back to briefing"].tap()
        XCTAssertTrue(priorities.waitForExistence(timeout: 5))
    }

    func testDailyBriefCloseReturnsToAskLanding() {
        app.terminate(); app.launchArguments = ["-daily-brief-design-preview"]; app.launch()
        let close = app.buttons["Close daily brief"]
        XCTAssertTrue(close.waitForExistence(timeout: 10))
        close.tap()
        XCTAssertTrue(app.buttons["ask-card-0"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["ask-card-1"].exists)
        XCTAssertTrue(app.buttons["ask-voice"].exists)
        XCTAssertTrue(app.buttons["Close Ask Nexdo"].exists)
        XCTAssertFalse(app.buttons["Close daily brief"].exists)
    }

    func testRemainingAskCardsUseBriefingFlow() {
        let cases = [
            ("topFocusTasks", "Top 3 Tasks", "Here’s where to focus your effort.", "Top Priorities"),
            ("deadlinesAndRisks", "Due & Risks", "Stay ahead of deadlines and risks.", "Upcoming Deadlines"),
            ("findScheduleTime", "Find Time", "Find time around your plans.", "Available Time")
        ]
        for (intent, title, subtitle, section) in cases {
            app.terminate(); app.launchArguments = ["-brief-intent-preview", intent]; app.launch()
            let close = app.buttons["Close " + title]
            XCTAssertTrue(close.waitForExistence(timeout: 10))
            let first = app.buttons["brief-section-0"]
            assertCompactBriefHeader(subtitle, firstCard: first)
            first.tap()
            XCTAssertTrue(app.buttons["Back to briefing"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts[section].exists)
            app.buttons["Back to briefing"].tap()
            for _ in 0..<3 { if close.isHittable { break }; app.swipeDown() }
            close.tap()
            XCTAssertTrue(app.buttons["ask-card-0"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons["ask-card-3"].exists)
        }
    }

    func testAskLandingShowsFourLargerCards() {
        app.terminate(); app.launchArguments = ["-ask-design-preview"]; app.launch()
        XCTAssertTrue(app.buttons["ask-card-0"].waitForExistence(timeout: 10))
        for index in 0..<4 { XCTAssertTrue(app.buttons["ask-card-\(index)"].exists) }
        for index in 4..<8 { XCTAssertFalse(app.buttons["ask-card-\(index)"].exists) }
        XCTAssertGreaterThanOrEqual(app.buttons["ask-card-0"].frame.height, 120)
        XCTAssertTrue(app.buttons["ask-voice"].exists)
    }
    func testAskKeyboardShortcutFocusesComposer() {
        app.terminate(); app.launchArguments = ["-ask-design-preview"]; app.launch()
        let keyboard = app.buttons["Type your request"]
        XCTAssertTrue(keyboard.waitForExistence(timeout: 10))
        keyboard.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        app.typeText("Plan my day")
        XCTAssertTrue(app.buttons["Send request"].isEnabled)
    }

    func testCreateTaskOffersVoiceShortcut() {
        app.terminate(); app.launchArguments = ["-task-design-preview", "-task-editor-preview"]; app.launch()
        let microphone = app.buttons["task-editor-voice"]
        XCTAssertTrue(microphone.waitForExistence(timeout: 10))
        microphone.tap()
        XCTAssertTrue(app.staticTexts["Speak your task"].waitForExistence(timeout: 5))
    }

    func testListenCompactRadio() {
        app.terminate()
        app.launchArguments = ["-projects-design-preview", "-lineup-long-headlines", "-nexdo.appearance", "day"]
        app.launch()
        let tab = app.buttons["navigation.listen"]
        XCTAssertTrue(tab.waitForExistence(timeout: 12))
        tab.tap()
        let radio = app.buttons["My AI Radio"]
        XCTAssertTrue(radio.waitForExistence(timeout: 8))
        // Notification banners can cover the tab. Use the equivalent card shortcut if intercepted.
        if radio.isHittable { radio.tap() }
        if !waitUntilSelected(radio, timeout: 2) {
            let lineup = app.buttons["See lineup"]
            XCTAssertTrue(lineup.waitForExistence(timeout: 5))
            lineup.tap()
        }
        XCTAssertTrue(waitUntilSelected(radio))
        let first = app.buttons["listen.lineup.0"]
        XCTAssertTrue(first.waitForExistence(timeout: 10))
        XCTAssertTrue(first.isHittable)
        XCTAssertEqual(app.buttons.matching(identifier: "listen.personalize").count, 1)
        XCTAssertTrue(app.buttons["listen.saveMix"].isHittable)
        XCTAssertFalse(app.buttons["listen.saveMix"].isEnabled)
        for index in 0..<3 {
            let story = app.buttons["listen.lineup.\(index)"]
            XCTAssertTrue(story.waitForExistence(timeout: 5))
            XCTAssertLessThanOrEqual(story.frame.height, 84)
            XCTAssertTrue(story.label.contains("up to 2 min"))
        }
        if app.frame.width >= 430 && app.frame.height >= 930 {
            let fifth = app.buttons["listen.lineup.4"]
            XCTAssertTrue(fifth.waitForExistence(timeout: 5))
            XCTAssertLessThanOrEqual(fifth.frame.maxY, tab.frame.minY)
            // Exercise the full viewport without the isolated-preview banner.
            if app.buttons["Dismiss"].firstMatch.isHittable { app.buttons["Dismiss"].firstMatch.tap() }
            let centers = (0..<5).map { app.buttons["listen.lineup.\($0)"].frame.midY }
            let pitch = (centers[4] - centers[0]) / 4
            for index in 1..<5 {
                XCTAssertEqual(centers[index] - centers[index - 1], pitch, accuracy: 2)
            }
            XCTAssertLessThanOrEqual(tab.frame.minY - centers[4] - pitch / 2, 20)
            XCTAssertLessThanOrEqual(fifth.frame.maxY, tab.frame.minY)
        }
        XCTAssertTrue(first.label.contains("here’s how"))
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "Compact lineup"
        shot.lifetime = .keepAlways
        add(shot)
        let brief = app.buttons["listen.quickBrief.1"]
        XCTAssertTrue(brief.isHittable)
        XCTAssertGreaterThanOrEqual(brief.frame.height, 44)
        let secondRow = app.buttons["listen.lineup.1"].frame
        XCTAssertLessThanOrEqual(brief.frame.maxY, secondRow.maxY + 1)
        XCTAssertGreaterThanOrEqual(brief.frame.minY, secondRow.minY + 18)
        brief.tap()
        let now = app.navigationBars["Now playing"]
        XCTAssertTrue(now.waitForExistence(timeout: 5))
        let elapsed = app.staticTexts["listen.elapsed"]
        XCTAssertTrue(elapsed.waitForExistence(timeout: 10))
        XCTAssertTrue(elapsed.label.hasSuffix(" / 1:00"))
        XCTAssertTrue(app.buttons["pause.circle.fill"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Up next"].exists)
        now.buttons["Close player"].tap()
        XCTAssertTrue(now.waitForNonExistence(timeout: 5))
        app.buttons["listen.mode"].tap()
        app.buttons["Driving"].firstMatch.tap()
        XCTAssertTrue(app.buttons["listen.saveMix"].wait(for: \.isEnabled, toEqual: true, timeout: 5))
        app.buttons["listen.mode"].tap()
        app.buttons["Everyday"].firstMatch.tap()
        XCTAssertTrue(app.buttons["listen.saveMix"].wait(for: \.isEnabled, toEqual: false, timeout: 5))
        app.buttons["listen.playlist"].tap()
        app.buttons["Custom"].firstMatch.tap()
        XCTAssertTrue(app.buttons["listen.saveMix"].wait(for: \.isEnabled, toEqual: true, timeout: 5))
        app.buttons["listen.studio"].tap()
        XCTAssertTrue(app.switches["listen.artwork"].firstMatch.waitForExistence(timeout: 5))
    }

    func testListenPersonalizeAtAccessibilitySize() {
        app.terminate()
        app.launchArguments = ["-projects-design-preview", "-nexdo.appearance", "night",
                               "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]
        app.launch()
        let tab = app.buttons["navigation.listen"]
        XCTAssertTrue(tab.waitForExistence(timeout: 12))
        tab.tap()
        let personalize = app.buttons["listen.personalize"]
        XCTAssertTrue(personalize.waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["listen.interests"].exists)
        XCTAssertGreaterThanOrEqual(personalize.frame.height, 44)
        XCTAssertTrue(personalize.isHittable)
        personalize.tap()
        XCTAssertTrue(app.navigationBars["Personalize radio"].waitForExistence(timeout: 5))
    }

    func testListenCustomInterestSources() {
        app.terminate()
        app.launchArguments = ["-projects-design-preview"]
        app.launch()
        let tab = app.buttons["navigation.listen"]
        XCTAssertTrue(tab.waitForExistence(timeout: 12))
        tab.tap()
        let topics = app.buttons["listen.interests"]
        XCTAssertTrue(topics.waitForExistence(timeout: 6))
        topics.tap()
        let add = app.buttons["interest.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        func enter(_ id: String, _ text: String) {
            let input = app.textFields[id]
            XCTAssertTrue(input.waitForExistence(timeout: 5))
            let keyboard = app.keyboards.firstMatch
            if keyboard.exists && input.frame.maxY > keyboard.frame.minY - 50 {
                app.buttons["Hide keyboard"].firstMatch.tap()
                XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5))
            }
            XCTAssertTrue(input.isHittable)
            input.tap()
            input.typeText(text)
        }
        enter("interest.name", "Space travel")
        enter("interest.urls", "nasa.gov")
        enter("interest.keywords", "Artemis")
        let draft = XCTAttachment(screenshot: app.screenshot())
        draft.name = "Interest editor"
        draft.lifetime = .keepAlways
        self.add(draft)
        // An incoming banner can temporarily cover the navigation bar on a phone.
        let done = app.buttons["interest.done"]
        if app.keyboards.firstMatch.exists {
            app.buttons["Hide keyboard"].firstMatch.tap()
        }
        done.tap()
        if !done.waitForNonExistence(timeout: 5) && done.isHittable { done.tap() }
        XCTAssertTrue(done.waitForNonExistence(timeout: 5))
        let row = app.buttons["interest.edit.custom:Space travel"]
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        let overview = XCTAttachment(screenshot: app.screenshot())
        overview.name = "Interests overview"
        overview.lifetime = .keepAlways
        self.add(overview)
        app.buttons["interest.save"].tap()
        let match = app.staticTexts["Artemis mission update"].firstMatch
        if !match.waitForExistence(timeout: 4) { app.swipeUp() }
        XCTAssertTrue(match.waitForExistence(timeout: 5))
        topics.tap()
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        XCTAssertTrue(app.textFields["interest.name"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["interest.name"].value as? String, "Space travel")
        let keywords = app.textFields["interest.keywords"]
        XCTAssertEqual(keywords.value as? String, "Artemis")
        XCTAssertEqual(app.textFields["interest.urls"].value as? String, "https://nasa.gov")
        keywords.tap()
        keywords.typeText(", Apollo")
        app.navigationBars["Edit interest"].buttons["Cancel"].tap()
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        XCTAssertTrue(keywords.waitForExistence(timeout: 5))
        XCTAssertEqual(keywords.value as? String, "Artemis")
        app.buttons["interest.remove"].tap()
        app.sheets.firstMatch.buttons["Remove interest"].tap()
        XCTAssertTrue(row.waitForNonExistence(timeout: 5))
        app.buttons["interest.save"].tap()
        XCTAssertTrue(app.staticTexts["A morning walk in the park"].waitForExistence(timeout: 5))
        topics.tap()
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertFalse(row.exists)
    }

    func testDailyPicksCompactDark() {
        app.terminate()
        app.launchArguments = ["-projects-design-preview", "-lineup-long-headlines", "-nexdo.appearance", "night",
                               "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXL"]
        app.launch()
        let tab = app.buttons["navigation.listen"]
        XCTAssertTrue(tab.waitForExistence(timeout: 10))
        tab.tap()
        XCTAssertTrue(app.buttons["listen.personalize"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["AI & Technology"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Money & Finance"].firstMatch.exists)
        XCTAssertTrue(app.buttons["Entertainment"].firstMatch.exists)
        XCTAssertTrue(app.buttons["News"].firstMatch.exists)
        XCTAssertFalse(app.buttons["Artificial intelligence"].exists)
        XCTAssertFalse(app.buttons["Technology"].exists)
        XCTAssertFalse(app.staticTexts["Whoop wants its AI agent to talk to your doctor – here’s how"].exists)
        let info = app.buttons["listen.picks.info"]
        let update = app.buttons["listen.picks.update"]
        let notice = "OpenAI receives story text and preferences. New audio uses voice minutes."
        XCTAssertTrue(info.waitForExistence(timeout: 5))
        XCTAssertEqual(info.frame.midY, update.frame.midY, accuracy: 2)
        XCTAssertLessThan(info.frame.maxX, update.frame.minX)
        XCTAssertFalse(app.staticTexts[notice].exists)
        let header = XCTAttachment(screenshot: app.screenshot())
        header.name = "Daily Picks header"
        header.lifetime = .keepAlways
        add(header)
        info.tap()
        let alert = app.alerts["AI playback"]
        XCTAssertTrue(alert.staticTexts[notice].waitForExistence(timeout: 4))
        alert.buttons["OK"].tap()
        XCTAssertTrue(alert.waitForNonExistence(timeout: 4))
        let videos = app.buttons["Videos"]
        XCTAssertTrue(videos.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertLessThan(videos.frame.minX, app.buttons["Articles"].frame.minX)
        let articlesFrame = app.buttons["Articles"].frame
        let savedFrame = app.buttons["Saved"].firstMatch.frame
        XCTAssertEqual(videos.frame.width, articlesFrame.width, accuracy: 2)
        XCTAssertEqual(videos.frame.width, savedFrame.width, accuracy: 2)
        XCTAssertEqual(savedFrame.maxX, update.frame.maxX, accuracy: 2)
        XCTAssertEqual(videos.frame.minX, app.frame.maxX - savedFrame.maxX, accuracy: 2)
        XCTAssertTrue(videos.isSelected)
        let video = app.descendants(matching: .any)["listen.youtube.sample00001"]
        XCTAssertTrue(video.waitForExistence(timeout: 8))
        XCTAssertFalse(app.descendants(matching: .any)["listen.youtube.sample00002"].exists)
        XCTAssertTrue(app.staticTexts["listen.videoCount"].label.contains("Includes older picks"))
        let videoShot = XCTAttachment(screenshot: app.screenshot())
        videoShot.name = "YouTube Daily Picks"
        videoShot.lifetime = .keepAlways
        add(videoShot)
        for hidden in ["For You", "Trending", "Latest", "Listen Only"] {
            XCTAssertFalse(app.buttons[hidden].exists)
        }
        let bookmark = app.buttons["listen.saveVideo.sample00001"]
        if !bookmark.isHittable { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(bookmark.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        if !bookmark.isSelected { bookmark.tap() }
        XCTAssertTrue(waitUntilSelected(bookmark))
        app.terminate()
        app.launch()
        XCTAssertTrue(tab.waitForExistence(timeout: 10))
        tab.tap()
        let saved = app.buttons["Saved"].firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 8))
        saved.tap()
        XCTAssertTrue(app.staticTexts["Saved videos"].waitForExistence(timeout: 5))
        XCTAssertTrue(video.exists)
        if !bookmark.isHittable { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(bookmark.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        XCTAssertTrue(bookmark.isSelected)
        bookmark.tap()
        XCTAssertTrue(video.waitForNonExistence(timeout: 4))
        if !videos.isHittable { app.swipeDown(velocity: .slow) }
        videos.tap()
        XCTAssertTrue(video.waitForExistence(timeout: 8))
        XCTAssertFalse(bookmark.isSelected)
        app.buttons["Articles"].tap()
        XCTAssertTrue(video.waitForNonExistence(timeout: 4))
        update.tap()
        XCTAssertTrue(update.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        XCTAssertFalse(app.staticTexts["Invalid settings"].exists)
        let id = String(repeating: "1", count: 64)
        let listen = app.buttons["listen.article." + id]
        let brief = app.buttons["listen.pickBrief." + id]
        for _ in 0..<4 {
            if brief.exists && brief.isHittable && brief.frame.maxY < tab.frame.minY - 80 { break }
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.76))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.51)),
                       withVelocity: .slow, thenHoldForDuration: 0.2)
        }
        XCTAssertTrue(brief.isHittable)
        XCTAssertEqual(listen.frame.midY, brief.frame.midY, accuracy: 2)
        XCTAssertGreaterThanOrEqual(brief.frame.minX - listen.frame.maxX, 21)
        let headline = app.staticTexts["listen.pickHeadline." + id]
        XCTAssertTrue(headline.label.contains("instant cameras"))
        XCTAssertLessThanOrEqual(headline.frame.height, 50)
        XCTAssertEqual(app.staticTexts["listen.pickMetadata." + id].label, "2026-12-20")
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "Daily Picks dark"
        shot.lifetime = .keepAlways
        add(shot)
        if !brief.isHittable { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(brief.isHittable)
        brief.tap()
        XCTAssertTrue(app.navigationBars["Now playing"].waitForExistence(timeout: 5))
        let elapsed = app.staticTexts["listen.elapsed"]
        XCTAssertTrue(elapsed.waitForExistence(timeout: 10))
        XCTAssertTrue(elapsed.label.hasSuffix(" / 1:00"))
    }

    func testDailyPicksListenOpensPlayerAndReadsAvailableText() throws {
        app.terminate()
        app.launchArguments = ["-projects-design-preview"]
        app.launch()
        let tab = app.buttons["navigation.listen"]
        XCTAssertTrue(tab.waitForExistence(timeout: 10))
        tab.tap()
        let first = app.buttons["listen.article." + String(repeating: "0", count: 64)]
        XCTAssertTrue(app.buttons["listen.personalize"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["Videos"].isSelected)
        app.buttons["Articles"].tap()
        // Lazy cards below the viewport may not exist in the device accessibility tree yet.
        for _ in 0..<2 {
            if first.exists && first.isHittable { break }
            app.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(first.waitForExistence(timeout: 8))
        XCTAssertTrue(first.isHittable)
        let brief = app.buttons["listen.pickBrief." + String(repeating: "0", count: 64)]
        XCTAssertTrue(brief.isHittable)
        XCTAssertEqual(first.frame.midY, brief.frame.midY, accuracy: 2)
        XCTAssertGreaterThanOrEqual(brief.frame.height.rounded(), 44)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "Daily Picks compact actions"
        shot.lifetime = .keepAlways
        add(shot)
        first.tap()
        let now = app.navigationBars["Now playing"]
        XCTAssertTrue(now.waitForExistence(timeout: 4))
        let allow = app.buttons["Allow and listen"]
        XCTAssertTrue(allow.waitForExistence(timeout: 4))
        app.buttons["Not now"].tap()
        XCTAssertTrue(now.waitForNonExistence(timeout: 5))
        first.tap()
        XCTAssertTrue(allow.waitForExistence(timeout: 4))
        allow.tap()
        XCTAssertTrue(app.buttons["Retry"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Read headline aloud"].exists)
        now.buttons["Close player"].tap()
        XCTAssertTrue(now.waitForNonExistence(timeout: 5))
        let second = app.buttons["listen.article." + String(repeating: "1", count: 64)]
        if !second.exists || !second.isHittable { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(second.isHittable)
        second.tap()
        XCTAssertTrue(allow.waitForExistence(timeout: 5))
        allow.tap()
        XCTAssertTrue(app.staticTexts["OpenAI narration"].waitForExistence(timeout: 5))
        let progress = app.staticTexts["listen.elapsed"]
        XCTAssertTrue(progress.waitForExistence(timeout: 5))
        XCTAssertTrue(progress.label.hasSuffix(" / 0:45"))
        let pause = app.buttons["pause.circle.fill"]
        pause.tap()
        let play = app.buttons["play.circle.fill"]
        XCTAssertTrue(play.waitForExistence(timeout: 5))
        let paused = progress.label
        play.tap()
        XCTAssertTrue(pause.waitForExistence(timeout: 4))
        let advanced = app.staticTexts.matching(NSPredicate(
            format: "identifier == %@ AND label != %@ AND label ENDSWITH %@",
            "listen.elapsed", paused, " / 0:45")).firstMatch
        XCTAssertTrue(advanced.waitForExistence(timeout: 4))
        XCTAssertGreaterThan(progress.label, paused)
        pause.tap()
        XCTAssertTrue(play.waitForExistence(timeout: 4))
        // A slow simulator can take more than 15 seconds to perform the gestures.
        let beforeSeek = try XCTUnwrap(Int(progress.label.prefix(4).suffix(2)))
        XCTAssertGreaterThan(beforeSeek, 0)
        var seconds = beforeSeek
        repeat {
            app.buttons["gobackward.15"].tap()
            seconds = max(0, seconds - 15)
            let expected = String(format: "0:%02d / 0:45", seconds)
            XCTAssertTrue(progress.wait(for: \.label, toEqual: expected, timeout: 3))
        } while seconds > 0
        play.tap()
        XCTAssertTrue(pause.waitForExistence(timeout: 4))
        now.buttons["Close player"].tap()
        XCTAssertTrue(now.waitForNonExistence(timeout: 5))
    }

    func testTodayCompletionRetriesAndRemovesOnlySelectedTask() {
        app.terminate()
        app.launchArguments = ["-today-design-preview", "-today-fail-first-completion"]
        app.launch()
        let summary = app.buttons["today-attention-summary"]
        XCTAssertTrue(summary.waitForExistence(timeout: 10))
        summary.tap()
        let pickup = app.buttons["Complete CALLED: GROCERY PICK UP"]
        XCTAssertTrue(pickup.waitForExistence(timeout: 5))
        pickup.tap()
        let alert = app.alerts["Couldn’t complete task"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        alert.buttons["OK"].tap()
        XCTAssertTrue(pickup.isEnabled)
        pickup.tap()
        XCTAssertTrue(pickup.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.navigationBars["Needs attention"].exists)
        XCTAssertTrue(app.buttons["Complete Gym"].exists)
        let hair = app.buttons["Complete Hair Cuttery"]
        XCTAssertTrue(hair.isEnabled)
        hair.tap()
        XCTAssertTrue(hair.waitForNonExistence(timeout: 5))
        app.buttons["Complete Gym"].tap()
        XCTAssertTrue(app.staticTexts["All caught up"].waitForExistence(timeout: 5))
    }

    func testTodayQuickAccessAndExecuteInSettings() {
        app.terminate()
        app.launchArguments = ["-today-design-preview"]
        app.launch()
        let weekly = app.buttons["quick-access-weekly"]
        XCTAssertTrue(weekly.waitForExistence(timeout: 10))
        XCTAssertGreaterThanOrEqual(weekly.frame.height, 44)
        XCTAssertEqual(weekly.frame.width, weekly.frame.height, accuracy: 1)
        let execute = app.buttons["settings-execute"]
        XCTAssertFalse(execute.exists)
        let today = XCTAttachment(screenshot: app.screenshot())
        today.name = "Today – Quick Access and commitments"
        today.lifetime = .keepAlways
        add(today)
        weekly.tap()
        XCTAssertTrue(app.navigationBars["Weekly Summary"].waitForExistence(timeout: 5))
        app.navigationBars["Weekly Summary"].buttons.firstMatch.tap()
        let account = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Open account for'")).firstMatch
        XCTAssertTrue(account.waitForExistence(timeout: 5))
        account.tap()
        let settings = app.buttons["Edit profile and settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 5))
        settings.tap()
        XCTAssertTrue(execute.waitForExistence(timeout: 5))
        execute.tap()
        XCTAssertTrue(app.navigationBars["AI Execution Center"].waitForExistence(timeout: 5))
    }

    func testTodayFocusNextKeepsScheduleSpacingWhileScrolling() throws {
        app.terminate()
        app.launchArguments = ["-today-design-preview"]
        app.launch()
        let schedule = app.staticTexts["On your schedule"]
        let focus = app.staticTexts["Focus next"]
        XCTAssertTrue(schedule.waitForExistence(timeout: 10))
        XCTAssertTrue(focus.waitForExistence(timeout: 5))
        let spacing = focus.frame.minY - schedule.frame.minY
        XCTAssertGreaterThan(spacing, 0)
        for _ in 0..<3 {
            app.swipeUp(velocity: .slow)
            XCTAssertTrue(focus.isHittable)
            let position = focus.frame.minY
            XCTAssertEqual(position - schedule.frame.minY, spacing, accuracy: 2)
            Thread.sleep(forTimeInterval: 0.5)
            XCTAssertEqual(focus.frame.minY, position, accuracy: 2)
            app.swipeDown(velocity: .slow)
            XCTAssertEqual(focus.frame.minY - schedule.frame.minY, spacing, accuracy: 2)
        }
    }

    func testTodayCompactAttentionOpensOnDemand() {
        app.terminate()
        app.launchArguments = ["-today-design-preview"]
        app.launch()
        let summary = app.buttons["today-attention-summary"]
        for _ in 0..<8 {
            if summary.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(summary.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Focus next"].exists)
        XCTAssertFalse(app.staticTexts["What should I do now?"].exists)
        summary.tap()
        XCTAssertTrue(app.navigationBars["Needs attention"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Complete Gym"].exists)
        app.buttons["Reschedule all"].tap()
        XCTAssertTrue(app.navigationBars["Reschedule all"].waitForExistence(timeout: 5))
        app.buttons["Cancel"].tap()
        app.buttons["Close"].tap()
        XCTAssertTrue(summary.waitForExistence(timeout: 5))
    }

    func waitUntilSelected(_ element:XCUIElement,timeout:TimeInterval=8) -> Bool {
        let selected=expectation(for:NSPredicate(format:"isSelected == true"),evaluatedWith:element)
        return XCTWaiter().wait(for:[selected],timeout:timeout) == .completed
    }
    /// Manage Moments opens on Scheduled; a moment's row is under whichever filter tab its state puts it in.
    @discardableResult func showManaged(_ row:XCUIElement) -> XCUIElement {
        for filter in ["Scheduled","Need Review","Ready to Schedule"] {
            let tab=app.buttons["manage-filter-"+filter]
            if tab.waitForExistence(timeout:5) {tab.tap()}
            if row.waitForExistence(timeout:2) {return row}
        }
        return row
    }
    /// The Moments list opens on the Today chip; which chip shows a card depends on today's date, so try each in turn.
    @discardableResult func showUpcoming(_ card:XCUIElement) -> XCUIElement {
        if card.waitForExistence(timeout:10) {return card}
        for period in ["Today","Tomorrow","This Week","Later"] {
            let chip=app.buttons["moments-period-"+period]
            for _ in 0..<3 where chip.exists && !chip.isHittable {app.swipeUp()}
            if chip.exists {chip.tap()}
            if card.waitForExistence(timeout:2) {return card}
        }
        return card
    }
    func openFestivalManager() {
        app.terminate(); app.launchArguments.append("-festival-manage-preview"); app.launch()
        let manage=app.buttons["moments-manage"].firstMatch
        XCTAssertTrue(manage.waitForExistence(timeout:15));manage.tap()
        showManaged(app.buttons["manage-moment-moment"]).tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].waitForExistence(timeout:5))
    }
    func openMomentEditor() {
        let tab=app.buttons["festival-tab-Schedule"]
        for _ in 0..<6 {if tab.isHittable{break};app.swipeDown()}
        tab.tap()
        let edit=app.buttons["moment-edit"]
        for _ in 0..<5 {if edit.isHittable{break};app.swipeUp()}
        edit.tap()
        XCTAssertTrue(app.navigationBars["Edit Moment"].waitForExistence(timeout:5))
    }
    /// Adds a recipient on Create Moment through "Enter recipient manually" and the Add Recipient sheet.
    func addRecipient(name: String, phone: String = "", email: String = "") {
        let manual = app.buttons["Enter recipient manually"]
        for _ in 0..<4 { if manual.isHittable { break }; app.swipeUp() }
        manual.tap()
        XCTAssertTrue(app.navigationBars["Add Recipient"].waitForExistence(timeout: 5))
        let fields: [(String, String)] = [("recipient-name", name), ("recipient-phone", phone), ("recipient-email", email)]
        for (id, value) in fields where !value.isEmpty { let field = app.textFields[id]; field.tap(); field.typeText(value) }
        app.buttons["recipient-confirm"].tap()
    }
    func testManageMomentAddsAndEditsRecipientsInTheSheet() {
        openFestivalManager()
        app.buttons["festival-tab-Contacts"].tap()
        XCTAssertTrue(app.staticTexts["1 selected"].waitForExistence(timeout: 5))
        let manual = app.buttons["Enter recipient manually"]
        for _ in 0..<4 { if manual.isHittable { break }; app.swipeUp() }
        manual.tap()
        XCTAssertTrue(app.navigationBars["Add Recipient"].waitForExistence(timeout: 5))
        let name = app.textFields["recipient-name"]; name.tap(); name.typeText("Priya")
        let phone = app.textFields["recipient-phone"]; phone.tap(); phone.typeText("+15555550184")
        app.buttons["recipient-confirm"].tap()
        XCTAssertEqual(app.staticTexts["recipient-error"].label, "This person is already a recipient.")
        phone.tap(); phone.typeText(XCUIKeyboardKey.delete.rawValue + "5")
        app.buttons["recipient-confirm"].tap()
        for _ in 0..<4 { if app.staticTexts["2 selected"].isHittable { break }; app.swipeDown() }
        XCTAssertTrue(app.staticTexts["2 selected"].waitForExistence(timeout: 5))
        let edit = app.buttons["Edit Priya"]
        for _ in 0..<4 { if edit.isHittable { break }; app.swipeUp() }
        edit.tap()
        XCTAssertTrue(app.navigationBars["Edit Recipient"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["recipient-phone"].value as? String, "+15555550185")
        let email = app.textFields["recipient-email"]; email.tap(); email.typeText("priya@example.com")
        app.buttons["recipient-confirm"].tap()
        XCTAssertTrue(app.staticTexts["Mobile · ••• ••• 0185"].waitForExistence(timeout: 5))
    }
    func testCreateMomentOpensEvenWhenListRefreshIsStale() {
        app.terminate()
        app.launchArguments = ["-moments-design-preview", "-stale-moment-list-preview"]
        app.launch()
        XCTAssertTrue(app.buttons["moments-create-new"].waitForExistence(timeout: 15))
        app.buttons["moments-create-new"].tap()
        addRecipient(name: "Rahul", phone: "+15555550123")
        XCTAssertFalse(app.navigationBars["Add Recipient"].waitForExistence(timeout: 2))
        app.buttons["moment-save-top"].tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].waitForExistence(timeout: 10))
        app.buttons["Contacts"].tap()
        XCTAssertTrue(app.staticTexts["Rahul"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Save Moment"].exists)
    }

    func testNewMomentRequiresARecipient() {
        app.buttons["moments-create-new"].tap()
        XCTAssertTrue(app.navigationBars["Create Moment"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["moment-save-top"].isEnabled)
        let required = app.staticTexts["moment-recipients-required"]
        for _ in 0..<4 { if required.isHittable { break }; app.swipeUp() }
        XCTAssertEqual(required.label, "Add at least one recipient.")
        XCTAssertFalse(app.buttons["Select Damien"].exists)
    }
    func testCreateMomentSavesEveryRecipientSelected() {
        app.buttons["moments-create-new"].tap()
        addRecipient(name: "Rahul", phone: "+15555550123")
        addRecipient(name: "Priya", email: "priya@example.com")
        XCTAssertTrue(app.staticTexts["Mobile · ••• ••• 0123"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Email · p••••@example.com"].exists)
        app.buttons["moment-save-top"].tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].waitForExistence(timeout: 10))
        app.buttons["Contacts"].tap()
        XCTAssertTrue(app.staticTexts["2 selected"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Select Rahul"].isSelected)
        XCTAssertTrue(app.buttons["Select Priya"].isSelected)
    }
    func testRecipientSheetRejectsDuplicateAndEdits() {
        app.buttons["moments-create-new"].tap()
        addRecipient(name: "Rahul", phone: "+15555550123")
        addRecipient(name: "Someone", phone: "+1 555 555 0123")
        XCTAssertEqual(app.staticTexts["recipient-error"].label, "This person is already a recipient.")
        app.buttons["Cancel"].tap()
        app.buttons["Edit Rahul"].tap()
        XCTAssertTrue(app.navigationBars["Edit Recipient"].waitForExistence(timeout: 5))
        let email = app.textFields["recipient-email"]; email.tap(); email.typeText("rahul@example.com")
        app.buttons["recipient-confirm"].tap()
        XCTAssertTrue(app.staticTexts["Mobile · ••• ••• 0123 · Email · r••••@example.com"].waitForExistence(timeout: 5))
        app.buttons["Remove Rahul"].tap()
        XCTAssertFalse(app.buttons["moment-save-top"].isEnabled)
    }

    func testCreateBirthdayOpensPersonalizedManager() {
        app.buttons["moments-create-new"].tap()
        XCTAssertTrue(app.navigationBars["Create Moment"].waitForExistence(timeout: 5))
        addRecipient(name: "Rahul", phone: "+15555550123")
        app.buttons["moment-save-top"].tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Rahul’s Birthday"].firstMatch.exists)
        for tab in ["Contacts", "Message", "Schedule"] {
            XCTAssertTrue(app.buttons[tab].exists)
        }
    }
    func testSummaryManageAndCreateNew() {
        let manage=app.buttons["moments-manage"]
        let create=app.buttons["moments-create-new"]
        XCTAssertEqual(manage.label,"Manage")
        XCTAssertEqual(create.label,"Create New")
        XCTAssertEqual(manage.frame.midY,create.frame.midY,accuracy:2)
        create.tap()
        XCTAssertTrue(app.navigationBars["Create Moment"].waitForExistence(timeout:5))
        XCTAssertTrue(app.textFields["Title"].exists)
        app.navigationBars["Create Moment"].buttons.firstMatch.tap()
        manage.tap()
        XCTAssertTrue(app.navigationBars["Manage Moments"].waitForExistence(timeout:5))
    }
    func testManageMomentsListsEveryCategory() {
        app.terminate();app.launchArguments.append("-all-moment-categories");app.launch()
        app.buttons["moments-manage"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Manage Moments"].waitForExistence(timeout:5))
        let scheduled = app.buttons["manage-filter-Scheduled"]
        XCTAssertTrue(scheduled.isSelected)
        XCTAssertEqual(scheduled.label, "Scheduled (0)")
        XCTAssertFalse(app.buttons["manage-moment-moment"].exists)
        app.buttons["manage-filter-Need Review"].tap()
        XCTAssertTrue(app.buttons["manage-filter-Need Review"].isSelected)
        XCTAssertFalse(app.buttons["manage-moment-moment"].exists)
        let ready = app.buttons["manage-filter-Ready to Schedule"]
        app.scrollViews.firstMatch.swipeLeft()
        ready.tap()
        XCTAssertEqual(ready.label, "Ready to Schedule (5)")
        for id in ["moment","anniversary","festival","custom"] {
            XCTAssertTrue(app.buttons["manage-moment-"+id].exists)
        }
        app.buttons["manage-moment-moment"].tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].waitForExistence(timeout:5))
        app.navigationBars.buttons.firstMatch.tap()
        app.buttons["manage-moment-festival"].tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].waitForExistence(timeout:5))
        XCTAssertTrue(app.buttons["festival-tab-Schedule"].exists)
    }
    func testFestivalContactsExpandAndCollapse() {
        app.launchArguments.append("-festival-five-recipients")
        openFestivalManager();app.buttons["festival-tab-Contacts"].tap()
        XCTAssertTrue(app.staticTexts["5 selected"].exists)
        XCTAssertTrue(app.buttons["Select Contact 3"].exists)
        XCTAssertFalse(app.buttons["Select Contact 4"].exists)
        let more=app.buttons["festival-show-contacts"]
        for _ in 0..<5 {if more.isHittable{break};app.swipeUp()}
        more.tap()
        XCTAssertTrue(app.buttons["Select Contact 4"].exists)
        XCTAssertTrue(app.buttons["Select Contact 5"].exists)
        for _ in 0..<5 {if more.isHittable{break};app.swipeUp()}
        more.tap()
        XCTAssertFalse(app.buttons["Select Contact 4"].exists)
    }
    func testFestivalCardOpensItsFourTabManager() {
        app.terminate(); app.launchArguments.append("-festival-manage-preview"); app.launch()
        let manage = showUpcoming(app.buttons["festival-manage-moment"])
        XCTAssertTrue(manage.exists)
        for _ in 0..<5 { if manage.isHittable { break }; app.swipeUp() }
        XCTAssertEqual(manage.label, "Manage Happy Diwali")
        let formatter=DateFormatter()
        formatter.locale=Locale(identifier:"en_US_POSIX")
        formatter.timeZone=TimeZone(identifier:"America/Los_Angeles")
        formatter.dateFormat="EEE, MMM d, yyyy"
        let fullDate=formatter.string(from:Date().addingTimeInterval(30*86400))
        XCTAssertEqual(app.staticTexts["festival-date-moment"].label,fullDate)
        XCTAssertGreaterThan(app.staticTexts["festival-date-moment"].frame.minY,app.staticTexts["Festival · In 30 days"].frame.minY)
        XCTAssertEqual(app.buttons.matching(NSPredicate(format:"label == %@","Manage")).count,1)
        XCTAssertFalse(app.staticTexts["1 selected contacts"].exists)
        XCTAssertFalse(app.buttons["Manage recipients"].exists)
        manage.tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Happy Diwali"].exists)
        XCTAssertFalse(app.buttons["festival-tab-Details"].exists)
        for tab in ["Contacts", "Message", "Schedule"] {
            XCTAssertTrue(app.buttons["festival-tab-" + tab].exists)
        }
        app.buttons["festival-tab-Contacts"].tap()
        XCTAssertTrue(app.staticTexts["Damien"].exists)
    }
    func testFestivalCardBodyOpensManager() {
        app.terminate();app.launchArguments.append("-festival-manage-preview");app.launch()
        let date=showUpcoming(app.staticTexts["festival-date-moment"])
        for _ in 0..<5 {if date.isHittable{break};app.swipeUp()}
        date.tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].waitForExistence(timeout:5))
        XCTAssertTrue(app.buttons["festival-tab-Schedule"].exists)
    }
    func testFestivalSettingsOpensAndPreservesEdits() {
        openFestivalManager();openMomentEditor()
        let name=app.textFields["festival-name"];name.tap();name.typeText(" Edited")
        app.buttons["moment-edit-save"].tap()
        XCTAssertTrue(app.buttons["moment-edit"].waitForExistence(timeout:8))
        app.buttons["Moment options"].tap();app.buttons["Festival settings"].tap()
        XCTAssertTrue(app.navigationBars["Moments Settings"].waitForExistence(timeout:5))
        app.navigationBars["Moments Settings"].buttons.firstMatch.tap()
        app.buttons["moment-edit"].tap()
        XCTAssertTrue((name.value as? String)?.contains("Edited") == true)
    }
    func testFestivalRegenerateCancellationKeepsEditedWish() {
        openFestivalManager()
        app.buttons["festival-tab-Message"].tap()
        let editor = app.textViews["Festival wish message"]
        editor.tap(); editor.typeText(" My personal note.")
        let edited = editor.value as? String
        if app.buttons["festival-keyboard-done"].exists { app.buttons["festival-keyboard-done"].tap() }
        let regenerate = app.buttons["Regenerate"]
        for _ in 0..<5 { if regenerate.isHittable { break }; app.swipeUp() }
        regenerate.tap()
        XCTAssertTrue(app.sheets["Replace the edited message with a new draft?"].waitForExistence(timeout: 5))
        if app.buttons["Cancel"].exists { app.buttons["Cancel"].tap() }
        else { app.otherElements["PopoverDismissRegion"].tap() }
        XCTAssertEqual(editor.value as? String, edited)
        let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "Edited festival wish retained after cancel"; shot.lifetime = .keepAlways; add(shot)
    }
    func testFestivalTabsAutosaveEdits() {
        openFestivalManager()
        XCTAssertTrue(app.buttons["festival-tab-Contacts"].isSelected)
        XCTAssertFalse(app.buttons["festival-tab-Details"].exists)
        openMomentEditor()
        let name=app.textFields["festival-name"];name.tap();name.typeText(" Edited")
        app.buttons["moment-edit-save"].tap()
        XCTAssertTrue(app.buttons["moment-edit"].waitForExistence(timeout:8))
        app.buttons["festival-tab-Contacts"].tap()
        XCTAssertTrue(app.staticTexts["Damien"].waitForExistence(timeout:5))
        app.buttons["festival-tab-Message"].tap()
        XCTAssertTrue(app.textViews["Festival wish message"].waitForExistence(timeout:5))
        openMomentEditor()
        XCTAssertTrue((name.value as? String)?.contains("Edited") == true)
    }
    func testFestivalImagePreviewAndSelection() {
        openFestivalManager();app.buttons["festival-tab-Message"].tap()
        let create=app.buttons["Create AI Greeting Card"]
        for _ in 0..<6 { if create.isHittable {break};app.swipeUp() }
        create.tap()
        XCTAssertTrue(app.navigationBars["Greeting Card"].waitForExistence(timeout:5))
        let signature=app.textFields["card-signature"]
        for _ in 0..<5 {if signature.isHittable {break};app.swipeUp()}
        XCTAssertTrue((signature.value as? String ?? "").hasPrefix("With love,"))
        signature.tap(withNumberOfTaps:3,numberOfTouches:1);signature.typeText("With love, Sri & family")
        app.toolbars.buttons["Done"].tap()
        let generate=app.buttons["Generate AI Greeting Card"]
        for _ in 0..<5 {if generate.isHittable {break};app.swipeUp()}
        generate.tap()
        let use=app.buttons["Use This Card"]
        XCTAssertTrue(use.waitForExistence(timeout:10))
        // Scroll back only until the card's top is below the bar: a swipe down at the top of the sheet dismisses it.
        let card=app.descendants(matching:.any).matching(identifier:"greeting-card-preview").firstMatch
        let bar=app.navigationBars["Greeting Card"]
        XCTAssertTrue(card.waitForExistence(timeout:5))
        for _ in 0..<6 {if card.frame.minY>=bar.frame.maxY {break};app.swipeDown()}
        XCTAssertTrue(bar.exists)
        XCTAssertGreaterThanOrEqual(card.frame.minY,bar.frame.maxY)
        let preview=XCTAttachment(screenshot:app.screenshot());preview.name="Full greeting card preview";preview.lifetime = .keepAlways;add(preview)
        for _ in 0..<8 {if use.isHittable {break};app.swipeUp()}
        let shot=XCTAttachment(screenshot:app.screenshot());shot.name="Greeting card editor";shot.lifetime = .keepAlways;add(shot)
        use.tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].waitForExistence(timeout:5))
        XCTAssertTrue(app.staticTexts["With love, Sri & family"].exists)
    }
    func testBirthdayGreetingCard() {verifyOccasionCard(id:"moment")}
    func testAnniversaryGreetingCard() {verifyOccasionCard(id:"anniversary")}
    func testGetWellSoonGreetingCard() {verifyOccasionCard(id:"getWellSoon")}
    private func verifyOccasionCard(id:String) {
        app.terminate();app.launchArguments.append("-all-moment-categories");app.launch()
        app.buttons["moments-manage"].firstMatch.tap()
        let moment=showManaged(app.buttons["manage-moment-"+id])
        for _ in 0..<5 {if moment.isHittable{break};app.swipeUp()};moment.tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].waitForExistence(timeout:5))
        for tab in ["Contacts","Message","Schedule"] {XCTAssertTrue(app.buttons["festival-tab-"+tab].exists)}
        app.buttons["festival-tab-Message"].tap()
        let create=app.buttons["Create AI Greeting Card"]
        for _ in 0..<7 {if create.isHittable{break};app.swipeUp()};create.tap()
        XCTAssertTrue(app.navigationBars["Greeting Card"].waitForExistence(timeout:5))
        let greeting=app.textFields["card-greeting"]
        let savedGreeting=greeting.value as? String
        let signature=app.textFields["card-signature"]
        for _ in 0..<5 {if signature.isHittable{break};app.swipeUp()}
        // Replace the default signature: put the cursor after it, delete it in full (a triple-tap can select only one
        // word), then type.
        signature.coordinate(withNormalizedOffset:CGVector(dx:0.98,dy:0.5)).tap()
        signature.typeText(String(repeating:XCUIKeyboardKey.delete.rawValue,count:(signature.value as? String ?? "").count))
        signature.typeText("With love, Sam")
        app.toolbars.buttons["Done"].tap()
        let generate=app.buttons["Generate AI Greeting Card"]
        for _ in 0..<5 {if generate.isHittable{break};app.swipeUp()};generate.tap()
        let use=app.buttons["Use This Card"]
        XCTAssertTrue(use.waitForExistence(timeout:10))
        for _ in 0..<6 {if use.isHittable{break};app.swipeUp()};use.tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].waitForExistence(timeout:8))
        let save=app.buttons["Save Message"]
        for _ in 0..<7 {if save.isHittable{break};app.swipeUp()};save.tap()
        // Saving the message approves it and moves on to the Schedule tab.
        XCTAssertTrue(app.staticTexts["Send time"].waitForExistence(timeout:8))
        app.navigationBars["Manage Moment"].buttons.firstMatch.tap()
        for _ in 0..<5 {if moment.isHittable{break};app.swipeUp()};moment.tap()
        app.buttons["festival-tab-Message"].tap()
        let edit=app.buttons["Edit Greeting Card"]
        for _ in 0..<7 {if edit.isHittable{break};app.swipeUp()};edit.tap()
        for _ in 0..<5 {if signature.isHittable{break};app.swipeUp()}
        XCTAssertEqual(signature.value as? String,"With love, Sam")
        XCTAssertEqual(greeting.value as? String,savedGreeting)
    }
    func testGetWellSoonCategoryDefaults() {
        let add=app.buttons["Add Moment"]
        for _ in 0..<6 {if add.isHittable{break};app.swipeUp()};add.tap()
        app.buttons["moment-type"].tap()
        app.buttons["Get Well Soon"].tap()
        XCTAssertEqual(app.textFields["Title"].value as? String,"Get Well Soon")
        XCTAssertEqual(app.switches["Repeat yearly"].value as? String,"0")
    }
    func testFestivalDeleteRequiresConfirmation() {
        openFestivalManager()
        app.buttons["Moment options"].tap();app.buttons["festival-delete-menu"].tap()
        XCTAssertTrue(app.buttons["Cancel"].waitForExistence(timeout:3))
        app.buttons["Cancel"].tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].exists)
    }
    func testSavingMomentAdvancesThroughTabs() {
        openFestivalManager()
        for target in ["Message"] {
            let save=app.buttons.matching(identifier:"wish-primary").matching(NSPredicate(format:"label == %@","Save Changes")).firstMatch
            for _ in 0..<8 {if save.isHittable{break};app.swipeUp()}
            save.tap()
            let tab=app.buttons["festival-tab-"+target]
            XCTAssertTrue(tab.waitForExistence(timeout:8))
            XCTAssertTrue(tab.isSelected)
            XCTAssertTrue(tab.isHittable)
        }
        let saveMessage=app.buttons.matching(identifier:"wish-primary").matching(NSPredicate(format:"label == %@","Save Message")).firstMatch
        for _ in 0..<8 {if saveMessage.isHittable{break};app.swipeUp()}
        saveMessage.tap()
        let schedule=app.buttons["festival-tab-Schedule"]
        XCTAssertTrue(schedule.waitForExistence(timeout:8))
        XCTAssertTrue(schedule.isSelected)
        XCTAssertTrue(schedule.isHittable)
    }
    func testMomentEditTypeDateAndRepeat() {
        openFestivalManager();openMomentEditor()
        XCTAssertTrue(app.datePickers["moment-edit-date"].exists)
        app.buttons["moment-edit-type"].tap();app.buttons["Birthday"].tap()
        let repeatSwitch=app.switches["moment-edit-repeat"]
        repeatSwitch.coordinate(withNormalizedOffset:CGVector(dx:0.92,dy:0.5)).tap()
        app.buttons["moment-edit-save"].tap()
        XCTAssertTrue(app.buttons["moment-edit"].waitForExistence(timeout:8))
        XCTAssertTrue(app.staticTexts["Birthday"].firstMatch.exists)
        app.buttons["moment-edit"].tap()
        XCTAssertEqual(app.switches["moment-edit-repeat"].value as? String,"1")
    }
    func testFestivalNameKeyboardDone() {
        openFestivalManager();openMomentEditor()
        let name=app.textFields["festival-name"]
        name.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout:5))
        name.typeText(" A")
        let editedName=name.value as? String
        XCTAssertTrue(editedName?.contains(" A") == true)
        app.buttons["festival-keyboard-done"].tap()
        let keyboardHidden=NSPredicate(format:"exists == false")
        expectation(for:keyboardHidden,evaluatedWith:app.keyboards.firstMatch)
        waitForExpectations(timeout:5)
        XCTAssertEqual(name.value as? String,editedName)
        name.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout:5))
        name.typeText("\n")
        expectation(for:keyboardHidden,evaluatedWith:app.keyboards.firstMatch)
        waitForExpectations(timeout:5)
        XCTAssertEqual(name.value as? String,editedName)
    }
    func testFestivalDoneReturnsToImportantMomentsFromManagement() {
        verifyFestivalDoneReturnsToImportantMoments(direct:false)
    }
    func testFestivalDoneReturnsToImportantMomentsFromCard() {
        verifyFestivalDoneReturnsToImportantMoments(direct:true)
    }
    func testMomentEditDatePersists() {
        openFestivalManager();openMomentEditor()
        app.datePickers["moment-edit-date"].tap()
        var calendar=Calendar(identifier:.gregorian)
        calendar.timeZone=TimeZone(identifier:"America/Los_Angeles")!
        let original=Date().addingTimeInterval(30*86400)
        let changed=calendar.date(byAdding:.day,value:calendar.component(.day,from:original)==1 ? 1 : -1,to:original)!
        let formatter=DateFormatter();formatter.locale = .current;formatter.timeZone=calendar.timeZone
        formatter.setLocalizedDateFormatFromTemplate("EEEEMMMMd")
        app.buttons[formatter.string(from:changed)].tap()
        app.navigationBars["Edit Moment"].staticTexts["Edit Moment"].tap()
        let save=app.buttons["moment-edit-save"]
        let ready=expectation(for:NSPredicate(format:"hittable == true"),evaluatedWith:save)
        XCTAssertEqual(XCTWaiter().wait(for:[ready],timeout:5),.completed)
        save.tap()
        let closed=expectation(for:NSPredicate(format:"exists == false"),evaluatedWith:app.navigationBars["Edit Moment"])
        XCTAssertEqual(XCTWaiter().wait(for:[closed],timeout:8),.completed)
        formatter.locale=Locale(identifier:"en_US_POSIX");formatter.dateFormat="EEE, MMM d, yyyy"
        XCTAssertEqual(app.staticTexts["festival-send-date"].label,formatter.string(from:changed))
        app.navigationBars["Manage Moment"].buttons["Back"].tap()
        app.buttons["manage-filter-Need Review"].tap()
        app.buttons["manage-moment-moment"].tap()
        XCTAssertEqual(app.staticTexts["festival-send-date"].label,formatter.string(from:changed))
    }
    func testScheduleReminderSettingsPersist() {
        openFestivalManager();app.buttons["festival-tab-Schedule"].tap()
        let preparation=app.buttons["moment-prepare-reminder"]
        for _ in 0..<6 {if preparation.isHittable{break};app.swipeUp()}
        preparation.tap();app.buttons["4 hours before"].tap()
        let notify=app.switches["moment-send-reminder"]
        for _ in 0..<6 {if notify.isHittable{break};app.swipeUp()}
        notify.coordinate(withNormalizedOffset:CGVector(dx:0.92,dy:0.5)).tap()
        let expected=notify.value as? String
        XCTAssertFalse(app.buttons["Connect / Reconnect email"].exists)
        let save=app.buttons.matching(identifier:"wish-primary").matching(NSPredicate(format:"label == %@","Save Changes")).firstMatch
        for _ in 0..<6 {if save.isHittable{break};app.swipeUp()};save.tap()
        app.navigationBars["Manage Moment"].buttons["Back"].tap()
        app.buttons["manage-filter-Need Review"].tap()
        app.buttons["manage-moment-moment"].tap();app.buttons["festival-tab-Schedule"].tap()
        for _ in 0..<6 {if preparation.isHittable{break};app.swipeUp()}
        XCTAssertTrue(preparation.label.contains("4 hours before"))
        for _ in 0..<6 {if notify.isHittable{break};app.swipeUp()}
        XCTAssertEqual(notify.value as? String,expected)
    }
    func testEmailConnectionOnlyForEmailRecipients() {
        app.launchArguments.append("-moment-email-disconnected")
        openFestivalManager();app.buttons["festival-tab-Schedule"].tap()
        let channel=app.buttons["Email for Damien"]
        for _ in 0..<6 {if channel.isHittable{break};app.swipeUp()}
        XCTAssertFalse(app.buttons["Connect / Reconnect email"].exists)
        XCTAssertTrue(app.buttons["Messages for Damien"].exists)
        XCTAssertTrue(app.buttons["Copy / Share for Damien"].exists)
        channel.tap()
        let connect=app.buttons["Connect / Reconnect email"]
        for _ in 0..<5 {if connect.isHittable{break};app.swipeUp()}
        XCTAssertTrue(connect.exists)
    }
    func testMomentEditCancelPreservesDetails() {
        openFestivalManager();openMomentEditor()
        let name=app.textFields["festival-name"];let original=name.value as? String
        name.tap();name.typeText(" Discard this")
        app.navigationBars["Edit Moment"].buttons["Cancel"].tap()
        app.buttons["moment-edit"].tap()
        XCTAssertEqual(name.value as? String,original)
    }
    func testSentTabExplainsEmptyHistory() {
        app.buttons["Sent"].tap()
        XCTAssertTrue(app.staticTexts["No sent wishes yet"].waitForExistence(timeout:5))
    }
    func testEmptyMessageCannotBeApproved() {
        openFestivalManager()
        app.buttons["festival-tab-Message"].tap()
        let editor=app.textViews.firstMatch
        editor.tap();editor.press(forDuration:1.2)
        if app.menuItems["Select All"].exists {app.menuItems["Select All"].tap()}
        else if app.buttons["Select All"].exists {app.buttons["Select All"].tap()}
        editor.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertEqual(editor.value as? String, "")
        if app.buttons["festival-keyboard-done"].exists {app.buttons["festival-keyboard-done"].tap()}
        let save=app.buttons.matching(identifier:"wish-primary").matching(NSPredicate(format:"label == %@","Save Message")).firstMatch
        for _ in 0..<6 {if save.isHittable{break};app.swipeUp()}
        XCTAssertFalse(save.isEnabled)
    }
    func testCreatedBirthdayDoneReturnsToImportantMoments() {
        app.terminate()
        app.launchArguments = ["-moments-design-preview", "-future-created-moment-preview"]
        app.launch()
        XCTAssertTrue(app.buttons["moments-create-new"].waitForExistence(timeout: 15))
        app.buttons["moments-create-new"].tap()
        addRecipient(name: "Rahul", phone: "+15555550123")
        app.buttons["moment-save-top"].tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].waitForExistence(timeout: 10))
        completeScheduleAndReturnHome(emptyMessage:true)
    }

    private func verifyFestivalDoneReturnsToImportantMoments(direct:Bool) {
        openFestivalManager()
        if direct {
            app.navigationBars["Manage Moment"].buttons["Back"].tap()
            app.navigationBars["Manage Moments"].buttons.firstMatch.tap()
            let card=showUpcoming(app.buttons["festival-manage-moment"])
            for _ in 0..<5 {if card.isHittable{break};app.swipeUp()}
            card.tap()
        }
        completeScheduleAndReturnHome()
    }
    /// `emptyMessage`: a newly created moment has no Wish Message yet (the suggestion is only a placeholder), so Save
    /// Message stays disabled until "Use suggestion" fills it.
    private func completeScheduleAndReturnHome(emptyMessage:Bool=false) {
        app.buttons["festival-tab-Message"].tap()
        let save=app.buttons.matching(identifier:"wish-primary").matching(NSPredicate(format:"label == %@","Save Message")).firstMatch
        if emptyMessage {
            let use=app.buttons["wish-use-suggestion"]
            XCTAssertTrue(use.waitForExistence(timeout:5))
            for _ in 0..<6 {if save.isHittable{break};app.swipeUp()}
            XCTAssertFalse(save.isEnabled)
            for _ in 0..<6 {if use.isHittable{break};app.swipeDown()}
            use.tap()
            XCTAssertTrue(save.isEnabled)
        }
        for _ in 0..<6 {if save.isHittable{break};app.swipeUp()};save.tap()
        // Saving the message approves it and moves on to the Schedule tab, where the send time is chosen.
        XCTAssertTrue(app.staticTexts["Send time"].waitForExistence(timeout:8))
        for _ in 0..<6 {if app.buttons["festival-tab-Schedule"].isHittable{break};app.swipeDown()}
        app.buttons["festival-tab-Schedule"].tap()
        let schedule=app.buttons.matching(identifier:"wish-primary").matching(NSPredicate(format:"label == %@","Schedule Wish")).firstMatch
        for _ in 0..<6 {if schedule.isHittable{break};app.swipeUp()};schedule.tap()
        let confirm=app.buttons.matching(identifier:"wish-primary").matching(NSPredicate(format:"label == %@","Confirm Schedule")).firstMatch
        for _ in 0..<6 {if confirm.isHittable{break};app.swipeUp()};confirm.tap()
        XCTAssertTrue(app.staticTexts["Schedule confirmed!"].waitForExistence(timeout:8))
        let done=app.buttons.matching(identifier:"wish-primary").matching(NSPredicate(format:"label == %@","Done")).firstMatch
        for _ in 0..<4 {if done.isHittable{break};app.swipeUp()};done.tap()
        XCTAssertTrue(app.navigationBars["Important Moments"].waitForExistence(timeout:5))
        XCTAssertFalse(app.navigationBars["Manage Moment"].exists)
        XCTAssertFalse(app.navigationBars["Schedule confirmed"].exists)
        XCTAssertTrue(app.buttons["moments-manage"].firstMatch.exists)
    }
    func testUpcomingMomentDateFilters() {
        app.terminate();app.launchArguments.append("-festival-manage-preview");app.launch()
        let today=app.buttons["moments-period-Today"]
        XCTAssertTrue(today.waitForExistence(timeout:15))
        XCTAssertTrue(today.isSelected)
        XCTAssertFalse(app.buttons["festival-manage-moment"].exists)
        let later=app.buttons["moments-period-Later"]
        for _ in 0..<4 {if later.isHittable{break};app.swipeUp()}
        if !later.isHittable {app.swipeLeft()}
        later.tap()
        XCTAssertTrue(later.isSelected)
        XCTAssertTrue(app.buttons["festival-manage-moment"].exists)
        today.tap()
        XCTAssertFalse(app.buttons["festival-manage-moment"].exists)
    }

    func testFestivalApprovalAndSchedule() {
        app.launchArguments.append("-festival-five-recipients")
        openFestivalManager();app.buttons["festival-tab-Message"].tap()
        let save=app.buttons.matching(identifier:"wish-primary").matching(NSPredicate(format:"label == %@", "Save Message")).firstMatch
        for _ in 0..<5 {if save.isHittable{break};app.swipeUp()};save.tap()
        XCTAssertFalse(app.staticTexts["festival-notice"].exists)
        for _ in 0..<5 {if app.buttons["festival-tab-Schedule"].isHittable{break};app.swipeDown()}
        app.buttons["festival-tab-Schedule"].tap()
        let schedule=app.buttons.matching(identifier:"wish-primary").matching(NSPredicate(format:"label == %@", "Schedule Wish")).firstMatch
        for _ in 0..<5 {if schedule.isHittable{break};app.swipeUp()};schedule.tap()
        XCTAssertTrue(app.staticTexts["Review schedule"].waitForExistence(timeout:5))
        XCTAssertFalse(app.staticTexts["You are confirming this schedule for all selected contacts. Recipients do not need to confirm."].exists)
        XCTAssertEqual(app.staticTexts.matching(identifier:"Messages · Will be sent by you").count,2)
        XCTAssertFalse(app.staticTexts["We’ll remind you to confirm in Messages"].exists)
        XCTAssertEqual(app.staticTexts.matching(identifier:"schedule-wish-heading").count,1)
        let editDate=app.buttons["review-edit-date"]
        for _ in 0..<5 { if editDate.isHittable {break};app.swipeUp() }
        editDate.tap()
        XCTAssertTrue(app.staticTexts["Edit date & time"].waitForExistence(timeout:5))
        app.buttons["Close editor"].tap()
        let editRecipient=app.buttons.matching(NSPredicate(format:"identifier BEGINSWITH %@", "review-edit-recipient-")).firstMatch
        for _ in 0..<5 { if editRecipient.isHittable {break};app.swipeUp() }
        editRecipient.tap()
        XCTAssertTrue(app.textFields["review-recipient-name"].waitForExistence(timeout:5))
        app.buttons["Close editor"].tap()
        let showMore=app.buttons["review-show-recipients"]
        for _ in 0..<5 {if showMore.isHittable{break};app.swipeUp()}
        showMore.tap()
        XCTAssertEqual(app.buttons.matching(NSPredicate(format:"identifier BEGINSWITH %@","review-edit-recipient-")).count,5)
        for _ in 0..<5 {if showMore.isHittable{break};app.swipeUp()}
        showMore.tap()
        XCTAssertEqual(app.buttons.matching(NSPredicate(format:"identifier BEGINSWITH %@","review-edit-recipient-")).count,2)
        let confirm=app.buttons.matching(identifier:"wish-primary").matching(NSPredicate(format:"label == %@", "Confirm Schedule")).firstMatch
        for _ in 0..<6 { if confirm.isHittable {break};app.swipeUp() }
        let sendNow=app.buttons["review-send-now"]
        XCTAssertTrue(sendNow.isHittable)
        sendNow.tap()
        XCTAssertTrue(app.buttons["Send email & open Messages"].waitForExistence(timeout:5))
        app.buttons["send-now-cancel"].tap()
        confirm.tap()
        XCTAssertTrue(app.staticTexts["Schedule confirmed!"].waitForExistence(timeout:8))
        XCTAssertEqual(app.staticTexts.matching(identifier:"We’ll remind you, the sender, to tap Send in Messages").count,1)
        XCTAssertTrue(app.staticTexts["For all 5 selected contacts"].exists)
        XCTAssertFalse(app.buttons["View Scheduled Items"].exists)
        let done=app.buttons.matching(identifier:"wish-primary").matching(NSPredicate(format:"label == %@","Done")).firstMatch
        for _ in 0..<5 {if done.isHittable{break};app.swipeUp()}
        done.tap()
        XCTAssertTrue(app.navigationBars["Important Moments"].waitForExistence(timeout:5))
        app.buttons["moments-manage"].firstMatch.tap()
        app.buttons["manage-moment-moment"].tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].waitForExistence(timeout:5))
        app.buttons["festival-tab-Schedule"].tap()
        let repeatSwitch=app.switches["Repeat every year"]
        for _ in 0..<5 {if repeatSwitch.isHittable{break};app.swipeUp()}
        let previousRepeat=repeatSwitch.value as? String
        repeatSwitch.coordinate(withNormalizedOffset:CGVector(dx:0.92,dy:0.5)).tap()
        XCTAssertNotEqual(repeatSwitch.value as? String,previousRepeat)
        let saveDetails=app.buttons.matching(identifier:"wish-primary").matching(NSPredicate(format:"label == %@","Save Changes")).firstMatch
        for _ in 0..<7 {if saveDetails.isHittable{break};app.swipeUp()}
        saveDetails.tap()
        XCTAssertTrue(app.alerts["Save changes to scheduled wishes?"].waitForExistence(timeout:5))
        app.alerts.buttons["Cancel schedules and save"].tap()
        XCTAssertTrue(app.buttons["Schedule Wish"].waitForExistence(timeout:8))
        for _ in 0..<6 {if app.buttons["festival-tab-Schedule"].isHittable{break};app.swipeDown()}
        app.buttons["festival-tab-Schedule"].tap()
        XCTAssertFalse(app.buttons["Cancelled · Messages"].exists)
    }
    func testFestivalVisualTabs() {
        openFestivalManager()
        for tab in ["Contacts","Message","Schedule"] {
            let button=app.buttons["festival-tab-"+tab];button.tap()
            XCTAssertTrue(button.isSelected)
            let shot=XCTAttachment(screenshot:app.screenshot());shot.name="Manage Festival - "+tab;shot.lifetime = .keepAlways;add(shot)
        }
    }
    func openRoutedWish() {
        app.terminate()
        app.launchArguments.append("-moments-route-preview")
        app.launch()
        XCTAssertTrue(app.navigationBars["Wish details"].waitForExistence(timeout: 15))
    }
    func testRoutedWishDoneReturnsToList() {
        openRoutedWish()
        app.swipeUp()
        app.buttons["Done"].tap()
        XCTAssertTrue(app.buttons["Add Moment"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.navigationBars["Wish details"].exists)
        app.buttons["Close"].tap()
        XCTAssertTrue(app.navigationBars["Important Moments"].waitForExistence(timeout: 5))
    }
    func testExpiredNotificationStillOpensWish() {
        app.launchArguments.append("-expired-route-preview")
        openRoutedWish()
        XCTAssertTrue(app.staticTexts["Expired"].waitForExistence(timeout: 5))
    }
    func testRoutedWishBackReturnsToList() {
        openRoutedWish()
        app.navigationBars["Wish details"].buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["Add Moment"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.navigationBars["Wish details"].exists)
    }
    func testBirthdayContactPickerEmptySelectionThenSelectAndSave() {
        app.buttons["moments-create-new"].tap()
        XCTAssertTrue(app.navigationBars["Create Moment"].waitForExistence(timeout: 5))
        let choose = app.buttons["Choose from Contacts"]
        for _ in 0..<4 { if choose.isHittable { break }; app.swipeUp() }
        choose.tap()
        XCTAssertTrue(app.navigationBars["Contacts"].waitForExistence(timeout: 5))
        app.navigationBars["Contacts"].buttons["Done"].tap()
        XCTAssertTrue(app.navigationBars["Create Moment"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["moment-save-top"].isEnabled)
        choose.tap()
        XCTAssertTrue(app.navigationBars["Contacts"].waitForExistence(timeout: 5))
        app.cells["John Appleseed"].tap()
        app.navigationBars["Contacts"].buttons["Done"].tap()
        XCTAssertTrue(app.navigationBars["Add Recipient"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["recipient-name"].value as? String, "John")
        app.buttons["recipient-confirm"].tap()
        XCTAssertTrue(app.navigationBars["Create Moment"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["moment-save-top"].isEnabled)
        app.buttons["moment-save-top"].tap()
        XCTAssertTrue(app.navigationBars["Manage Moment"].waitForExistence(timeout: 10))
        app.buttons["Contacts"].tap()
        XCTAssertTrue(app.buttons["Select John"].waitForExistence(timeout: 5))
    }
    func testChooseFromContactsAddsEachPickedContact() {
        app.buttons["Add Moment"].tap()
        XCTAssertTrue(app.navigationBars["Create Moment"].waitForExistence(timeout: 5))
        app.buttons["moment-type"].tap()
        app.buttons["Festival"].tap()
        app.swipeUp()
        let choose = app.buttons["Choose from Contacts"]
        XCTAssertTrue(choose.waitForExistence(timeout: 5))
        choose.tap()
        XCTAssertTrue(app.navigationBars["Contacts"].waitForExistence(timeout: 5))
        app.cells["John Appleseed"].tap()
        app.cells["Kate Bell"].tap()
        app.navigationBars["Contacts"].buttons["Done"].tap()
        // One Add Recipient sheet per picked contact, pre-filled from Contacts (in the picker's order).
        var names = Set<String>()
        for _ in 0..<2 {
            XCTAssertTrue(app.navigationBars["Add Recipient"].waitForExistence(timeout: 5))
            names.insert(app.textFields["recipient-name"].value as? String ?? "")
            app.buttons["recipient-confirm"].tap()
        }
        XCTAssertEqual(names, ["John", "Kate"])
        XCTAssertTrue(app.buttons["Remove John"].waitForExistence(timeout: 5))
        app.buttons["Remove John"].tap()
        XCTAssertFalse(app.buttons["Remove John"].exists)
        XCTAssertTrue(app.buttons["Remove Kate"].exists)
    }
    func openReview() {
        // Custom moments retain this delivery flow; birthdays use the four-tab manager.
        app.terminate(); app.launchArguments.append("-legacy-moment-preview"); app.launch()
        let review = app.buttons["Review wish"].firstMatch
        XCTAssertTrue(review.waitForExistence(timeout: 10)); review.tap()
        XCTAssertTrue(app.navigationBars["Review Wish"].waitForExistence(timeout: 5))
    }
    func continueToDelivery() {
        openReview(); app.swipeUp()
        let button = app.buttons["Approve & Continue"]; XCTAssertTrue(button.waitForExistence(timeout: 5)); button.tap()
        XCTAssertTrue(app.navigationBars["Choose Delivery"].waitForExistence(timeout: 5))
    }
    func testMessagesReminderScheduleAndEdit() {
        continueToDelivery(); app.swipeUp(); app.buttons["Remind me later"].tap(); app.buttons["Choose date & time"].tap(); app.swipeUp(); app.swipeUp()
        app.buttons["Schedule Reminder"].tap()
        XCTAssertTrue(app.staticTexts["Wish scheduled"].waitForExistence(timeout: 8)); app.swipeUp()
        app.buttons["Edit Schedule"].tap(); XCTAssertTrue(app.navigationBars["Edit Schedule"].waitForExistence(timeout: 5))
        app.buttons["Save schedule"].tap(); XCTAssertTrue(app.buttons["Review & Open Messages"].waitForExistence(timeout: 8))
    }
    func testNotificationDenialDoesNotCreatePlan() {
        app.terminate(); app.launchArguments.append("-moments-denied"); app.launch(); continueToDelivery(); app.swipeUp(); app.buttons["Remind me later"].tap(); app.buttons["Choose date & time"].tap(); app.swipeUp(); app.swipeUp()
        app.buttons["Schedule Reminder"].tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Notifications are off")).firstMatch.waitForExistence(timeout: 8))
        XCTAssertFalse(app.staticTexts["Wish scheduled"].exists)
    }
    func testMessagesUnavailableHasRecovery() {
        continueToDelivery(); app.swipeUp(); app.buttons["Open Messages"].tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "isn’t available on this device")).firstMatch.waitForExistence(timeout: 8))
    }
    func testSettingsExplainsImportAndPrivacy() {
        app.buttons["Important Moments settings"].tap()
        XCTAssertTrue(app.buttons["Choose a contact birthday"].waitForExistence(timeout: 5)); app.buttons["Choose a contact birthday"].tap()
        XCTAssertTrue(app.alerts["Select one contact"].waitForExistence(timeout: 5)); app.alerts.buttons["Cancel"].tap()
        app.swipeUp(); XCTAssertTrue(app.buttons["Open Settings"].exists)
    }
    func testReviewIsEditableAndRequiresApproval() {
        openReview()
        XCTAssertTrue(app.textViews["Wish message"].exists)
        let screenshot = XCTAttachment(screenshot: app.screenshot()); screenshot.name = "Review Wish"; screenshot.lifetime = .keepAlways; add(screenshot)
        app.swipeUp(); XCTAssertTrue(app.buttons["Approve & Continue"].isEnabled)
    }
    func testCopyIsSeparateFromSent() {
        continueToDelivery(); app.buttons["Copy"].firstMatch.tap(); app.swipeUp()
        app.buttons["wish-primary"].tap()
        let status = app.buttons["View delivery status"]; XCTAssertTrue(status.waitForExistence(timeout: 8)); status.tap()
        XCTAssertTrue(app.staticTexts["Copied — delivery not confirmed"].waitForExistence(timeout: 5))
    }
    func testEmailShowsFinalConfirmation() {
        continueToDelivery(); app.buttons["Email"].firstMatch.tap(); app.swipeUp()
        app.buttons["Review email & send"].tap()
        XCTAssertTrue(app.buttons["Send email"].waitForExistence(timeout: 5)); app.buttons["Cancel"].tap()
    }
    func testAutomaticScheduleAndCancel() {
        continueToDelivery(); app.buttons["Email"].firstMatch.tap(); app.swipeUp(); app.buttons["Schedule"].tap()
        app.buttons["Choose date & time"].tap()
        XCTAssertTrue(app.navigationBars["Schedule Wish"].waitForExistence(timeout: 5))
        app.swipeUp(); app.switches["Send automatically"].tap(); app.switches["Notify me 1 hour before"].tap(); app.swipeUp()
        app.buttons["Schedule Automatic Send"].tap()
        XCTAssertTrue(app.staticTexts["Wish scheduled"].waitForExistence(timeout: 8)); app.swipeUp()
        app.buttons["Cancel scheduled wish"].tap(); app.buttons["Cancel wish"].tap()
        XCTAssertTrue(app.staticTexts["Cancelled"].waitForExistence(timeout: 8))
    }
}

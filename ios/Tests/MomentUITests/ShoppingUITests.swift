import XCTest

@MainActor final class ShoppingUITests:XCTestCase {
    var app:XCUIApplication!
    @MainActor override func setUp() async throws {
        try await super.setUp()
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-shopping-design-preview"]
        app.launch()
        XCTAssertTrue(app.navigationBars["My Lists"].waitForExistence(timeout: 15))
    }
    func openList(){app.buttons.matching(NSPredicate(format:"label CONTAINS %@", "Weekly Shopping List")).firstMatch.tap();XCTAssertTrue(app.navigationBars["Shopping List"].waitForExistence(timeout:5))}
    func testUnitPriceOpensBudgetAndItemStillOpensEditor() {
        app.terminate()
        app.launchArguments.append("-shopping-unit-price-preview")
        app.launch()
        XCTAssertTrue(app.navigationBars["My Lists"].waitForExistence(timeout: 15))
        openList()
        let edit = app.buttons["Edit Bananas"]
        let price = app.buttons["$4.99 each"]
        reveal(price)
        XCTAssertTrue(price.isHittable)
        XCTAssertEqual(edit.value as? String, "6")
        XCTAssertFalse(app.staticTexts["Suggested by NexDo"].exists)
        XCTAssertEqual(app.buttons["Edit Tomatoes"].value as? String, "4, Organic")
        XCTAssertGreaterThan(price.frame.minX, edit.frame.minX)
        XCTAssertLessThanOrEqual(price.frame.maxY, edit.frame.maxY + 1)
        price.tap()
        XCTAssertTrue(app.navigationBars["Budget & cart"].waitForExistence(timeout: 5))
        app.buttons["Close"].tap()
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        edit.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5)).tap()
        XCTAssertTrue(app.navigationBars["Edit Item"].waitForExistence(timeout: 5))
    }

    func testSearchFiltersTheListAndPreservesQuickAdd() {
        openList()
        let draft = app.textFields["shopping-quick-add"]
        draft.tap()
        draft.typeText("Flour")
        app.buttons["shopping-search"].tap()
        let search = app.textFields["shopping-search-input"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.typeText("Milk.")
        XCTAssertTrue(app.buttons["Edit Milk"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Edit Bananas"].exists)
        app.buttons["Clear search"].tap()
        XCTAssertTrue(app.buttons["Edit Bananas"].waitForExistence(timeout: 5))
        search.typeText("xyz123")
        XCTAssertTrue(app.staticTexts["No matching items"].waitForExistence(timeout: 5))
        app.buttons["shopping-search-cancel"].tap()
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        XCTAssertEqual(draft.value as? String, "Flour")
    }

    func testPhotoIdentificationCanBeDeclinedAndRetried() {
        app.terminate()
        app.launchArguments.append("-shopping-photo-preview")
        app.launch()
        XCTAssertTrue(app.navigationBars["My Lists"].waitForExistence(timeout: 15))
        openList()
        app.buttons["Edit Bananas"].tap()
        XCTAssertTrue(app.navigationBars["Edit Item"].waitForExistence(timeout: 5))
        let images = app.buttons["Item Image"]
        reveal(images)
        images.tap()
        let identify = app.buttons["shopping.photo.identify"]
        for _ in 0..<2 {
            reveal(identify)
            identify.tap()
            let prompt = app.alerts["Identify this photo with AI?"]
            XCTAssertTrue(prompt.waitForExistence(timeout: 5))
            XCTAssertTrue(prompt.buttons["Fill Details"].exists)
            prompt.buttons["Enter Manually"].tap()
            XCTAssertTrue(identify.waitForExistence(timeout: 5))
        }
        XCTAssertTrue(app.buttons["shopping.photo.preview"].exists)
        app.swipeDown()
        XCTAssertEqual(app.textFields["Item name"].value as? String, "Bananas")
    }
    func testItemPhotoPreviewZoomAndReturnToEditor() {
        app.terminate(); app.launchArguments.append("-shopping-photo-preview"); app.launch()
        XCTAssertTrue(app.navigationBars["My Lists"].waitForExistence(timeout:15)); openList()
        XCTAssertTrue(app.buttons["shopping-ai-recommendations"].label.contains("Recommendations"))
        XCTAssertFalse(app.buttons["shopping-ai-recommendations"].label.contains("AI Powered"))
        app.buttons["Edit Bananas"].tap()
        XCTAssertTrue(app.navigationBars["Edit Item"].waitForExistence(timeout:5))
        let imageSection=app.buttons["Item Image"]
        reveal(imageSection); imageSection.tap()
        let preview=app.buttons["shopping.photo.preview"]
        reveal(preview)
        if preview.frame.minY < 110 {
            app.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.35)).press(forDuration:0.1,thenDragTo:app.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.7)))
        }
        preview.tap()
        let done=app.buttons["shopping.photo.preview.done"]
        XCTAssertTrue(done.waitForExistence(timeout:5), app.debugDescription)
        XCTAssertFalse(app.buttons["Zoom out"].isEnabled)
        app.buttons["Zoom in"].tap()
        XCTAssertTrue(app.buttons["Zoom out"].isEnabled)
        app.buttons["Zoom out"].tap()
        XCTAssertFalse(app.buttons["Zoom out"].isEnabled)
        let shot=XCTAttachment(screenshot:app.screenshot());shot.name="Full-screen item photo";shot.lifetime = .keepAlways;add(shot)
        done.tap()
        XCTAssertTrue(app.navigationBars["Edit Item"].waitForExistence(timeout:5))
        app.swipeDown()
        XCTAssertEqual(app.textFields["Item name"].value as? String,"Bananas")
    }
    func testAlternativesKeepAndReplaceOnlyOriginal() {
        openList()
        app.buttons["Show alternatives for Milk"].tap()
        XCTAssertTrue(app.staticTexts["Original Item"].waitForExistence(timeout: 8))
        app.buttons["Close alternatives"].tap()
        XCTAssertTrue(app.buttons["Edit Milk"].waitForExistence(timeout: 5))
        app.buttons["Show alternatives for Milk"].tap()
        let choice = app.buttons["alternatives.select.2% Milk"]
        XCTAssertTrue(choice.waitForExistence(timeout: 8))
        for _ in 0..<5 { if choice.isHittable { break }; app.swipeUp() }
        choice.tap()
        let replace = app.buttons["alternatives.confirm"]
        XCTAssertTrue(replace.waitForExistence(timeout: 8))
        replace.tap()
        XCTAssertTrue(app.staticTexts["alternatives.success"].waitForExistence(timeout: 8)); app.buttons["Done"].tap()
        XCTAssertTrue(app.navigationBars["Shopping List"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Edit Milk"].exists)
        XCTAssertTrue(app.buttons["Edit Bananas"].exists)
        let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "Replacement preserves other items"; shot.lifetime = .keepAlways; add(shot)
    }
    private func reveal(_ element: XCUIElement) {
        for _ in 0..<10 {
            if element.isHittable && element.frame.midY < app.frame.height - 65 { return }
            app.swipeUp()
        }
    }
    func testItemDetailsOpensFoodVoiceWithSpeakerControls() {
        app.terminate(); app.launchArguments.append("-ask-voice-design-preview"); app.launch()
        XCTAssertTrue(app.navigationBars["My Lists"].waitForExistence(timeout: 15)); openList()
        app.buttons["Show alternatives for Milk"].tap()
        let details = app.buttons["alternatives.details.2% Milk"]
        XCTAssertTrue(details.waitForExistence(timeout: 8)); reveal(details); details.tap()
        app.buttons["alternative.askAI"].tap()
        XCTAssertTrue(app.staticTexts["Ask about your food"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Compare Milk and 2% Milk. Ask about nutrition, ingredients, or allergies."].exists)
        XCTAssertTrue(app.buttons["Speaker"].exists)
        app.buttons["Close"].tap()
        XCTAssertTrue(app.navigationBars["Item Details"].waitForExistence(timeout: 5))
    }
    func testAlternativeDetailsAndPersistedReplacement() {
        openList()
        app.buttons["Show alternatives for Milk"].tap()
        let goal = app.buttons["alternatives.goal.Lower fat"]
        XCTAssertTrue(goal.waitForExistence(timeout: 8)); goal.tap()
        let nutrition = app.buttons["alternatives.details.2% Milk"]
        for _ in 0..<5 { if nutrition.isHittable { break }; app.swipeUp() }
        XCTAssertTrue(nutrition.isHittable); nutrition.tap()
        XCTAssertTrue(app.navigationBars["Item Details"].waitForExistence(timeout: 5))
        let originalName = app.staticTexts["alternative.originalName"]
        XCTAssertTrue(originalName.exists)
        XCTAssertTrue(app.staticTexts["alternative.targetName"].exists)
        XCTAssertLessThan(originalName.frame.midX, app.staticTexts["alternative.targetName"].frame.midX)
        XCTAssertLessThan(originalName.frame.minY, app.frame.height * 0.45)
        XCTAssertFalse(app.staticTexts["Nutrition Score"].exists)
        XCTAssertFalse(app.staticTexts["Not rated"].exists)
        XCTAssertFalse(app.staticTexts["At a glance"].exists)
        reveal(app.staticTexts["Nutrition Facts"])
        XCTAssertTrue(app.staticTexts["Nutrition Facts"].waitForExistence(timeout: 5))
        let sort = app.buttons["alternative.sort.Your item"]
        reveal(sort); sort.tap()
        XCTAssertEqual(sort.value as? String, "High to low")
        sort.tap()
        XCTAssertEqual(sort.value as? String, "Low to high")
        let note = "Values are based on available food-provider data. Actual products may vary. Always check the product label."
        XCTAssertFalse(app.staticTexts[note].exists)
        let info = app.buttons["alternative.nutritionInfo"]
        reveal(info); info.tap()
        XCTAssertTrue(app.alerts["About Nutrition Facts"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.alerts.staticTexts[note].exists)
        app.alerts.buttons["Got it"].tap()
        XCTAssertFalse(app.alerts["About Nutrition Facts"].exists)
        let screenshot = XCTAttachment(screenshot: app.screenshot()); screenshot.name = "Alternative nutrition comparison"; screenshot.lifetime = .keepAlways; add(screenshot)
        reveal(app.buttons["alternative.tab.Allergens"]); app.buttons["alternative.tab.Allergens"].tap()
        XCTAssertTrue(app.staticTexts["Contains Milk"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["No Nuts"].exists)
        let best = app.buttons["alternative.tab.Best For"]
        reveal(best)
        best.tap()
        XCTAssertTrue(app.staticTexts["Cereal"].waitForExistence(timeout: 5))
        reveal(app.buttons["alternative.detail.replace"]); app.buttons["alternative.detail.replace"].tap()
        XCTAssertTrue(app.staticTexts["Replace item?"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["alternatives.confirm"].exists)
        app.buttons["Cancel"].tap()
        XCTAssertTrue(app.navigationBars["Item Details"].waitForExistence(timeout: 5))
        app.buttons["alternative.detail.replace"].tap()
        XCTAssertTrue(app.staticTexts["Replace item?"].waitForExistence(timeout: 5))
        app.buttons["alternatives.confirm"].tap()
        XCTAssertTrue(app.staticTexts["alternatives.success"].waitForExistence(timeout: 8)); app.buttons["Done"].tap()
        XCTAssertTrue(app.buttons["Edit 2% Milk"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["Edit Milk"].exists)
    }
    func testAlternativesRequestFailureShowsRetryInsteadOfSilentSuggestions() {
        app.terminate(); app.launchArguments.append("-shopping-alternatives-failure"); app.launch()
        XCTAssertTrue(app.navigationBars["My Lists"].waitForExistence(timeout: 15))
        openList(); app.buttons["Show alternatives for Milk"].tap()
        XCTAssertTrue(app.staticTexts["alternatives.error"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["Try again"].exists)
        XCTAssertFalse(app.buttons["alternatives.select.2% Milk"].exists)
    }
    func testGoalsFilterAndMissingFactsButtonsOpen() {
        openList(); app.buttons["Show alternatives for Milk"].tap()
        app.buttons["alternatives.moreGoals"].tap()
        let goal = app.buttons["alternatives.goal.Lactose-free"]
        XCTAssertTrue(goal.waitForExistence(timeout: 8)); goal.tap(); app.buttons["alternatives.applyGoal"].tap()
        XCTAssertTrue(app.staticTexts["alternatives.goalStatus"].label.contains("No verified matches"))
        XCTAssertFalse(app.buttons["alternatives.select.2% Milk"].exists)
        app.buttons["alternatives.showAll"].tap()
        app.swipeUp()
        let allergens = app.buttons["alternatives.details.Lactose-free whole milk"]
        for _ in 0..<8 { if allergens.isHittable { break }; app.swipeUp() }
        XCTAssertTrue(allergens.isHittable); allergens.tap()
        XCTAssertTrue(app.staticTexts["Nutrition details unavailable"].waitForExistence(timeout: 5))
        reveal(app.buttons["alternative.detail.replace"])
        XCTAssertFalse(app.buttons["alternative.tab.Allergens"].exists)
        XCTAssertFalse(app.buttons["alternative.tab.Best For"].exists)
    }
    func testAlternativeFavoriteSurvivesReopening() {
        openList(); app.buttons["Show alternatives for Milk"].tap()
        let favorite = app.buttons["alternatives.favorite.original"]
        XCTAssertTrue(favorite.waitForExistence(timeout: 8)); favorite.tap()
        let saved = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "Remove favorite"), object: favorite)
        XCTAssertEqual(XCTWaiter.wait(for: [saved], timeout: 8), .completed)
        app.buttons["Close alternatives"].tap()
        app.buttons["Show alternatives for Milk"].tap()
        XCTAssertTrue(favorite.waitForExistence(timeout: 8))
        XCTAssertEqual(favorite.label, "Remove favorite")
    }
    func testAlternativeAddInsteadKeepsOriginal() {
        openList(); app.buttons["Show alternatives for Milk"].tap()
        let choice = app.buttons["alternatives.select.2% Milk"]
        XCTAssertTrue(choice.waitForExistence(timeout: 8))
        for _ in 0..<5 { if choice.isHittable { break }; app.swipeUp() }
        app.buttons["alternatives.details.2% Milk"].tap(); reveal(app.buttons["alternative.detail.add"]); app.buttons["alternative.detail.add"].tap()
        XCTAssertTrue(app.buttons["Edit Milk"].waitForExistence(timeout: 8))
        for _ in 0..<5 { if app.buttons["Edit 2% Milk"].exists { break }; app.swipeUp() }
        XCTAssertTrue(app.buttons["Edit 2% Milk"].exists)
    }
    func testRedesignedBreadFiltersWhyAndCancelReplacement() {
        app.terminate(); app.launchArguments.append("-shopping-bread-preview"); app.launch()
        XCTAssertTrue(app.navigationBars["My Lists"].waitForExistence(timeout: 15)); openList()
        app.buttons["Show alternatives for Bread"].tap()
        XCTAssertTrue(app.buttons["alternatives.select.Whole wheat bread"].waitForExistence(timeout: 8))
        let main = XCTAttachment(screenshot: app.screenshot()); main.name = "Redesigned compact bread alternatives"; main.lifetime = .keepAlways; add(main)
        app.buttons["alternatives.whyThese"].tap()
        XCTAssertTrue(app.navigationBars["Why these alternatives?"].waitForExistence(timeout: 5)); app.buttons["Got it"].tap()
        app.buttons["alternatives.moreGoals"].tap()
        // The goal sheet now opens on a grid of eight goals; pick one there (not one of the list's own chips).
        let goal = app.buttons["alternatives.goal.Gluten-free"]
        XCTAssertTrue(goal.waitForExistence(timeout: 5)); XCTAssertTrue(goal.isHittable); goal.tap()
        app.buttons["Cancel"].tap()
        XCTAssertTrue(app.buttons["alternatives.select.Whole wheat bread"].waitForExistence(timeout: 5))
        app.buttons["alternatives.select.Whole wheat bread"].tap()
        XCTAssertTrue(app.staticTexts["Replace item?"].waitForExistence(timeout: 5))
        app.buttons["Cancel"].tap(); app.buttons["Close alternatives"].tap()
        XCTAssertTrue(app.buttons["Edit Bread"].waitForExistence(timeout: 5))
    }
    func testRedesignedAlternativesEmptyState() {
        app.terminate(); app.launchArguments.append("-shopping-empty-alternatives"); app.launch()
        XCTAssertTrue(app.navigationBars["My Lists"].waitForExistence(timeout: 15)); openList()
        app.buttons["Show alternatives for Milk"].tap()
        XCTAssertTrue(app.staticTexts["No alternatives found yet"].waitForExistence(timeout: 8))
        app.buttons["OK"].tap()
        XCTAssertTrue(app.buttons["Edit Milk"].waitForExistence(timeout: 5))
    }
    func testShareLinkCreateRevokeAndDismiss() {
        openList()
        app.buttons["List options"].tap()
        app.buttons["Share list"].tap()
        XCTAssertTrue(app.navigationBars["Share List"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Share list as text"].exists)
        app.buttons["Create Share Link"].tap()
        XCTAssertTrue(app.buttons["Revoke Link"].waitForExistence(timeout: 5))
        app.buttons["Revoke Link"].tap()
        XCTAssertTrue(app.buttons["Create Share Link"].waitForExistence(timeout: 5))
        app.swipeDown()
        XCTAssertTrue(app.buttons["Edit Milk"].waitForExistence(timeout: 5))
    }
    func testTypedAddDoesNotOpenVoice() {
        openList()
        let field=app.textFields["shopping-quick-add"]
        // A new item, so a new row appears: "Tomatoes" is already on the preview list and merges into it.
        field.tap();field.typeText("Apples")
        app.buttons["Add typed items"].tap()
        // The new row lands at the end of a lazy list, so it exists only once scrolled to.
        let apples=app.buttons["Check Apples"]
        for _ in 0..<5 {if apples.waitForExistence(timeout:1){break};app.swipeUp()}
        XCTAssertTrue(apples.exists)
        XCTAssertFalse(app.navigationBars["Add by Voice"].exists)
        XCTAssertFalse(app.textViews["Shopping transcript"].exists)
        let voice=app.buttons["Add groceries by voice"]
        for _ in 0..<5 {if voice.isHittable{break};app.swipeDown()}
        voice.tap()
        XCTAssertTrue(app.navigationBars["Add by Voice"].waitForExistence(timeout:5))
    }
    func testCameraAddUnavailableFallbackAndCancel() {
        openList()
        app.buttons["shopping-camera-add"].tap()
        XCTAssertTrue(app.navigationBars["Add Item"].waitForExistence(timeout:5))
        XCTAssertTrue(app.buttons["Choose from Photos"].exists)
        XCTAssertFalse(app.buttons["Take a Picture"].isEnabled)
        XCTAssertFalse(app.navigationBars["Add Item"].buttons["Save"].isEnabled)
        app.navigationBars["Add Item"].buttons["Cancel"].tap()
        XCTAssertTrue(app.navigationBars["Shopping List"].waitForExistence(timeout:5))
        let field=app.textFields["shopping-quick-add"]
        field.tap();field.typeText("Camera item")
        app.buttons["shopping-camera-add"].tap()
        XCTAssertTrue(app.navigationBars["Add Item"].waitForExistence(timeout:5))
        XCTAssertEqual(app.textFields["Item name"].value as? String,"Camera item")
        app.navigationBars["Add Item"].buttons["Save"].tap()
        XCTAssertTrue(app.navigationBars["Shopping List"].waitForExistence(timeout:5))
        let added=app.buttons["Edit Camera item"]
        reveal(added)
        XCTAssertTrue(added.exists)
        added.tap()
        XCTAssertTrue(app.navigationBars["Edit Item"].waitForExistence(timeout:5))
        XCTAssertEqual(app.textFields["Item name"].value as? String,"Camera item")
    }
    func testCheckOffAndEditQuantity(){
        openList()
        app.buttons["Check Bananas"].tap()
        XCTAssertTrue(app.buttons["Uncheck Bananas"].waitForExistence(timeout:5))
        let edit=app.buttons["Edit Milk"]
        XCTAssertTrue(NSPredicate(format:"enabled == true").evaluate(with:edit) || XCTWaiter.wait(for:[XCTNSPredicateExpectation(predicate:NSPredicate(format:"enabled == true"),object:edit)],timeout:5) == .completed)
        edit.tap()
        XCTAssertTrue(app.navigationBars["Edit Item"].waitForExistence(timeout:5))
        app.buttons["Item Image"].tap()
        XCTAssertTrue(app.buttons["Choose from Photos"].exists)
        XCTAssertTrue(app.buttons["Take a Picture"].exists)
        app.buttons["Item Image"].tap()
        let quantity=app.textFields["1"]
        quantity.tap();quantity.press(forDuration:1.2)
        if app.menuItems["Select All"].exists { app.menuItems["Select All"].tap() }
        else if app.buttons["Select All"].exists { app.buttons["Select All"].tap() }
        else { quantity.doubleTap() }
        quantity.typeText("2")
        XCTAssertEqual(quantity.value as? String,"2")
        app.buttons["Save"].tap()
        XCTAssertTrue(app.navigationBars["Shopping List"].waitForExistence(timeout:5))
        let screenshot=XCTAttachment(screenshot:app.screenshot());screenshot.name="Shopping list in NexDo";screenshot.lifetime = .keepAlways;add(screenshot)
    }
    func testCreateFromScratch() {
        let home = XCTAttachment(screenshot: app.screenshot()); home.name = "My Lists"; home.lifetime = .keepAlways; add(home)
        app.buttons["shopping-create-list"].tap()
        XCTAssertTrue(app.navigationBars["New List"].waitForExistence(timeout: 5))
        let newList = XCTAttachment(screenshot: app.screenshot()); newList.name = "New List"; newList.lifetime = .keepAlways; add(newList)
        XCTAssertEqual(app.textFields["shopping-list-name"].value as? String, "Shopping List")
        app.buttons["Create List & Add Store"].tap()
        XCTAssertTrue(app.navigationBars["List Settings"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Add New Store"].exists)
        app.buttons["Save"].tap()
        XCTAssertTrue(app.navigationBars["Shopping List"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Check Bananas"].exists)
        XCTAssertTrue(app.buttons["Add groceries by voice"].exists)
    }
    func testShoppingCompletionShowsFinishedTripAndReturnsToLists() {
        openList()
        app.buttons["Check Bananas"].tap()
        XCTAssertTrue(app.buttons["Uncheck Bananas"].waitForExistence(timeout: 5))
        app.buttons["List options"].tap()
        let complete = app.buttons["shopping-complete-trip"]
        if complete.waitForExistence(timeout: 2) {
            complete.tap()
        } else {
            app.menuItems["Complete Shopping"].tap()
        }
        let confirm = app.buttons["Complete Shopping"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        confirm.tap()
        XCTAssertTrue(app.staticTexts["ONE LIST. No Paper."].waitForExistence(timeout: 8))
        for label in ["1 Purchased", "6 Total items", "5 Saved", "Your 5 remaining items are ready for next time."] {
            XCTAssertTrue(app.descendants(matching: .any)[label].exists, label)
        }
        XCTAssertTrue(app.buttons["shopping-completion-use-again"].exists)
        let done = app.buttons["shopping-completion-done"]
        if !done.isHittable { reveal(done) }
        done.tap()
        XCTAssertTrue(app.navigationBars["My Lists"].waitForExistence(timeout: 5))
    }

    func testCopyFromDetailOpensNewUncheckedList() {
        openList()
        app.buttons["Check Bananas"].tap()
        XCTAssertTrue(app.buttons["Uncheck Bananas"].waitForExistence(timeout: 5))
        app.buttons["List options"].tap()
        app.buttons["Copy list"].tap()
        XCTAssertTrue(app.navigationBars["New List"].waitForExistence(timeout: 5))
        app.buttons["Create List"].tap()
        XCTAssertTrue(app.navigationBars["Shopping List"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Check Bananas"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Uncheck Bananas"].exists)
    }
    func testCreateFromLastList(){
        XCTAssertFalse(app.navigationBars["My Lists"].buttons["Create shopping list"].exists)
        app.buttons["shopping-create-list"].tap()
        XCTAssertTrue(app.navigationBars["New List"].waitForExistence(timeout:5))
        app.buttons["shopping-use-last"].tap()
        app.buttons["Create List & Add Store"].tap()
        XCTAssertTrue(app.navigationBars["List Settings"].waitForExistence(timeout:5))
        app.buttons["Save"].tap()
        XCTAssertTrue(app.navigationBars["Shopping List"].waitForExistence(timeout:5))
        XCTAssertTrue(app.buttons["Check Bananas"].exists)
    }
    func testVoiceDefaultsOnAndRemembersOff() {
        openList(); app.buttons["Add groceries by voice"].tap()
        let toggle = app.switches["Allow live voice transcription"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        XCTAssertEqual(toggle.value as? String, "1")
        XCTAssertTrue(app.buttons["Start listening"].isEnabled)
        toggle.tap()
        XCTAssertFalse(app.buttons["Start listening"].isEnabled)
        app.buttons["Close"].tap()
        app.buttons["Add groceries by voice"].tap()
        XCTAssertEqual(toggle.value as? String, "0")
        toggle.tap()
    }
    func testVoiceAddsEditableTranscriptWithoutOpeningMicrophone(){
        openList();app.buttons["Add groceries by voice"].tap()
        XCTAssertTrue(app.navigationBars["Add by Voice"].waitForExistence(timeout:5))
        let transcript=app.textViews["Shopping transcript"];transcript.tap();transcript.typeText("three apples")
        app.swipeUp()
        app.buttons["Add to List"].tap()
        XCTAssertTrue(app.navigationBars["Shopping List"].waitForExistence(timeout:5))
        app.swipeUp()
        XCTAssertTrue(app.buttons["Check Apples"].waitForExistence(timeout:5))
    }
}

@MainActor final class AskLandingUITests: XCTestCase {
    func testDashboardCardsAndInlineComposer() {
        let app = XCUIApplication()
        app.launchArguments = ["-ask-design-preview"]
        app.launch()
        XCTAssertTrue(app.buttons["ask-card-0"].waitForExistence(timeout: 15))
        // Four cards: My Daily Brief, Top 3 Tasks, Due & Risks and Find Time.
        for index in 0..<4 { XCTAssertTrue(app.buttons["ask-card-\(index)"].exists) }
        XCTAssertFalse(app.buttons["ask-card-4"].exists)
        app.swipeUp()
        let field = app.textFields["Type your request"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Send request"].isEnabled)
        field.tap()
        field.typeText("Plan tomorrow")
        let done = app.buttons["ask-keyboard-done"]
        XCTAssertTrue(done.waitForExistence(timeout: 5))
        done.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, "Plan tomorrow")
        XCTAssertFalse(app.staticTexts["Before using Ask AI"].exists)
        XCTAssertTrue(app.buttons["Send request"].isEnabled)
        app.buttons["Send request"].tap()
        XCTAssertTrue(app.staticTexts["Before using Ask AI"].waitForExistence(timeout: 5))
    }
}

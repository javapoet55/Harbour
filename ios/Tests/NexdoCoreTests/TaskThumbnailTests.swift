import Testing
@testable import NexdoCore

@Test func taskThumbnailPrefersItemsAndHandlesEditedTitles() {
    #expect(TaskThumbnail.resolve("Costco milk") == .item("🥛"))
    #expect(TaskThumbnail.resolve("Buy MILK at Costco!") == .item("🥛"))
    #expect(TaskThumbnail.resolve("Wal-Mart: eggs") == .item("🥚"))
    #expect(TaskThumbnail.resolve("Get bread from Trader Joe’s") == .item("🍞"))
    #expect(TaskThumbnail.resolve("Buy batteries at a local shop") == .item("🔋"))
    #expect(TaskThumbnail.resolve("Elm Market milk") == .item("🥛"))
    #expect(TaskThumbnail.resolve("Bread from Elm Bakery") == .item("🍞"))
    #expect(TaskThumbnail.resolve("Walmart") == .retailer("Walmart"))
    #expect(TaskThumbnail.resolve("Go to Costco") == .retailer("Costco"))
    #expect(TaskThumbnail.resolve("Whole Foods run") == .retailer("Whole Foods Market"))
    #expect(TaskThumbnail.resolve("Buy a raincoat") == .basket)
    #expect(TaskThumbnail.resolve("Local market", category: "Shopping") == .basket)
}
@Test func taskThumbnailAvoidsFalseMatches() {
    for title in ["", "Reset sales target", "Review CostcoPlus", "Email the milkman", "Call the bank", "Coffee meeting"] {
        #expect(TaskThumbnail.resolve(title) == nil)
    }
}

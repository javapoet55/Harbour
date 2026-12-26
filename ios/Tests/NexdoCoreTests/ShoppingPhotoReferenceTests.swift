import Foundation
import Testing
@testable import NexdoCore

/// Lists arrive with a name for each photo rather than the photo itself (`GET /api/shopping?view=logos`).
@Suite struct ShoppingPhotoReferenceTests {
    private func list(revision: Int = 1, date: String = "2026-12-26", id: String = "list") throws -> GroceryList {
        try JSONDecoder().decode(GroceryList.self, from: Data(#"""
        {"id":"\#(id)","title":"Groceries","date":"\#(date)","timeZone":"UTC","weekly":false,"revision":\#(revision),"items":[
          {"id":"milk","name":"Milk","category":"Drinks","quantity":"1","size":"","notes":"","checked":false,"imageRef":"milk"},
          {"id":"rice","name":"Rice","category":"Pantry","quantity":"1","size":"","notes":"","checked":false}]}
        """#.utf8))
    }
    private func sent(_ item: GroceryItem) throws -> [String: Any] {
        try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(item)) as? [String: Any])
    }

    @Test func aPhotoThatHasNotLoadedIsNamedRatherThanRemoved() throws {
        let value = try list()
        #expect(value.needsPhotos)
        let milk = try sent(value.items[0]), rice = try sent(value.items[1])
        #expect(milk["imageRef"] as? String == "milk")
        #expect(milk["imageData"] == nil)
        #expect(rice["imageData"] is NSNull)
    }
    @Test func aLoadedPhotoIsShownButNotSentBack() throws {
        let value = try list().withPhotos(["milk": "photo"])
        #expect(!value.needsPhotos)
        #expect(value.items[0].imageData == "photo")
        #expect(value.photos == ["milk": "photo"])
        let milk = try sent(value.items[0])
        #expect(milk["imageRef"] as? String == "milk")
        #expect(milk["imageData"] == nil)
    }
    @Test func changingOrRemovingThePhotoSendsTheChange() throws {
        var item = try list().withPhotos(["milk": "photo"]).items[0]
        item.imageData = "new"
        #expect(try sent(item)["imageData"] as? String == "new")
        #expect(try sent(item)["imageRef"] == nil)
        item = try list().items[0]
        item.imageData = nil
        #expect(try sent(item)["imageData"] is NSNull)
        #expect(try sent(item)["imageRef"] == nil)
    }
    @Test func aSavedListKeepsThePhotosJustSent() throws {
        var draft = GroceryItem(name: "Milk"); draft.imageData = "photo"
        let saved = try list().withSentPhotos([draft, GroceryItem(name: "Rice")])
        #expect(saved.items[0].imageData == "photo" && saved.items[0].imageRef == "milk")
        #expect(saved.items[1].imageData == nil)
        // A list that does not match what was sent keeps the drawn artwork instead of a wrong photo.
        #expect(try list().withSentPhotos([draft]).items[0].imageData == nil)
    }
    @Test func aSavedListGoesWhereTheServerPutsIt() throws {
        let old = try list(date: "2026-12-20", id: "old"), today = try list(id: "today")
        #expect(GroceryList.placed(try list(revision: 2, date: "2026-12-20", id: "old"), in: [today, old]).map(\.id) == ["today", "old"])
        #expect(GroceryList.placed(try list(id: "new"), in: [today, old]).map(\.id) == ["new", "today", "old"])
        #expect(GroceryList.placed(try list(date: "2026-12-27", id: "old"), in: [today, old]).map(\.id) == ["old", "today"])
    }
}

import Foundation
import Testing
@testable import NexdoCore

@Test func shoppingPhotoRecognitionSendsOnlyObservationsWithConsent() throws {
    let observations = ShoppingPhotoObservations(labels: ["computer keyboard"], text: [])
    let data = try JSONEncoder().encode(observations)
    let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(Set(body.keys) == ["labels", "text", "consent"])
    #expect(body["labels"] as? [String] == ["computer keyboard"])
    #expect(body["text"] as? [String] == [])
    #expect(body["consent"] as? Bool == true)
}

@Test func shoppingPhotoFillsMissingFieldsWithoutChangingPurchaseCount() throws {
    let json = #"{"name":"Eggs","category":"Dairy & Eggs","brand":"West Farm","size":"12 pack","notes":"Free range","confidence":"high"}"#
    let details = try JSONDecoder().decode(ShoppingPhotoDetails.self, from: Data(json.utf8))
    var item = GroceryItem()
    item.imageData = "thumbnail"
    let id = item.id
    let changed = item.fillMissingDetails(from: details)
    #expect(changed)
    #expect(item.name == "Eggs")
    #expect(item.category == "Dairy & Eggs")
    #expect(item.brand == "West Farm")
    #expect(item.size == "12 pack")
    #expect(item.notes == "Free range")
    #expect(item.quantity == "1")
    #expect(item.id == id && item.imageData == "thumbnail")
}

@Test func shoppingPhotoPreservesEdits() {
    let details = ShoppingPhotoDetails(name: "Milk", category: "Dairy & Eggs", brand: "Farm", size: "1 L", notes: "Organic", confidence: "high")
    var item = GroceryItem(name: "Oat milk", category: "Drinks", quantity: "3", size: "2 L", notes: "Unsweetened")
    item.brand = "My favorite"
    let previous = item
    let changed = item.fillMissingDetails(from: details)
    #expect(!changed)
    #expect(item == previous)
    item.size = " "
    _ = item.fillMissingDetails(from: details)
    #expect(item.size == "1 L")
    #expect(item.name == previous.name && item.quantity == previous.quantity)
}

@Test func shoppingPhotoAcceptsNonFoodItemsButIgnoresUncertainResults() {
    var item = GroceryItem()
    for (confidence, category) in [("low", "Other"), ("high", "Invalid")] {
        let details = ShoppingPhotoDetails(name: "Computer mouse", category: category, brand: "", size: "", notes: "", confidence: confidence)
        let changed = item.fillMissingDetails(from: details)
        #expect(!changed && item.name.isEmpty)
    }
    let mouse = ShoppingPhotoDetails(name: "Computer mouse", category: "Other", brand: "", size: "", notes: "", confidence: "medium")
    _ = item.fillMissingDetails(from: mouse)
    #expect(item.name == "Computer mouse")
    #expect(item.brand == nil && item.size.isEmpty)
}

@Test func shoppingPhotoHandlesLegacyRefusalWithoutMaskingOtherErrors() {
    let legacy = APIError.server(403, "NexDo can only check text right now. Type your request or use a public article link in Listen.")
    let message = ShoppingPhotoDetails.failureMessage(legacy)
    #expect(message.contains("photo is still attached"))
    #expect(!message.contains("Listen"))
    for status in [403, 422, 429] {
        let error = APIError.server(status, "Specific shopping error")
        #expect(ShoppingPhotoDetails.failureMessage(error) == "Specific shopping error")
    }
}

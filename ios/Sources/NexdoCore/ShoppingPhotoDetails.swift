import Foundation

/// Created only after permission. The recognition API rejects raw image uploads.
struct ShoppingPhotoObservations: Encodable, Sendable {
    let labels: [String]
    let text: [String]
    let consent = true
}

struct ShoppingPhotoDetails: Decodable, Sendable {
    static func failureMessage(_ error: Error) -> String {
        let unavailable = "Photo identification is unavailable. Your photo is still attached. Enter the item name to save it, or try again later."
        switch error {
        case APIError.response(404), APIError.server(404, _):
            return unavailable
        case APIError.server(403, let message) where message.hasPrefix("NexDo can only check text"):
            // Older servers share a generic media refusal with Listen.
            return unavailable
        default:
            return error.localizedDescription
        }
    }

    let name, category, brand, size, notes, confidence: String
}

extension GroceryItem {
    /// Preserve manual values, including a quick-add name, quantity and any chosen offer.
    mutating func fillMissingDetails(from suggestion: ShoppingPhotoDetails) -> Bool {
        guard ["high", "medium"].contains(suggestion.confidence),
              !suggestion.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              Self.categories.contains(suggestion.category) else { return false }
        let previous = self
        func blank(_ value: String?) -> Bool {
            (value ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        if blank(name) { name = suggestion.name }
        if category == "Other" || blank(category) { category = suggestion.category }
        if blank(brand), !blank(suggestion.brand) { brand = suggestion.brand }
        if blank(size), !blank(suggestion.size) { size = suggestion.size }
        if blank(notes), !blank(suggestion.notes) { notes = suggestion.notes }
        if blank(quantity) { quantity = "1" }
        return self != previous
    }
}

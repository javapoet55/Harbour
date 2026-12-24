import Foundation

struct ShoppingPhotoDetails: Decodable, Sendable {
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

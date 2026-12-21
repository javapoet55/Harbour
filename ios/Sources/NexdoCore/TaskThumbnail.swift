import Foundation

/// Resolve locally, including for old tasks and edited titles. Only canonical
/// retailer names may be used for logo lookup. Never send a task title.
public enum TaskThumbnail: Equatable, Sendable {
    case item(String), retailer(String), basket

    private static let products = [
        "milk":"🥛", "eggs":"🥚", "egg":"🥚", "bread":"🍞", "bagels":"🥯", "butter":"🧈",
        "cheese":"🧀", "bananas":"🍌", "banana":"🍌", "apples":"🍎", "oranges":"🍊",
        "grapes":"🍇", "strawberries":"🍓", "blueberries":"🫐", "lemons":"🍋",
        "avocado":"🥑", "avocados":"🥑", "carrots":"🥕", "broccoli":"🥦", "tomatoes":"🍅",
        "potatoes":"🥔", "onions":"🧅", "corn":"🌽", "lettuce":"🥬", "salad":"🥗",
        "chicken":"🍗", "beef":"🥩", "steak":"🥩", "salmon":"🐟", "fish":"🐟",
        "shrimp":"🦐", "pizza":"🍕", "rice":"🍚", "pasta":"🍝", "cereal":"🥣",
        "coffee":"☕️", "tea":"🍵", "juice":"🧃", "soda":"🥤", "chocolate":"🍫",
        "cookies":"🍪", "cake":"🍰", "flowers":"💐", "batteries":"🔋", "soap":"🧼",
        "detergent":"🧴", "shampoo":"🧴", "toothbrush":"🪥", "toothpaste":"🪥",
        "tissues":"🧻", "shoes":"👟", "socks":"🧦", "headphones":"🎧", "gas":"⛽️"
    ]
    private static let stores = [
        "costco":"Costco", "walmart":"Walmart", "wal mart":"Walmart", "safeway":"Safeway",
        "whole foods":"Whole Foods Market", "trader joes":"Trader Joe's", "walgreens":"Walgreens",
        "cvs":"CVS", "kroger":"Kroger", "sprouts":"Sprouts", "99 ranch":"99 Ranch Market",
        "h mart":"H Mart", "hmart":"H Mart", "target":"Target"
    ]
    private static let shoppingWords: Set<String> = [
        "buy", "buying", "purchase", "shopping", "groceries", "grocery", "supermarket", "store", "restock"
    ]

    public static func resolve(_ title: String, category: String? = nil) -> Self? {
        let words = title.lowercased().filter { !"’'".contains($0) }
            .split { !$0.isLetter && !$0.isNumber }.map(String.init)
        let text = " " + words.joined(separator: " ") + " "
        let shopping = category?.lowercased() == "shopping" || !shoppingWords.isDisjoint(with: words)
            || text.contains(" pick up ") || text.contains(" stock up ")
        var store: String?
        for (i, word) in words.enumerated() {
            let pair = words[i...].prefix(2).joined(separator: " ")
            guard let name = stores[pair] ?? stores[word] else { continue }
            if ["target", "sprouts"].contains(word), !shopping, words.count > 1,
               !(i > 0 && ["at", "to", "from", "visit"].contains(words[i-1])),
               !(i == 0 && words.dropFirst().contains { products[$0] != nil }) { continue }
            store = name
            break
        }
        // Short shopping shorthand also works with independent stores, e.g.
        // "Elm Market milk". Keep calls, meetings and other actions intact.
        let item = words.lazy.compactMap { products[$0] }.first
        let shorthand = item != nil && words.count <= 5 &&
            (words.last.flatMap { products[$0] } != nil || words.contains("from") || words.contains("at")) &&
            TaskRowIcon.symbol(for: title) == "doc.text"
        guard shopping || store != nil || shorthand else { return nil }
        if text.contains(" paper towels ") || text.contains(" toilet paper ") { return .item("🧻") }
        if text.contains(" ice cream ") { return .item("🍦") }
        if text.contains(" bottled water ") || text.contains(" water bottles ") { return .item("💧") }
        if let item { return .item(item) }
        if let store { return .retailer(store) }
        return .basket
    }
}

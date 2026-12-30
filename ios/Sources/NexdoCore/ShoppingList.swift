import Foundation

public struct ChosenShoppingOffer: Codable, Equatable, Sendable {
    public let id:String
    public let product:String
    public let brand:String?
    public let packageSize:String?
    public let store:String
    public let sourceURL:String
    public let expiresAt:String
}
public struct GroceryItem: Codable, Identifiable, Equatable, Sendable {
    public var id:String = UUID().uuidString
    public var priceCents:Int?
    public var days:Int?
    public var interval:Int?
    public var due:Bool?
    public var name:String = ""
    public var category:String = "Other"
    public var quantity:String = "1"
    public var size:String = ""
    public var notes:String = ""
    /// Changing the photo forgets the server's one, so a save sends the new photo, or its removal.
    public var imageData:String? { didSet { imageRef = nil } }
    /// Names a photo the server has. Lists arrive without photos, which are most of their size, and the open
    /// list then loads its own. While this is set a save sends it instead of the photo, so a photo that has
    /// not loaded or has not changed is kept.
    public private(set) var imageRef:String?
    public var chosenOffer:ChosenShoppingOffer?
    public var brand:String?
    public var barcode:String?
    public var checked:Bool = false
    public var favorite:Bool?
    public var favoriteAlternatives:[String]?
    public init(name:String = "",category:String = "Other",quantity:String = "1",size:String = "",notes:String = "") {
        self.name=name;self.category=category;self.quantity=quantity;self.size=size;self.notes=notes
    }
    enum CodingKeys:String,CodingKey {case priceCents,days,interval,due,id,name,category,quantity,size,notes,checked,imageData,imageRef,favorite,favoriteAlternatives,brand,barcode,chosenOffer}
    public func encode(to encoder:Encoder) throws {
        var c=encoder.container(keyedBy:CodingKeys.self)
        try c.encode(priceCents,forKey:.priceCents)
        try c.encodeIfPresent(brand,forKey:.brand);try c.encodeIfPresent(barcode,forKey:.barcode)
        try c.encodeIfPresent(favorite,forKey:.favorite);try c.encodeIfPresent(favoriteAlternatives,forKey:.favoriteAlternatives)
        try c.encode(id,forKey:.id);try c.encode(name,forKey:.name)
        try c.encode(category,forKey:.category);try c.encode(quantity,forKey:.quantity)
        try c.encode(size,forKey:.size);try c.encode(notes,forKey:.notes)
        try c.encode(checked,forKey:.checked);
        if let imageRef {try c.encode(imageRef,forKey:.imageRef)} else {try c.encode(imageData,forKey:.imageData)}
    }
    /// Puts the server's own photo in place, which is not a change to it.
    mutating func attach(_ photo:String) { let ref = imageRef; imageData = photo; imageRef = ref }
    /// Nutrition alternatives apply to food, not every item stored in a shopping list.
    public var supportsFoodAlternatives: Bool {
        let words = Set(name.lowercased().split(whereSeparator: { !$0.isLetter }).map(String.init))
        // Check the name first: older parsers can classify “Apple mouse” as produce.
        let nonFood: Set<String> = ["pump", "parts", "accessories", "graphics", "ssd", "motherboard", "processor", "mouse", "mice", "keyboard", "computer", "laptop", "desktop", "monitor", "charger", "charging", "cable", "adapter", "usb", "headphones", "earbuds", "speaker", "speakers", "phone", "iphone", "ipad", "macbook", "watch", "tv", "television", "camera", "printer", "electronics", "battery", "batteries", "car", "cars", "automotive", "motor", "engine", "brake", "brakes", "tire", "tires", "tyre", "tyres", "gear", "gears", "bearing", "bearings", "spark", "coolant", "wiper", "mechanical", "screw", "screws", "bolt", "bolts", "wrench", "detergent", "soap", "shampoo", "cleaner", "tissue", "tissues", "towel", "towels"]
        guard words.isDisjoint(with: nonFood) else { return false }
        if ["Produce", "Dairy & Eggs", "Meat & Seafood", "Bakery", "Pantry", "Frozen", "Drinks"].contains(category) { return true }
        guard category == "Other" else { return false }
        // Keep common manually entered groceries eligible even before a category is chosen.
        let foods: Set<String> = ["mango", "mangoes", "tofu", "snack", "snacks", "fruit", "vegetable", "vegetables", "apple", "apples", "banana", "bananas", "orange", "oranges", "tomato", "tomatoes", "potato", "potatoes", "onion", "onions", "carrot", "carrots", "avocado", "avocados", "spinach", "lettuce", "broccoli", "berry", "berries", "strawberries", "grapes", "lemon", "lime", "pepper", "peppers", "milk", "egg", "eggs", "cheese", "yogurt", "butter", "bread", "bagel", "bagels", "tortilla", "rice", "pasta", "flour", "sugar", "salt", "olive", "canola", "sauce", "beans", "lentils", "cereal", "oats", "honey", "chicken", "beef", "pork", "salmon", "fish", "shrimp", "turkey", "coffee", "tea", "juice", "soda", "water", "nuts", "almonds", "chocolate", "chips", "crackers", "cookies", "soup"]
        return !words.isDisjoint(with: foods)
    }
    /// Nutrition suggestions store their attribution as a standalone line in the notes field.
    public var listNotes: String {
        notes.split(whereSeparator: { $0.isNewline })
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && $0.lowercased() != "suggested by nexdo" }
            .joined(separator: "\n")
    }
    public var amountLabel:String {
        guard !size.isEmpty else{return quantity}
        if size.first?.isNumber == true{return quantity == "1" ? size:quantity+" × "+size}
        return quantity+" "+size
    }
    public static let categories=["Produce","Dairy & Eggs","Meat & Seafood","Bakery","Pantry","Frozen","Drinks","Household","Other"]
    public static func icon(_ category:String)->String {
        switch category {case "Produce":return "carrot.fill";case "Dairy & Eggs":return "mug.fill";case "Meat & Seafood":return "fish.fill";case "Bakery":return "birthday.cake.fill";case "Drinks":return "waterbottle.fill";case "Frozen":return "snowflake";case "Household":return "house.fill";default:return "basket.fill"}
    }
}
public struct ShoppingAlternative: Codable, Identifiable, Equatable, Sendable {
    public var name:String
    public var category:String
    public var quantity:String
    public var size:String
    public var facts:ShoppingProductFacts?
    public var whyThisSwap:String?
    public var reason:String
    public var detail:String
    public var id:String { [name,category,quantity,size].joined(separator:"|") }
    public init(name:String,category:String,quantity:String,size:String,reason:String,detail:String){
        self.name=name;self.category=category;self.quantity=quantity;self.size=size;self.reason=reason;self.detail=detail
    }
    public var groceryItem:GroceryItem {
        var item = GroceryItem(name:name,category:category,quantity:quantity,size:size,notes:detail)
        item.brand = facts?.brand; item.barcode = facts?.barcode
        return item
    }
}
public struct ShoppingAlternativesResponse: Codable, Equatable, Sendable {
    public var originalFacts:ShoppingProductFacts?
    public var alternatives:[ShoppingAlternative]
    public var tip:String
    public var usedAI:Bool
    public init(alternatives:[ShoppingAlternative],tip:String,usedAI:Bool){self.alternatives=alternatives;self.tip=tip;self.usedAI=usedAI}
    public static func local(for item:GroceryItem)->ShoppingAlternativesResponse {
        let text=item.name.lowercased()
        if text.contains("chicken") {return .init(alternatives:[
            .init(name:"Chicken breast (skinless)",category:"Meat & Seafood",quantity:item.quantity,size:item.size.isEmpty ? "lb":item.size,reason:"Lower calorie option",detail:"Lean cut with less saturated fat"),
            .init(name:"Turkey breast",category:"Meat & Seafood",quantity:item.quantity,size:item.size.isEmpty ? "lb":item.size,reason:"Lean protein",detail:"Mild flavor and lower in fat"),
            .init(name:"Salmon",category:"Meat & Seafood",quantity:item.quantity,size:item.size.isEmpty ? "lb":item.size,reason:"Omega-3 option",detail:"Rich flavor and useful nutrients"),
            .init(name:"Firm tofu",category:"Produce",quantity:"1",size:"package",reason:"Plant-based alternative",detail:"Versatile source of protein"),
            .init(name:"Chickpeas",category:"Pantry",quantity:"2",size:"cans",reason:"High-fiber option",detail:"Plant-based protein with fiber")
        ],tip:"Try turkey breast for a lean swap with a similar mild flavor.",usedAI:false)}
        if text.contains("milk") {return .init(alternatives:[
            .init(name:"Low-fat milk",category:"Dairy & Eggs",quantity:item.quantity,size:item.size,reason:"Lower-fat option",detail:"Similar dairy taste with less fat"),
            .init(name:"Lactose-free milk",category:"Dairy & Eggs",quantity:item.quantity,size:item.size,reason:"Lactose-free",detail:"Dairy milk without lactose"),
            .init(name:"Unsweetened oat milk",category:"Dairy & Eggs",quantity:"1",size:"carton",reason:"Plant-based option",detail:"Creamy texture without dairy"),
            .init(name:"Unsweetened soy milk",category:"Dairy & Eggs",quantity:"1",size:"carton",reason:"More plant protein",detail:"Neutral flavor with protein")
        ],tip:"Choose an unsweetened alternative when you want to avoid added sugar.",usedAI:false)}
        let base=item.name.replacingOccurrences(of:"Organic ",with:"")
        return .init(alternatives:[
            .init(name:"Organic \(base)",category:item.category,quantity:item.quantity,size:item.size,reason:"Organic option",detail:"A comparable certified-organic choice"),
            .init(name:"Store-brand \(base)",category:item.category,quantity:item.quantity,size:item.size,reason:"Budget-friendly",detail:"A similar option that may cost less"),
            .init(name:"Family-size \(base)",category:item.category,quantity:item.quantity,size:item.size.isEmpty ? "large pack":item.size,reason:"Larger package",detail:"Useful when you need more servings")
        ],tip:"Compare unit prices and package sizes before replacing \(base).",usedAI:false)
    }
}
public struct TripMember:Codable,Equatable,Identifiable,Sendable {
    public let id:String,name:String,role:String,accepted:Bool
}
public struct TripChange:Codable,Equatable,Sendable {
    public let actor:String,message:String,revision:Int
}
public struct GroceryList: Codable, Identifiable, Equatable, Sendable {
    public var id:String
    public var title:String
    public var date:String
    public var timeZone:String
    public var weekly:Bool
    public var completedAt:String?
    public var revision:Int
    public var storePlaceId:String?
    public var storeWebsite:String?
    public var storeLogoData:String? = nil
    public var storeName:String?
    public var storeAddress:String?
    public var storeZip:String?
    public var offline:Bool? = nil
    public var budgetCents:Int? = nil
    public var role:String? = nil
    public var members:[TripMember]? = nil
    public var changes:[TripChange]? = nil
    public var alerts:Bool? = nil
    public var shareToken:String?
    public var items:[GroceryItem]
    public var needsPhotos:Bool { items.contains { $0.imageRef != nil && $0.imageData == nil } }
    /// The photos it holds, by the item ID the server names them with.
    public var photos:[String:String] {
        Dictionary(items.compactMap { item in item.imageRef.flatMap { ref in item.imageData.map { (ref, $0) } } }, uniquingKeysWith:{first,_ in first})
    }
    public func withPhotos(_ photos:[String:String])->GroceryList {
        var next = self
        for index in next.items.indices where next.items[index].imageData == nil {
            if let ref = next.items[index].imageRef, let photo = photos[ref] { next.items[index].attach(photo) }
        }
        return next
    }
    /// The photos just sent for this saved list. The server keeps the order but gives new items new IDs.
    public func withSentPhotos(_ sent:[GroceryItem])->GroceryList {
        guard sent.count == items.count else { return self }
        return withPhotos(Dictionary(zip(items, sent).compactMap { saved, item in saved.imageRef.flatMap { ref in item.imageData.map { (ref, $0) } } }, uniquingKeysWith:{first,_ in first}))
    }
    /// A saved list among the others in the server's order: newest date first, a new list first within its date.
    public static func placed(_ value:GroceryList,in lists:[GroceryList])->[GroceryList] {
        var next = lists
        if let index = next.firstIndex(where:{$0.id == value.id}) { next[index] = value } else { next.insert(value, at:0) }
        return next.enumerated().sorted { $0.element.date == $1.element.date ? $0.offset < $1.offset : $0.element.date > $1.element.date }.map(\.element)
    }
    public var remaining:Int {items.filter{!$0.checked}.count}
    public var shareText:String {
        ([title,date]+items.map{"\($0.checked ? "✓":"○") \($0.name) — \($0.quantity) \($0.size)\($0.notes.isEmpty ? "":" · "+$0.notes)"}).joined(separator:"\n")
    }
}
/// Each completed utterance is keyed by the provider's item ID, so duplicate events
/// and partial transcription updates never add the same groceries twice.
/// Scene states that matter to a live shopping voice session.
public enum ShoppingVoiceScene: Sendable {
    case active, inactive, background
    /// The microphone permission alert makes the scene inactive, so only close on inactive
    /// when no permission request is in flight. Leaving for the background always closes.
    public static func shouldClose(_ scene:ShoppingVoiceScene,requestingPermission:Bool)->Bool {
        switch scene {
        case .active:false
        case .inactive:!requestingPermission
        case .background:true
        }
    }
}

public struct ShoppingTranscript: Sendable {
    private var order:[String]=[]
    private var final:[String:String]=[:]
    private var partial:[String:String]=[:]
    public init(){}
    public mutating func append(id:String,text:String,completed:Bool){
        if !order.contains(id){order.append(id)}
        if completed {final[id]=text;partial[id]=nil}
        else if final[id] == nil {partial[id,default:""] += text}
    }
    public var text:String {order.compactMap{final[$0] ?? partial[$0]}.filter{!$0.isEmpty}.joined(separator:"; ")}
    public var completedText:String {order.compactMap{final[$0]}.filter{!$0.isEmpty}.joined(separator:"; ")}
    public var hasPending:Bool {!partial.isEmpty}
}
public extension GroceryList {
    /// Search the full list, including checked items. Dictation can add punctuation.
    static func searchItems(_ items: [GroceryItem], query: String) -> [GroceryItem] {
        let terms = query.split { $0.isWhitespace || $0.isPunctuation }.map(String.init)
        guard !terms.isEmpty else { return items }
        return items.filter { item in
            let text = [item.name, item.brand ?? "", item.category, item.listNotes].joined(separator: " ")
            return terms.allSatisfy { text.localizedStandardContains($0) }
        }
    }

    /// "1 item" / "N items" for list counts shown in the UI.
    static func itemCount(_ count:Int)->String { count == 1 ? "1 item" : "\(count) items" }
}

public struct CartTotals: Equatable, Sendable {
    public private(set) var cart = 0, left = 0, missing = 0, estimated = 0
    public var total: Int { cart + left }
    public init(items: [GroceryItem], estimates: [String: Int]) {
        for item in items {
            guard let price = item.priceCents ?? estimates[item.id] else { missing += 1; continue }
            if item.priceCents == nil { estimated += 1 }
            let parts = item.quantity.components(separatedBy: "/")
            let units = (Double(parts[0]) ?? 1) / (parts.count == 2 ? Double(parts[1]) ?? 1 : 1)
            let cost = Int((Double(price) * (units > 0 && units <= 10000 ? units : 1)).rounded())
            if item.checked { cart += cost } else { left += cost }
        }
    }
}

/// Preserve original precision across repeated serving changes and scale numeric edits.
public struct RecipeScale: Sendable {
    private var amounts: [String: Double] = [:]
    public init() {}

    public mutating func record(id: String, quantity: String, servings: Int) {
        guard let value = Double(quantity.trimmingCharacters(in: .whitespacesAndNewlines)),
              value.isFinite, value > 0, servings > 0 else {
            amounts[id] = nil // Keep free-form edits such as "to taste".
            return
        }
        amounts[id] = value / Double(servings)
    }

    public func quantity(id: String, servings: Int) -> String? {
        guard let amount = amounts[id] else { return nil }
        let value = max(0.0001, (amount * Double(servings) * 10000).rounded() / 10000)
        return value.formatted(.number.locale(Locale(identifier: "en_US_POSIX")).grouping(.never).precision(.fractionLength(0...4)))
    }
}

extension GroceryItem {
    static func categoryOptions(_ items: [Self], startingWith defaults: [String] = categories) -> [String] {
        var seen = Set(defaults)
        return defaults + items.map(\.category).filter { seen.insert($0).inserted }
    }

    static func unitPrice(_ input: String) -> Int? {
        let parts = input.replacingOccurrences(of: ",", with: ".").split(separator: ".", omittingEmptySubsequences: false)
        guard (1...2).contains(parts.count), parts.contains(where: { !$0.isEmpty }),
              parts.allSatisfy({ $0.allSatisfy { $0.isASCII && $0.isNumber } }),
              let dollars = Int("0" + parts[0]), dollars <= 999999 else { return nil }
        let fraction = parts.count == 2 ? String(parts[1]) : ""
        guard fraction.count <= 2, let cents = Int((fraction + "00").prefix(2)) else { return nil }
        return dollars * 100 + cents
    }
}

struct ShoppingCategoryDraft {
    private(set) var renames: [String: String] = [:]
    private var additions: [String] = []

    func choices(_ defaults: [String]) -> [String] {
        defaults.map { renames[$0] ?? $0 } + additions
    }

    mutating func edit(_ input: String, replacing old: String?, defaults: [String]) -> String? {
        let name = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name.utf16.count <= 80, !name.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
              name.lowercased() != "all",
              !choices(defaults).contains(where: { $0 != old && $0.lowercased() == name.lowercased() }) else { return nil }
        if let old, let index = additions.firstIndex(of: old) {
            additions[index] = name
        } else if let old, let source = defaults.first(where: { (renames[$0] ?? $0) == old }) {
            renames[source] = name
        } else {
            additions.append(name)
        }
        return name
    }

    func apply(_ item: GroceryItem, to items: inout [GroceryItem]) {
        for index in items.indices {
            if let name = renames[items[index].category] { items[index].category = name }
        }
        if let index = items.firstIndex(where: { $0.id == item.id }) {
            items[index] = item
        } else {
            items.append(item)
        }
    }
}

extension Array where Element == GroceryItem {
    func matchingShoppingQuery(_ query: String) -> [GroceryItem] {
        let terms = query.split(whereSeparator: { $0.isWhitespace })
        guard !terms.isEmpty else { return self }
        return filter { item in
            let fields = [item.name, item.category, item.brand ?? "", item.barcode ?? ""].joined(separator: " ")
            return terms.allSatisfy { fields.localizedStandardContains(String($0)) }
        }
    }
}

/// Reload My Lists once after leaving the app, ignoring transient interruptions.
struct ShoppingRefreshCycle {
    private var backgrounded = false
    private(set) var generation = 0

    mutating func enterBackground() { backgrounded = true }

    mutating func enterForeground() {
        guard backgrounded else { return }
        backgrounded = false
        generation += 1
    }
}

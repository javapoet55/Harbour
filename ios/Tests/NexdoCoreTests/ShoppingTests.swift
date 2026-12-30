import Foundation
import Testing
@testable import NexdoCore

@Test func shoppingListHidesSuggestionAttributionAndKeepsPersonalNotes() {
    let item = GroceryItem(name: "Eggs", notes: " Suggested by NexDo \r\n  Check expiry  ")
    #expect(item.listNotes == "Check expiry")
    #expect(GroceryItem(notes: "  suggested by NexDo  ").listNotes.isEmpty)
    #expect(GroceryItem(notes: " \n ").listNotes.isEmpty)
    #expect(GroceryItem(notes: "Try the brand suggested by NexDo").listNotes == "Try the brand suggested by NexDo")
    #expect(GroceryList.searchItems([item], query: "NexDo").isEmpty)
    #expect(GroceryList.searchItems([item], query: "expiry") == [item])
    #expect(item.notes == " Suggested by NexDo \r\n  Check expiry  ")
}

@Test func shoppingSearchMatchesAllWordsAcrossFieldsWithoutChangingItems() {
    var yogurt = GroceryItem(name: "Greek yogurt", category: "Dairy & Eggs", notes: "plain")
    yogurt.brand = "Café"
    yogurt.checked = true
    let items = [GroceryItem(name: "Bananas", category: "Produce"), yogurt]
    #expect(GroceryList.searchItems(items, query: "Greek yogurt.") == [yogurt])
    #expect(GroceryList.searchItems(items, query: "  CAFE, plain   yog ") == [yogurt])
    #expect(GroceryList.searchItems(items, query: "dairy") == [yogurt])
    #expect(GroceryList.searchItems(items, query: "yogurt bananas").isEmpty)
    #expect(GroceryList.searchItems(items, query: " ").map(\.id) == items.map(\.id))
}

@Test func shoppingTranscriptCollectsMultipleTurnsWithoutDuplicates(){
    var transcript=ShoppingTranscript()
    transcript.append(id:"one",text:"six ",completed:false)
    transcript.append(id:"one",text:"bananas",completed:false)
    #expect(transcript.text=="six bananas")
    transcript.append(id:"one",text:"six bananas",completed:true)
    transcript.append(id:"two",text:"one gallon of milk",completed:true)
    transcript.append(id:"one",text:"six bananas",completed:true)
    #expect(transcript.completedText=="six bananas; one gallon of milk")
    #expect(!transcript.hasPending)
    transcript.append(id:"three",text:"two eggs",completed:false)
    #expect(transcript.hasPending)
    #expect(!transcript.completedText.contains("eggs"))
}
@Test func shoppingItemRoundTripsSizeAndFractionalQuantity() throws {
    let item=GroceryItem(name:"Rice",category:"Pantry",quantity:"0.5",size:"kg",notes:"Brown rice")
    let data=try JSONEncoder().encode(item)
    #expect(try JSONDecoder().decode(GroceryItem.self,from:data)==item)
}

@Test func shoppingTranscriptKeepsCommittedOrderWhenFinalsArriveOutOfOrder(){
    var transcript=ShoppingTranscript()
    transcript.append(id:"first",text:"",completed:false)
    transcript.append(id:"second",text:"",completed:false)
    transcript.append(id:"second",text:"milk",completed:true)
    transcript.append(id:"first",text:"bananas",completed:true)
    #expect(transcript.text=="bananas; milk")
    #expect(!transcript.hasPending)
}

@Test func shoppingAmountDistinguishesPackCountFromSize(){
    #expect(GroceryItem(name:"Milk",quantity:"2",size:"1 gallon").amountLabel=="2 × 1 gallon")
    #expect(GroceryItem(name:"Spinach",quantity:"1",size:"1 bag").amountLabel=="1 bag")
}

@Test func shoppingImageCanBeSavedAndExplicitlyRemoved() throws {
    var item=GroceryItem(name:"Butter")
    item.imageData="/9j/AA=="
    #expect(try JSONDecoder().decode(GroceryItem.self,from:JSONEncoder().encode(item)).imageData==item.imageData)
    item.imageData=nil
    let json=try JSONSerialization.jsonObject(with:JSONEncoder().encode(item)) as! [String:Any]
    #expect(json["imageData"] is NSNull)
}

@Test func shoppingAlternativeDecodesAndBecomesAnItem() throws {
    let json=#"{"alternatives":[{"name":"Turkey breast","category":"Meat & Seafood","quantity":"1","size":"lb","reason":"Lean protein","detail":"Mild flavor"}],"tip":"Try a lean swap.","usedAI":true}"#.data(using:.utf8)!
    let response=try JSONDecoder().decode(ShoppingAlternativesResponse.self,from:json)
    #expect(response.alternatives.first?.groceryItem.name=="Turkey breast")
    #expect(response.alternatives.first?.groceryItem.notes=="Mild flavor")
    #expect(response.usedAI)
}

@Test func shoppingAlternativesHaveAnOfflineFallback() {
    let response=ShoppingAlternativesResponse.local(for:GroceryItem(name:"Chicken breast",category:"Meat & Seafood",quantity:"1",size:"lb"))
    #expect(response.alternatives.count==5)
    #expect(response.alternatives.contains{$0.name=="Turkey breast"})
    #expect(!response.usedAI)
}

@Test func shoppingItemCountUsesSingularForOne(){
    #expect(GroceryList.itemCount(0)=="0 items")
    #expect(GroceryList.itemCount(1)=="1 item")
    #expect(GroceryList.itemCount(2)=="2 items")
}

@Test func shoppingVoiceIgnoresInactiveWhileMicrophonePermissionIsRequested(){
    #expect(!ShoppingVoiceScene.shouldClose(.inactive,requestingPermission:true))
    #expect(ShoppingVoiceScene.shouldClose(.inactive,requestingPermission:false))
    #expect(ShoppingVoiceScene.shouldClose(.background,requestingPermission:true))
    #expect(ShoppingVoiceScene.shouldClose(.background,requestingPermission:false))
    #expect(!ShoppingVoiceScene.shouldClose(.active,requestingPermission:false))
}

@Test func shoppingChosenOfferDecodesWithoutLettingNormalSavesForgeIt() throws {
    let json=#"{"id":"item","name":"Coffee","category":"Drinks","quantity":"1","size":"12 oz","notes":"","checked":false,"chosenOffer":{"id":"offer","product":"Ground Coffee","packageSize":"12 oz","store":"Costco","sourceURL":"https://www.costco.com/o/-/warehouse-savings","expiresAt":"2030-10-18T00:00:00Z"}}"#.data(using:.utf8)!
    let item=try JSONDecoder().decode(GroceryItem.self,from:json)
    #expect(item.chosenOffer?.store == "Costco")
    let encoded=try JSONSerialization.jsonObject(with:JSONEncoder().encode(item)) as! [String:Any]
    #expect(encoded["chosenOffer"] == nil)
}

@Test func shoppingCartSeparatesEnteredEstimatedAndMissingPrices() throws {
    var milk = GroceryItem(name:"Milk",quantity:"2")
    milk.priceCents = 400
    milk.checked = true
    let apples = GroceryItem(name:"Apples",quantity:"1/2")
    let totals = CartTotals(items:[milk,apples,GroceryItem(name:"Bread")],estimates:[milk.id:123,apples.id:301])
    #expect(totals.cart == 800)
    #expect(totals.total == 951)
    #expect(totals.missing == 1)
    #expect(totals.estimated == 1)
    #expect(try JSONDecoder().decode(GroceryItem.self,from:JSONEncoder().encode(milk)).priceCents == 400)
}

@Test func chickenCurryServingsPreserveEditsAndPrecision() {
    var scale = RecipeScale()
    scale.record(id: "chicken", quantity: "600", servings: 3)
    scale.record(id: "onion", quantity: "2", servings: 3)
    #expect(scale.quantity(id: "chicken", servings: 6) == "1200")
    #expect(scale.quantity(id: "onion", servings: 1) == "0.6667")
    #expect(scale.quantity(id: "onion", servings: 3) == "2")
    scale.record(id: "chicken", quantity: "900", servings: 6)
    #expect(scale.quantity(id: "chicken", servings: 3) == "450")
    scale.record(id: "onion", quantity: "to taste", servings: 3)
    #expect(scale.quantity(id: "onion", servings: 6) == nil)
}

@Test func shoppingEditorUnitPrices() {
    #expect(GroceryItem.unitPrice("4.99") == 499)
    #expect(GroceryItem.unitPrice("7,5") == 750)
    #expect(GroceryItem.unitPrice(".05") == 5)
    #expect(GroceryItem.unitPrice("0") == 0)
    #expect(GroceryItem.unitPrice("999999.99") == 99999999)
    for invalid in ["", ".", "-1", "1.234", "1,2.3", "1e3", "1000000", "abc"] {
        #expect(GroceryItem.unitPrice(invalid) == nil)
    }
}

@Test func shoppingEditorCategoryChanges() {
    var items = [GroceryItem(name:"Dal"), GroceryItem(name:"Beans"), GroceryItem(name:"Milk",category:"Dairy & Eggs")]
    let defaults = GroceryItem.categoryOptions(items)
    var draft = ShoppingCategoryDraft()
    #expect(draft.edit(" all ", replacing:nil, defaults:defaults) == nil)
    #expect(draft.edit(" pantry ", replacing:nil, defaults:defaults) == nil)
    #expect(draft.edit("Dry", replacing:"Other", defaults:defaults) == "Dry")
    #expect(draft.edit("Pulses", replacing:"Dry", defaults:defaults) == "Pulses")
    #expect(draft.edit(" Lentils ", replacing:nil, defaults:defaults) == "Lentils")
    #expect(items[1].category == "Other")
    var edited = items[0]
    edited.category = "Lentils"
    draft.apply(edited, to:&items)
    #expect(items.map(\.category) == ["Lentils", "Pulses", "Dairy & Eggs"])
    #expect(GroceryItem.categoryOptions(items, startingWith:["Dairy & Eggs"]) == ["Dairy & Eggs", "Lentils", "Pulses"])
}

@Test func shoppingRefreshesOncePerBrowserRoundTrip() {
    var cycle = ShoppingRefreshCycle()
    cycle.enterForeground()
    #expect(cycle.generation == 0)
    for trip in 1...2 {
        cycle.enterBackground()
        cycle.enterBackground()
        #expect(cycle.generation == trip - 1)
        cycle.enterForeground()
        cycle.enterForeground()
        #expect(cycle.generation == trip)
    }
}

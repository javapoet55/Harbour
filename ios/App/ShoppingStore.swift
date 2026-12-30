import SwiftUI

struct TripInvite:Codable,Identifiable,Sendable {let id:String,name:String,title:String,role:String}
struct ShoppingSnapshot:Codable,Sendable {let lists:[GroceryList];var invites:[TripInvite]?}
struct ShoppingResult:Decodable,Sendable {var invitationEmail:String?;var list:GroceryList?;var items:[GroceryItem]?;var revision:Int?}
struct ShoppingInput:Encodable {
    var budgetCents:Int?
    var title:String;var date:String;var timeZone:String;var weekly:Bool;var items:[GroceryItem]
    var storeLogoData:String
    var storePlaceId:String?;var storeWebsite:String?
    var storeName:String?;var storeAddress:String?;var storeZip:String?
    init(_ list:GroceryList){budgetCents=list.budgetCents ?? 0;storeLogoData=list.storeLogoData ?? "";storePlaceId=list.storePlaceId;storeWebsite=list.storeWebsite;storeName=list.storeName;storeAddress=list.storeAddress;storeZip=list.storeZip;title=list.title;date=list.date;timeZone=list.timeZone;weekly=list.weekly;items=list.items}
}
private struct ShoppingAlternativeInput:Encodable {let name:String;let category:String;let quantity:String;let size:String;let brand:String?;let barcode:String?}
@MainActor final class ShoppingStore:ObservableObject {
    @Published var invites:[TripInvite]=[]
    @Published var lists:[GroceryList]=[]
    @Published var busy=false
    @Published var error:String?
    private var alternativeCache: [String: (Date, ShoppingAlternativesResponse)] = [:]
    let api:APIClient
    init(api:APIClient){self.api=api}
    private var cacheURL:URL?
    private var photoWarmup: Task<Void, Never>?

    private var photoCache: ShoppingPhotoCache? {
        cacheURL.map { ShoppingPhotoCache(url: $0.deletingPathExtension().appendingPathExtension("sqlite")) }
    }
    func prepareCache(_ account:String?) {
        guard let account else{cacheURL=nil;return}
        cacheURL=URL.applicationSupportDirectory.appendingPathComponent("shopping-"+account+".json")
    }
    func persistTrips(writePhotos: Bool = false){
        guard let cacheURL else{return}
        let active=lists.filter{$0.completedAt==nil && ($0.role==nil || $0.role=="owner")}.map { list in
            var copy=list
            copy.offline=true;copy.shareToken=nil;copy.storeLogoData=nil;copy.members=nil;copy.changes=nil
            copy.items=copy.items.map{var row=$0;row.notes="";if row.imageRef==nil{row.imageData=nil};return row}
            return copy
        }
        try? FileManager.default.createDirectory(at:cacheURL.deletingLastPathComponent(),withIntermediateDirectories:true)
        photoCache?.update(active, writePhotos: writePhotos)
        try? JSONEncoder().encode(active).write(to:cacheURL,options:[.atomic,.completeFileProtection])
    }
    private var refreshNumber = 0
    func refresh() async {
        refreshNumber += 1
        let requestNumber = refreshNumber
        let accountCache = cacheURL
        do{
            let snapshot:ShoppingSnapshot=try await api.request("/api/shopping?view=mobile")
            guard !Task.isCancelled, requestNumber == refreshNumber, accountCache == cacheURL else { return }
            invites=snapshot.invites ?? []
            // Photos already loaded still belong to a list whose revision has not moved.
            let known=Dictionary(lists.map{($0.id,$0)},uniquingKeysWith:{first,_ in first})
            lists=snapshot.lists.map{list in known[list.id].flatMap{$0.revision==list.revision ? list.withPhotos($0.photos):nil} ?? list}
            persistTrips()
            // Fetch only missing photos for active personal lists, one list at a time.
            // An unopened list can then be taken into a store without reception.
            photoWarmup?.cancel()
            let candidates = lists.filter { $0.completedAt == nil && ($0.role == nil || $0.role == "owner") && $0.needsPhotos }
            photoWarmup = Task { [weak self] in
                for candidate in candidates {
                    guard !Task.isCancelled, let self, self.cacheURL == accountCache, let cache = self.photoCache else { return }
                    let cached = await cache.read(candidate)
                    guard !Task.isCancelled, self.cacheURL == accountCache else { return }
                    if candidate.withPhotos(cached).needsPhotos,
                       self.lists.first(where: { $0.id == candidate.id })?.needsPhotos == true {
                        _ = await self.loadPhotos(candidate.id)
                    }
                }
            }
            error=nil
        }
        catch{
            guard !Task.isCancelled, requestNumber == refreshNumber, accountCache == cacheURL else { return }
            if error is URLError,lists.isEmpty,let cacheURL,let data=try? Data(contentsOf:cacheURL),let cached=try? JSONDecoder().decode([GroceryList].self,from:data){lists=cached}
            self.error=error.localizedDescription
        }
    }
    func action<T:Encodable>(_ operation:String,list:GroceryList?=nil,input:T,idempotencyKey:String?=nil) async -> GroceryList? {
        guard !busy else{return nil};busy=true;error=nil;defer{busy=false}
        do {
            let body=ShoppingEnvelope(operation:operation,id:list?.id,revision:list?.revision,input:input,idempotencyKey:idempotencyKey)
            let result:ShoppingResult=try await api.request("/api/shopping",method:"POST",body:JSONEncoder().encode(body))
            let value=result.list.map{$0.withSentPhotos((input as? ShoppingInput)?.items ?? list?.items ?? [])}
            if let value {lists=GroceryList.placed(value,in:lists);persistTrips(writePhotos:true)}
            if operation=="delete",let list {lists.removeAll{$0.id==list.id};persistTrips()}
            // The answer says everything about a write, except that completing also finishes the old list.
            if operation=="complete" {await refresh()}
            return value
        } catch{self.error=error.localizedDescription;return nil}
    }
    /// Ticks or unticks one item without sending or fetching the rest of the list. Answers with the list's
    /// new revision. Refused like a save when the list changed elsewhere.
    func check(_ list:GroceryList,itemID:String,checked:Bool) async -> Int? {
        struct Tick:Encodable {let itemId:String;let checked:Bool}
        guard !busy else{return nil};busy=true;error=nil;defer{busy=false}
        do {
            let body=ShoppingEnvelope(operation:"check",id:list.id,revision:list.revision,input:Tick(itemId:itemID,checked:checked))
            let result:ShoppingResult=try await api.request("/api/shopping",method:"POST",body:JSONEncoder().encode(body))
            guard let revision=result.revision else{throw APIError.invalidResponse}
            if let index=lists.firstIndex(where:{$0.id==list.id}) {
                lists[index].revision=revision
                if let row=lists[index].items.firstIndex(where:{$0.id==itemID}){lists[index].items[row].checked=checked}
            }
            persistTrips()
            return revision
        } catch{self.error=error.localizedDescription;return nil}
    }
    /// The open list's photos, by item ID. Without them the drawn artwork stays.
    func loadPhotos(_ listID:String) async -> [String:String] {
        struct Photos:Decodable,Sendable {struct Item:Decodable,Sendable {let id:String;let imageData:String};let items:[Item]}
        let source = lists.first { $0.id == listID }
        let cache = photoCache
        if let source, !source.needsPhotos { return source.photos }
        if let source, source.offline == true { return await cache?.read(source) ?? [:] }
        guard let result:Photos=try? await api.request("/api/shopping?photos=\(URLQuery.value(listID))") else {
            guard !Task.isCancelled, let source else { return [:] }
            return await cache?.read(source) ?? [:]
        }
        guard !Task.isCancelled, cache?.url == photoCache?.url, source?.revision == lists.first(where: { $0.id == listID })?.revision else { return [:] }
        let photos=Dictionary(result.items.map{($0.id,$0.imageData)},uniquingKeysWith:{first,_ in first})
        if let index=lists.firstIndex(where:{$0.id==listID}){lists[index]=lists[index].withPhotos(photos);cache?.update(lists)}
        return photos
    }
    func parse(_ text:String) async throws -> [GroceryItem] {
        let body=ShoppingEnvelope(operation:"parse",id:nil,revision:nil,input:["text":text])
        let result:ShoppingResult=try await api.request("/api/shopping",method:"POST",body:JSONEncoder().encode(body))
        return result.items ?? []
    }
    func alternatives(for item:GroceryItem, refresh:Bool = false) async throws -> ShoppingAlternativesResponse {
        let cacheKey = [item.name,item.category,item.quantity,item.size,item.brand ?? "",item.barcode ?? ""].joined(separator:"|")
        if !refresh, let cached = alternativeCache[cacheKey], Date().timeIntervalSince(cached.0) < 300 { return cached.1 }
        let input=ShoppingAlternativeInput(name:item.name,category:item.category,quantity:item.quantity,size:item.size,brand:item.brand,barcode:item.barcode)
        let body=ShoppingEnvelope(operation:"alternatives",id:nil,revision:nil,input:input)
        do {
            let result: ShoppingAlternativesResponse = try await api.request("/api/shopping",method:"POST",body:JSONEncoder().encode(body))
            try Task.checkCancellation()
            if alternativeCache.count >= 30 { alternativeCache.removeAll() }
            alternativeCache[cacheKey] = (Date(), result)
            return result
        }
        catch APIError.signedOut { throw APIError.signedOut }
        catch { try Task.checkCancellation(); throw error }
    }
    private var usageWrite: Task<Void, Error>?
    private var pendingUsage: (id: UUID, seconds: Int)?

    func remainingVoiceSeconds() async throws -> Int {
        if let pendingUsage, usageWrite == nil {
            recordDictation(pendingUsage.id, seconds: pendingUsage.seconds)
        }
        try await usageWrite?.value
        let usage: VoiceUsage = try await api.request("/api/voice/usage", timeout: 10)
        return usage.remainingSeconds
    }

    func recordDictation(_ id: UUID, seconds: Int) {
        struct Receipt: Encodable { let sessionId: UUID; let durationSeconds: Int }
        pendingUsage = (id, seconds)
        usageWrite = Task { [weak self, api] in
            defer { self?.usageWrite = nil }
            let data = try JSONEncoder().encode(Receipt(sessionId: id, durationSeconds: seconds))
            // A retry with the same session ID cannot charge twice.
            for attempt in 0...1 {
                do {
                    let _: VoiceUsage = try await api.request("/api/voice/usage", method: "POST", body: data, timeout: 10)
                    self?.pendingUsage = nil
                    return
                } catch {
                    if attempt == 1 { throw error }
                    try await Task.sleep(for: .milliseconds(500))
                }
            }
        }
    }
}
struct ShoppingEnvelope<T:Encodable>:Encodable {let operation:String;let id:String?;let revision:Int?;let input:T;var idempotencyKey:String?=nil;var light="logos"}

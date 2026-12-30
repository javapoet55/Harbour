import SwiftUI

struct ShoppingTodayCard:View {
    @Environment(AppModel.self) private var model
    var body:some View {ShoppingTodayContent(api:model.momentAPI).id(model.profile?.id)}
}
private struct ShoppingTodayContent:View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var phase
    @StateObject private var store:ShoppingStore
    init(api:APIClient){_store=StateObject(wrappedValue:ShoppingStore(api:api))}
    var body:some View {
        MomentCard {
            HStack{Label("Recurring Tasks",systemImage:"arrow.triangle.2.circlepath").font(.headline);Spacer();NavigationLink("See all"){RecurringHub(store:store)}}
            if let list=store.lists.filter({$0.completedAt==nil && $0.weekly}).sorted(by:{$0.date<$1.date}).first {
                NavigationLink{ShoppingDetail(store:store,initial:list)}label:{shoppingSummary(list)}.buttonStyle(.plain)
            }else{
                NavigationLink{ShoppingHome(store:store)}label:{
                    HStack{shoppingIcon;VStack(alignment:.leading){Text("Shopping Lists").font(.headline);Text("Plan your next trip · Add by voice").font(.caption).foregroundStyle(.secondary)};Spacer();Image(systemName:"chevron.right")}
                }.buttonStyle(.plain)
            }
            if let task=model.tasks.first(where:{$0.recurrence != nil && $0.status != "COMPLETED" && $0.status != "CANCELLED"}) {
                NavigationLink{TaskEditor(task:task)}label:{Label(task.title,systemImage:"repeat").font(.subheadline)}
            }
            if store.error != nil {Button("Reload shopping lists"){Task{await store.refresh()}}.font(.caption)}
        }.tint(.nexdoIndigo).task{await store.refresh()}
            .onChange(of:phase){_,value in if value == .active{Task{await store.refresh()}}}
    }
}
private var shoppingIcon:some View {Image(systemName:"cart.fill").font(.title).foregroundStyle(.green).frame(width:56,height:56).background(.green.opacity(0.14),in:RoundedRectangle(cornerRadius:17))}
private func shoppingSummary(_ list:GroceryList)->some View {
    HStack(spacing:14){shoppingIcon;VStack(alignment:.leading,spacing:5){
        Text(list.title).font(.headline)
        Text("\(list.weekly ? "Every week":"Shopping list") · \(GroceryList.itemCount(list.items.count))").font(.subheadline).foregroundStyle(.secondary)
        Text("Next: "+MomentDates.sendDayLabel(MomentDates.date(list.date,zone:list.timeZone),zone:list.timeZone)).font(.caption).foregroundStyle(.green)
    };Spacer();Image(systemName:"chevron.right").foregroundStyle(.secondary)}
}
struct RecurringHub:View {
    @Environment(AppModel.self) private var model
    @ObservedObject var store:ShoppingStore
    @State private var createTask=false
    var body:some View {
        ZStack{TodayBackdrop();ScrollView{VStack(alignment:.leading,spacing:18){
            NavigationLink{ShoppingHome(store:store)}label:{MomentCard{shoppingIcon;Text("Shopping Lists").font(.title2.bold());Text("Create, reuse, and shop with your voice.")}}.buttonStyle(.plain)
            HStack{Text("Repeating tasks").font(.title2.bold());Spacer();Button("Create New"){createTask=true}}
            ForEach(model.tasks.filter{$0.recurrence != nil && $0.status != "COMPLETED" && $0.status != "CANCELLED"}){task in
                NavigationLink{TaskEditor(task:task)}label:{MomentCard{Label(task.title,systemImage:"repeat").font(.headline);Text(task.recurrence?.frequency.capitalized ?? "").foregroundStyle(.secondary)}}.buttonStyle(.plain)
            }
            Text("Completing a recurring task creates its next occurrence. Manage its repeat settings in task details.").font(.caption).foregroundStyle(.secondary)
        }.padding(18)}}.navigationTitle("Recurring Tasks").sheet(isPresented:$createTask){NewRecurringTask()}
    }
}
private struct NewRecurringTask:View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var title=""
    @State private var date=Date().addingTimeInterval(3600)
    @State private var frequency="WEEKLY"
    @State private var busy=false
    @State private var error:String?
    var body:some View {
        NavigationStack{Form{
            TextField("Task name",text:$title)
            DatePicker("First occurrence",selection:$date,in:Date()...)
            Picker("Repeat",selection:$frequency){ForEach(["DAILY","WEEKLY","MONTHLY","YEARLY"],id:\.self){Text($0.capitalized)}}
            Text("30-minute task. You can adjust duration and reminders in task details.")
            if let error{Text(error).foregroundStyle(.red)}
            Button("Create Recurring Task"){Task{
                busy=true;defer{busy=false}
                do{let body:[String:Any]=["title":title,"durationMin":30,"startAt":ISO8601DateFormatter().string(from:date),"recurrence":["frequency":frequency,"interval":1]]
                    let _:MomentOK=try await model.momentAPI.request("/api/tasks",method:"POST",body:JSONSerialization.data(withJSONObject:body))
                    await model.refreshTasks();dismiss()
                }catch{self.error=error.localizedDescription}
            }}.disabled(busy || title.trimmingCharacters(in:.whitespaces).isEmpty)
        }.navigationTitle("Recurring Task").toolbar{Button("Cancel"){dismiss()}}}
    }
}
struct ShoppingHome: View {
    @Environment(\.scenePhase) private var phase
    @State private var refreshCycle = ShoppingRefreshCycle()
    @Environment(AppModel.self) private var model
    @ObservedObject var store: ShoppingStore
    @State private var create = false
    @State private var created: GroceryList?
    var body: some View {
        ZStack {
            TodayBackdrop()
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    ShoppingInvitations(store:store)
                    Button { create = true } label: {
                        MomentCard {
                            HStack(spacing: 14) {
                                listTile("doc.badge.plus", color: .nexdoIndigo)
                                VStack(alignment: .leading, spacing: 5) {
                                    Text("Create New List").font(.headline).foregroundStyle(Color.nexdoInk)
                                    Text("Start from scratch or use last week’s list.").font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                                }
                                Spacer(minLength: 0)
                                Image(systemName: "chevron.right").foregroundStyle(Color.nexdoSecondary)
                            }
                        }
                    }.buttonStyle(.plain).accessibilityIdentifier("shopping-create-list")
                    if model.profile?.shoppingAgentEnabled == true {
                        Link("Shopping List Agent", destination: AppEnvironment.web("/shopping/agent"))
                    }
                    Text("Recent Lists").font(.title2.bold()).foregroundStyle(Color.nexdoInk)
                    if store.lists.isEmpty && store.error == nil {
                        ContentUnavailableView("Your next trip starts here", systemImage: "cart", description: Text("Create a list, then type or dictate what you need."))
                    } else if !store.lists.isEmpty {
                        MomentCard {
                            ForEach(Array(store.lists.enumerated()), id: \.element.id) { index, list in
                                if index > 0 { Divider() }
                                NavigationLink { ShoppingDetail(store: store, initial: list) } label: {
                                    HStack(spacing: 12) {
                                        StoreBrandLogo(api: store.api, listID: list.id, identity: [list.storeName ?? "", list.storeWebsite ?? ""].joined(separator: "|"), customImageData: list.storeLogoData, size: 48)
                                        VStack(alignment: .leading, spacing: 4) {
                                            Text(list.title).font(.headline).foregroundStyle(Color.nexdoInk)
                                            Text(GroceryList.itemCount(list.items.count) + (list.completedAt == nil ? "" : " · Completed")).font(.caption).foregroundStyle(Color.nexdoSecondary)
                                        }
                                        Spacer(minLength: 4)
                                        Text(MomentDates.date(list.date, zone: list.timeZone), format: .dateTime.month(.abbreviated).day()).font(.caption).foregroundStyle(Color.nexdoSecondary)
                                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(Color.nexdoSecondary)
                                    }.padding(.vertical, 4).contentShape(Rectangle())
                                }.buttonStyle(.plain)
                            }
                        }
                    }
                    if let error = store.error {
                        Text(error).foregroundStyle(.red)
                        Button("Try again") { Task { await store.refresh() } }
                    }
                }.padding(18)
            }
        }.navigationTitle("My Lists").tint(.nexdoIndigo)
            .sheet(isPresented: $create) {
                NewShoppingList(store: store) { created = $0 }
            }
            .navigationDestination(isPresented: Binding(get: { created != nil && !create }, set: { if !$0 { created = nil } })) {
                if let created { ShoppingDetail(store: store, initial: created, openSettings: true) }
            }
            .refreshable { await store.refresh() }
            .onChange(of: phase) { _, next in
                if next == .background { refreshCycle.enterBackground() }
                if next == .active { refreshCycle.enterForeground() }
            }
            .task(id: refreshCycle.generation) {
                guard let account = model.profile?.id else { return }
                store.prepareCache(account)
                await store.refresh()
            }
    }
}
private func listTile(_ symbol: String, color: Color) -> some View {
    Image(systemName: symbol).font(.title2).foregroundStyle(color)
        .frame(width: 48, height: 48).background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: 14))
}
private struct NewShoppingList: View {
    @ObservedObject var store: ShoppingStore
    var source: GroceryList? = nil
    var onCreated: ((GroceryList) -> Void)? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var title = "Shopping List"
    @State private var date = Date()
    @State private var weekly = true
    @State private var useLast = false
    @State private var createKey = UUID().uuidString
    private var previous: GroceryList? { source ?? store.lists.first(where: { $0.completedAt != nil }) ?? store.lists.first }
    var body: some View {
        NavigationStack {
            ZStack {
                TodayBackdrop()
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        choice("Start from Scratch", subtitle: "Create a brand new list.", symbol: "doc.badge.plus", selected: !useLast) { useLast = false }
                        choice("Use Last Week’s List", subtitle: previous.map { "Copy \(GroceryList.itemCount($0.items.count)) from “\($0.title)” and edit." } ?? "Create your first list to reuse it next time.", symbol: "arrow.counterclockwise", selected: useLast) { useLast = true }
                            .disabled(previous == nil).opacity(previous == nil ? 0.5 : 1)
                            .accessibilityIdentifier("shopping-use-last")
                        Text("List Name").font(.headline).padding(.top, 10)
                        MomentCard {
                            TextField("List name", text: $title).font(.headline).accessibilityIdentifier("shopping-list-name")
                            Divider()
                            DatePicker("Planned shopping date", selection: $date, displayedComponents: .date)
                            Divider()
                            Toggle("Repeat every week", isOn: $weekly)
                            Text("Complete a trip to copy all items into next week’s list, with every item unchecked.").font(.caption).foregroundStyle(Color.nexdoSecondary)
                        }
                        if let error = store.error { Text(error).foregroundStyle(.red) }
                    }.padding(18)
                }
            }.navigationTitle("New List").navigationBarTitleDisplayMode(.inline).tint(.nexdoIndigo)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
                .safeAreaInset(edge: .bottom) {
                    MomentPrimary(title: store.busy ? "Creating…" : (source == nil ? "Create List & Add Store" : "Create List")) {
                        Task {
                            let value = GroceryList(id: UUID().uuidString, title: title.trimmingCharacters(in: .whitespacesAndNewlines), date: MomentDates.day(date, zone: TimeZone.current.identifier), timeZone: TimeZone.current.identifier, weekly: weekly, revision: 0, items: useLast ? (previous?.items.map { var i = $0; i.checked = false; return i } ?? []) : [])
                            if let saved = await store.action("create", input: ShoppingInput(value), idempotencyKey: createKey) { onCreated?(saved); dismiss() }
                        }
                    }.disabled(store.busy || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .padding(18).background(.ultraThinMaterial)
                }
                .onAppear { if let source { title = source.title; useLast = true } }
        }
    }
    private func choice(_ title: String, subtitle: String, symbol: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            MomentCard {
                HStack(spacing: 14) {
                    listTile(symbol, color: .nexdoIndigo)
                    VStack(alignment: .leading, spacing: 5) {
                        Text(title).font(.headline).foregroundStyle(Color.nexdoInk)
                        Text(subtitle).font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: selected ? "checkmark.circle.fill" : "circle").foregroundStyle(Color.nexdoIndigo)
                }
            }.background(selected ? Color.nexdoIndigo.opacity(0.09) : .clear, in: RoundedRectangle(cornerRadius: 22))
                .overlay(RoundedRectangle(cornerRadius: 22).stroke(selected ? Color.nexdoIndigo : .clear, lineWidth: 1.5))
        }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
    }
}
struct ShoppingDetail:View {
    @Environment(AppModel.self) private var accountModel
    @State private var panel:TripPanel?
    @State private var history=TripHistory()
    @State private var pendingCart=false
    private var owner:Bool{list.role==nil || list.role=="owner"}
    private var tripTools:some View{
        TripTools(store:store,list:$list,panel:$panel,history:$history,hasPending:$pendingCart,account:accountModel.profile?.id,
                  blocked:item != nil || settings || voice || cameraAdd || alternativesFor != nil || error != nil,
                  save:save,complete:finish,share:{sharing=true},removed:{dismiss()})
        .id(list.id)
    }
    private func finish(){
        guard owner,!pendingCart else{return}
        if list.remaining>0{completing=true}else{Task{await completeTrip()}}
    }
    @ObservedObject var store:ShoppingStore
    @Environment(\.dismiss) private var dismiss
    @State private var list:GroceryList
    @State private var quick=""
    @State private var item:GroceryItem?
    @State private var voice=false
    @State private var cameraAdd=false
    @State private var copy=false
    @State private var settings=false
    @State private var sharing=false
    @State private var deleting=false
    @State private var completing=false
    @State private var completion:ShoppingCompletionSummary?
    @State private var recommendations=false
    @State private var alternativesFor:GroceryItem?
    @State private var parseBusy=false
    @State private var error:String?
    @Environment(\.scenePhase) private var offersScenePhase
    @State private var offers:ShoppingOffersSnapshot?
    @State private var openStorePlaceID: String?
    @State private var shortcutEmail=false
    @State private var shortcutOffers=false
    @Environment(\.dynamicTypeSize) private var shortcutTypeSize
    @State private var selectedCategory="All"
    @FocusState private var quickAddFocused:Bool
    @State private var searching = false
    @State private var searchText = ""
    @FocusState private var searchFocused: Bool
    init(store:ShoppingStore,initial:GroceryList,openSettings:Bool=false){self.store=store;_list=State(initialValue:initial);_settings=State(initialValue:openSettings)}
    private var attachedStoreName: String { (list.storeName ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
    private var readOnly:Bool {list.completedAt != nil || list.role=="view" || list.offline==true || pendingCart}
    private var visibleCategories:[String] {GroceryItem.categoryOptions(list.items).filter{category in list.items.contains{$0.category==category}}}
    private var visibleItems: [GroceryItem] {
        if searching { return GroceryList.searchItems(list.items, query: searchText) }
        return selectedCategory == "All" ? list.items : list.items.filter { $0.category == selectedCategory }
    }
    private var searchBar: some View {
        HStack(spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(Color.nexdoSecondary)
                TextField("Search this list", text: $searchText)
                    .focused($searchFocused).submitLabel(.search)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .onSubmit { searchFocused = false }
                    .accessibilityIdentifier("shopping-search-input")
                if !searchText.isEmpty {
                    Button { searchText = ""; searchFocused = true } label: {
                        Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44)
                    }.foregroundStyle(Color.nexdoSecondary).accessibilityLabel("Clear search")
                }
            }
            .padding(.leading, 12).frame(minHeight: 48)
            .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.nexdoIndigo.opacity(0.12)))
            Button("Cancel") {
                searchFocused = false
                searching = false
                searchText = ""
            }.frame(minHeight: 44).accessibilityIdentifier("shopping-search-cancel")
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
        .background(.ultraThinMaterial)
        .task { searchFocused = true }
    }
    private var listHeader: some View {
        HStack(spacing: 12) {
            StoreBrandLogo(api: store.api, listID: list.id, identity: [list.storeName ?? "", list.storeWebsite ?? ""].joined(separator: "|"), customImageData: list.storeLogoData, expandsOnTap: true)
            VStack(alignment: .leading, spacing: 4) {
                Text(list.title).font(.title2.bold())
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    Text("\(list.items.count-list.remaining) added · \(GroceryList.itemCount(list.items.count))").foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    if list.completedAt==nil,let members=list.members,members.count>1{
                        Button{panel = .family}label:{
                            HStack(spacing:-4){
                                ForEach(members.filter(\.accepted).prefix(3)){member in
                                    Text(String(member.name.prefix(1))).font(.caption.bold()).frame(width:28,height:28)
                                        .background(Color(uiColor:.secondarySystemGroupedBackground),in:Circle())
                                        .overlay(Circle().stroke(Color.nexdoIndigo))
                                }
                            }.frame(minHeight:44)
                        }.buttonStyle(.borderless).accessibilityLabel("Family members")
                    }
                    if !readOnly && owner {
                        Button { settings = true } label: {
                            Image(systemName: "chevron.right").font(.subheadline.weight(.semibold))
                                .foregroundStyle(Color.nexdoSecondary).frame(width: 44, height: 44)
                        }.buttonStyle(.borderless).accessibilityLabel("List settings")
                            .accessibilityIdentifier("shopping-header-settings")
                    }
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }
    private func itemList(_ rows: [GroceryItem]) -> some View {
        List {
            Section {
                if !searching {
                    listHeader
                        .listRowInsets(EdgeInsets(top:0,leading:16,bottom:3,trailing:16)).listRowBackground(Color.clear).listRowSeparator(.hidden)
                }
                if list.completedAt == nil {
                    // Keep the trip's pending edits, sync and sheets alive while filtering.
                    tripTools
                        .frame(height: searching ? 0 : nil)
                        .opacity(searching ? 0 : 1).accessibilityHidden(searching)
                        .allowsHitTesting(!searching)
                        .listRowInsets(searching ? EdgeInsets() : EdgeInsets(top:4,leading:16,bottom:4,trailing:16))
                        .listRowBackground(Color.clear).listRowSeparator(.hidden)
                }
                if !searching {
                    shoppingShortcuts
                        .listRowInsets(EdgeInsets(top:8,leading:16,bottom:8,trailing:16))
                        .listRowBackground(Color.clear).listRowSeparator(.hidden)
                }
                if !searching && list.role != "view" && list.offline != true && !pendingCart {
                    HStack(spacing:8){
                        Button{
                            if quick.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty {quickAddFocused=true}else{quickAdd()}
                        }label:{
                            Image(systemName:"plus")
                                .font(.headline.weight(.bold)).foregroundStyle(Color.nexdoBlue)
                                .frame(width:36,height:36).background(Color.nexdoBlue.opacity(0.11),in:Circle())
                        }.buttonStyle(.borderless).disabled(parseBusy).accessibilityLabel(quick.isEmpty ? "Focus add item field" : "Add typed items")
                        TextField("Add an item (e.g. eggs, milk, bread)",text:$quick)
                            .focused($quickAddFocused).submitLabel(.done).onSubmit{quickAdd()}
                            .font(.subheadline).foregroundStyle(Color.nexdoInk)
                            .accessibilityIdentifier("shopping-quick-add")
                        Button{quickAddFocused=false;cameraAdd=true}label:{
                            Image(systemName:"camera.fill").font(.headline).foregroundStyle(Color.nexdoBlue)
                                .frame(width:44,height:44)
                        }.buttonStyle(.borderless).disabled(readOnly || parseBusy)
                            .accessibilityLabel("Add item with camera").accessibilityIdentifier("shopping-camera-add")
                        Button{voice=true}label:{
                            Image(systemName:"mic.fill").font(.headline).foregroundStyle(Color.nexdoSecondary)
                                .frame(width:40,height:40)
                        }.buttonStyle(.borderless).accessibilityLabel("Add groceries by voice")
                    }
                    .padding(.horizontal,10).padding(.vertical,6).frame(minHeight:54)
                    .background(Color(uiColor:.secondarySystemGroupedBackground),in:RoundedRectangle(cornerRadius:18,style:.continuous))
                    .overlay(RoundedRectangle(cornerRadius:18,style:.continuous).stroke(Color.nexdoIndigo.opacity(0.10),lineWidth:1))
                    .shadow(color:Color.nexdoInk.opacity(0.07),radius:8,y:3)
                    .listRowInsets(EdgeInsets(top:3,leading:16,bottom:5,trailing:16)).listRowBackground(Color.clear).listRowSeparator(.hidden)
                }
                if !searching && !quick.isEmpty {
                    let suggestions=["Bananas","Apples","Tomatoes","Cherry Tomatoes","Spinach","Milk","Eggs","Cheese","Bread","Rice","Pasta","Coffee","Paper towels"].filter{$0.localizedCaseInsensitiveContains(quick)}
                    ForEach(suggestions.prefix(3),id:\.self){name in Button(name){quick=name;quickAdd()}.font(.subheadline)}
                }
                if !searching && !list.items.isEmpty {
                    ScrollView(.horizontal,showsIndicators:false){
                        HStack(spacing:8){
                            categoryChip("All",count:list.items.count)
                            ForEach(visibleCategories,id:\.self){category in categoryChip(category,count:list.items.filter{$0.category==category}.count)}
                        }.padding(.vertical,2)
                    }
                    .listRowInsets(EdgeInsets(top:4,leading:16,bottom:2,trailing:0)).listRowBackground(Color.clear).listRowSeparator(.hidden)
                }
            }
            .environment(\.defaultMinListRowHeight, searching ? 0 : 44)
            if searching && rows.isEmpty {
                ContentUnavailableView("No matching items", systemImage: "magnifyingglass",
                                       description: Text("Try another item, brand or category."))
                    .listRowBackground(Color.clear)
            } else if !rows.isEmpty {
                Section {
                    ForEach(rows){row in
                        VStack(alignment:.leading,spacing:6) {
                            GroceryRow(
                                row: row, readOnly: readOnly, onToggle: { toggle(row) },
                                onEdit: { item = row }, onAlternatives: { alternativesFor = row },
                                onPrice: list.completedAt == nil ? { panel = .budget } : nil
                            )
                            if let itemOffers = offers?.matches.filter({ $0.itemId == row.id && ["matching", "available", "alternative"].contains($0.category) }), !itemOffers.isEmpty {
                                NavigationLink {
                                    ShoppingOffersView(store:store,list:list,itemId:row.id,onUpdate:{list=$0})
                                } label: {
                                    Label(ShoppingOffersSnapshot.badge(itemOffers,selected:row.chosenOffer.flatMap { selected in itemOffers.contains(where: { $0.offer.id == selected.id }) ? selected : nil }),systemImage:"tag")
                                        .font(.caption.weight(.semibold)).foregroundStyle(Color.nexdoBlue)
                                        .padding(.horizontal,10).padding(.vertical,7)
                                        .background(Color.nexdoBlue.opacity(0.08),in:Capsule())
                                }.accessibilityLabel("Offers for \(row.name)")
                            }
                        }.swipeActions {
                            Button("Delete", role: .destructive) { delete(row) }
                                .tint(Color(red: 0.84, green: 0.08, blue: 0.42))
                                .disabled(readOnly)
                        }
                    }
                }
            }
            if !searching && list.items.isEmpty {ContentUnavailableView("Nothing on the list yet",systemImage:"basket",description:Text("Add items above or dictate a few groceries."))}
            if let message=error ?? store.error {Text(message).foregroundStyle(.red);Button("Retry Save"){save(list)}.disabled(readOnly);Button("Discard local edits and reload"){Task{await store.refresh();if let current=store.lists.first(where:{$0.id==list.id}){list=current;error=nil}}}}
        }.listSectionSpacing(10).contentMargins(.top,4,for:.scrollContent).scrollContentBackground(.hidden).background{TodayBackdrop()}
    }
    var body: some View {
        let rows = visibleItems
        ScrollViewReader { proxy in
            itemList(rows)
                .onChange(of: searching ? searchText : nil) { _, query in
                    if query != nil, let first = rows.first { proxy.scrollTo(first.id, anchor: .top) }
                }
        }
            .safeAreaInset(edge: .top, spacing: 0) { if searching { searchBar } }
            .navigationTitle(attachedStoreName.isEmpty ? "Shopping List" : attachedStoreName).navigationBarTitleDisplayMode(.inline)
            .disabled(store.busy)
            .navigationDestination(isPresented:$shortcutEmail){ShoppingEmailView(store:store,list:list)}
            .navigationDestination(isPresented:$shortcutOffers){ShoppingOffersView(store:store,list:list,onUpdate:{list=$0})}
            .safeAreaInset(edge:.bottom,spacing:0){if !searching { shoppingActions }}
            .toolbar{
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 2) {
                        Text(attachedStoreName.isEmpty ? "Shopping List" : attachedStoreName)
                            .font(.headline).lineLimit(1).truncationMode(.tail)
                        if !attachedStoreName.isEmpty, let placeID = list.storePlaceId, openStorePlaceID == placeID {
                            Text("Open Now").font(.caption.weight(.semibold)).foregroundStyle(.green)
                        }
                    }.accessibilityElement(children: .combine)
                }
                if !searching {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            quickAddFocused = false
                            searching = true
                        } label: { Image(systemName: "magnifyingglass") }
                            .accessibilityLabel("Search this list")
                            .accessibilityIdentifier("shopping-search")
                    }
                }
                ToolbarItem(placement:.topBarTrailing){Menu{
                    if owner {
                    Button { sharing = true } label: { Label("Share list", systemImage: "square.and.arrow.up") }
                    Button("List settings"){settings=true}.disabled(readOnly)
                    if showsOffersMenuItem {
                        Button("Offers", systemImage: "tag") { shortcutOffers = true }
                            .accessibilityIdentifier("shopping-shortcut-offers")
                    }
                    Button("Schedule Email"){shortcutEmail=true}.disabled(readOnly).accessibilityIdentifier("shopping-shortcut-email")
                    Button("Complete Shopping"){finish()}.disabled(readOnly || pendingCart).accessibilityIdentifier("shopping-complete-trip")
                    }
                    Button("Copy list"){copy=true}
                    if !readOnly {
                        Button("Select All"){setAllItemsChecked(true)}.disabled(list.remaining == 0)
                        Button("Unselect All"){setAllItemsChecked(false)}.disabled(list.remaining == list.items.count)
                    }
                    if owner{Button("Delete list",role:.destructive){deleting=true}}
                }label:{Image(systemName:"ellipsis")}.accessibilityLabel("List options")}
            }
            .sheet(item:$item){value in
                ShoppingItemEditor(store:store,initial:value,categories:GroceryItem.categoryOptions(list.items),onSave:saveEditedItem)
            }
            .sheet(isPresented:$cameraAdd){
                ShoppingItemEditor(store:store,initial:GroceryItem(name:quick.trimmingCharacters(in:.whitespacesAndNewlines)),launchCamera:true,categories:GroceryItem.categoryOptions(list.items)){updated, draft in
                    quick=""
                    selectedCategory="All"
                    saveEditedItem(updated, draft)
                }
            }
            .sheet(isPresented:$voice){ShoppingVoiceView(store:store){items in var next=list;next.items.append(contentsOf:items);save(next)}}
            .sheet(isPresented:$copy){NewShoppingList(store:store,source:list){list=$0}}
            .task(id:"\(list.revision)-\(offersScenePhase)"){
                guard offersScenePhase == .active else{return}
                repeat {
                    offers = try? await store.api.request("/api/shopping/offers?listId=\(URLQuery.value(list.id))")
                    do{try await Task.sleep(for:.seconds(60))}catch{return}
                } while !Task.isCancelled
            }
            .task(id:"photos-\(list.id)-\(list.revision)-\(list.needsPhotos)"){
                guard list.needsPhotos else{return}
                let id=list.id,photos=await store.loadPhotos(id)
                if list.id == id{list=list.withPhotos(photos)}
            }
            .task(id: "store-hours-\(list.storePlaceId ?? "")-\(offersScenePhase)") {
                openStorePlaceID = nil
                guard offersScenePhase == .active, let placeID = list.storePlaceId, !placeID.isEmpty else { return }
                var components = URLComponents()
                components.queryItems = [URLQueryItem(name: "placeId", value: placeID)]
                repeat {
                    let hours: ShoppingStoreHours? = try? await store.api.request("/api/shopping/stores/hours?\(components.percentEncodedQuery ?? "")")
                    guard !Task.isCancelled else { return }
                    openStorePlaceID = hours?.openNow == true ? placeID : nil
                    do { try await Task.sleep(for: .seconds(60)) } catch { return }
                } while !Task.isCancelled
            }
            .sheet(isPresented:$settings){ShoppingSettings(store:store,initial:list){save($0)}}
            .sheet(isPresented:$sharing){ShoppingShare(store:store,list:list){list=$0}}
            .sheet(isPresented:$recommendations){AskNexdoView(textPage:true,shoppingContext:ShoppingRecommendationContext(listName:list.title,itemNames:list.items.map(\.name)))}
            .sheet(item:$alternativesFor){original in
                ShoppingAlternativesView(store:store,original:original,onReplace:{alternative in await replace(original,with:alternative)},onAdd:{alternative in await add(alternative)},onFavorite:{id in await favorite(original,alternativeID:id)})
                    .presentationDetents([.large]).presentationDragIndicator(.visible)
            }
            .fullScreenCover(item:$completion){summary in
                ShoppingCompletionView(summary:summary,onDone:{completion=nil;dismiss()},onUseAgain:{completion=nil;if list.completedAt != nil{copy=true}})
            }
            .confirmationDialog("Delete this list?",isPresented:$deleting,titleVisibility:.visible){Button("Delete list",role:.destructive){Task{_ = await store.action("delete",list:list,input:[String:String]());if store.error==nil{dismiss()}}}}
            .confirmationDialog("Complete with \(GroceryList.itemCount(list.remaining)) remaining?",isPresented:$completing,titleVisibility:.visible){
                Button("Carry remaining to next trip"){Task{await completeTrip(carry:true)}}
                Button("Complete Shopping"){Task{await completeTrip()}}
            }message:{Text("The unchecked items will remain in your shopping history.")}
    }
    private var shoppingActions:some View {
        HStack(spacing:10){
            Button{if list.completedAt==nil{panel = .cart}else{copy=true}}label:{
                Label(list.completedAt==nil ? "Start shopping":"Copy list",systemImage:"cart.fill")
                    .font(.subheadline.weight(.semibold)).lineLimit(2).minimumScaleFactor(0.78)
                    .foregroundStyle(Color.white).frame(maxWidth:.infinity,minHeight:52)
                    .background(NexdoTheme.gradient,in:RoundedRectangle(cornerRadius:17,style:.continuous))
            }.buttonStyle(.plain).disabled(store.busy)
                .accessibilityIdentifier("shopping-start")
            Button{recommendations=true}label:{
                Label("Recommendations",systemImage:"sparkles")
                    .font(.subheadline.weight(.semibold)).lineLimit(2).minimumScaleFactor(0.78)
                    .foregroundStyle(Color.nexdoActionForeground).frame(maxWidth:.infinity,minHeight:52)
                    .background(Color(uiColor:.secondarySystemGroupedBackground),in:RoundedRectangle(cornerRadius:17,style:.continuous))
                    .overlay(RoundedRectangle(cornerRadius:17,style:.continuous).stroke(Color.nexdoIndigo.opacity(0.22),lineWidth:1))
            }.buttonStyle(.plain).disabled(store.busy)
                .accessibilityIdentifier("shopping-ai-recommendations")
        }.padding(.horizontal,16).padding(.vertical,10)
            .background(.ultraThinMaterial).overlay(alignment:.top){Divider().opacity(0.5)}
    }
    private var showsOffersMenuItem:Bool {
        // Once the snapshot loads, show the menu item for every store: the offers screen itself
        // explains the status for stores and locations the backend does not cover.
        if offers != nil { return true }
        let storeWords = (list.storeName ?? "").lowercased().split { !$0.isLetter && !$0.isNumber }
        return storeWords.contains("costco") || storeWords.contains("safeway")
    }
    private var shoppingShortcuts:some View {
        let layout = shortcutTypeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing:8)) : AnyLayout(HStackLayout(alignment:.top,spacing:8))
        return layout {
            if list.completedAt==nil {
                Button{panel = .again}label:{shortcutCard("Buy again",icon:"arrow.clockwise",color:.nexdoIndigo)}.disabled(readOnly)
                Button{panel = .recipe}label:{shortcutCard("Recipes",icon:"fork.knife",color:.nexdoBlue)}.disabled(readOnly)
                Button{panel = .family}label:{shortcutCard("Family" + (list.members.map{" · "+String($0.filter(\.accepted).count)} ?? ""),icon:"person.2.fill",color:.nexdoBlue)}
            }
        }.buttonStyle(.plain)
    }
    private func shortcutCard(_ title:String,icon:String,color:Color)->some View {
        VStack(alignment:.leading,spacing:6) {
            HStack {
                Image(systemName:icon).font(.system(size:18,weight:.semibold)).foregroundStyle(color)
                    .frame(width:30,height:30).background(color.opacity(0.08),in:RoundedRectangle(cornerRadius:9))
                Spacer(minLength:0)
                Image(systemName:"chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Color.nexdoSecondary)
            }
            Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Color.nexdoInk)
                .lineLimit(shortcutTypeSize.isAccessibilitySize ? nil:1).minimumScaleFactor(0.8)
        }.padding(10).frame(minWidth:0,maxWidth:.infinity,alignment:.leading)
            .background(Color(uiColor:.secondarySystemGroupedBackground),in:RoundedRectangle(cornerRadius:18))
            .accessibilityElement(children:.combine)
    }
    private func setAllItemsChecked(_ checked: Bool) {
        guard !readOnly, !store.busy else { return }
        var next = list
        // Apply to the whole list, including items hidden by a category filter.
        for index in next.items.indices { next.items[index].checked = checked }
        guard next != list else { return }
        save(next)
    }
    private func toggleItem(_ item: GroceryItem) {
        var next = list
        guard let index = next.items.firstIndex(where: { $0.id == item.id }) else { return }
        next.items[index].checked.toggle()
        save(next)
    }
    private func toggle(_ row:GroceryItem) {
        let original=list
        guard original.completedAt == nil,let index=original.items.firstIndex(where:{$0.id==row.id}) else{return}
        // Shown at once, then saved on its own: the rest of the list is neither sent nor fetched.
        list.items[index].checked.toggle()
        let checked=list.items[index].checked
        Task{
            if let revision=await store.check(original,itemID:row.id,checked:checked){list.revision=revision;error=nil}
            else {list=original;error=store.error}
        }
    }
    private func saveEditedItem(_ updated: GroceryItem, _ draft: ShoppingCategoryDraft) {
        var next = list
        draft.apply(updated, to: &next.items)
        if selectedCategory != "All" { selectedCategory = updated.category }
        save(next)
    }
    private func delete(_ row:GroceryItem){var next=list;next.items.removeAll{$0.id==row.id};if selectedCategory != "All" && !next.items.contains(where:{$0.category==selectedCategory}){selectedCategory="All"};save(next)}
    private func persistAlternative(_ next: GroceryList) async -> Bool {
        let saved: GroceryList?
        if list.completedAt != nil {
            var working = next
            working.id = UUID().uuidString; working.completedAt = nil; working.revision = 0
            saved = await store.action("create", input: ShoppingInput(working), idempotencyKey: working.id)
        } else {
            saved = await store.action("save", list: list, input: ShoppingInput(next))
        }
        guard let saved else { return false }
        list = saved; error = nil
        return true
    }
    private func replace(_ original: GroceryItem, with alternative: ShoppingAlternative) async -> Bool {
        guard let next = ShoppingSwap.replacing(original, with: alternative, in: list) else {
            store.error = "This item is no longer in your list."; return false
        }
        return await persistAlternative(next)
    }
    private func add(_ alternative: ShoppingAlternative) async -> Bool {
        guard let next = ShoppingSwap.adding(alternative, to: list) else {
            store.error = "This alternative is already in your cart."; return false
        }
        return await persistAlternative(next)
    }
    private func favorite(_ original: GroceryItem, alternativeID: String?) async -> Bool {
        var next = list
        guard let index = next.items.firstIndex(where: { $0.id == original.id }) else { return false }
        if let alternativeID {
            var favorites = next.items[index].favoriteAlternatives ?? []
            if favorites.contains(alternativeID) { favorites.removeAll { $0 == alternativeID } }
            else { favorites.append(alternativeID) }
            next.items[index].favoriteAlternatives = favorites
        } else { next.items[index].favorite = !(next.items[index].favorite ?? false) }
        return await persistAlternative(next)
    }
    @MainActor private func completeTrip(carry:Bool=false) async {
        let finished=list
        guard let next=await store.action("complete",list:finished,input:["carry":carry]) else{return}
        list=next
        completion=ShoppingCompletionSummary(
            listName:finished.title,
            purchased:finished.items.count-finished.remaining,
            total:finished.items.count,
            remaining:finished.remaining,
            nextListReady:next.completedAt == nil
        )
    }
    private func save(_ next:GroceryList){
        let original=list
        // A logo lookup resolves the persisted store by list ID. Do not expose a
        // draft store identity until the server has saved it.
        if original.storeName == next.storeName && original.storeWebsite == next.storeWebsite &&
            original.storePlaceId == next.storePlaceId && original.storeLogoData == next.storeLogoData {
            list=next
        }
        Task{
            if original.completedAt != nil {
                var working=next;working.id=UUID().uuidString;working.completedAt=nil;working.revision=0
                if let saved=await store.action("create",input:ShoppingInput(working),idempotencyKey:working.id){list=saved;error=nil}
                else {list=original;error=store.error}
            } else if let saved=await store.action("save",list:original,input:ShoppingInput(next)){list=saved;error=nil}
            else {list=original;error=store.error}
        }
    }
    private func quickAdd(){
        let value=quick.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !value.isEmpty else{return}
        parseBusy=true;error=nil
        Task{
            defer{parseBusy=false}
            do{
                let items=try await store.parse(value).filter{!$0.name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty}
                guard !items.isEmpty else{error="No items found. Type an item and try again.";return}
                var next=list;next.items.append(contentsOf:items)
                quick="";save(next)
            }catch{self.error=error.localizedDescription}
        }
    }
    @ViewBuilder private func categoryChip(_ category:String,count:Int)->some View {
        let selected=selectedCategory==category
        Button{selectedCategory=category}label:{
            Text("\(categoryLabel(category)) (\(count))").font(.caption.weight(.semibold))
                .foregroundStyle(selected ? Color.white:Color.nexdoSecondary)
                .padding(.horizontal,13).padding(.vertical,8)
                .background(selected ? Color.nexdoBlue:Color.nexdoIndigo.opacity(0.06),in:Capsule())
        }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected:[])
    }
    private func categoryLabel(_ category:String)->String {
        switch category {case "Dairy & Eggs":return "Dairy";case "Meat & Seafood":return "Meat";default:return category}
    }
}

private struct ShoppingCompletionSummary:Identifiable {
    let id=UUID()
    let listName:String
    let purchased:Int
    let total:Int
    let remaining:Int
    let nextListReady:Bool
}

private struct ShoppingCompletionView: View {
    let summary: ShoppingCompletionSummary
    let onDone: () -> Void
    let onUseAgain: () -> Void
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var typeSize

    private var dark: Bool { scheme == .dark }
    private var canvas: Color { dark ? Color(red: 0.05, green: 0.10, blue: 0.07) : Color(red: 1, green: 0.99, blue: 0.96) }
    private var forest: Color { dark ? Color.mint : Color(red: 0.01, green: 0.23, blue: 0.05) }
    private var card: Color { dark ? Color(uiColor: .secondarySystemBackground) : .white }
    private var caption: Color { dark ? .secondary : Color(red: 0.31, green: 0.34, blue: 0.46) }

    private var reminder: String {
        switch summary.remaining {
        case 0: "Everything on your list is taken care of."
        case 1: "Your 1 remaining item is ready for next time."
        default: "Your \(summary.remaining) remaining items are ready for next time."
        }
    }

    var body: some View {
        GeometryReader { geometry in
            let width = min(geometry.size.width, 560)
            let compact = geometry.size.height < 760
            ScrollView {
                VStack(spacing: 0) {
                    Image("shopping-completion-tree")
                        .resizable()
                        .scaledToFill()
                        .frame(width: width, height: min(width * 0.86, max(150, geometry.size.height * (compact ? 0.35 : 0.41))))
                        .clipped()
                        .opacity(dark ? 0.6 : 1)
                        .overlay(LinearGradient(colors: [.clear, canvas], startPoint: UnitPoint(x: 0.5, y: 0.83), endPoint: .bottom))
                        .accessibilityHidden(true)

                    HStack(spacing: 9) {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityHidden(true)
                        Text(summary.listName).foregroundStyle(forest)
                    }
                    .font(.title2.bold())
                    .padding(.horizontal, 18)
                    .padding(.top, 6)
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel("Shopping complete, \(summary.listName)")

                    Text("ONE LIST. No Paper.")
                        .font(.largeTitle.weight(.heavy))
                        .foregroundStyle(forest)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                        .minimumScaleFactor(0.8)
                        .accessibilityAddTraits(.isHeader)
                        .padding(.horizontal, 12)
                        .padding(.vertical, compact ? 12 : 18)

                    metrics
                    Text(reminder)
                        .font(.title3.weight(.medium))
                        .foregroundStyle(caption)
                        .padding(.horizontal, 38)
                        .padding(.top, compact ? 12 : 20)

                    Spacer(minLength: compact ? 18 : 30)
                    actions
                }
                .multilineTextAlignment(.center)
                .frame(width: width)
                .frame(maxWidth: .infinity, minHeight: geometry.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicators(.hidden)
        }
        .background(canvas.ignoresSafeArea())
        .overlay { MomentConfetti() }
        .ignoresSafeArea(edges: .top)
    }

    private var metrics: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 12)) : AnyLayout(HStackLayout(spacing: 0))
        return layout {
            metric(summary.purchased, "Purchased", "checkmark.circle.fill", .green)
            Divider()
            metric(summary.total, "Total items", "basket.fill", .nexdoBlue)
            Divider()
            metric(summary.remaining, "Saved", "bookmark.fill", dark ? .purple : Color(red: 0.44, green: 0.21, blue: 0.93))
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 16)
        .background(card, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .shadow(color: .black.opacity(0.09), radius: 12, y: 5)
        .padding(.horizontal, 16)
    }

    private func metric(_ value: Int, _ label: String, _ icon: String, _ color: Color) -> some View {
        VStack(spacing: 4) {
            Image(systemName: icon).font(.title).foregroundStyle(color).accessibilityHidden(true)
            Text(String(value)).font(.title.bold()).foregroundStyle(Color.nexdoInk)
            Text(label).font(.subheadline.weight(.medium)).foregroundStyle(caption)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(value) \(label)")
    }

    private var actions: some View {
        let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
        return VStack(spacing: 12) {
            Button(action: onDone) {
                Text("Done")
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 54)
                    .background(Color(red: 0, green: 0.34, blue: 0.07), in: shape)
            }
            .accessibilityIdentifier("shopping-completion-done")
            Button(action: onUseAgain) {
                Label(summary.nextListReady ? "View Next Shopping List" : "Use This List Again", systemImage: "arrow.counterclockwise")
                    .foregroundStyle(forest)
                    .frame(maxWidth: .infinity, minHeight: 54)
                    .background(card, in: shape)
                    .overlay(shape.stroke(.secondary.opacity(0.3)))
            }
            .accessibilityIdentifier("shopping-completion-use-again")
        }
        .font(.title3.bold())
        .buttonStyle(.plain)
        .padding(.horizontal, 16)
        .padding(.bottom, 18)
    }
}

private struct ShoppingStoreSuggestion:Decodable,Sendable,Identifiable {
    let brand: StoreBrandMetadata?
    let website:String?
    let id:String
    let name:String
    let address:String
    let zip:String
    let attributions:[String]
    let distanceKm:Double?
}
struct ShoppingSettings:View {
    @ObservedObject var store:ShoppingStore
    @Environment(\.dismiss) private var dismiss
    @State var initial:GroceryList
    let onSave:(GroceryList)->Void
    @State private var addressLines: ShoppingStoreAddress
    init(store: ShoppingStore, initial: GroceryList, onSave: @escaping (GroceryList) -> Void) {
        self.store = store; self._initial = State(initialValue: initial); self.onSave = onSave
        self._addressLines = State(initialValue: ShoppingStoreAddress(address: initial.storeAddress, zip: initial.storeZip))
    }
    var body:some View{NavigationStack{Form{
        TextField("List name", text: $initial.title).font(.body.bold())
        DatePicker("Planned shopping date", selection: Binding(
            get: { MomentDates.date(initial.date, zone: initial.timeZone) },
            set: { initial.date = MomentDates.day($0, zone: initial.timeZone) }
        ), displayedComponents: .date)
        .environment(\.timeZone, TimeZone(identifier: initial.timeZone) ?? .current)
        Toggle("Repeat weekly",isOn:$initial.weekly)
        Text("Next week’s list is created when you complete this trip.")
        Section {
            NavigationLink {
                ShoppingStoreFinder(store:store,area:initial.storeZip ?? "") { selected in
                    initial.storeLogoData=nil
                    initial.storePlaceId=selected.id
                    initial.storeWebsite=selected.website
                    initial.storeName=selected.name
                    initial.storeAddress=selected.address
                    initial.storeZip=selected.zip
                    addressLines = ShoppingStoreAddress(address: selected.address, zip: selected.zip)
                }
            } label: {Label("Add New Store",systemImage:"plus")}
                .accessibilityIdentifier("shopping-add-store")
            HStack(spacing: 14) {
                TextField("Store name",text:Binding(get:{initial.storeName ?? ""},set:{initial.storeName=$0;initial.storeWebsite=nil;initial.storePlaceId=nil;initial.storeLogoData=nil}))
                ShoppingListLogoEditor(api: store.api, listID: initial.id, storeName: initial.storeName ?? "",
                                       website: initial.storeWebsite, imageData: $initial.storeLogoData,
                                       automaticLookup: store.lists.contains { saved in
                                           saved.id == initial.id && saved.storeName == initial.storeName &&
                                           saved.storeWebsite == initial.storeWebsite && saved.storePlaceId == initial.storePlaceId
                                       })
            }
            TextField("Street address", text: Binding(get: { addressLines.street }, set: { updateAddress(street: $0) }), axis: .vertical)
                .textContentType(.streetAddressLine1).lineLimit(1...3)
            TextField("City, state and ZIP code", text: Binding(get: { addressLines.locality }, set: { updateAddress(locality: $0) }), axis: .vertical)
                .lineLimit(1...2)
            if let url = ShoppingStoreAddress.mapsURL(name: initial.storeName, address: initial.storeAddress, placeID: initial.storePlaceId, directions: true) {
                Link(destination: url) { Label("Directions", systemImage: "arrow.triangle.turn.up.right.diamond") }
            }
            NavigationLink {
                ShoppingStoreHoursView(api: store.api, placeID: initial.storePlaceId, name: initial.storeName ?? "Store", mapsURL: ShoppingStoreAddress.mapsURL(name: initial.storeName, address: initial.storeAddress, placeID: initial.storePlaceId, directions: false))
            } label: { Label("Store Hours", systemImage: "clock") }

        } header: {Text("Store details")} footer: {Text("Used to find offers for your store location. Verified sources are required; some stores are not available yet.")}
    }.navigationTitle("List Settings").toolbar{Button("Save"){onSave(initial);dismiss()}.disabled(initial.title.trimmingCharacters(in:.whitespaces).isEmpty || (!(initial.storeZip ?? "").isEmpty && (initial.storeZip ?? "").range(of:"^[0-9]{5}(-[0-9]{4})?$",options:.regularExpression)==nil))}}}
    private func updateAddress(street: String? = nil, locality: String? = nil) {
        var lines = addressLines
        if let street { lines.street = street }
        if let locality { lines.locality = locality }
        addressLines = lines
        initial.storeAddress = lines.fullAddress
        initial.storeZip = lines.zip
        initial.storePlaceId = nil; initial.storeWebsite = nil
    }
}
private struct ShoppingStoreFinder:View {
    @ObservedObject var store:ShoppingStore
    @Environment(\.dismiss) private var dismiss
    @State var area:String
    let onSelect:(ShoppingStoreSuggestion)->Void
    @State private var name=""
    @State private var suggestions:[ShoppingStoreSuggestion]=[]
    @State private var searchBusy=false
    @State private var searchError:String?
    @State private var latitude:Double?
    @State private var longitude:Double?
    @State private var locationBusy=false
    @State private var locationProvider=WeatherLocationProvider()
    @State private var searchRevision=0
    /// The search key whose request came back, so "no stores" is only said about a finished search.
    @State private var completedKey:String?
    private var searchKey:String { "\(name)|\(area)|\(latitude ?? 0)|\(longitude ?? 0)|\(searchRevision)" }
    var body:some View {
        ScrollView {
            VStack(spacing:14) {
                VStack(spacing:12) {
                    searchField("City or ZIP code",text:$area,icon:"mappin.and.ellipse")
                    searchField("Search by store name",text:$name,icon:"magnifyingglass")
                    Button {Task{await useLocation(requestPermission:true)}} label: {
                        Label(locationBusy ? "Finding your location…":"Use my location",systemImage:"location.fill")
                            .font(.subheadline.weight(.semibold))
                    }.disabled(locationBusy)
                    if latitude != nil && area.isEmpty {Text("Near your current location · Distances are straight-line estimates").font(.caption).foregroundStyle(Color.nexdoSecondary)}
                }.padding(16).background(.regularMaterial,in:RoundedRectangle(cornerRadius:22))
                if searchBusy {ProgressView("Finding stores…").padding()}
                if let searchError {
                    Text(searchError).font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                    Button("Try again"){searchRevision += 1}
                }
                if !searchBusy && searchError == nil && suggestions.isEmpty {
                    if completedKey == searchKey { noStores }
                    else if area.isEmpty && latitude == nil {
                        Label("Enter a city or ZIP code, or use your location to find grocery stores.",systemImage:"storefront")
                            .foregroundStyle(Color.nexdoSecondary).padding()
                    }
                }
                ForEach(suggestions) { suggestion in
                    HStack(alignment:.top,spacing:12) {
                        StoreBrandLogo(api: store.api, listID: "search-" + suggestion.id,
                                       identity: suggestion.name + "|" + (suggestion.website ?? ""),
                                       automaticLookup: false, suppliedBrand: suggestion.brand, size: 48)
                        VStack(alignment:.leading,spacing:5) {
                            Text(suggestion.name).font(.headline).foregroundStyle(Color.nexdoInk)
                            Text(suggestion.address).font(.subheadline).foregroundStyle(Color.nexdoSecondary).fixedSize(horizontal:false,vertical:true)
                            if let distance=suggestion.distanceKm {Text(String(format:"%.2f km",distance)).font(.caption).foregroundStyle(Color.nexdoBlue)}
                            ForEach(suggestion.attributions,id:\.self){Text($0).font(.caption2).foregroundStyle(.secondary)}
                            Button {onSelect(suggestion);dismiss()} label: {
                                Text("Add").font(.subheadline.bold()).foregroundStyle(.white).padding(.horizontal,22).padding(.vertical,9)
                                    .background(NexdoTheme.gradient,in:Capsule())
                            }.buttonStyle(.plain).accessibilityLabel("Add \(suggestion.name), \(suggestion.address)")
                        }.frame(maxWidth:.infinity,alignment:.leading)
                    }.padding(14).frame(maxWidth:.infinity,alignment:.leading)
                        .background(Color(uiColor:.secondarySystemGroupedBackground),in:RoundedRectangle(cornerRadius:20))
                }
                if !suggestions.isEmpty {Text("Google Maps").font(.caption.weight(.medium)).foregroundStyle(Color.nexdoSecondary)}
            }.padding(16)
        }.background{TodayBackdrop()}
            .navigationTitle("Stores Near You").navigationBarTitleDisplayMode(.inline)
            .tint(Color.nexdoIndigo)
            .task {if area.isEmpty {await useLocation(requestPermission:false)}}
            .task(id:searchKey){await findStores()}
    }
    /// A finished search with no stores, including an area the server cannot place (it answers an empty list).
    private var noStores:some View {
        let place=area.trimmingCharacters(in:.whitespacesAndNewlines)
        let named=name.trimmingCharacters(in:.whitespacesAndNewlines)
        return VStack(spacing:10) {
            Image(systemName:"storefront").font(.largeTitle).foregroundStyle(Color.nexdoIndigo)
                .frame(width:72,height:72).background(Color.nexdoIndigo.opacity(0.08),in:Circle())
            Text(place.isEmpty ? "No stores found near you" : "No stores found near \(place)").font(.headline).foregroundStyle(Color.nexdoInk).multilineTextAlignment(.center)
            Text(named.isEmpty ? "Check the city or ZIP code, or try a nearby one." : "Check the city or ZIP code and the store name, or try a nearby area.")
                .font(.subheadline).foregroundStyle(Color.nexdoSecondary).multilineTextAlignment(.center)
        }.padding(20).frame(maxWidth:.infinity)
            .background(Color(uiColor:.secondarySystemGroupedBackground),in:RoundedRectangle(cornerRadius:20))
            .accessibilityElement(children:.combine).accessibilityIdentifier("stores-none-found")
    }
    private func searchField(_ title:String,text:Binding<String>,icon:String)->some View {
        HStack {
            Image(systemName:icon).foregroundStyle(Color.nexdoIndigo)
            TextField(title,text:text).autocorrectionDisabled().submitLabel(.search)
        }.padding(13).background(Color(uiColor:.secondarySystemGroupedBackground),in:RoundedRectangle(cornerRadius:16))
    }
    private func useLocation(requestPermission:Bool) async {
        locationBusy=true;searchError=nil
        defer {locationBusy=false}
        do {
            let coordinate=try await locationProvider.locate(requestPermission:requestPermission)
            guard !Task.isCancelled else{return}
            latitude=coordinate.latitude;longitude=coordinate.longitude;area="";searchRevision += 1
        } catch {if requestPermission {searchError="Location is unavailable. Enter a city or ZIP code, or allow location access in iPhone Settings."}}
    }
    private func findStores() async {
        suggestions=[];searchError=nil;searchBusy=false;completedKey=nil
        let key=searchKey
        let query=name.trimmingCharacters(in:.whitespacesAndNewlines)
        let region=area.trimmingCharacters(in:.whitespacesAndNewlines)
        guard region.count >= 2 || (region.isEmpty && latitude != nil && longitude != nil) else{return}
        do {
            try await Task.sleep(for:.milliseconds(600));try Task.checkCancellation();searchBusy=true
            var body:[String:Any]=["name":query]
            if !region.isEmpty {body["area"]=region}
            else {body["latitude"]=latitude;body["longitude"]=longitude}
            struct Results:Decodable,Sendable {let stores:[ShoppingStoreSuggestion]}
            let result:Results=try await store.api.request("/api/shopping/stores",method:"POST",body:JSONSerialization.data(withJSONObject:body), timeout: 45)
            try Task.checkCancellation();guard key==searchKey else{return}
            suggestions=result.stores;searchBusy=false;completedKey=key
        } catch {
            guard !Task.isCancelled,key==searchKey else{return}
            searchBusy=false;searchError=error.localizedDescription
        }
    }
}
private struct ShoppingShare:View {
    @ObservedObject var store:ShoppingStore
    @State var list:GroceryList
    let onUpdate:(GroceryList)->Void
    @Environment(\.dismiss) private var dismiss
    @State private var url:URL?
    var body:some View{NavigationStack{List{
        Section{Label(list.title,systemImage:"cart.fill");Text(GroceryList.itemCount(list.items.count))}
        Section("Share via Messages, Mail, or another app"){ShareLink(item:list.shareText){Label("Share list as text",systemImage:"square.and.arrow.up")}}
        Section("Scheduled sharing"){NavigationLink("Weekly email to store manager"){ShoppingEmailView(store:store,list:list)}}
        Section("View-only link"){
            if let token = list.shareToken {
                Text(token.hasPrefix("all-")
                     ? "Anyone with this link can view all items, their notes and future edits for this trip. Revoke it at any time."
                     : "Anyone with this link can view checked items and their notes only. Unchecked items are hidden.").font(.caption)
            } else {
                Text("Request a read-only link for all items, notes and future edits for this trip. Check what the link includes before sharing. You can revoke it at any time.").font(.caption)
            }
            if let url {Link("Open read-only link",destination:url);ShareLink(item:url){Label("Share Link",systemImage:"link")};Button("Revoke Link",role:.destructive){Task{if let saved=await store.action("revoke",list:list,input:[String:String]()){list=saved;self.url=nil;onUpdate(saved)}}}.disabled(store.busy)}
            else{Button("Create Share Link"){Task{if let saved=await store.action("share",list:list,input:["scope":"all"]){list=saved;onUpdate(saved);updateURL()}}}.disabled(store.busy)}
        }
        if let error=store.error{Text(error).foregroundStyle(.red)}
    }.navigationTitle("Share List").task{updateURL()}
        // A way out besides swiping the sheet down.
        .toolbar{ToolbarItem(placement:.confirmationAction){Button("Done"){dismiss()}.accessibilityIdentifier("shopping-share-done")}}}}
    private func updateURL() {
        guard let token = list.shareToken else { url = nil; return }
        // Encode the same secret compactly; sharing again never creates a new token.
        let characters = Array(token)
        guard characters.count == 64 else {
            url = store.api.baseURL.appendingPathComponent("shared/shopping/" + token); return
        }
        var bytes = [UInt8]()
        for index in stride(from: 0, to: characters.count, by: 2) {
            guard let byte = UInt8(String(characters[index...index + 1]), radix: 16) else { url = nil; return }
            bytes.append(byte)
        }
        let compact = Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        url = store.api.baseURL.appendingPathComponent("s/" + compact)
    }
}

private struct GroceryRow:View {
    @ScaledMetric(relativeTo: .subheadline) private var nameFontSize: CGFloat = 16.5
    @ScaledMetric(relativeTo: .caption) private var amountFontSize: CGFloat = 13.2
    @ScaledMetric(relativeTo: .caption2) private var notesFontSize: CGFloat = 12.1
    let row:GroceryItem
    let readOnly:Bool
    let onToggle:()->Void
    let onEdit:()->Void
    let onAlternatives:()->Void
    let onPrice: (() -> Void)?

    private var amount: some View {
        Text(row.amountLabel).font(.system(size: amountFontSize)).foregroundStyle(Color.nexdoSecondary)
            .allowsHitTesting(false).accessibilityHidden(true)
    }

    @ViewBuilder private var amountAndPrice: some View {
        if let cents = row.priceCents, let onPrice {
            let price = Button((Double(cents) / 100).formatted(.currency(code: "USD")) + " each", action: onPrice)
                .buttonStyle(.borderless).font(.subheadline)
                .accessibilityHint("Opens Budget & cart")
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 12) { amount; price }
                    .fixedSize(horizontal: true, vertical: false)
                VStack(alignment: .leading, spacing: 3) { amount; price }
            }
        } else {
            amount
        }
    }

    var body:some View {
        let notes = row.listNotes
        HStack(spacing:11) {
            Button(action:onToggle){
                Image(systemName:row.checked ? "checkmark.square.fill":"square")
                    .font(.title3).foregroundStyle(row.checked ? Color.nexdoBlue:Color.nexdoSecondary.opacity(0.65))
            }.buttonStyle(.plain).disabled(readOnly)
                .accessibilityLabel(row.checked ? "Uncheck "+row.name:"Check "+row.name)
            HStack(spacing: 11) {
                GroceryArtwork(item: row).allowsHitTesting(false).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(row.name).font(.system(size: nameFontSize, weight: .semibold))
                        .foregroundStyle(Color.nexdoInk).strikethrough(row.checked)
                        .allowsHitTesting(false).accessibilityHidden(true)
                    amountAndPrice
                    if !notes.isEmpty {
                        Text(notes).font(.system(size: notesFontSize)).foregroundStyle(.secondary).lineLimit(1)
                            .allowsHitTesting(false).accessibilityHidden(true)
                    }
                }
                Spacer(minLength: 4)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background {
                // Keep the whole item editable without nesting the price button in the edit button.
                Button(action: onEdit) { Color.clear.contentShape(Rectangle()) }
                    .buttonStyle(.plain).disabled(readOnly).accessibilityLabel("Edit " + row.name)
                    .accessibilityValue([row.amountLabel, notes].filter { !$0.isEmpty }.joined(separator: ", "))
            }
            if row.supportsFoodAlternatives {
                Button(action:onAlternatives){Image(systemName:"star.fill").font(.body.weight(.semibold)).foregroundStyle(Color.nexdoBlue).frame(width:38,height:38)}
                    .buttonStyle(.plain).disabled(readOnly).accessibilityLabel("Show alternatives for \(row.name)")
            }
        }.padding(.vertical,5)
    }
}

/// Keep grocery artwork in its original colors, independent of button tint.
struct GroceryArtwork:View {
    let item:GroceryItem
    var artworkSize: CGFloat? = nil
    private var words:Set<String> {Set(item.name.lowercased().split{!$0.isLetter}.map(String.init))}
    var asset:String? {
        if !words.isDisjoint(with:["onion","onions"]){return "grocery-onion"}
        if words.contains("milk"){return "grocery-milk"}
        if !words.isDisjoint(with:["mango","mangoes","mangos"]){return "grocery-mango"}
        if !words.isDisjoint(with:["banana","bananas"]){return "grocery-banana"}
        if !words.isDisjoint(with:["tomato","tomatoes"]){return "grocery-tomato"}
        if !words.isDisjoint(with:["egg","eggs"]){return "grocery-eggs"}
        return nil
    }
    private var fallback:String {
        let items:[(Set<String>,String)]=[
            (["apple","apples"],"🍎"),(["spinach","lettuce","kale"],"🥬"),
            (["carrot","carrots"],"🥕"),(["potato","potatoes"],"🥔"),
            (["avocado","avocados"],"🥑"),(["cheese"],"🧀"),(["bread"],"🍞"),
            (["rice"],"🍚"),(["pasta","spaghetti"],"🍝"),(["chicken"],"🍗"),
            (["fish","salmon"],"🐟"),(["coffee"],"☕️"),(["soap"],"🧼")]
        if let match=items.first(where:{!words.isDisjoint(with:$0.0)}){return match.1}
        switch item.category {
        case "Produce":return "🥬"
        case "Dairy & Eggs":return "🥛"
        case "Meat & Seafood":return "🥩"
        case "Bakery":return "🥐"
        case "Pantry":return "🫙"
        case "Frozen":return "🧊"
        case "Drinks":return "🧃"
        case "Household":return "🧺"
        default:return "🛍️"
        }
    }
    var body:some View {
        Group {
            if let encoded=item.imageData,let data=Data(base64Encoded:encoded),let photo=UIImage(data:data){Image(uiImage:photo).resizable().scaledToFill().frame(width:artworkSize ?? 40,height:artworkSize ?? 44).clipShape(RoundedRectangle(cornerRadius:8))}
            else if let asset {Image(asset).renderingMode(.original).resizable().scaledToFit()}
            else {Text(fallback).font(.system(size:(artworkSize ?? 40) * 0.725))}
        }.frame(width:artworkSize ?? 40,height:artworkSize ?? 44).accessibilityHidden(true)
    }
}

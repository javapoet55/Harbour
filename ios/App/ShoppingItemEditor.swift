import SwiftUI
import PhotosUI
import AVFoundation

struct ShoppingItemEditor:View {
    @ObservedObject var store:ShoppingStore
    @Environment(\.dismiss) private var dismiss
    @State var initial:GroceryItem
    var launchCamera=false
    let categories: [String]
    let onSave: (GroceryItem, ShoppingCategoryDraft) -> Void
    @ScaledMetric(relativeTo: .body) private var nameSize: CGFloat = 17 * 1.2
    @State private var categoryDraft = ShoppingCategoryDraft()
    @State private var categoryName = ""
    @State private var renaming: String?
    @State private var editingCategory = false
    @State private var priceInput: String?
    private var price: String {
        priceInput ?? initial.priceCents.map { String(format: "%d.%02d", $0 / 100, $0 % 100) } ?? ""
    }
    private var invalidPrice: Bool { !price.isEmpty && GroceryItem.unitPrice(price) == nil }

    private var categoryRow: some View {
        Menu {
            Picker("Category", selection: $initial.category) {
                ForEach(categoryDraft.choices(categories), id: \.self) { Text($0) }
            }
            Divider()
            Button("Add category", systemImage: "plus") {
                renaming = nil
                categoryName = ""
                editingCategory = true
            }
            Button("Rename category", systemImage: "pencil") {
                renaming = initial.category
                categoryName = initial.category
                editingCategory = true
            }
        } label: {
            HStack {
                Text("Category").foregroundStyle(.primary)
                Spacer()
                Text(initial.category)
                Image(systemName: "chevron.up.chevron.down").font(.caption)
            }
        }
        .alert(renaming == nil ? "Add category" : "Rename category", isPresented: $editingCategory) {
            TextField("Category name", text: $categoryName)
            Button("Cancel", role: .cancel) {}
            Button(renaming == nil ? "Add" : "Rename") {
                if let name = categoryDraft.edit(categoryName, replacing: renaming, defaults: categories) {
                    initial.category = name
                    error = nil
                } else {
                    error = "Choose a unique category name of 1–80 characters. All is reserved."
                }
            }
        } message: {
            Text(renaming == nil ? "Save this item to use the new category." : "Saving will rename this category for every item on this list.")
        }
    }

    @State private var selectedPhoto:PhotosPickerItem?
    @State private var camera=false
    @State private var didLaunchCamera=false
    @State private var cameraDenied=false
    @State private var busy=false
    @State private var error:String?
    @State private var aiConsent=false
    @State private var imageDetails=""
    @State private var recognitionJPEG:Data?
    @State private var showingRecognitionConsent=false
    @State private var recognizing=false
    @State private var pendingPhotoRecognition=false
    @State private var recognitionNotice:String?
    @State private var imageExpanded=false
    @State private var previewPhoto:ShoppingPhotoPreviewImage?
    @State private var generation=UUID()
    private var loadedPhoto: String? {
        guard initial.imageData == nil, let ref = initial.imageRef else { return nil }
        return store.lists.lazy.compactMap { list in
            list.items.first(where: { $0.id == ref })?.imageData
        }.first
    }
    private var photo:UIImage? {
        guard let value=initial.imageData,let data=Data(base64Encoded:value) else{return nil}
        return UIImage(data:data)
    }
    var body:some View {
        NavigationStack {
            Form {
                if let recognitionNotice {Text(recognitionNotice).font(.caption).foregroundStyle(.secondary)}
                if let error {Text(error).foregroundStyle(.red)}
                Section {
                    TextField("Item name",text:$initial.name)
                        .font(.system(size: nameSize, weight: .bold))
                        .textInputAutocapitalization(.sentences)
                        .foregroundStyle(Color.nexdoBlue)
                    categoryRow
                    HStack{Text("Quantity");TextField("1",text:$initial.quantity).multilineTextAlignment(.trailing).keyboardType(.decimalPad)}
                    TextField("Size, e.g. 1 gallon or 500 g",text:$initial.size)
                    HStack {
                        Text("Unit price ($)")
                        TextField("Optional", text: Binding(get: { price }, set: { priceInput = $0 }))
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing)
                            .accessibilityLabel("Unit price in dollars")
                            .accessibilityIdentifier("shopping.item.price")
                    }
                    if invalidPrice {
                        Text("Enter $0–$999,999.99 with up to two decimal places and no grouping separators.")
                            .font(.caption).foregroundStyle(.red)
                    }
                    TextField("Brand",text:Binding(get:{initial.brand ?? ""},set:{initial.brand=$0.isEmpty ? nil : $0}))
                        .foregroundStyle(Color.nexdoBlue)
                        .accessibilityIdentifier("shopping.item.brand")
                    TextField("+ Add Notes",text:$initial.notes,axis:.vertical)
                        .accessibilityLabel("Notes")
                }
                Section {
                    DisclosureGroup("Item Image",isExpanded:$imageExpanded) {
                        if photo != nil {
                            Button("Remove Image",role:.destructive){initial.imageData=nil;recognitionJPEG=nil;recognitionNotice=nil;error=nil}
                            Button("Fill details from photo with AI"){requestRecognition()}
                                .accessibilityIdentifier("shopping.photo.identify")
                        }else {
                            Label("Attach a photo or create an illustration",systemImage:"photo.badge.plus")
                                .foregroundStyle(.secondary)
                        }
                        PhotosPicker(selection:$selectedPhoto,matching:.images,preferredItemEncoding:.compatible){Label("Choose from Photos",systemImage:"photo.on.rectangle")}
                        Button{Task{await openCamera()}}label:{Label("Take a Picture",systemImage:"camera")}
                            .disabled(!UIImagePickerController.isSourceTypeAvailable(.camera))
                        if !UIImagePickerController.isSourceTypeAvailable(.camera){Text("Camera is available on a supported device.").font(.caption).foregroundStyle(.secondary)}
                        TextField("Describe the image (optional)",text:$imageDetails,axis:.vertical)
                        Toggle("Allow AI image generation",isOn:$aiConsent)
                            .accessibilityHint("Shares the item name, brand and image description with OpenAI.")
                        Button{Task{await generate()}}label:{Label("Generate with AI",systemImage:"sparkles")}
                            .disabled(!aiConsent || initial.name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                    }
                    if let photo {
                        Button { previewPhoto=ShoppingPhotoPreviewImage(image:photo) } label: {
                            Image(uiImage:photo).resizable().scaledToFit().frame(maxWidth:.infinity,maxHeight:200)
                                .contentShape(Rectangle())
                        }.buttonStyle(.plain)
                            .accessibilityLabel("Enlarge item image")
                            .accessibilityHint("Opens a full-screen photo with zoom controls")
                            .accessibilityIdentifier("shopping.photo.preview")
                    } else {
                        GroceryArtwork(item: initial, artworkSize: 128)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                    }
                }.disabled(busy)
            }
            .disabled(busy)
            .overlay {
                if busy {
                    ZStack {
                        Color.black.opacity(0.08)
                        VStack(spacing:16) {
                            ProgressView().controlSize(.large).tint(.nexdoIndigo)
                            Text(recognizing ? "Identifying item…" : "I’m working…").font(.headline).foregroundStyle(Color.nexdoInk)
                        }
                        .padding(28)
                        .background(.regularMaterial,in:RoundedRectangle(cornerRadius:24))
                        .accessibilityElement(children:.combine)
                        .accessibilityIdentifier("shopping.item.working")
                    }
                    .frame(maxWidth:.infinity,maxHeight:.infinity)
                }
            }
            .navigationTitle(launchCamera ? "Add Item" : "Edit Item")
            .toolbar {
                ToolbarItem(placement:.cancellationAction){Button("Cancel"){generation=UUID();dismiss()}}
                ToolbarItem(placement:.confirmationAction){Button("Save"){
                    var updated = initial
                    updated.priceCents = GroceryItem.unitPrice(price)
                    onSave(updated, categoryDraft)
                    dismiss()
                }.disabled(busy || invalidPrice || initial.name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)}
            }
            .fullScreenCover(isPresented:$camera,onDismiss:{
                if pendingPhotoRecognition{pendingPhotoRecognition=false;requestRecognition()}
            }){ShoppingCamera{image in
                camera=false
                if let image{pendingPhotoRecognition=attach(image);imageExpanded=true}
                else if launchCamera && initial.imageData == nil{dismiss()}
            }.ignoresSafeArea()}
            .fullScreenCover(item:$previewPhoto) { ShoppingPhotoPreview(image:$0.image) }
            // Capitalize once when the editor opens; rewriting on every keystroke fights typing.
            .onAppear { capitalizeItemName() }
            .onChange(of: loadedPhoto, initial: true) { _, data in
                if let data, initial.imageRef != nil, initial.imageData == nil { initial.attach(data) }
            }
            .task {
                guard launchCamera && !didLaunchCamera else{return}
                didLaunchCamera=true;imageExpanded=true
                await openCamera()
            }
            .alert("Identify this photo with AI?",isPresented:$showingRecognitionConsent){
                Button("Fill Details"){Task{await identify()}}
                Button("Enter Manually",role:.cancel){}
            }message:{Text("Your iPhone reads the photo. Send detected text and object labels, not the image, to OpenAI to suggest missing details. Review before saving.")}
            .alert("Camera access is off",isPresented:$cameraDenied){
                Button("Open Settings"){if let url=URL(string:UIApplication.openSettingsURLString){UIApplication.shared.open(url)}}
                Button("Cancel",role:.cancel){}
            }message:{Text("Allow camera access in Settings to take an item photo. You can also choose a photo from your library.")}
            .onChange(of:selectedPhoto){_,value in Task{
                guard let value else{return};busy=true;error=nil
                let run=UUID();generation=run
                defer{if generation==run{busy=false}}
                do{
                    guard let data=try await value.loadTransferable(type:Data.self),let image=UIImage(data:data) else{throw APIError.invalidResponse}
                    guard generation==run else{return}
                    if attach(image){requestRecognition()}
                }
                catch{if generation==run{self.error="Could not open that photo. Choose another image."}}
            }}
            .onDisappear{generation=UUID()}
        }.tint(.nexdoIndigo)
    }
    private func capitalizeItemName() {
        guard let index=initial.name.firstIndex(where: { $0.isLetter }) else { return }
        let next=initial.name.index(after:index)
        let capitalized=String(initial.name[..<index])+String(initial.name[index]).uppercased()+String(initial.name[next...])
        if initial.name != capitalized { initial.name=capitalized }
    }
    @discardableResult private func attach(_ image:UIImage)->Bool{
        recognitionNotice=nil
        let rendered = resized(image, maxEdge: 480)
        for quality in [0.8,0.6,0.4,0.2] {
            if let data=rendered.jpegData(compressionQuality:quality),data.count<=67000 {
                initial.imageData=data.base64EncodedString()
                // Keep a sharper copy for local label reading only, never in the saved item.
                recognitionJPEG=resized(image, maxEdge: 1440).jpegData(compressionQuality:0.85)
                error=nil
                return true
            }
        }
        error="This image is too detailed. Choose a simpler or cropped photo."
        return false
    }
    private func resized(_ image:UIImage, maxEdge:CGFloat) -> UIImage {
        // Redraw to normalize orientation and strip camera location/EXIF metadata.
        let ratio=min(1,maxEdge/max(image.size.width,image.size.height))
        let size=CGSize(width:max(1,image.size.width*ratio),height:max(1,image.size.height*ratio))
        let format=UIGraphicsImageRendererFormat();format.scale=1;format.opaque=true
        return UIGraphicsImageRenderer(size:size,format:format).image{context in
            UIColor.white.setFill();context.fill(CGRect(origin:.zero,size:size));image.draw(in:CGRect(origin:.zero,size:size))
        }
    }
    private func requestRecognition(){
        guard initial.imageData != nil else{return}
        showingRecognitionConsent=true
    }
    @MainActor private func identify() async {
        guard !busy, let imageData=initial.imageData,
              let jpeg = recognitionJPEG ?? Data(base64Encoded:imageData) else{return}
        busy=true;recognizing=true;error=nil;recognitionNotice=nil
        let run=UUID();generation=run
        defer{if generation==run{busy=false;recognizing=false}}
        do {
            let observations = try await ShoppingPhotoReader.read(jpeg)
            guard generation==run,initial.imageData==imageData else{return}
            let result:ShoppingPhotoDetails = try await store.api.request(
                "/api/shopping/recognize", method:"POST",
                body:JSONEncoder().encode(observations), timeout:40)
            guard generation==run,initial.imageData==imageData else{return}
            let changed = initial.fillMissingDetails(from: result)
            recognitionNotice = changed
                ? "AI filled missing details. Check the item and quantity before saving."
                : "No new details found. Your entries are unchanged."
        }catch{
            guard generation==run else{return}
            self.error = ShoppingPhotoDetails.failureMessage(error)
        }
    }
    private func openCamera() async {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else{
            error="Camera is unavailable on this device. Choose a photo from your library instead.";return
        }
        guard await AVCaptureDevice.requestAccess(for:.video) else{cameraDenied=true;return}
        camera=true
    }
    private func generate() async {
        busy=true;error=nil;let run=UUID();generation=run
        defer{if generation==run{busy=false}}
        do {
            struct Result:Decodable,Sendable{let data:String}
            struct Input:Encodable{let name:String;let brand:String?;let details:String;let consent:Bool}
            let response:Result=try await store.api.request("/api/shopping/image",method:"POST",body:JSONEncoder().encode(Input(name:initial.name,brand:initial.brand,details:imageDetails,consent:aiConsent)),timeout:150)
            guard generation==run else{return}
            guard let data=Data(base64Encoded:response.data),let image=UIImage(data:data) else{throw APIError.invalidResponse}
            if data.count <= 67000, data.starts(with: [0xff, 0xd8, 0xff]), max(image.size.width,image.size.height) <= 480 {
                initial.imageData = response.data
                recognitionJPEG = nil
            } else if !attach(image) {
                return
            }
            imageExpanded = false
            recognitionNotice = "Image ready. Tap Save to keep it with this item."
        }catch{if generation==run{self.error=error.localizedDescription}}
    }
}
private struct ShoppingCamera:UIViewControllerRepresentable {
    let onFinish:(UIImage?)->Void
    func makeCoordinator()->Coordinator{Coordinator(onFinish:onFinish)}
    func makeUIViewController(context:Context)->UIImagePickerController{
        let picker=UIImagePickerController();picker.sourceType = .camera;picker.delegate=context.coordinator;return picker
    }
    func updateUIViewController(_ controller:UIImagePickerController,context:Context){}
    final class Coordinator:NSObject,UIImagePickerControllerDelegate,UINavigationControllerDelegate {
        let onFinish:(UIImage?)->Void
        init(onFinish:@escaping(UIImage?)->Void){self.onFinish=onFinish}
        func imagePickerControllerDidCancel(_ picker:UIImagePickerController){onFinish(nil)}
        func imagePickerController(_ picker:UIImagePickerController,didFinishPickingMediaWithInfo info:[UIImagePickerController.InfoKey:Any]){onFinish(info[.originalImage] as? UIImage)}
    }
}

private struct ShoppingPhotoPreviewImage:Identifiable {
    let id=UUID()
    let image:UIImage
}

private struct ShoppingPhotoPreview:View {
    let image:UIImage
    @Environment(\.dismiss) private var dismiss
    @State private var scale:CGFloat=1
    @State private var gestureStartScale:CGFloat=1
    var body:some View {
        NavigationStack {
            GeometryReader { geometry in
                ScrollView([.horizontal,.vertical]) {
                    Image(uiImage:image).resizable().scaledToFit()
                        .frame(width:geometry.size.width*scale,height:geometry.size.height*scale)
                        .accessibilityLabel("Item photo")
                        .gesture(MagnifyGesture()
                            .onChanged { scale=min(5,max(1,gestureStartScale*$0.magnification)) }
                            .onEnded { _ in gestureStartScale=scale })
                        .onTapGesture(count:2) { setZoom(scale>1 ? 1 : 2.5) }
                }.scrollIndicators(.hidden)
            }.background(Color.black)
                .navigationTitle("Item Image").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement:.cancellationAction) {
                        Button("Done") { dismiss() }.accessibilityIdentifier("shopping.photo.preview.done")
                    }
                    ToolbarItemGroup(placement:.primaryAction) {
                        Button { setZoom(scale-1) } label: { Image(systemName:"minus.magnifyingglass") }
                            .accessibilityLabel("Zoom out").disabled(scale<=1)
                        Button { setZoom(scale+1) } label: { Image(systemName:"plus.magnifyingglass") }
                            .accessibilityLabel("Zoom in").disabled(scale>=5)
                    }
                }
        }.tint(.nexdoBlue)
    }
    private func setZoom(_ value:CGFloat) { scale=min(5,max(1,value));gestureStartScale=scale }
}

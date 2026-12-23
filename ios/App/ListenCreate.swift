import SwiftUI
import UniformTypeIdentifiers

struct ListenCreate: View {
  @ObservedObject var store: ListenStore
  @Environment(\.colorScheme) private var scheme
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var picking = false
  @State private var editingFocus = false
  @State private var showPrivacy = false
  @FocusState private var focusActive: Bool

  private let durations = ["2", "5", "10"]
  private let otherFormats = ["Executive briefing", "Deep dive"]
  private var accent: Color {
    scheme == .dark
      ? Color(red: 0.78, green: 0.68, blue: 1)
      : Color(red: 0.35, green: 0.06, blue: 0.67)
  }
  private var surface: Color { Color(uiColor: .secondarySystemGroupedBackground) }
  private var formatLabel: String {
    switch store.upload.format {
    case "Two-host podcast": "Two hosts"
    case "Single narrator": "Solo"
    default: store.upload.format
    }
  }
  private var layout: AnyLayout {
    typeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
      : AnyLayout(HStackLayout(spacing: 10))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      hero
      VStack(alignment: .leading, spacing: 0) {
        source
        formats
      }
      duration
      layout {
        option("Language", $store.upload.language, Array(ListenCatalog.languages.dropFirst()))
        option("Depth", $store.upload.depth, ["Simple", "Balanced", "Expert"])
      }
      focus
      Divider()
      footer
    }
    .tint(accent)
    .disabled(store.busy != nil)
    .fileImporter(isPresented: $picking, allowedContentTypes: [.pdf]) { result in
      do {
        let url = try result.get()
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        guard let data = try handle.read(upToCount: 4_194_305), data.count <= 4_194_304 else {
          throw APIError.server(400, "Select a PDF up to 4 MB.")
        }
        store.upload.pdf = data
        store.pdfName = url.lastPathComponent
      } catch { store.message = error.localizedDescription }
    }
  }

  private var hero: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text("Podcast studio").font(.title.bold()).accessibilityAddTraits(.isHeader)
      Text("\(store.upload.minutes) min · \(formatLabel)")
        .font(.subheadline.weight(.medium)).accessibilityIdentifier("studio.summary")
    }
    .foregroundStyle(.white)
    .padding(18)
    .frame(maxWidth: .infinity, minHeight: 100, alignment: .leading)
    .background {
      ZStack {
        LinearGradient(colors: [Color(red: 0.12, green: 0.03, blue: 0.28),
                                Color(red: 0.37, green: 0.04, blue: 0.63)],
                       startPoint: .topLeading, endPoint: .bottomTrailing)
        StudioRibbon().opacity(typeSize.isAccessibilitySize ? 0.18 : 1)
      }
    }
    .clipShape(RoundedRectangle(cornerRadius: 18))
  }

  @ViewBuilder private var source: some View {
    if let name = store.pdfName {
      HStack {
        Image(systemName: "doc.fill").foregroundStyle(accent)
        Text(name).lineLimit(2).truncationMode(.middle)
        Spacer()
        Button {
          store.pdfName = nil
          store.upload.pdf = nil
        } label: {
          Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44)
        }.accessibilityLabel("Remove " + name)
      }.padding(.leading, 14).background(surface, in: RoundedRectangle(cornerRadius: 12))
    } else {
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: 8) {
          Image(systemName: "link").foregroundStyle(accent)
          TextField("Public article URL", text: $store.upload.url)
            .keyboardType(.URL).textInputAutocapitalization(.never)
            .autocorrectionDisabled().submitLabel(.done)
            .accessibilityIdentifier("studio.url")
          if !store.upload.url.isEmpty {
            Button { store.upload.url = "" } label: {
              Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                .frame(width: 44, height: 44)
            }.accessibilityLabel("Clear article URL")
          }
        }
        .padding(.leading, 14).frame(minHeight: 46)
        .background(surface, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(.secondary.opacity(0.25)))
        Button("Choose PDF · up to 4 MB", systemImage: "doc") { picking = true }
          .font(.subheadline.weight(.medium)).frame(minHeight: 44)
          .accessibilityIdentifier("studio.pdf")
      }
    }
  }

  private var formats: some View {
    VStack(alignment: .leading, spacing: 6) {
      layout {
        Text("Format").font(.headline)
        if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
        Menu {
          ForEach(otherFormats, id: \.self) { value in
            Button {
              store.upload.format = value
            } label: {
              if value == store.upload.format { Label(value, systemImage: "checkmark") }
              else { Text(value) }
            }
          }
        } label: {
          let selected = otherFormats.contains(store.upload.format)
          HStack(spacing: 5) {
            if selected { Image(systemName: "checkmark.circle.fill") }
            Text(selected ? formatLabel : "More formats")
            Image(systemName: "chevron.down").font(.caption.bold())
          }.font(.subheadline.weight(.medium)).frame(minHeight: 44)
        }.accessibilityIdentifier("studio.moreFormats")
      }
      layout {
        formatCard("Two-host podcast", "Two hosts", "person.2.fill")
        formatCard("Single narrator", "Solo", "mic.fill")
      }
    }
  }

  private func formatCard(_ value: String, _ title: String, _ icon: String) -> some View {
    let selected = store.upload.format == value
    return Button {
      store.upload.format = value
    } label: {
      HStack(spacing: 6) {
        Image(systemName: icon).foregroundStyle(accent)
        Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
        if selected { Image(systemName: "checkmark.circle.fill").foregroundStyle(accent) }
      }
      .padding(8).frame(maxWidth: .infinity, minHeight: 52)
      .background(selected ? accent.opacity(0.10) : surface, in: RoundedRectangle(cornerRadius: 12))
      .overlay {
        RoundedRectangle(cornerRadius: 12)
          .stroke(selected ? accent : Color.secondary.opacity(0.3), lineWidth: selected ? 2 : 1)
      }
    }
    .buttonStyle(.plain)
    .accessibilityLabel(value)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  // Slider positions are indices: the API accepts only 2, 5, or 10 minutes.
  private var duration: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text("Duration").font(.headline)
      HStack(spacing: 14) {
        Slider(value: Binding(
          get: { Double(durations.firstIndex(of: store.upload.minutes) ?? 1) },
          set: { store.upload.minutes = durations[Int($0.rounded())] }
        ), in: 0...Double(durations.count - 1), step: 1)
        .accessibilityLabel("Duration")
        .accessibilityValue("\(store.upload.minutes) minutes")
        .accessibilityIdentifier("studio.duration")
        Text("\(store.upload.minutes) min").font(.subheadline.bold()).monospacedDigit()
          .padding(.horizontal, 10).padding(.vertical, 6)
          .background(accent.opacity(0.1), in: RoundedRectangle(cornerRadius: 9))
          .accessibilityHidden(true)
      }.frame(minHeight: 44)
    }
  }

  private func option(_ title: String, _ selection: Binding<String>, _ values: [String]) -> some View {
    VStack(alignment: .leading, spacing: 5) {
      Text(title).font(.subheadline).foregroundStyle(.secondary)
      Menu {
        Picker(title, selection: selection) {
          ForEach(values, id: \.self) { Text($0).tag($0) }
        }
      } label: {
        HStack {
          Text(selection.wrappedValue).foregroundStyle(Color.primary)
          Spacer(minLength: 4)
          Image(systemName: "chevron.down").font(.caption.bold())
        }
        .padding(.horizontal, 12).frame(maxWidth: .infinity, minHeight: 44)
        .background(surface, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(.secondary.opacity(0.25)))
      }
      .accessibilityLabel(title).accessibilityValue(selection.wrappedValue)
    }
  }

  @ViewBuilder private var focus: some View {
    if editingFocus || !store.upload.focus.isEmpty {
      VStack(alignment: .leading, spacing: 4) {
        HStack {
          Text("Optional focus").font(.headline)
          Spacer()
          Button("Remove") {
            focusActive = false
            store.upload.focus = ""
            editingFocus = false
          }.frame(minHeight: 44)
        }
        TextField("What should the episode cover?", text: $store.upload.focus, axis: .vertical)
          .focused($focusActive).lineLimit(2...5)
          .padding(12).background(surface, in: RoundedRectangle(cornerRadius: 12))
        if store.upload.focus.count > 300 {
          Text("Shorten your focus to 300 characters or fewer.")
            .font(.footnote).foregroundStyle(.red)
        }
      }
    } else {
      Button("Add a focus", systemImage: "plus.circle") {
        editingFocus = true
        focusActive = true
      }.frame(minHeight: 44)
    }
  }

  private var footer: some View {
    VStack(spacing: 6) {
      Button {
        showPrivacy.toggle()
      } label: {
        HStack(spacing: 5) {
          Image(systemName: "checkmark.shield")
          Text("Text sent to OpenAI · Privacy details")
          Image(systemName: showPrivacy ? "chevron.up" : "chevron.down").font(.caption)
        }.font(.footnote.weight(.medium)).frame(minHeight: 44)
      }
      .accessibilityValue(showPrivacy ? "Expanded" : "Collapsed")
      .accessibilityIdentifier("studio.privacy")
      if showPrivacy {
        Text("NexDo uploads your PDF or retrieves the article and sends extracted text to OpenAI. Your account stores the transcript and audio.")
          .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      }
      Text("Uses voice minutes · Up to 3 podcasts per day")
        .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
      Button {
        store.create()
      } label: {
        Label("Generate podcast", systemImage: "waveform")
          .font(.headline).frame(maxWidth: .infinity, minHeight: 34)
      }
      .buttonStyle(.borderedProminent)
      .tint(Color(red: 0.36, green: 0.06, blue: 0.69))
      .buttonBorderShape(.roundedRectangle(radius: 14))
      .disabled(store.upload.focus.count > 300 ||
        (store.pdfName == nil && store.upload.url.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
      .accessibilityIdentifier("studio.generate")
    }
  }
}

/// Decorative vector waves keep the banner sharp without a bundled image or animation timer.
private struct StudioRibbon: View {
  var body: some View {
    Canvas { context, size in
      let w = size.width
      let h = size.height
      let ink = GraphicsContext.Shading.linearGradient(
        Gradient(colors: [.clear, .purple, .pink, .white, .purple]),
        startPoint: CGPoint(x: w * 0.38, y: 0), endPoint: CGPoint(x: w, y: 0))
      for index in 0...24 {
        let phase = CGFloat(index) / 24
        var line = Path()
        line.move(to: CGPoint(x: 0.38 * w, y: h))
        line.addCurve(to: CGPoint(x: 0.73 * w, y: (0.62 + 0.20 * phase) * h),
                      control1: CGPoint(x: 0.52 * w, y: (1.15 - 0.35 * phase) * h),
                      control2: CGPoint(x: 0.56 * w, y: (0.40 + 0.55 * phase) * h))
        line.addCurve(to: CGPoint(x: 1.06 * w, y: (0.67 - 0.42 * phase) * h),
                      control1: CGPoint(x: 0.86 * w, y: (0.81 - 1.15 * phase) * h),
                      control2: CGPoint(x: 0.88 * w, y: (0.02 + 0.96 * phase) * h))
        context.opacity = index == 24 ? 0.95 : 0.24
        context.stroke(line, with: ink, lineWidth: 1.2)
      }
    }.accessibilityHidden(true)
  }
}

import SwiftUI
import WebKit

struct BloombergLiveView: View {
  let player: ListenPlayer
  @Environment(\.scenePhase) private var phase
  @State private var open = false
  @State private var document: String?
  @State private var failed = false

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Label("Bloomberg Live", systemImage: "tv").font(.headline)
        Spacer()
        Button(open ? "Close" : "Watch") {
          if !open && player.playing { player.pause() }
          open.toggle()
        }.buttonStyle(.borderedProminent).accessibilityIdentifier("listen.bloomberg.toggle")
      }
      if open {
        if failed {
          Text("Live playback unavailable. Try YouTube.").font(.subheadline)
        } else if let document {
          TelevisionPlayer(html: document)
            .aspectRatio(16 / 9, contentMode: .fit)
            .frame(maxWidth: .infinity, minHeight: 210)
        } else {
          ProgressView("Checking live coverage…")
        }
      }
      Link("Bloomberg Television on YouTube ↗", destination: URL(string: "https://www.youtube.com/channel/UCIALMKvObZNtJ6AmdCLP7Lg/live")!)
        .font(.subheadline)
    }
    .padding(14).background(Color.indigo.opacity(0.09), in: RoundedRectangle(cornerRadius: 18))
    .task(id: open) {
      document = nil
      failed = false
      guard open else { return }
      do {
        let url = AppEnvironment.web("/api/listen/bloomberg")
        var request = URLRequest(url: url, timeoutInterval: 35)
        request.httpShouldHandleCookies = false
        let (data, response) = try await URLSession.shared.data(for: request)
        guard response.url == url, response.mimeType == "text/html",
              (response as? HTTPURLResponse)?.statusCode == 200,
              let html = String(data: data, encoding: .utf8) else { throw URLError(.badServerResponse) }
        try Task.checkCancellation()
        document = html
      } catch {
        if !Task.isCancelled { failed = true }
      }
    }
    .onChange(of: phase) { _, value in if value == .background { open = false } }
    .onDisappear { open = false }
  }
}

private struct TelevisionPlayer: UIViewRepresentable {
  let html: String

  func makeUIView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.allowsInlineMediaPlayback = true
    config.allowsPictureInPictureMediaPlayback = false
    let view = WKWebView(frame: .zero, configuration: config)
    view.scrollView.isScrollEnabled = false
    let appID = Bundle.main.bundleIdentifier ?? "com.pinslots.nexdo"
    view.loadHTMLString(html, baseURL: URL(string: "https://" + appID.lowercased() + "/"))
    return view
  }

  func updateUIView(_ view: WKWebView, context: Context) {}

  static func dismantleUIView(_ view: WKWebView, coordinator: ()) {
    view.pauseAllMediaPlayback()
    view.stopLoading()
  }
}

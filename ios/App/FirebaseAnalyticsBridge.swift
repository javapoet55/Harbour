import QuartzCore
import FirebaseCore
import FirebaseAnalytics
import WebKit
import OSLog

@MainActor enum NexdoAnalytics {
    static func configureIfAvailable() {
        guard FirebaseApp.app() == nil else { return }
        guard let path = Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist"),
              let options = FirebaseOptions(contentsOfFile: path),
              options.bundleID == Bundle.main.bundleIdentifier else {
            Logger(subsystem: "com.pinslots.nexdo", category: "analytics").notice("Firebase inactive: add the matching GoogleService-Info.plist to the app target.")
            return
        }
        FirebaseApp.configure(options: options)
    }
    static func logEvent(_ name: String, parameters: [String: Any]?) {
        guard FirebaseApp.app() != nil else { return }
        Analytics.logEvent(name, parameters: parameters)
    }
}

/// A controller retains this handler, not the view/controller that owns the web view.
/// Use a fresh configuration so registration cannot replace another handler.
@MainActor final class FirebaseAnalyticsBridge: NSObject, WKScriptMessageHandler {
    private let trustedOrigin: URL
    init(trustedOrigin: URL) { self.trustedOrigin = trustedOrigin }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.name == "firebase", message.frameInfo.isMainFrame,
              trustedOrigin.scheme == "https", origin.protocol == "https",
              origin.host == trustedOrigin.host,
              (origin.port == 0 ? 443 : origin.port) == (trustedOrigin.port ?? 443),
              let event = FirebaseBridgeEvent(body: message.body) else { return }
        NexdoAnalytics.logEvent(event.name, parameters: event.parameters)
    }

    /// Retained by WKUserContentController for exactly the lifetime of this web view.
    static func makeWebView(trustedOrigin: URL) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(FirebaseAnalyticsBridge(trustedOrigin: trustedOrigin), name: "firebase")
        return WKWebView(frame: .zero, configuration: configuration)
    }
}

/// Only frame timings and aggregate counts. Firebase attaches the app version.
@MainActor final class AppPerformance: NSObject {
    private static var launch = 0.0
    private static var foreground: Double?
    private static var recorded = Set<String>()
    private static let logger = Logger(subsystem: "com.pinslots.nexdo", category: "performance")
    private let metric: String
    private let startTime: Double

    private init(_ metric: String, since: Double) {
        self.metric = metric
        startTime = since
        super.init()
        // The run loop retains the target until the first display callback.
        CADisplayLink(target: self, selector: #selector(frame(_:))).add(to: .main, forMode: .common)
    }

    static func start() {
        launch = ProcessInfo.processInfo.systemUptime
        foreground = launch
    }

    static func first(_ name: String) {
        guard recorded.insert(name).inserted else { return }
        _ = AppPerformance(name, since: launch)
    }

    static func selected(_ tab: NexdoTab) {
        _ = AppPerformance("tab_" + tab.rawValue, since: ProcessInfo.processInfo.systemUptime)
    }

    @objc private func frame(_ link: CADisplayLink) {
        link.invalidate()
        let ms = Int((ProcessInfo.processInfo.systemUptime - startTime) * 1000)
        Self.logger.info("\(self.metric, privacy: .public) \(ms) ms")
        NexdoAnalytics.logEvent("nexdo_frame", parameters: ["screen": metric, "elapsed_ms": ms])
    }

    static func resume() {
        if foreground == nil { foreground = ProcessInfo.processInfo.systemUptime }
    }

    static func background(_ model: AppModel) {
        guard let start = foreground else { return }
        foreground = nil
        let seconds = max(1, Int(ProcessInfo.processInfo.systemUptime - start))
        let refreshes = model.takeScheduleReads()
        Task {
            let requests = await model.momentAPI.takeRequestCount()
            logger.info("Foreground \(seconds)s, \(requests) requests, \(refreshes) agenda refreshes")
            NexdoAnalytics.logEvent("nexdo_foreground", parameters: [
                "requests": requests, "agenda_refreshes": refreshes, "seconds": seconds
            ])
        }
    }
}

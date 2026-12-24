#if DEBUG
import SwiftUI

// Run the account flow with an isolated session. Never load credentials or send a real report.
struct AccountTestHost: View {
    @StateObject private var model: AppModel
    @State private var showing = true
    init() {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [AccountFixture.self]
        let model = AppModel(api: try! APIClient(baseURL: URL(string: "https://settings.invalid")!, configuration: config))
        model.profile = try! JSONDecoder().decode(Profile.self, from: AccountFixture.profile)
        _model = StateObject(wrappedValue: model)
    }
    var body: some View {
        Text("Closed").sheet(isPresented: $showing) {
            AccountView().environmentObject(model)
                .onAppear { BugReportCoordinator.shared.configure(model: model, active: true) }
        }
    }
}

private final class AccountFixture: URLProtocol, @unchecked Sendable {
    static let profile = Data(#"{"id":"fixture","name":"QA","email":"qa@example.invalid","timeZone":"America/Los_Angeles","preference":{"workingDays":"1,2,3,4,5","workStart":"08:00","workEnd":"17:00","quietStart":"21:00","quietEnd":"06:00","confirmationLevel":"ALWAYS","voiceEnabled":true,"personalizationEnabled":false,"pushEnabled":false,"emailEnabled":true,"smsEnabled":false,"morningSummary":true,"eveningSummary":false}}"#.utf8)
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let path = request.url!.path
        let fail = ProcessInfo.processInfo.arguments.contains("-account-offline")
        let body: String
        switch path {
        case "/api/me": body = #"{"user":\#(String(decoding: Self.profile, as: UTF8.self))}"#
        case "/api/voice/usage": body = #"{"month":"2026-12","usedSeconds":2640,"remainingSeconds":3360,"limitMinutes":100,"asOf":"2026-12-24T10:00:00Z"}"#
        case "/api/calendar/connections": body = #"{"connections":[]}"#
        case "/api/feedback/bugs": body = #"{"reports":[]}"#
        case "/api/execution-center": body = #"{"counts":{},"items":[]}"#
        default: body = #"{"ok":true}"#
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: fail ? 503 : 200, httpVersion: nil, headerFields: ["Content-Type":"application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
#endif

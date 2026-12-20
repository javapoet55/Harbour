import SwiftUI
import UserNotifications
import UIKit

struct PushContext: Equatable {
    let owner: String?
    let enabled: Bool?
    let active: Bool
}

@MainActor
final class ApplePushRegistration: ObservableObject {
    static let shared = ApplePushRegistration()
    @Published private(set) var status = ""
    @Published private(set) var denied = false
    @Published private(set) var registered = false
    private var binding: (owner: String, api: APIClient)?
    private var upload: Task<Void, Never>?

    func sync(profile: Profile?, api: APIClient, active: Bool) async {
        if binding?.owner != profile?.id || profile?.preference?.pushEnabled != true {
            binding = nil
            upload?.cancel()
            registered = false
            status = ""
            denied = false
        }
        guard active, let profile, let enabled = profile.preference?.pushEnabled else { return }
        let permission = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        guard !Task.isCancelled else { return }
        denied = permission == .denied
        guard enabled, [.authorized, .provisional, .ephemeral].contains(permission) else {
            binding = nil
            upload?.cancel()
            registered = false
            status = denied ? "Notifications are off in iPhone Settings." : ""
            if !enabled || denied {
                _ = try? await api.requestData("/api/native-push", method: "DELETE")
            }
            return
        }
        binding = (profile.id, api)
        if !registered { status = "Connecting this iPhone…" }
        UIApplication.shared.registerForRemoteNotifications()
    }

    func failed() {
        guard binding != nil else { return }
        registered = false
        status = "Couldn’t register this iPhone with Apple. Try again."
    }

    func register(_ data: Data) {
        guard let (owner, api) = binding else { return }
        let token = data.map { String(format: "%02x", $0) }.joined()
        #if DEBUG
        let platform = "apns-sandbox"
        #else
        let platform = "apns-production"
        #endif
        upload?.cancel()
        upload = Task {
            do {
                let body = try JSONEncoder().encode(["owner": owner, "platform": platform, "token": token])
                _ = try await api.requestData("/api/native-push", method: "POST", body: body)
                guard !Task.isCancelled, binding?.owner == owner else { return }
                registered = true
                status = "This iPhone is registered for push notifications."
            } catch {
                guard !Task.isCancelled, binding?.owner == owner else { return }
                registered = false
                status = "Couldn’t connect to NexDo for notifications. Try again."
            }
        }
    }

    #if DEBUG
    @Published private(set) var testing = false
    func test() async {
        guard registered, let (owner, api) = binding, !testing else { return }
        testing = true
        defer { testing = false }
        do {
            let body = try JSONEncoder().encode(["owner": owner])
            _ = try await api.requestData("/api/native-push/test", method: "POST", body: body)
            if binding?.owner == owner { status = "Apple accepted the test. Check for a NexDo banner." }
        } catch {
            if binding?.owner == owner { status = "Test push unconfirmed. Check Develop push configuration." }
        }
    }
    #endif
}

struct ApplePushControls: View {
    @EnvironmentObject private var model: AppModel
    @ObservedObject private var push = ApplePushRegistration.shared
    var body: some View {
        if !push.status.isEmpty { Text(push.status).font(.caption) }
        if push.denied {
            Button("Open iPhone notification settings") {
                if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                    UIApplication.shared.open(url)
                }
            }
        } else if !push.registered {
            Button("Enable notifications on this iPhone") {
                Task {
                    _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
                    await push.sync(profile: model.profile, api: model.momentAPI, active: true)
                }
            }
        }
        #if DEBUG
        if push.registered {
            Button("Send test push to this iPhone") { Task { await push.test() } }.disabled(push.testing)
        }
        #endif
    }
}

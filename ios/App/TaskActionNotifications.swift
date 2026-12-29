import Foundation
import Combine
import UserNotifications
import UIKit

enum BriefAlert: String, CaseIterable {
    case morning, evening, weekly

    var title: String {
        switch self { case .morning: "Morning brief"; case .evening: "Evening brief"; case .weekly: "Weekly planning" }
    }
    func identifier(_ owner: String) -> String {
        "nexdo.brief." + TaskActionCoordinator.ownerKey(owner) + "." + rawValue
    }
    static func clear(_ owner: String) {
        let ids = allCases.map { $0.identifier(owner) }
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: ids)
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ids)
    }
}

@MainActor final class ReminderNotificationRoute: ObservableObject {
    static let shared = ReminderNotificationRoute()
    @Published var destination: ReminderPushDestination?
}

@MainActor final class BriefAlertRoute: ObservableObject {
    struct Destination: Equatable { let owner: String; let kind: BriefAlert }
    static let shared = BriefAlertRoute()
    @Published var destination: Destination?
}

actor LocalTaskActionScheduler: TaskActionNotificationScheduler {
    private let center = UNUserNotificationCenter.current()
    static let category = "CONTACT_TASK"

    func replace(with notifications: [TaskActionNotification], actions: [TaskAction], owner: String) async throws {
        let existing = await center.pendingNotificationRequests().filter { $0.identifier.hasPrefix("nexdo.action.") }
        // Replace the owned set, including notifications for deleted/completed tasks.
        center.removePendingNotificationRequests(withIdentifiers: existing.map(\.identifier))
        let valid = Set(actions.filter { $0.status == .pending || $0.status == .scheduled }.map { "nexdo.action." + $0.id })
        let delivered = await center.deliveredNotifications()
        center.removeDeliveredNotifications(withIdentifiers: delivered.filter {
            $0.request.identifier.hasPrefix("nexdo.action.") && !valid.contains($0.request.identifier)
        }.map { $0.request.identifier })
        guard !notifications.isEmpty else { return }
        let settings = await center.notificationSettings()
        let access: PermissionAccess.Status
        switch settings.authorizationStatus {
        case .authorized: access = .authorized
        case .provisional: access = .provisional
        case .ephemeral: access = .ephemeral
        case .notDetermined: access = .notDetermined
        default: access = .denied
        }
        let decision = PermissionAccess.decision(for: .notifications, status: access)
        var authorized = decision == .allow
        if decision == .request {
            authorized = try await center.requestAuthorization(options: [.alert, .sound, .badge])
        }
        guard authorized else { throw TaskActionServiceError.notificationsDenied }
        for notification in notifications {
            guard let action = actions.first(where: { $0.id == notification.actionId }) else { continue }
            let content = UNMutableNotificationContent()
            content.title = action.preferredAction == .email ? "Review email for \(action.contactName)" : "Time to contact \(action.contactName)"
            content.body = action.preferredAction == .email ? "Open NexDo to prepare or approve your email. Nothing is sent automatically." : "Choose Call, Message, Email, or remind me later."
            content.categoryIdentifier = Self.category
            content.sound = .default
            content.userInfo = ["actionID": action.id, "owner": owner]
            var calendar = Calendar(identifier: .gregorian); calendar.timeZone = .current
            var components = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: notification.fireAt)
            components.timeZone = .current
            try await center.add(UNNotificationRequest(identifier: notification.id, content: content,
                trigger: UNCalendarNotificationTrigger(dateMatching: components, repeats: false)))
        }
    }
}

final class TaskActionAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        ApplePushRegistration.shared.register(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        ApplePushRegistration.shared.failed()
    }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.getNotificationCategories { categories in
        let actions = [
            UNNotificationAction(identifier: "CALL", title: "Call", options: [.foreground, .authenticationRequired]),
            UNNotificationAction(identifier: "MESSAGE", title: "Message", options: [.foreground, .authenticationRequired]),
            UNNotificationAction(identifier: "EMAIL", title: "Email", options: [.foreground, .authenticationRequired]),
            UNNotificationAction(identifier: "REMIND_LATER", title: "Remind me later", options: [.foreground, .authenticationRequired])
        ]
            var categories = categories
            categories.insert(UNNotificationCategory(identifier: LocalTaskActionScheduler.category, actions: actions,
                intentIdentifiers: [], options: [.customDismissAction]))
            UNUserNotificationCenter.current().setNotificationCategories(categories)
        }
        return true
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
        // A push means something changed on the server while the app is open.
        guard notification.request.trigger is UNPushNotificationTrigger else { return }
        Task { @MainActor in MomentNotificationRoute.shared.pushes += 1 }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        let briefOwner = info["briefOwner"] as? String
        let briefMode = info["briefMode"] as? String
        let pomodoroOwner = info["pomodoroOwner"] as? String
        let momentID = info["momentID"] as? String
        let momentOwner = info["momentOwner"] as? String
        let actionID = info["actionID"] as? String
        let actionOwner = info["owner"] as? String
        let choice = response.actionIdentifier
        guard choice != UNNotificationDismissActionIdentifier else { return }
        let reminder = choice == UNNotificationDefaultActionIdentifier
            ? ReminderPushDestination(remote: info["nexdoRemote"] as? String, kind: info["reminderKind"] as? String,
                                      itemID: info["reminderID"] as? String, owner: info["reminderOwner"] as? String)
            : nil
        // Retain the cold-launch tap before iOS considers the response handled.
        await MainActor.run {
            if let reminder { ReminderNotificationRoute.shared.destination = reminder }
            if let briefOwner, let briefMode, let kind = BriefAlert(rawValue: briefMode) {
                BriefAlertRoute.shared.destination = .init(owner: briefOwner, kind: kind)
            }
            if let pomodoroOwner { PomodoroNotificationRoute.shared.owner = pomodoroOwner }
            if let momentID, let momentOwner {
                MomentNotificationRoute.shared.receive(momentID, owner: momentOwner)
            }
            if let actionID, let actionOwner {
                TaskActionCoordinator.shared.receive(actionID: actionID, owner: actionOwner, choice: choice)
            }
        }
    }
}

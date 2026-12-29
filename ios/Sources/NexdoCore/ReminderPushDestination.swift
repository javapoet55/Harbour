import Foundation

public struct ReminderPushDestination: Equatable, Identifiable, Sendable {
    public enum Kind: String, Sendable { case task, event }
    public let kind: Kind
    public let itemID: String
    public let owner: String
    public var id: String { "\(owner):\(kind.rawValue):\(itemID)" }

    public init?(remote: String?, kind: String?, itemID: String?, owner: String?) {
        guard remote == "reminder", let kind, let target = Kind(rawValue: kind),
              let itemID, !itemID.isEmpty, itemID.utf8.count <= 128,
              itemID.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95 }),
              let owner, owner.utf8.count == 64,
              owner.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
        self.kind = target
        self.itemID = itemID
        self.owner = owner
    }

    public var path: String {
        switch kind {
        case .task: "/api/tasks/\(itemID)"
        case .event: "/api/calendar/events/\(itemID)"
        }
    }
}

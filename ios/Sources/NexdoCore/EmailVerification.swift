import Foundation

/// New passwords only. Match the server's Unicode letter categories without changing the password.
public enum NewPasswordPolicy {
    public static let hint = "Use at least 6 letters. Numbers, symbols, and spaces don’t count."

    public static func issue(_ value: String) -> String? {
        guard value.utf8.count <= 72 else { return "Shorten your password to 72 bytes or fewer." }
        let letters = value.unicodeScalars.filter { scalar in
            switch scalar.properties.generalCategory {
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter:
                return true
            default:
                return false
            }
        }.count
        guard letters > 0 else { return hint }
        let missing = 6 - letters
        guard missing > 0 else { return nil }
        return "Add \(missing) more \(missing == 1 ? "letter" : "letters"). Numbers, symbols, and spaces don’t count."
    }

    public static func accepts(_ value: String) -> Bool {
        issue(value) == nil
    }
}

public struct RegistrationResponse: Decodable, Sendable {
    public let email: String
    public let verificationProof: String?
    public let emailVerificationRequired: Bool?
    public let emailSent: Bool?
}

public struct CodeDeliveryResponse: Decodable, Sendable {
    public let message: String
    public let delivered: Bool
}

/// An account that must confirm its emailed code before the server starts a session.
public struct PendingEmailVerification: Identifiable, Hashable, Sendable {
    public enum Reason: Hashable, Sendable {
        case codeSent, codeNotSent, signInRequiresVerification
    }
    public let email: String
    public let verificationProof: String?
    public let reason: Reason
    public var id: String { email }
    public init(email: String, reason: Reason, verificationProof: String? = nil) {
        self.verificationProof = verificationProof
        self.email = email
        self.reason = reason
    }
}

public enum VerificationCode {
    public static let length = 6
    public static func sanitized(_ value: String) -> String {
        String(value.filter { $0.isASCII && $0.isNumber }.prefix(length))
    }
    public static func isComplete(_ value: String) -> Bool {
        value.count == length && value.allSatisfy { $0.isASCII && $0.isNumber }
    }
}

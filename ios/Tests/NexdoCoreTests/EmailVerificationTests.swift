import Foundation
import Testing
@testable import NexdoCore

@Test func newPasswordPolicyRequiresSixLettersAndChecksByteLimit() {
    for value in ["", "a", "      ", "  abcde  ", "abcde123!", "123456", "🔒🔒🔒🔒🔒🔒",
                  String(repeating: "é", count: 37), String(repeating: "a", count: 73)] {
        #expect(!NewPasswordPolicy.accepts(value))
    }
    #expect(NewPasswordPolicy.issue("abcde123!")?.hasPrefix("Add 1 more letter.") == true)
    #expect(NewPasswordPolicy.accepts("Abcdef"))
    #expect(NewPasswordPolicy.accepts("a1b2c3d!ef"))
    #expect(NewPasswordPolicy.accepts(String(repeating: "é", count: 36)))
    #expect(NewPasswordPolicy.accepts("  a new passphrase  "))
}

@Test func verificationCodeKeepsExactlySixDigits() {
    #expect(VerificationCode.sanitized(" 12a3-45 678") == "123456")
    #expect(VerificationCode.sanitized("١٢٣٤٥٦") == "")
    #expect(VerificationCode.isComplete("123456"))
    #expect(!VerificationCode.isComplete("12345"))
    #expect(!VerificationCode.isComplete("12345a"))
}

@Test func registrationResponseReportsPendingVerification() throws {
    let current = try JSONDecoder().decode(RegistrationResponse.self, from: Data(#"{"id":"u","name":"N","email":"n@example.com","emailVerificationRequired":true,"emailSent":false}"#.utf8))
    #expect(current.emailVerificationRequired == true)
    #expect(current.emailSent == false)
    let legacy = try JSONDecoder().decode(RegistrationResponse.self, from: Data(#"{"id":"u","name":"N","email":"n@example.com"}"#.utf8))
    #expect(legacy.emailVerificationRequired == nil)
}

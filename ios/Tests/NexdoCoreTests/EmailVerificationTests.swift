import Foundation
import Testing
@testable import NexdoCore

@Test func newPasswordPolicyChecksUnicodeLengthAndByteLimit() {
    for value in ["a", String(repeating: " ", count: 15), "              a", String(repeating: "🔒", count: 14),
                  String(repeating: "🔒", count: 19), String(repeating: "a", count: 73)] {
        #expect(!NewPasswordPolicy.accepts(value))
    }
    #expect(NewPasswordPolicy.accepts(String(repeating: "a", count: 15)))
    #expect(NewPasswordPolicy.accepts(String(repeating: "🔒", count: 18)))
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

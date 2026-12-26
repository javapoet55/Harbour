import Foundation
import Security

/// The server owns the lifetime. Never replay Max-Age relative to a later launch.
struct SavedSession: Codable, Sendable {
    static let name = "harbor_session"
    private let token: String
    private let expires: Date

    init?(_ cookie: HTTPCookie, origin: URL) {
        guard cookie.name == Self.name, cookie.domain == origin.host, cookie.path == "/",
              cookie.isSecure, cookie.isHTTPOnly, !cookie.value.isEmpty,
              let expiration = cookie.expiresDate, expiration > Date() else { return nil }
        token = cookie.value
        expires = expiration
    }

    func cookie(for origin: URL) -> HTTPCookie? {
        guard expires > Date(), origin.scheme == "https", let host = origin.host,
              !token.isEmpty, token.utf8.allSatisfy({ $0 > 32 && $0 < 127 && $0 != 59 && $0 != 44 }) else { return nil }
        return HTTPCookie(properties: [
            .name: Self.name, .value: token, .domain: host, .path: "/",
            .secure: "TRUE", .expires: expires, HTTPCookiePropertyKey("HttpOnly"): "TRUE"
        ])
    }
}

protocol SessionStore: Sendable {
    func read() throws -> Data?
    func write(_ data: Data) throws
    func remove()
}

struct KeychainSessionStore: SessionStore {
    let origin: URL
    private var account: String { origin.absoluteString }
    // Keychain items can outlive an install. Only a non-secret flag lives in the app container.
    private var legacyMarker: String { "nexdo.session.saved." + account }
    private var marker: URL {
        URL.applicationSupportDirectory.appending(path: "nexdo-session-\(origin.host ?? "")-\(origin.port ?? 443)")
    }

    // Preferences may not flush before termination. Commit an empty, non-secret
    // marker synchronously before reporting that a new sign-in was saved.
    private func markSaved() throws {
        try FileManager.default.createDirectory(at: marker.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data().write(to: marker, options: .atomic)
        UserDefaults.standard.removeObject(forKey: legacyMarker)
    }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "com.pinslots.nexdo.session.v1",
         kSecAttrAccount as String: account,
         kSecAttrSynchronizable as String: false]
    }

    enum Failure: Error { case unavailable }

    func read() throws -> Data? {
        if UserDefaults.standard.bool(forKey: legacyMarker) {
            try markSaved() // First Keychain-enabled build used a preferences flag.
        }
        do { guard try marker.checkResourceIsReachable() else { return nil } }
        catch CocoaError.fileReadNoSuchFile { return nil }
        catch CocoaError.fileNoSuchFile { return nil }
        var lookup = query
        lookup[kSecReturnData as String] = true
        lookup[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw Failure.unavailable }
        return data
    }

    func write(_ data: Data) throws {
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(attributes) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw Failure.unavailable }
        try markSaved()
    }

    func remove() {
        // Disable restoration even if the keychain is temporarily locked.
        UserDefaults.standard.removeObject(forKey: legacyMarker)
        try? FileManager.default.removeItem(at: marker)
        SecItemDelete(query as CFDictionary)
    }
}

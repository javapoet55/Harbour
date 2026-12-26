import Foundation
import Testing
@testable import NexdoCore

private final class MemorySession: SessionStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: Data?
    func read() -> Data? { lock.withLock { value } }
    func write(_ data: Data) { lock.withLock { value = data } }
    func remove() { lock.withLock { value = nil } }
}

private final class SessionTransport: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let url = request.url!
        if url.path == "/api/offline" {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        let code = url.path == "/api/revoked" ? 401 : 200
        let response = HTTPURLResponse(url: url, statusCode: code, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("{}".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

struct SessionStoreTests {
    private let origin = URL(string: "https://app.example.org")!
    private func cookie(_ attributes: String = "Max-Age=3600; Secure; HttpOnly") -> HTTPCookie {
        HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": "harbor_session=test.value; Path=/; " + attributes], for: origin)[0]
    }

    @Test func sessionScopeAndLifetime() throws {
        let original = cookie()
        let saved = try #require(SavedSession(original, origin: origin))
        let restored = try #require(saved.cookie(for: origin))
        #expect(restored.expiresDate == original.expiresDate)
        #expect(restored.isSecure && restored.isHTTPOnly)
        #expect(SavedSession(original, origin: URL(string: "https://dev.example.org")!) == nil)
        #expect(SavedSession(cookie("Secure; HttpOnly"), origin: origin) == nil)
        #expect(SavedSession(cookie("Max-Age=60; HttpOnly"), origin: origin) == nil)
        #expect(SavedSession(cookie("Max-Age=60; Secure"), origin: origin) == nil)
        #expect(SavedSession(cookie("Max-Age=0; Secure; HttpOnly"), origin: origin) == nil)
    }

    @Test func restartOfflineRevocationAndLogout() async throws {
        let store = MemorySession()
        let first = URLSessionConfiguration.ephemeral
        first.httpCookieStorage!.setCookie(cookie())
        let login = try APIClient(baseURL: origin, configuration: first, store: store)
        try await login.saveSession()
        let next = URLSessionConfiguration.ephemeral
        next.protocolClasses = [SessionTransport.self]
        let api = try APIClient(baseURL: origin, configuration: next, store: store)
        #expect(try await api.restoreSession())
        #expect(next.httpCookieStorage?.cookies(for: origin)?.first?.value == "test.value")
        await #expect(throws: URLError.self) { try await api.requestData("/api/offline") }
        #expect(store.read() != nil)
        await #expect(throws: APIError.self) { try await api.requestData("/api/revoked") }
        #expect(store.read() == nil)
        #expect(next.httpCookieStorage?.cookies(for: origin)?.isEmpty == true)
        try await login.saveSession()
        await login.clearSession()
        #expect(try await api.restoreSession() == false)
        store.write(Data("corrupt".utf8))
        #expect(try await api.restoreSession() == false)
        #expect(store.read() == nil)
    }
}

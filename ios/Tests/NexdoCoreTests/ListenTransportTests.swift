import Foundation
import Testing
import os
@testable import NexdoCore

private final class ListenTransport: URLProtocol, @unchecked Sendable {
  static let methods = OSAllocatedUnfairLock(initialState: [String]())
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}
  override func startLoading() {
    let url = request.url!
    let count = Self.methods.withLock {
      $0.append(request.httpMethod ?? "")
      return $0.count
    }
    let download = request.httpMethod == "GET"
    if download && count == 2 {
      client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
      return
    }
    let recording = #"{"text":"Coral & Ash","owner":"me","audio":"/api/listen/daily?story=test"}"#
    let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
      headerFields: ["Content-Type": download ? "audio/wav" : "application/json"])!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Data((download ? "RIFF" : recording).utf8))
    client?.urlProtocolDidFinishLoading(self)
  }
}

@Test func listenRetriesDroppedAudioWithoutRequestingAnotherRecording() async throws {
  ListenTransport.methods.withLock { $0.removeAll() }
  let config = URLSessionConfiguration.ephemeral
  config.protocolClasses = [ListenTransport.self]
  let api = try APIClient(baseURL: URL(string: "https://listen.example.invalid")!, configuration: config)
  let clip = try await ListenClip.load(api: api, owner: "me", body: Data("{}".utf8))
  #expect(clip.bytes == Data("RIFF".utf8))
  #expect(ListenTransport.methods.withLock { $0 } == ["POST", "GET", "GET"])
}

private final class ArticleTransport: URLProtocol, @unchecked Sendable {
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}
  override func startLoading() {
    let url = request.url!
    guard url.path == "/api/listen/reader", request.httpMethod == "POST",
      let scenario = url.host?.components(separatedBy: ".").first
    else { client?.urlProtocol(self, didFailWithError: URLError(.badURL)); return }
    if scenario == "offline" || scenario == "cancelled" {
      client?.urlProtocol(self, didFailWithError: URLError(scenario == "offline" ? .notConnectedToInternet : .cancelled))
      return
    }
    let status = Int(scenario) ?? 200
    let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil,
                                   headerFields: ["Content-Type": "application/json"])!
    let body = status == 200
      ? ["owner": scenario == "mismatch" ? "other" : "me", "text": scenario == "blank" ? "  " : " Full article "]
      : ["error": "Unavailable"]
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: try! JSONEncoder().encode(body))
    client?.urlProtocolDidFinishLoading(self)
  }
}

private func readSample(_ scenario: String) async throws -> String? {
  let config = URLSessionConfiguration.ephemeral
  config.protocolClasses = [ArticleTransport.self]
  let api = try APIClient(baseURL: URL(string: "https://\(scenario).example.invalid")!, configuration: config)
  return try await ListenArticle.load(api: api, owner: "me", id: String(repeating: "a", count: 64))
}

@Test func listenUsesFullArticleWhenAvailable() async throws {
  #expect(try await readSample("available") == "Full article")
}

@Test(arguments: ["blank", "404", "422", "503", "offline"])
func listenUnavailableArticleAllowsHeadline(_ scenario: String) async throws {
  #expect(try await readSample(scenario) == nil)
}

@Test(arguments: ["401", "403", "429", "mismatch", "cancelled"])
func listenDoesNotSpeakAfterDenialOrCancellation(_ scenario: String) async {
  await #expect(throws: (any Error).self) { try await readSample(scenario) }
}

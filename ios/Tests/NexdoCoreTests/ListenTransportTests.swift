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

import Foundation

/// Fetching the next part of a spoken answer: `bash ios/scripts/check-task-refresh.sh SpeechPrefetchChecks`.
@main struct SpeechPrefetchChecks {
    static func expect(_ condition: @autoclosure () -> Bool, _ message: String) { precondition(condition(), message) }
    @MainActor final class Player { var left: TimeInterval?; init(_ left: TimeInterval?) { self.left = left } }
    @MainActor final class Speech {
        var requests: [String] = [], failure: Error?
        func fetch(_ text: String) async throws -> Data {
            requests.append(text)
            try await Task.sleep(for: .milliseconds(60))
            if let failure { throw failure }
            return Data(text.utf8)
        }
    }
    @MainActor static func main() async throws {
        let prefetch = SpeechPrefetch()
        let short = Speech()
        // A short part: the next is fetched at once, used, and not fetched again.
        let playing = Player(8)
        prefetch.prepare("two", remaining: { playing.left }, fetch: { try await short.fetch($0) })
        try await Task.sleep(for: .milliseconds(20))
        var data = try await prefetch.take("two")
        expect(data == Data("two".utf8) && short.requests == ["two"], "The part under way was not awaited")
        data = try await prefetch.take("two")
        expect(data == nil && short.requests == ["two"], "A used part was offered twice")

        // A long part: nothing is requested until twenty seconds remain.
        let late = Speech(), long = Player(20.6)
        prefetch.prepare("three", remaining: { long.left }, fetch: { try await late.fetch($0) })
        try await Task.sleep(for: .milliseconds(300))
        expect(late.requests.isEmpty, "Requested more than twenty seconds early")
        long.left = 20
        try await Task.sleep(for: .milliseconds(700))
        expect(late.requests == ["three"], "Not requested in the last twenty seconds")

        // Stopping before then costs nothing, and so does playback that ended by itself.
        for end in ["stop", "ended"] {
            let speech = Speech(), player = Player(20.4)
            prefetch.prepare("four", remaining: { player.left }, fetch: { try await speech.fetch($0) })
            try await Task.sleep(for: .milliseconds(50))
            if end == "stop" { prefetch.cancel(); player.left = 5 } else { player.left = nil }
            try await Task.sleep(for: .milliseconds(700))
            data = try await prefetch.take("four")
            expect(data == nil && speech.requests.isEmpty, "\(end): a part was requested after speech was over")
        }

        // A failure is silent and leaves the part to be requested when it is needed; a reached limit is reported then.
        let failing = Speech(), last = Player(5)
        failing.failure = URLError(.timedOut)
        prefetch.prepare("five", remaining: { last.left }, fetch: { try await failing.fetch($0) })
        try await Task.sleep(for: .milliseconds(120))
        data = try await prefetch.take("five")
        expect(data == nil && failing.requests == ["five"], "A failed part was not left to be requested")
        let limited = Speech()
        limited.failure = APIError.server(429, "You’ve used today’s spoken replies.")
        prefetch.prepare("six", remaining: { last.left }, fetch: { try await limited.fetch($0) })
        try await Task.sleep(for: .milliseconds(120))
        do { _ = try await prefetch.take("six"); preconditionFailure("The limit was not reported") }
        catch { expect(error.localizedDescription == "You’ve used today’s spoken replies." && limited.requests == ["six"], "The limit was requested twice") }
        print("Speech prefetch checks passed")
    }
}

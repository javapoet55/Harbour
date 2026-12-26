import Foundation

/// Fetches the next part of a long spoken answer while the current one is still playing, so there is no pause
/// between them. Each part costs one of the day's spoken replies, so nothing is requested until the listener is
/// nearly there, never more than one part ahead, and stopping before then costs nothing.
@MainActor final class SpeechPrefetch {
    static let lead: TimeInterval = 20
    private var text: String?
    private var work: Task<Result<Data, Error>, Never>?
    private var requested = false

    /// `remaining` is the playing part's time left, or nil once it is no longer playing.
    func prepare(_ next: String, remaining: @escaping @MainActor () -> TimeInterval?,
                 fetch: @escaping @MainActor (String) async throws -> Data) {
        cancel()
        text = next
        work = Task { [weak self] in
            do {
                while true {
                    guard let left = remaining() else { throw CancellationError() }
                    if left <= Self.lead { break }
                    try await Task.sleep(for: .seconds(max(0.25, left - Self.lead)))
                }
                try Task.checkCancellation()
                guard let self else { throw CancellationError() }
                self.requested = true
                return .success(try await fetch(next))
            } catch { return .failure(error) }
        }
    }

    /// The part prepared for this text, waiting for a request already under way. Nil when it should be requested now:
    /// none was, or it failed. A reached limit is reported here, since asking again would only repeat it.
    func take(_ next: String) async throws -> Data? {
        guard text == next, requested, let work else { cancel(); return nil }
        let result = await withTaskCancellationHandler { await work.value } onCancel: { work.cancel() }
        try Task.checkCancellation()
        if text == next { cancel() }
        switch result {
        case .success(let data): return data
        case .failure(let error):
            if (error as? APIError)?.taskVoiceLimitMessage != nil { throw error }
            return nil
        }
    }

    func cancel() {
        work?.cancel()
        work = nil; text = nil; requested = false
    }
}

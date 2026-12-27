import Foundation

extension TasksResponse {
    func activeRows(reusing previous: [NexdoTask]) throws -> [NexdoTask] {
        guard let activeVersions else { return tasks } // Pre-delta server
        var available = [String: NexdoTask]()
        for row in previous + tasks {
            if let key = row.syncVersion { available[key] = row }
        }
        var seen = Set<String>()
        return try activeVersions.map { key in
            guard let task = available[key], seen.insert(task.id).inserted else { throw APIError.invalidResponse }
            return task
        }
    }
}

/// One protected snapshot per installation. A confirmed account, server, zone
/// and local day must all match before any rows may be presented.
struct LaunchSnapshot: Codable, Sendable {
    let owner: String
    let origin: URL
    let zone: String
    let day: String
    let tasks: [NexdoTask]
    let agenda: Agenda?
}

final class LaunchCache: Sendable {
    private let file: URL
    private let queue = DispatchQueue(label: "nexdo.launch-cache", qos: .utility)
    init(file: URL = URL.cachesDirectory.appending(path: "nexdo-today-v1.json")) { self.file = file }

    func read() async -> LaunchSnapshot? {
        await withCheckedContinuation { continuation in
            queue.async { [file] in
                guard let data = try? Data(contentsOf: file), data.count <= 8_000_000 else {
                    continuation.resume(returning: nil)
                    return
                }
                continuation.resume(returning: try? JSONDecoder().decode(LaunchSnapshot.self, from: data))
            }
        }
    }

    // FIFO writes and removals keep old work from recreating data after logout.
    func save(_ value: LaunchSnapshot) {
        queue.async { [file] in
            do {
                let data = try JSONEncoder().encode(value)
                guard data.count <= 8_000_000 else { try? FileManager.default.removeItem(at: file); return }
                #if os(iOS)
                try data.write(to: file, options: [.atomic, .completeFileProtection])
                #else
                try data.write(to: file, options: .atomic)
                #endif
            } catch { try? FileManager.default.removeItem(at: file) }
        }
    }

    func clear() {
        queue.async { [file] in try? FileManager.default.removeItem(at: file) }
    }
}

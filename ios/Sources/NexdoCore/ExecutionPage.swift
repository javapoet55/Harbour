import Foundation

struct ExecutionPage: Decodable, Sendable {
    struct Item: Decodable, Sendable, Identifiable {
        let id, agent, taskId, title, detail, category, createdAt: String
        let taskAvailable: Bool
        let reviewUrl: String?
    }
    struct Analytics: Decodable, Sendable {
        struct Metrics: Decodable, Sendable {
            let total, providerAccepted, storeConfirmed, storeReady, rejected, uncertain: Int
            let counts: [String: Int]
        }
        let days: Int
        let from, asOf: String
        let totals: Metrics
        let agents: [String: Metrics]
    }
    struct AIUsage: Decodable, Sendable {
        struct Metrics: Decodable, Sendable {
            let requests, pricedRequests, nonSuccessfulRequests: Int
            let inputTokens, outputTokens: Int?
            let estimatedCostUsd: Double?
        }
        struct Group: Decodable, Sendable {
            let feature, operation, model: String
            let requests, pricedRequests, nonSuccessfulRequests: Int
            let inputTokens, outputTokens: Int?
            let estimatedCostUsd: Double?
        }
        let totals: Metrics
        let groups: [Group]
    }
    let aiUsage: AIUsage?
    let analytics: Analytics?
    let counts: [String: Int]
    let items: [Item]
    let nextCursor: String?
}

extension ExecutionPage {
    /// A cursor may overlap the previous page. Keep the initial order and
    /// current counters, with one visible row per server execution ID.
    func appending(_ older: Self) -> Self {
        var seen = Set(items.map(\.id))
        let additions = older.items.filter { seen.insert($0.id).inserted }
        return Self(aiUsage: aiUsage, analytics: analytics, counts: counts,
                    items: items + additions,
                    nextCursor: older.nextCursor == nextCursor ? nil : older.nextCursor)
    }
}

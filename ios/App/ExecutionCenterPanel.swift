import SwiftUI

struct ExecutionCenterPanel: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    let compact: Bool
    @State private var category = ""
    @State private var days = 30
    @State private var requestedCursor: String?
    @State private var loadingOlder = false
    @State private var depth = 1
    @State private var generation = UUID()
    @State private var page: ExecutionPage?
    @State private var failed = false
    @State private var presenting = false
    private let keys = ["approval", "waiting", "completed", "attention", "cancelled"]
    private let labels = ["approval": "Awaiting approval", "waiting": "In progress / waiting", "completed": "Completed / verified", "attention": "Needs attention", "cancelled": "Cancelled"]

    var body: some View {
        Group {
            if compact {
                Button { presenting = true } label: {
                    VStack(alignment: .leading) {
                        Label("NexDo Execute", systemImage: "checklist").font(.headline)
                        if let counts = page?.counts {
                            Text("\(counts["approval", default: 0]) awaiting approval · \(counts["waiting", default: 0]) waiting · \(counts["attention", default: 0]) need attention")
                        } else { Text(failed ? "Execution history unavailable" : "Loading executions…") }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding()
                }
                .tint(.nexdoActionForeground)
                .multilineTextAlignment(.leading)
                .accessibilityIdentifier("settings-execute")
                .sheet(isPresented: $presenting, onDismiss: refresh) {
                    NavigationStack {
                        ExecutionCenterPanel(compact: false).id(model.profile?.id)
                            .navigationTitle("AI Execution Center")
                            .toolbar { Button("Done") { presenting = false } }
                    }
                }
            } else {
                List {
                    if failed { Text("Execution history unavailable. Refresh to try again.") }
                    if let page {
                        Section("Execution analytics") {
                            Picker("Analytics period", selection: $days) {
                                Text("7 days").tag(7)
                                Text("30 days").tag(30)
                                Text("90 days").tag(90)
                            }
                            if let analytics = page.analytics { analyticsPanel(analytics) }
                        }
                        Section("AI Usage & Cost") {
                            if let usage = page.aiUsage { usagePanel(usage) }
                            else { Text("AI usage and cost data unavailable.") }
                        }
                        Picker("Show executions", selection: $category) {
                            Text("All (\(page.counts.values.reduce(0, +)))").tag("")
                            ForEach(keys, id: \.self) { key in
                                Text("\(labels[key] ?? key) (\(page.counts[key, default: 0]))").tag(key)
                            }
                        }
                        if page.items.isEmpty { Text("No executions in this view.") }
                        ForEach(page.items) { item in row(item) }
                        if let next = page.nextCursor {
                            Button(loadingOlder ? "Loading…" : "Older executions") {
                                loadingOlder = true
                                requestedCursor = next
                                generation = UUID()
                            }.disabled(loadingOlder)
                        }
                    } else if !failed { ProgressView("Loading executions…") }
                    Text("Updates every 15 seconds while open").font(.caption).foregroundStyle(.secondary)
                    Button("Refresh history", action: refresh)
                }
            }
        }
        .tint(.nexdoReadableIndigo)
        .onChange(of: category) { _, _ in refresh() }
        .onChange(of: days) { _, _ in refresh() }
        .onChange(of: model.profile?.id) { _, _ in refresh() }
        .task(id: [generation.uuidString, model.profile?.id ?? "", String(describing: scenePhase), String(presenting)]) {
            guard let owner = model.profile?.id, scenePhase == .active, !(compact && presenting) else { return }
            await loadHistory(owner: owner)
        }
    }

    private func loadHistory(owner: String) async {
        let request = generation
        let filter = category
        let period = days
        func current() -> Bool {
            !Task.isCancelled && generation == request && model.profile?.id == owner
                && category == filter && days == period
        }
        func fetch(_ cursor: String) async throws -> ExecutionPage {
            try await model.executionPage(category: filter, cursor: cursor, compact: compact, analyticsDays: period)
        }
        while current() {
            do {
                if let cursor = requestedCursor, let previous = page, previous.nextCursor == cursor {
                    let older = try await fetch(cursor)
                    guard current() else { return }
                    page = previous.appending(older)
                    depth += 1
                } else {
                    // Rebuild the visible window against fresh cursors on poll.
                    // Publish atomically so transient failures keep the last good rows.
                    var updated = try await fetch("")
                    var loaded = 1
                    while loaded < depth, let cursor = updated.nextCursor {
                        guard current() else { return }
                        updated = updated.appending(try await fetch(cursor))
                        loaded += 1
                    }
                    guard current() else { return }
                    depth = loaded
                    page = updated
                }
                failed = false
            } catch {
                guard current() else { return }
                failed = true
            }
            requestedCursor = nil
            loadingOlder = false
            do { try await Task.sleep(for: .seconds(15)) } catch { return }
        }
    }

    @ViewBuilder private func analyticsPanel(_ analytics: ExecutionPage.Analytics) -> some View {
        let m = analytics.totals
        Text("Records created in the selected period · latest known status").font(.caption).foregroundStyle(.secondary)
        if let updated = try? Date(analytics.asOf, strategy: .iso8601.time(includingFractionalSeconds: true)) {
            Text("Updated \(updated.formatted())").font(.caption).foregroundStyle(.secondary)
        }
        LabeledContent("Execution records", value: String(m.total))
        LabeledContent("Provider accepted", value: String(m.providerAccepted))
        LabeledContent("Store-confirmed pickups", value: String(m.storeConfirmed))
        LabeledContent("Ready for pickup", value: String(m.storeReady))
        LabeledContent("Rejected submissions", value: String(m.rejected))
        LabeledContent("Uncertain / unknown", value: String(m.uncertain))
        if m.total == 0 { Text("No execution records in this period.") }
        ForEach(keys, id: \.self) { key in
            LabeledContent(labels[key] ?? key, value: String(m.counts[key, default: 0]))
        }
        Text("Agent breakdown").font(.headline)
        ForEach(["email", "shopping"], id: \.self) { key in
            if let value = analytics.agents[key] {
                VStack(alignment: .leading) {
                    Text(key == "email" ? "Email Execute" : "Shopping List Agent").font(.headline)
                    Text("\(value.total) records · \(value.providerAccepted) accepted · \(value.rejected) rejected · \(value.uncertain) uncertain")
                    if key == "shopping" { Text("\(value.storeConfirmed) confirmed · \(value.storeReady) ready") }
                }
            }
        }
        Text("Provider acceptance is not proof of delivery. Outcomes can overlap; this does not count every attempt or retry.").font(.caption).foregroundStyle(.secondary)
    }
    private func usageUSD(_ value: Double?) -> String {
        guard let value else { return "Unavailable" }
        return "$" + String(format: "%.6f", value)
    }
    private func usageNumber(_ value: Int?) -> String { value?.formatted() ?? "Unavailable" }
    @ViewBuilder private func usagePanel(_ usage: ExecutionPage.AIUsage) -> some View {
        let m = usage.totals
        Text("Recorded OpenAI server API usage in the selected period").font(.caption).foregroundStyle(.secondary)
        LabeledContent("API requests", value: m.requests.formatted())
        LabeledContent("Estimated USD (priced only)", value: usageUSD(m.estimatedCostUsd))
        LabeledContent("Reported input tokens", value: usageNumber(m.inputTokens))
        LabeledContent("Reported output tokens", value: usageNumber(m.outputTokens))
        LabeledContent("Priced requests", value: "\(m.pricedRequests)/\(m.requests)")
        LabeledContent("Non-2xx or no response", value: m.nonSuccessfulRequests.formatted())
        if m.requests == 0 { Text("No attributed API receipts in this period.") }
        else {
            DisclosureGroup("Usage by feature and model") {
                ForEach(Array(usage.groups.enumerated()), id: \.offset) { entry in
                    let g = entry.element
                    VStack(alignment: .leading) {
                        Text(g.feature).font(.headline)
                        Text("\(g.model) · \(g.operation)")
                        Text("\(g.requests) requests · \(g.pricedRequests) priced · \(usageUSD(g.estimatedCostUsd)) estimated")
                        Text("\(usageNumber(g.inputTokens)) input / \(usageNumber(g.outputTokens)) output tokens reported")
                    }
                }
            }
        }
        Text("Estimates are not customer charges or provider invoices. Unpriced requests, unrecorded activity, Realtime voice, external service fees, discounts and taxes are excluded.").font(.caption).foregroundStyle(.secondary)
    }
    private func row(_ item: ExecutionPage.Item) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(item.title).font(.headline)
            Text("\(item.agent == "email" ? "Email Execute" : "Shopping List Agent") · \(labels[item.category] ?? item.category)")
            Text(item.detail)
            if let date = try? Date(item.createdAt, strategy: .iso8601.time(includingFractionalSeconds: true)) {
                Text("Created \(date.formatted())").font(.caption)
            }
            if let path = item.reviewUrl, path.hasPrefix("/shopping/agent?list=") || path.hasPrefix("/execution-center/email?task=") {
                Link(item.agent == "email" ? "Review email" : "Open trip review", destination: AppEnvironment.web(path))
            }
            if item.taskAvailable, let task = model.tasks.first(where: { $0.id == item.taskId }) {
                NavigationLink("Open task") { TaskDetailsView(task: task) }
            } else if item.taskAvailable, let id = item.taskId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) {
                Link("Open task", destination: AppEnvironment.web("/tasks?task=" + id))
            }
        }.buttonStyle(.borderless)
    }
    private func refresh() {
        generation = UUID()
        requestedCursor = nil
        loadingOlder = false
        depth = 1
        page = nil
        failed = false
    }
}

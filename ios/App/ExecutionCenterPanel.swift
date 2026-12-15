import SwiftUI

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
    let analytics: Analytics?
    let counts: [String: Int]
    let items: [Item]
    let nextCursor: String?
}

struct ExecutionCenterPanel: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    let compact: Bool
    @State private var category = ""
    @State private var days = 30
    @State private var cursor = ""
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
                        Picker("Show executions", selection: $category) {
                            Text("All (\(page.counts.values.reduce(0, +)))").tag("")
                            ForEach(keys, id: \.self) { key in
                                Text("\(labels[key] ?? key) (\(page.counts[key, default: 0]))").tag(key)
                            }
                        }.onChange(of: category) { _, _ in cursor = "" }
                        if page.items.isEmpty { Text("No executions in this view.") }
                        ForEach(page.items) { item in row(item) }
                        if let next = page.nextCursor { Button("Older executions") { cursor = next } }
                    } else if !failed { ProgressView("Loading executions…") }
                    Text("Updates every 15 seconds while open").font(.caption).foregroundStyle(.secondary)
                    Button("Refresh history", action: refresh)
                }
            }
        }
        .onChange(of: scenePhase) { _, phase in if phase == .active { refresh() } }
        .task(id: [category, cursor, generation.uuidString, model.profile?.id ?? "", String(describing: scenePhase), String(presenting), String(days)]) {
            let owner = model.profile?.id
            page = nil
            failed = false
            guard owner != nil, scenePhase == .active, !(compact && presenting) else { return }
            while !Task.isCancelled && model.profile?.id == owner {
                do {
                    let result = try await model.executionPage(category: category, cursor: cursor, compact: compact, analyticsDays: days)
                    guard !Task.isCancelled, model.profile?.id == owner else { return }
                    page = result; failed = false
                } catch {
                    guard !Task.isCancelled, model.profile?.id == owner else { return }
                    page = nil; failed = true
                }
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
            }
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
    private func refresh() { cursor = ""; generation = UUID() }
}

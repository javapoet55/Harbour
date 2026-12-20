import SwiftUI

extension AppModel {
    func todayAnalysis(at now: Date) -> ScheduleIntelligenceResponse.Today? {
        guard let today = scheduleIntelligence?.today,
              today.day == CalendarDates(timeZone: today.timeZone).key(now) else { return nil }
        return today
    }

    func todayQueue(actions: [TaskAction], at now: Date) -> TodayActionQueue {
        let zone = agenda?.timeZone ?? profile?.timeZone ?? TimeZone.current.identifier
        return TodayActionQueue(actions: actions, tasks: tasks, now: now, timeZone: TimeZone(identifier: zone) ?? .current)
    }

    func todayAttention(queue: TodayActionQueue, at now: Date) -> TodayAttention {
        TodayAttention(tasks: tasks, queue: queue, now: now, checks: todayAnalysis(at: now)?.attention ?? [])
    }
}

struct TodayAttentionSheet: View {
    @EnvironmentObject private var model: AppModel
    @ObservedObject private var coordinator = TaskActionCoordinator.shared
    let includeFollowUps: Bool

    var body: some View {
        TimelineView(.periodic(from: .now, by: 60)) { context in
            let queue = model.todayQueue(actions: includeFollowUps ? coordinator.actions : [], at: context.date)
            TodayAttentionList(liveAttention: model.todayAttention(queue: queue, at: context.date),
                               liveDismissed: includeFollowUps ? coordinator.actions.filter { $0.canRestoreFollowUp(at: context.date) } : [])
        }
    }
}

private struct TodayAttentionList: View {
    let liveAttention: TodayAttention
    let liveDismissed: [TaskAction]
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    // Keep the row and its follow-up in place when the save updates the model before the exit ends.
    @State private var completing: (id: String, attention: TodayAttention, dismissed: [TaskAction])?
    @State private var departing = false
    @State private var completionError: String?
    private var attention: TodayAttention { completing?.attention ?? liveAttention }
    private var dismissed: [TaskAction] { completing?.dismissed ?? liveDismissed }
    @EnvironmentObject private var model: AppModel
    @State private var reviewID: String?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @State private var editing: NexdoTask?
    @State private var rescheduling = false
    @State private var start = Date().addingTimeInterval(3600)
    @State private var saving = false
    @State private var failure: String?

    private var tasks: [NexdoTask] { attention.overdue }
    private var checks: [ScheduleIntelligenceResponse.Today.AttentionItem] { attention.checks }

    var body: some View {
        List {
            if attention.isEmpty && !model.tasksLoadFailed {
                ContentUnavailableView("All caught up", systemImage: "checkmark.circle", description: Text("Nothing needs attention right now."))
            }
            if model.tasksLoadFailed {
                Text("Couldn’t refresh tasks. Pull down to retry.").foregroundStyle(.secondary)
            }
            if !attention.standaloneFollowUps.isEmpty {
                Section("Follow-ups due") {
                    ForEach(attention.standaloneFollowUps) { action in
                        Button { reviewID = action.id } label: {
                            Label(action.sourceTitle, systemImage: "bell.fill")
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        }
                        .accessibilityHint("Review follow-up")
                    }
                }
            }
            if !tasks.isEmpty {
                Section("\(tasks.count) overdue task\(tasks.count == 1 ? "" : "s")") {
                    ForEach(tasks) { task in overdueRow(task) }
                }
                Section {
                    Button { start = Date().addingTimeInterval(3600); rescheduling = true } label: {
                        Label {
                            Text("Reschedule all")
                        } icon: {
                            Image(systemName: "calendar")
                                .renderingMode(.template)
                                .foregroundStyle(.white)
                        }
                            .font(.headline)
                            .frame(maxWidth: .infinity, minHeight: 52)
                    }.buttonStyle(NexdoGradientButtonStyle()).disabled(model.busy || saving || completing != nil)
                        .padding(.vertical, 8)
                        .listRowBackground(Color(uiColor: .systemGray5))
                } footer: { Text("Complete a task or choose a new date.") }
            }
            if !checks.isEmpty {
                Section("Schedule checks") {
                    ForEach(checks) { check in
                        NavigationLink {
                            List {
                                Text(check.explanation)
                                Text(check.recommendedAction).foregroundStyle(.secondary)
                                ForEach(model.tasks.filter { check.taskIds?.contains($0.id) == true }) { task in
                                    Button(task.title) { editing = task }
                                }
                            }.navigationTitle(check.title).navigationBarTitleDisplayMode(.inline)
                        } label: { Text(check.title).font(.headline) }
                    }
                }
            }
            if let failure { Text(failure).foregroundStyle(.red) }
        }
        .listSectionSpacing(24)
        .alert("Couldn’t complete task", isPresented: Binding(
            get: { completionError != nil }, set: { if !$0 { completionError = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: { Text(completionError ?? "") }
        .tint(.nexdoReadableIndigo)
        .navigationTitle("Needs attention").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Close") { dismiss() }.tint(.nexdoReadableIndigo).disabled(saving) } }
        .navigationDestination(item: $reviewID) { id in
            TodayFollowUpsView(selectedActionID: id)
        }
        .interactiveDismissDisabled(saving)
        .refreshable { await model.refreshTasks(); await model.refreshScheduleIntelligence() }
        .sheet(item: $editing, onDismiss: { Task { await model.refreshTasks(); await model.refreshScheduleIntelligence() } }) { task in
            NavigationStack { TaskEditor(task: task) }
        }
        .sheet(isPresented: $rescheduling) {
            NavigationStack {
                Form {
                    DatePicker("Start at", selection: $start, in: Date()...)
                    Text("Schedule overdue tasks one after another, using each task’s duration. Existing calendar events are not moved.")
                    if let failure { Text(failure).foregroundStyle(.red) }
                    Button(saving ? "Rescheduling…" : "Reschedule \(tasks.count) task\(tasks.count == 1 ? "" : "s")") { Task { await rescheduleAll() } }
                        .disabled(saving || model.busy || tasks.isEmpty || start <= Date())
                }.navigationTitle("Reschedule all").navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { rescheduling = false }.tint(.nexdoReadableIndigo).disabled(saving) } }
                    .interactiveDismissDisabled(saving)
            }.tint(.nexdoReadableIndigo).presentationDetents([.medium, .large])
        }
    }

    private func overdueRow(_ task: NexdoTask) -> some View {
        let checked = completing?.id == task.id
        let leaving = checked && departing
        let slide = leaving && !reduceMotion
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 12) {
                Button { complete(task) } label: {
                    Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                        .font(.title2).foregroundStyle(Color.nexdoReadableIndigo)
                        .contentTransition(reduceMotion ? .identity : .symbolEffect(.replace))
                        .frame(width: 44, height: 44)
                }.buttonStyle(.borderless).disabled(model.busy || saving || completing != nil)
                    .accessibilityLabel("Complete \(task.title)")
                Button { editing = task } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        let title = Text(task.title).font(.headline)
                        title.foregroundStyle(Color.nexdoInk)
                            .overlay {
                                // Use the same text layout so each wrapped line gets its own strike.
                                title.strikethrough(true, color: Color.nexdoReadableIndigo)
                                    .foregroundStyle(Color.nexdoInk)
                                    .mask {
                                        Rectangle().scaleEffect(x: checked ? 1 : 0, y: 1, anchor: .leading)
                                    }
                                    .accessibilityHidden(true)
                            }
                        if let due = (task.startAt ?? task.dueAt).flatMap(ServerDate.parse) {
                            Text("Overdue · \(due.formatted(.dateTime.month(.abbreviated).day()))")
                                .font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }.buttonStyle(.borderless)
                Button { editing = task } label: {
                    Image(systemName: "calendar").frame(width: 44, height: 44)
                        .foregroundStyle(Color.nexdoReadableIndigo)
                        .background(Color.nexdoReadableIndigo.opacity(colorScheme == .dark ? 0.12 : 0.06), in: RoundedRectangle(cornerRadius: 12))
                }.buttonStyle(.borderless).accessibilityLabel("Reschedule \(task.title)")
            }
            if let action = attention.followUpByTask[task.id] {
                Button { reviewID = action.id } label: {
                    HStack {
                        Label("Review follow-up", systemImage: "bell.fill")
                        Spacer()
                        Image(systemName: "chevron.right").font(.caption)
                    }.font(.subheadline.weight(.semibold))
                        .frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.borderless)
                    .accessibilityLabel("Review follow-up for \(task.title)")
                    .accessibilityIdentifier("today.followUp.\(task.id)")
            } else if let action = dismissed.first(where: { $0.taskId == task.id }) {
                Button {
                    TaskActionCoordinator.shared.update(action.id) { _ = $0.restoreFollowUp(at: Date()) }
                } label: {
                    Label("Restore follow-up", systemImage: "bell.badge")
                        .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
                }.buttonStyle(.borderless).disabled(model.busy || saving)
                    .accessibilityLabel("Restore follow-up for \(task.title)")
                    .accessibilityHint("Return the dismissed reminder to Today")
                    .accessibilityIdentifier("today.restoreFollowUp.\(task.id)")
            }
        }.padding(.vertical, 12)
            .allowsHitTesting(completing == nil)
            .visualEffect { content, geometry in
                content.offset(x: slide ? geometry.size.width : 0)
            }
            .opacity(leaving ? 0 : 1)
            .listRowBackground(Color(uiColor: .systemGray5))
    }

    private func complete(_ task: NexdoTask) {
        guard completing == nil, !model.busy, !saving else { return }
        let strikeDuration: Double = reduceMotion ? 0 : 0.24
        let earliestExit = ContinuousClock.now.advanced(by: .seconds(strikeDuration + 0.1))
        withAnimation(reduceMotion ? nil : .easeOut(duration: strikeDuration)) {
            completing = (task.id, liveAttention, liveDismissed)
        }
        Task { @MainActor in
            do {
                try await model.changeTaskStatus(task, status: "COMPLETED")
                guard !model.tasks.contains(where: { $0.id == task.id && !$0.isDone }) else {
                    throw APIError.invalidResponse
                }
                try? await Task.sleep(until: earliestExit, clock: .continuous)
                withAnimation(.easeIn(duration: reduceMotion ? 0.15 : 0.32)) {
                    departing = true
                } completion: {
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                        completing = nil
                        departing = false
                    }
                }
            } catch {
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { completing = nil }
                completionError = error.localizedDescription
            }
        }
    }

    private func rescheduleAll() async {
        guard !saving, start > Date() else { return }
        saving = true; failure = nil
        defer { saving = false }
        do {
            try await model.rescheduleOverdue(tasks, startingAt: start)
            rescheduling = false
        } catch let problem as AppModel.BatchScheduleFailure {
            start = problem.retryAt
            failure = "Couldn’t reschedule \(problem.task). \(problem.reason) Any earlier changes were saved."
        } catch is CancellationError { return }
        catch { failure = error.localizedDescription }
        await model.refreshToday()
    }
}

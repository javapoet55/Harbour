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
            TodayAttentionList(attention: model.todayAttention(queue: queue, at: context.date),
                               dismissed: includeFollowUps ? coordinator.actions.filter { $0.canRestoreFollowUp(at: context.date) } : [])
        }
    }
}

private struct TodayAttentionList: View {
    let attention: TodayAttention
    let dismissed: [TaskAction]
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
                    ForEach(tasks) { task in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 12) {
                                Button {
                                    Task {
                                        do {
                                            try await model.changeTaskStatus(task, status: "COMPLETED")
                                            await model.refreshScheduleIntelligence()
                                        } catch { failure = error.localizedDescription }
                                    }
                                } label: {
                                    Image(systemName: "circle").font(.title2).frame(width: 44, height: 44)
                                        .foregroundStyle(Color.nexdoReadableIndigo)
                                }.buttonStyle(.borderless).disabled(model.busy || saving)
                                    .accessibilityLabel("Complete \(task.title)")
                                Button { editing = task } label: {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(task.title).font(.headline).foregroundStyle(Color.nexdoInk)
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
                            .listRowBackground(Color(uiColor: .systemGray5))
                    }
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
                    }.buttonStyle(NexdoGradientButtonStyle()).disabled(model.busy || saving)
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

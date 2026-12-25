import Foundation
import SwiftUI

struct TaskDetailsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let task: NexdoTask
    enum InitialSection { case notes, schedule }
    private let initialSection: InitialSection?
    private enum Panel: String { case schedule, next, steps, notes, settings }
    @State private var editingLinkedTitle = false
    @State private var expanded: Set<Panel> = []
    @ObservedObject private var coordinator = TaskActionCoordinator.shared
    @State private var openedTrip = false
    @State private var draft: TaskDraft
    @State private var original: TaskDraft
    @State private var newStep = ""
    @State private var hasBusinessResearch = false
    @State private var showMoreDetails = false
    @State private var confirmingDelete = false
    @State private var working = false
    @State private var message: String?
    @FocusState private var focus: Field?
    enum Field: Hashable { case title, step, notes, agentLocation, agentDraft(String) }

    init(task: NexdoTask, initialSection: InitialSection? = nil) {
        self.task = task
        self.initialSection = initialSection
        _draft = State(initialValue: TaskDraft(task: task))
        _original = State(initialValue: TaskDraft(task: task))
    }

    private var currentTask: NexdoTask { model.tasks.first { $0.id == task.id } ?? task }
    private var zone: TimeZone { TimeZone(identifier: model.profile?.timeZone ?? task.timeZone ?? TimeZone.current.identifier) ?? .current }
    private var blocked: Bool { working || model.busy }
    private var dirty: Bool { draft != original || !newStep.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var headerTitle: String { draft.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? currentTask.title : draft.title }

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        if !hasBusinessResearch {
                            let links = TaskTitleLink.detect(in: headerTitle)
                            if links.isEmpty || editingLinkedTitle || focus == .title {
                                TextField("Task title", text: $draft.title, axis: .vertical)
                                    .font(.title.bold()).focused($focus, equals: .title)
                                    .accessibilityLabel("Task title").id(Field.title)
                                    .onAppear { if editingLinkedTitle { focus = .title } }
                            } else {
                                HStack {
                                    Text(TaskTitleLink.attributedTitle(headerTitle, links: links))
                                        .font(.title.bold()).lineLimit(3).accessibilityAddTraits(.isHeader)
                                    Spacer()
                                    Button { editingLinkedTitle = true } label: {
                                        Image(systemName: "pencil").frame(width: 44, height: 44)
                                    }.accessibilityLabel("Edit task title")
                                }
                            }
                            if let label = currentTask.lifeReminderLabel {
                                Label(label, systemImage: "sparkles").foregroundStyle(headerAccent)
                                    .accessibilityLabel("Smart reminder: \(label)")
                            }
                            titleLinkActions(links)
                        }
                        if let url = AppEnvironment.shoppingTrip(task.id) { Link("Review shopping list", destination: url) }
                        TaskAgentCard(taskID: task.id, focusedField: $focus) { hasBusinessResearch = $0 }
                        if hasBusinessResearch { agentTaskInformation }
                        if !hasBusinessResearch || showMoreDetails { panels }
                    }
                    .padding(20)
                    .disabled(blocked)
                }
                .onAppear {
                    if !openedTrip, let url = AppEnvironment.shoppingTrip(task.id) {
                        openedTrip = true
                        openURL(url)
                    }
                    if let initialSection {
                        showMoreDetails = true
                        expanded.insert(initialSection == .notes ? .notes : .schedule)
                        DispatchQueue.main.async {
                            if initialSection == .notes { focus = .notes; proxy.scrollTo(Field.notes, anchor: .center) }
                            else { proxy.scrollTo("schedule", anchor: .center) }
                        }
                    }
                }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: focus) { _, value in
                    if value != .title { editingLinkedTitle = false }
                    if let value { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { proxy.scrollTo(value, anchor: .center) } }
                }
            }
        }
        .foregroundStyle(Color.nexdoInk)
        .background(Color(uiColor: .systemBackground))
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if focus == nil { footer }
        }
        .environment(\.timeZone, zone)
        .interactiveDismissDisabled(blocked)
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) { Spacer(); Button("Done") { focus = nil } }
        }
        .onChange(of: currentTask.title) { _, title in
            if draft.title == original.title { draft.title = title }
            original.title = title
        }
        .onChange(of: currentTask.subtasks) { _, steps in
            if draft.steps == original.steps { draft.steps = steps ?? [] }
            original.steps = steps ?? []
        }
        .onDisappear { focus = nil }
        .alert("Task details", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(message ?? "") }
    }

    // Brand indigo is too dark on the sheet's dark-mode surfaces. Keep the original light appearance.
    private var headerAccent: Color {
        colorScheme == .dark ? Color(red: 184.0 / 255, green: 173.0 / 255, blue: 1) : .nexdoIndigo
    }

    private var header: some View {
        HStack {
            Text("Task details").font(.headline)
            Spacer()
            Menu {
                Button("Delete task", systemImage: "trash", role: .destructive) { confirmingDelete = true }
            } label: {
                Image(systemName: "ellipsis").frame(width: 44, height: 44)
            }.accessibilityLabel("More task actions")
            .confirmationDialog("Delete this task and cancel its reminders?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete task", role: .destructive) {
                    run {
                        try await model.changeTaskStatus(currentTask, status: "CANCELLED")
                        closeTaskDetails()
                    }
                }
                Button("Cancel", role: .cancel) {}
            }
            Button(action: closeTaskDetails) {
                Image(systemName: "xmark").frame(width: 44, height: 44)
                    .background(headerAccent.opacity(0.1), in: Circle())
            }.accessibilityLabel("Close task details")
        }.padding(.horizontal, 20).padding(.top, 12).disabled(blocked)
    }

    private func dateText(_ pattern: String) -> String {
        guard let date = draft.schedule else { return "" }
        let formatter = DateFormatter()
        formatter.timeZone = zone
        formatter.dateFormat = pattern
        return formatter.string(from: date)
    }

    private var settingsSummary: String {
        let folder = model.projects.first { $0.id == draft.projectId }?.name ?? (draft.projectId == nil ? "No folder" : "Assigned folder")
        return [folder, draft.recurrence == "NONE" ? "No repeat" : draft.recurrence.capitalized,
                draft.critical ? "Important reminders on" : "Important reminders off"].joined(separator: " · ")
    }

    @ViewBuilder private var panels: some View {
        panel(.schedule, draft.schedule == nil ? "Unscheduled" : dateText("EEEE · h:mm a"), "calendar",
              "\(draft.duration) min · \(draft.priority.capitalized) priority") {
            schedule
            if !hasBusinessResearch { metadata }
        }.id("schedule")
        panel(.notes, "Notes", "note.text", draft.notes.isEmpty ? "Add" : draft.notes) {
            TextField("Context, links, or anything you need to remember...", text: $draft.notes, axis: .vertical)
                .lineLimit(4...20).focused($focus, equals: .notes)
                .accessibilityLabel("Task notes")
                .modifier(DetailInput())
        }.id(Field.notes)
        panel(.settings, "Settings", "slider.horizontal.3", settingsSummary) {
            if !hasBusinessResearch { field("PROJECT") { ProjectAssignmentField(projectID: $draft.projectId) } }
            field("REPEAT") {
                menu("Repeat", value: $draft.recurrence, options: ["NONE", "DAILY", "WEEKLY", "MONTHLY", "YEARLY"])
            }
            Toggle(isOn: $draft.critical) {
                VStack(alignment: .leading, spacing: 5) {
                    Text("Important reminders").font(.subheadline.weight(.semibold))
                    Text("Use escalation channels").font(.caption).foregroundStyle(Color.nexdoSecondary)
                }
            }.toggleStyle(DetailCheckboxStyle())
        }
        if !hasBusinessResearch {
            let action = coordinator.action(for: task.id)
            let history = currentTask.isDone && DeterministicTaskActionDetector().detect(title: currentTask.title) != nil
            let clarify = (currentTask.subtasks ?? []).isEmpty && TaskActionClarification.isCandidate(currentTask.title)
            if history || (!currentTask.isDone && currentTask.status != "CANCELLED" && (action != nil || clarify)) {
                panel(.next, "Next step", "arrow.right.circle", history ? "History" : action.map { "Contact " + $0.contactName } ?? "Add") {
                    TaskActionCard(task: currentTask)
                }
            }
        }
        let count = draft.steps.count
        panel(.steps, "Steps", "checklist", count == 0 ? "0" : "\(draft.steps.filter { $0.completedAt != nil }.count)/\(count)") {
            steps
        }.id(Field.step)
    }

    private func panel<Content: View>(_ key: Panel, _ title: String, _ icon: String, _ summary: String,
                                      @ViewBuilder content: () -> Content) -> some View {
        let open = expanded.contains(key)
        let stacked = key == .schedule || key == .settings || typeSize.isAccessibilitySize
        return VStack(spacing: 0) {
            Button {
                focus = nil
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) {
                    if open { expanded.remove(key) } else { expanded.insert(key) }
                }
            } label: {
                HStack(spacing: 12) {
                    if key == .schedule && draft.schedule != nil {
                        VStack(spacing: 0) {
                            Text(dateText("MMM").uppercased()).font(.caption2.bold()).foregroundStyle(headerAccent)
                            Text(dateText("d")).font(.title3.bold())
                        }.padding(8).background(Color(uiColor: .systemBackground), in: RoundedRectangle(cornerRadius: 12))
                    } else { taskIcon(icon, color: headerAccent) }
                    VStack(alignment: .leading, spacing: 4) {
                        Text(title).font(.headline)
                        if stacked { Text(summary).font(.subheadline).foregroundStyle(Color.nexdoSecondary) }
                    }.layoutPriority(1)
                    Spacer(minLength: 0)
                    if !stacked {
                        Text(summary).lineLimit(1).font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                            .padding(.horizontal, 7).background(headerAccent.opacity(key == .steps ? 0.12 : 0), in: Capsule())
                    }
                    Image(systemName: open ? "chevron.up" : "chevron.down").font(.caption.bold()).foregroundStyle(headerAccent)
                }.padding(14).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("task.panel." + key.rawValue)
                .accessibilityValue(open ? "Expanded" : "Collapsed")
            // Retain local contact and next-step drafts while collapsed.
            if open || key == .next {
                VStack(alignment: .leading, spacing: 12) { content() }
                    .padding(.horizontal, 12).padding(.bottom, 12)
                    .frame(height: open ? nil : 0).clipped().accessibilityHidden(!open).allowsHitTesting(open)
            }
        }.background(headerAccent.opacity(key == .schedule ? 0.09 : 0.015), in: RoundedRectangle(cornerRadius: 18))
            .overlay(RoundedRectangle(cornerRadius: 18).stroke(headerAccent.opacity(0.16)))
    }

    // The two-line title may hide a number or URL; always offer the full destination.
    @ViewBuilder private func titleLinkActions(_ links: [TaskTitleLink]) -> some View {
        if let first = links.first {
            let allPhones = links.allSatisfy { $0.isPhone }
            let allWeb = links.allSatisfy { !$0.isPhone }
            if links.count == 1 {
                Link(destination: first.url) {
                    Label(first.isPhone ? "Call number" : "Open link", systemImage: first.isPhone ? "phone" : "arrow.up.right.square")
                        .font(.subheadline.weight(.semibold))
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityHint(first.displayDestination)
                .foregroundStyle(Color(uiColor: .link))
                .disabled(blocked)
            } else {
                Menu {
                    ForEach(links, id: \.range.lowerBound) { link in
                        Button {
                            openURL(link.url)
                        } label: {
                            Label(link.isPhone ? "Call \(link.displayDestination)" : link.displayDestination,
                                  systemImage: link.isPhone ? "phone" : "arrow.up.right.square")
                        }
                    }
                } label: {
                    Label(allPhones ? "Call numbers" : allWeb ? "Open links" : "Call or open link",
                          systemImage: allPhones ? "phone" : "arrow.up.right.square")
                        .font(.subheadline.weight(.semibold))
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .foregroundStyle(Color(uiColor: .link))
                .disabled(blocked)
            }
        }
    }

    private var actions: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout()) : AnyLayout(HStackLayout(spacing: 10))
        return layout {
            Button {
                run { try await model.changeTaskStatus(currentTask, status: "IN_PROGRESS") }
            } label: {
                Label(currentTask.status == "IN_PROGRESS" ? "In progress" : "Start task", systemImage: "play.fill")
                    .font(.subheadline.bold()).frame(maxWidth: .infinity, minHeight: 46)
            }.buttonStyle(.plain).foregroundStyle(.white).background(Color.nexdoIndigo, in: RoundedRectangle(cornerRadius: 13))
                .disabled(currentTask.isDone || currentTask.status == "IN_PROGRESS")
                .opacity(currentTask.isDone || currentTask.status == "IN_PROGRESS" ? 0.5 : 1)
            if model.focusSession?.taskID != task.id {
                Button { run { try await model.startFocus(currentTask, minutes: draft.duration) } } label: {
                    Label("Focus \(draft.duration)m", systemImage: "timer")
                }.buttonStyle(DetailOutlineButton(animatedBorder: true))
                    .accessibilityLabel("Start a \(draft.duration)-minute focus session")
                    .disabled(currentTask.isDone || !["INBOX", "PLANNED", "IN_PROGRESS"].contains(currentTask.status))
            }
        }
    }

    private var agentTaskInformation: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("TASK INFORMATION").font(.caption.weight(.bold)).tracking(1.8).foregroundStyle(Color.nexdoSecondary)
                Spacer()
                Menu {
                    Button(showMoreDetails ? "Hide additional details" : "Show additional details", systemImage: "slider.horizontal.3") {
                        focus = nil
                        showMoreDetails.toggle()
                    }
                } label: {
                    Image(systemName: "slider.horizontal.3")
                        .font(.title3).foregroundStyle(Color.nexdoIndigo)
                        .frame(width: 44, height: 44)
                        .background(Color.nexdoIndigo.opacity(0.06), in: Circle())
                }
                .accessibilityLabel("Additional task details")
                .accessibilityValue(showMoreDetails ? "Shown" : "Hidden")
            }
            VStack(spacing: 18) {
                HStack(spacing: 10) {
                    taskIcon("doc.text", color: .nexdoBlue)
                    VStack(alignment: .leading, spacing: 5) {
                        Text("Task").font(.caption).foregroundStyle(Color.nexdoSecondary)
                        TextField("Task", text: $draft.title).focused($focus, equals: .title).submitLabel(.done).onSubmit { focus = nil }.modifier(DetailInput()).accessibilityLabel("Task title")
                        titleLinkActions(TaskTitleLink.detect(in: headerTitle))
                    }
                }
                let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 14)) : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
                layout {
                    HStack(spacing: 8) {
                        taskIcon("flag", color: .purple)
                        VStack(alignment: .leading, spacing: 5) {
                            Text("Priority").font(.caption).foregroundStyle(Color.nexdoSecondary)
                            menu("Priority", value: $draft.priority, options: ["LOW", "NORMAL", "HIGH", "CRITICAL"])
                        }
                    }
                    HStack(spacing: 8) {
                        taskIcon("clock", color: .green)
                        VStack(alignment: .leading, spacing: 5) {
                            Text("Estimate").font(.caption).foregroundStyle(Color.nexdoSecondary)
                            Menu {
                                ForEach(Array(Set([15, 30, 45, 60, 90, 120, draft.duration])).sorted(), id: \.self) { minutes in
                                    Button("\(minutes) min") { draft.duration = minutes }
                                }
                            } label: { menuLabel("\(draft.duration) min") }.accessibilityLabel("Estimate")
                        }
                    }
                }
                HStack(spacing: 10) {
                    taskIcon("folder", color: .orange)
                    VStack(alignment: .leading, spacing: 5) {
                        Text("Folder").font(.caption).foregroundStyle(Color.nexdoSecondary)
                        ProjectAssignmentField(projectID: $draft.projectId)
                    }
                }
            }.font(.subheadline).padding(14).background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18))
                .overlay(RoundedRectangle(cornerRadius: 18).stroke(Color.nexdoIndigo.opacity(0.05)))
                .shadow(color: Color.nexdoIndigo.opacity(0.04), radius: 10, y: 4)
        }
    }
    private func taskIcon(_ name: String, color: Color) -> some View {
        Image(systemName: name).font(.title3).foregroundStyle(color).frame(width: 36, height: 42)
            .background(color.opacity(0.09), in: RoundedRectangle(cornerRadius: 12)).accessibilityHidden(true)
    }

    private var metadata: some View {
        VStack(alignment: .leading, spacing: 16) {
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 16)) : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
            layout {
                field("PRIORITY") { menu("Priority", value: $draft.priority, options: ["LOW", "NORMAL", "HIGH", "CRITICAL"]) }
                field("ESTIMATE") {
                    Menu {
                        ForEach(Array(Set([15, 30, 45, 60, 90, 120, draft.duration])).sorted(), id: \.self) { minutes in
                            Button("\(minutes) min") { draft.duration = minutes }
                        }
                        ControlGroup {
                            Button("Less", systemImage: "minus") { draft.duration = max(1, draft.duration - 5) }
                            Button("More", systemImage: "plus") { draft.duration = min(1440, draft.duration + 5) }
                        }
                    } label: { menuLabel("\(draft.duration) min") }
                    .accessibilityLabel("Estimate").accessibilityValue("\(draft.duration) minutes")
                }
            }
        }
    }

    private var schedule: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionLabel("SCHEDULE")
            if draft.schedule != nil {
                let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 12))
                layout {
                    DatePicker("Schedule date", selection: scheduleBinding, displayedComponents: .date)
                        .datePickerStyle(.compact).labelsHidden()
                        .accessibilityLabel("Schedule date")
                        .frame(minHeight: 44)
                    DatePicker("Start time", selection: scheduleBinding, displayedComponents: .hourAndMinute)
                        .datePickerStyle(.compact).labelsHidden()
                        .accessibilityLabel("Start time")
                        .frame(minHeight: 44)
                }
            } else {
                Button { draft.schedule = Date() } label: { Label("Set date and start time", systemImage: "calendar") }
                    .buttonStyle(DetailOutlineButton())
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
            .padding(12).background(.background, in: RoundedRectangle(cornerRadius: 17))
            .overlay(RoundedRectangle(cornerRadius: 17).stroke(Color.nexdoIndigo.opacity(0.16)))
    }

    private var scheduleBinding: Binding<Date> {
        Binding(get: { draft.schedule ?? Date() }, set: { draft.schedule = $0 })
    }

    private var steps: some View {
        field("STEPS") {
            VStack(spacing: 8) {
                ForEach(draft.steps) { step in
                    HStack {
                        Image(systemName: step.completedAt == nil ? "circle" : "checkmark.circle.fill").accessibilityHidden(true)
                        Text(step.title).frame(maxWidth: .infinity, alignment: .leading)
                        Button {
                            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) { draft.steps.removeAll { $0.id == step.id } }
                        } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }
                            .accessibilityLabel("Remove step \(step.title)")
                    }.modifier(DetailInput())
                }
                HStack(spacing: 8) {
                    TextField("Add a step", text: $newStep).focused($focus, equals: .step)
                        .submitLabel(.done).onSubmit(addStep).accessibilityLabel("Add task step")
                        .modifier(DetailInput())
                    Button("Add", action: addStep).buttonStyle(DetailOutlineButton())
                        .fixedSize(horizontal: true, vertical: false)
                        .disabled(newStep.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft.steps.count >= 50)
                }
                if draft.steps.count >= 50 { Text("Up to 50 steps per task.").font(.caption).foregroundStyle(Color.nexdoSecondary) }
            }
        }
    }

    private var footer: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 12))
        return VStack(spacing: 8) {
            if !hasBusinessResearch {
                if model.focusSession?.taskID == task.id { FocusSessionStrip() }
                actions
            }
            layout {
                Button {
                    run {
                        // Save the edit buffer before the status branch, which ignores form fields.
                        if dirty { try await persist() }
                        try await model.changeTaskStatus(currentTask, status: currentTask.isDone ? "PLANNED" : "COMPLETED")
                        dismiss()
                    }
                } label: { Label(currentTask.isDone ? "Mark incomplete" : "Mark complete", systemImage: "checkmark") }
                .buttonStyle(DetailOutlineButton(greenBackground: true))
                    .accessibilityLabel(currentTask.isDone ? "Mark task incomplete" : "Mark task complete")
                    .disabled(!draft.isValid)
                if dirty {
                    Button {
                        run { try await persist(); dismiss() }
                    } label: {
                        HStack {
                            if working { ProgressView().tint(.white) }
                            Text(working ? "Saving…" : "Save changes").font(.subheadline.weight(.semibold))
                        }.frame(maxWidth: .infinity, minHeight: 46)
                            .padding(.horizontal, 12).foregroundStyle(.white)
                            .background(NexdoTheme.saveGradient, in: Capsule())
                    }.buttonStyle(.plain).accessibilityLabel("Save task changes")
                        .disabled(!draft.isValid || !dirty)
                        .opacity(draft.isValid && dirty ? 1 : 0.55)
                }
            }
        }.disabled(blocked).padding(.horizontal, 16).padding(.vertical, 12)
            .background(.regularMaterial)
            .overlay(alignment: .top) { Divider().overlay(Color.nexdoIndigo.opacity(0.1)) }
    }

    private func addStep() {
        let value = newStep.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, draft.steps.count < 50 else { return }
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) {
            draft.steps.append(TaskStep(id: UUID().uuidString, title: value, completedAt: nil, sortOrder: draft.steps.count))
            newStep = ""
        }
    }

    private func persist() async throws {
        addStep()
        guard newStep.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw TaskEditError.stepLimit }
        try await model.saveTaskDetails(task: currentTask, draft: draft, original: original)
        original = draft
    }

    private func run(_ action: @escaping @MainActor () async throws -> Void) {
        guard !blocked else { return }
        focus = nil; working = true
        Task { @MainActor in
            defer { working = false }
            do { try await action() }
            catch is CancellationError { /* Keep edits available after declining a schedule warning. */ }
            catch { message = (error as? TaskEditError)?.errorDescription ?? "Couldn’t update your task. Your edits are still here. Please try again." }
        }
    }

    private func closeTaskDetails() {
        focus = nil
        dismiss()
    }

    private func sectionLabel(_ title: String) -> some View {
        Text(title).font(.caption.weight(.bold)).foregroundStyle(Color.nexdoSecondary).accessibilityAddTraits(.isHeader)
    }
    private func field<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) { sectionLabel(title); content() }.frame(maxWidth: .infinity, alignment: .leading)
    }
    private func menu(_ title: String, value: Binding<String>, options: [String]) -> some View {
        Menu {
            Picker(title, selection: value) {
                ForEach(Array(Set(options + [value.wrappedValue])).sorted(), id: \.self) { item in
                    Text(item == "NONE" ? "Does not repeat" : item.capitalized).tag(item)
                }
            }
        } label: { menuLabel(value.wrappedValue == "NONE" ? "Does not repeat" : value.wrappedValue.capitalized) }
            .accessibilityLabel(title).accessibilityValue(value.wrappedValue == "NONE" ? "Does not repeat" : value.wrappedValue.capitalized)
    }
    private func menuLabel(_ title: String) -> some View {
        HStack { Text(title); Spacer(minLength: 8); Image(systemName: "chevron.down").font(.caption) }
            .modifier(DetailInput())
    }
}

/// Detect links in the original title rather than its truncated on-screen representation.
private struct TaskTitleLink {
    let range: Range<String.Index>
    let url: URL

    var isPhone: Bool { url.scheme?.lowercased() == "tel" }
    var displayDestination: String { isPhone ? String(url.absoluteString.dropFirst(4)) : url.absoluteString }

    static func detect(in title: String) -> [TaskTitleLink] {
        let types = NSTextCheckingResult.CheckingType.link.rawValue | NSTextCheckingResult.CheckingType.phoneNumber.rawValue
        guard let detector = try? NSDataDetector(types: types) else { return [] }
        return detector.matches(in: title, range: NSRange(title.startIndex..<title.endIndex, in: title)).compactMap { match in
            guard let range = Range(match.range, in: title) else { return nil }
            if match.resultType == .phoneNumber || match.url?.scheme?.lowercased() == "tel" {
                let raw = String(title[range])
                let suffix = String(title[range.upperBound...])
                // Never silently strip extensions or dial a partial number.
                guard suffix.range(of: #"^(?:\s*(?:ext(?:ension)?\.?|x|#)\s*[:.=]?\s*\d|[,;]\d)"#, options: [.regularExpression, .caseInsensitive]) == nil,
                      let url = phoneURL(raw) else { return nil }
                return TaskTitleLink(range: range, url: url)
            }
            guard let url = match.url,
                  let scheme = url.scheme?.lowercased(),
                  ["http", "https"].contains(scheme),
                  let host = url.host, !host.isEmpty else { return nil }
            return TaskTitleLink(range: range, url: url)
        }
    }

    private static func phoneURL(_ raw: String) -> URL? {
        let text = raw.lowercased().hasPrefix("tel:") ? String(raw.dropFirst(4)) : raw
        guard text.range(of: #"^\+?[0-9()\s.-]+$"#, options: .regularExpression) != nil,
              text.range(of: #"^(?:\d{4}[-.]\d{1,2}[-.]\d{1,2}|\d{1,2}[-.]\d{1,2}[-.]\d{4}|\d{1,3}(?:\.\d{1,3}){3})$"#, options: .regularExpression) == nil else { return nil }
        let digits = text.filter { "0123456789".contains($0) }
        guard (7...15).contains(digits.count),
              digits.range(of: #"^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$"#, options: .regularExpression) == nil else { return nil }
        return URL(string: "tel:" + (text.hasPrefix("+") ? "+" : "") + digits)
    }

    static func attributedTitle(_ title: String, links: [TaskTitleLink]) -> AttributedString {
        var result = AttributedString()
        var cursor = title.startIndex
        for link in links {
            result += AttributedString(String(title[cursor..<link.range.lowerBound]))
            var linkedText = AttributedString(String(title[link.range]))
            linkedText.link = link.url
            linkedText.foregroundColor = Color(uiColor: .link)
            result += linkedText
            cursor = link.range.upperBound
        }
        result += AttributedString(String(title[cursor...]))
        return result
    }
}

private struct DetailInput: ViewModifier {
    var focused = false
    func body(content: Content) -> some View {
        content.padding(.horizontal, 14).padding(.vertical, 11).frame(minHeight: 44)
            .background(.background, in: RoundedRectangle(cornerRadius: 13))
            .overlay(RoundedRectangle(cornerRadius: 13).stroke(focused ? Color.nexdoBlue : Color.nexdoIndigo.opacity(0.16), lineWidth: focused ? 2 : 1))
    }
}

private struct DetailOutlineButton: ButtonStyle {
    var animatedBorder = false
    var greenBackground = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.subheadline.weight(.semibold)).foregroundStyle(greenBackground ? Color.white : Color.nexdoInk)
            .frame(maxWidth: .infinity, minHeight: 44).padding(.horizontal, 14)
            .padding(.vertical, typeSize.isAccessibilitySize ? 8 : 0)
            .background {
                if greenBackground {
                    RoundedRectangle(cornerRadius: 13).fill(LinearGradient(
                        colors: [Color(red: 0, green: 0.68, blue: 0.39), Color(red: 0, green: 0.49, blue: 0.46)],
                        startPoint: .leading, endPoint: .trailing))
                } else {
                    RoundedRectangle(cornerRadius: 13).fill(Color(uiColor: .systemBackground))
                }
            }
            .overlay {
                if animatedBorder { FocusButtonBorder() }
                else if !greenBackground { RoundedRectangle(cornerRadius: 13).stroke(Color.nexdoIndigo.opacity(0.16)) }
            }
            .opacity(!isEnabled ? 0.45 : configuration.isPressed ? 0.65 : 1)
    }
}

private struct FocusButtonBorder: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion || scenePhase != .active || !isEnabled)) { context in
            let phase = reduceMotion ? 0 : context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 6) / 6
            RoundedRectangle(cornerRadius: 13).strokeBorder(
                AngularGradient(colors: [.nexdoBlue, .nexdoIndigo, .nexdoMagenta, .nexdoBlue], center: .center, angle: .degrees(phase * 360)),
                lineWidth: 2)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

private struct DetailCheckboxStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        Button { configuration.isOn.toggle() } label: {
            HStack(spacing: 12) {
                Image(systemName: configuration.isOn ? "checkmark.square.fill" : "square")
                    .foregroundStyle(configuration.isOn ? Color.nexdoIndigo : Color.nexdoSecondary)
                configuration.label.frame(maxWidth: .infinity, alignment: .leading)
            }.padding(16).frame(minHeight: 58)
                .background(.background, in: RoundedRectangle(cornerRadius: 17))
                .overlay(RoundedRectangle(cornerRadius: 17).stroke(Color.nexdoIndigo.opacity(0.16)))
                .contentShape(Rectangle())
        }.buttonStyle(.plain)
            .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label } }
    }
}

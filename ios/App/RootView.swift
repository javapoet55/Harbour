import SwiftUI
import AuthenticationServices
import CryptoKit

struct RootView: View {
    @State private var model: AppModel
    @StateObject private var moments: ImportantMomentsStore
    init() {
        let origin = AppEnvironment.apiBaseURL
        let model = AppModel(api: try! APIClient(baseURL: origin, store: KeychainSessionStore(origin: origin)), launchCache: LaunchCache())
        _model = State(initialValue: model)
        _moments = StateObject(wrappedValue: ImportantMomentsStore(api: model.momentAPI))
    }
    @ObservedObject private var momentRoutes = MomentNotificationRoute.shared
    @ObservedObject private var taskActions = TaskActionCoordinator.shared
    @Environment(\.scenePhase) private var phase
    @AppStorage("nexdo.installIntroductionCompleted") private var introductionCompleted = false
    @State private var startWithSignUp = false
    @State private var selectedTab: NexdoTab = .today
    var body: some View {
        // Read here, not only inside the alert's binding, so a new message always brings the alert up.
        let failure = model.error
        Group {
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-bug-capture-preview") {
                BugReportCapturePreview()
            } else if ProcessInfo.processInfo.arguments.contains("-bug-report-preview") {
                BugReportPreview()
            } else if ProcessInfo.processInfo.arguments.contains("-calendar-connect-preview") {
                NavigationStack { CalendarConnectionView() }
            } else if ProcessInfo.processInfo.arguments.contains("-help-design-preview") {
                NavigationStack { HelpView() }
            } else if ProcessInfo.processInfo.arguments.contains("-calorie-design-preview") {
                CalorieTrackerView()
            } else if ProcessInfo.processInfo.arguments.contains("-wellness-design-preview") {
                WellnessChooserView { _ in }
            } else if ProcessInfo.processInfo.arguments.contains("-pomodoro-design-preview") {
                PomodoroView(api: model.momentAPI, owner: "preview", preview: true)
            } else if ProcessInfo.processInfo.arguments.contains("-focus-next-design-preview") {
                DoNowView()
            } else if ProcessInfo.processInfo.arguments.contains("-task-details-design-preview") {
                TaskDetailsView(task: NexdoTask(id: "details-preview", title: "Grocery shops", status: "PLANNED", priority: "NORMAL", durationMin: 30, notes: nil, startAt: "2026-12-25T17:00:00Z", dueAt: nil))
            } else if ProcessInfo.processInfo.arguments.contains("-agent-design-preview") {
                TaskDetailsView(task: NexdoTask(id: "agent-preview", title: "Contact Plumbers", status: "PLANNED", priority: "NORMAL", durationMin: 30, notes: nil, startAt: nil, dueAt: nil))
            } else if ProcessInfo.processInfo.arguments.contains("-shopping-design-preview") {
                ShoppingDesignPreview()
            } else if ProcessInfo.processInfo.arguments.contains("-moments-design-preview") {
                MomentsDesignPreview()
            } else if ProcessInfo.processInfo.arguments.contains("-calendar-manual-preview") {
                NavigationStack { CalendarEventEditor() }
            } else if ProcessInfo.processInfo.arguments.contains("-calendar-voice-preview") {
                AddTaskByVoiceView(calendarOnly: true)
            } else if ProcessInfo.processInfo.arguments.contains("-daily-brief-design-preview") || ProcessInfo.processInfo.arguments.contains("-brief-intent-preview") {
                AskNexdoView().onAppear {
                    model.tasks = [NexdoTask(id: "brief-preview", title: "Contact gutter technician", status: "PLANNED", priority: "HIGH", durationMin: 30, notes: "Discuss gutter repair and get an estimate.", startAt: nil, dueAt: "2026-09-25T18:00:00Z")]
                    model.lastAssistantPrompt = NexdoAIIntent.dailyBriefing.query
                    model.turn = try? JSONDecoder().decode(AssistantTurn.self, from: Data(#"{"spoken":"Your daily brief","visual":{"summary":"Your daily brief","sections":[{"title":"Top priorities","items":["Contact gutter technician is overdue. Tackle it first.","Review the plumbing quote.","Prepare for your afternoon meeting."]},{"title":"Deadlines","items":["Send the report by 4 PM."]},{"title":"Conflicts and risks","items":["Two afternoon appointments overlap."]},{"title":"Next move","items":["Call the gutter technician now."]}]}}"#.utf8))
                    if ProcessInfo.processInfo.arguments.contains("-brief-intent-preview"),
                       let intent = NexdoAIIntent.allCases.first(where: { ProcessInfo.processInfo.arguments.contains($0.rawValue) }) {
                        model.lastAssistantPrompt = intent.query
                        let heading: String
                        let detail: String
                        switch intent {
                        case .topFocusTasks: heading = "Top priorities"; detail = "Contact gutter technician is overdue. Tackle it first."
                        case .deadlinesAndRisks: heading = "Deadlines"; detail = "Send the report by 4 PM."
                        default: heading = "Available time"; detail = "You have 30 minutes free at 2 PM."
                        }
                        let fixture: [String: Any] = ["spoken": detail, "visual": ["summary": detail, "sections": [["title": heading, "items": [detail]]]]]
                        if let data = try? JSONSerialization.data(withJSONObject: fixture) {
                            model.turn = try? JSONDecoder().decode(AssistantTurn.self, from: data)
                        }
                    }
                }
            } else if ProcessInfo.processInfo.arguments.contains("-ask-design-preview") {
                AskNexdoView()
            } else if ProcessInfo.processInfo.arguments.contains("-ask-text-design-preview") {
                AskNexdoView(textPage: true)
            } else if ProcessInfo.processInfo.arguments.contains("-ask-voice-design-preview") {
                AddTaskByVoiceView(askMode: true)
            } else if ProcessInfo.processInfo.arguments.contains("-weekly-summary-preview") {
                WeeklySummaryPreview()
            } else if ProcessInfo.processInfo.arguments.contains("-projects-design-preview") {
                ProjectsDesignPreview()
            } else if ProcessInfo.processInfo.arguments.contains("-event-details-preview") {
                CalendarEventDetailsView(event: try! JSONDecoder().decode(CalendarEvent.self, from: Data(#"{"id":"preview","title":"Library books return","notes":"Return library books before the due date.","source":"harbor","startAt":"2026-09-27T17:32:00Z","endAt":"2026-09-27T18:02:00Z","timeZone":"America/Los_Angeles"}"#.utf8)), fallbackTimeZone: "America/Los_Angeles", onChange: {})
            } else if ProcessInfo.processInfo.arguments.contains("-calendar-design-preview") {
                CalendarDesignPreview()
            } else if ProcessInfo.processInfo.arguments.contains("-today-design-preview") {
                TodayDesignPreview()
            } else if ProcessInfo.processInfo.arguments.contains("-task-design-preview") || ProcessInfo.processInfo.arguments.contains("-voice-task-design-preview") {
                TaskDesignPreview()
            } else if ProcessInfo.processInfo.arguments.contains("-email-verification-preview") {
                NavigationStack { EmailVerificationView(pending: PendingEmailVerification(email: "preview@example.com", reason: .codeSent), showsCancel: true) }
            } else { accountFlow }
            #else
            accountFlow
            #endif
        }
        .environment(model)
        .environmentObject(moments)
        .tint(.nexdoIndigo)
        .onAppear { AppPerformance.first("launch") }
        .onAppear { BugReportCoordinator.shared.configure(model: model, active: phase == .active) }
        .task(id: PushContext(owner: model.profile?.id, enabled: model.profile?.preference?.pushEnabled, active: phase == .active)) {
            await ApplePushRegistration.shared.sync(profile: model.profile, api: model.momentAPI, active: phase == .active)
        }
        .onChange(of: model.profile?.id) { _, id in BugReportCoordinator.shared.configure(model: model, active: phase == .active); taskActions.activate(userID: id); model.refreshNextAction(); Task { await moments.activate(id) } }
        .onReceive(model.taskChanges) { tasks in
            if let id = model.profile?.id { taskActions.synchronize(tasks: tasks, userID: id); if phase == .active { model.refreshNextAction() } }
        }
        .onReceive(model.focusChanges) { _ in if phase == .active { model.refreshNextAction() } }
        .onReceive(model.agendaChanges) { _ in if phase == .active { model.refreshNextAction() } }
        .task {
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(60)) } catch { return }
                if phase == .active {
                    model.minutePassed()
                    await moments.refreshIfDue()
                }
            }
        }
        .onChange(of: momentRoutes.pushes) { _, _ in if phase == .active { Task { await moments.refresh() } } }
        .onChange(of: momentRoutes.pending) { _, _ in Task { await moments.refresh(); moments.resolveRoute() } }
        .background { MomentSheetHost().environmentObject(moments) }
        .sheet(item: $taskActions.route) { route in
            TaskActionView(actionID: route.id, preferred: route.preferred).environment(model)
        }
        .overlay(alignment: .top) { if model.busy && model.startup == .ready { ProgressView("Updating…").padding(8).background(.regularMaterial, in: Capsule()).accessibilityAddTraits(.updatesFrequently) } }
        .alert("Unable to complete request", isPresented: Binding(get: { failure != nil }, set: { if !$0 { model.error = nil } })) {
            Button("OK") { model.error = nil }
        } message: { Text(failure ?? "") }
        .onReceive(NotificationCenter.default.publisher(for: NSNotification.Name.NSSystemTimeZoneDidChange)) { _ in
            guard phase == .active, model.profile != nil else { return }
            Task { await model.refresh(waitForTimeZone: true); model.refreshNextAction(); await moments.refresh() }
        }
        .onChange(of: phase) { _, value in
            if value == .background { AppPerformance.background(model) }
            if value == .active { AppPerformance.resume() }
            BugReportCoordinator.shared.configure(model: model, active: value == .active)
            if value == .active && model.profile != nil { Task { await model.refresh(waitForTimeZone: true); model.refreshNextAction(); await moments.refresh() } }
            else if value != .active { model.invalidateNextAction() }
        }
    }

    @ViewBuilder private var accountFlow: some View {
        switch model.startup {
        case .checking:
            ProgressView("Checking your session…")
                .task { await model.restoreSignIn() }
        case .retry:
            ContentUnavailableView {
                Label("Couldn’t check your session", systemImage: "person.crop.circle")
            } description: {
                Text("Unlock your iPhone and check your connection, then try again.")
            } actions: {
                Button("Try Again") { Task { await model.restoreSignIn() } }.buttonStyle(.borderedProminent)
                Button("Sign Out", role: .destructive) { Task { await model.abandonRestore() } }
            }
        case .ready:
            if model.profile != nil { authenticatedTabs } else { entryFlow }
        }
    }

    @ViewBuilder private var entryFlow: some View {
        if introductionCompleted {
            SignInView(startWithSignUp: startWithSignUp)
        } else {
            InstallIntroductionView { signUp in
                startWithSignUp = signUp
                introductionCompleted = true
            }
        }
    }

    private var authenticatedTabs: some View {
        NexdoTabShell(selection: $selectedTab)
            .id(model.profile?.id)
            .onAppear { AppPerformance.first("authenticated") }
            .onChange(of: !model.tasks.isEmpty || model.agenda?.events.isEmpty == false, initial: true) { _, populated in
                if populated { AppPerformance.first("populated") }
            }
            .modifier(AppReviewPromptModifier(busy: model.busy || model.error != nil || taskActions.route != nil))
    }
}

private struct ReminderNotificationDetail: View {
    let destination: ReminderPushDestination
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var task: NexdoTask?
    @State private var event: CalendarEvent?
    @State private var failed = false
    @State private var attempt = 0
    private struct TaskResponse: Decodable, Sendable { let task: NexdoTask }
    private struct EventResponse: Decodable, Sendable { let event: CalendarEvent }
    private var authorized: Bool {
        model.profile.map { TaskActionCoordinator.ownerKey($0.id) == destination.owner } ?? false
    }

    var body: some View {
        Group {
            if authorized, let task {
                TaskDetailsView(task: task)
            } else if authorized, let event {
                CalendarEventDetailsView(event: event, fallbackTimeZone: model.profile?.timeZone ?? TimeZone.current.identifier,
                                         onChange: { await model.refresh() })
            } else {
                NavigationStack {
                    Group {
                        if failed || !authorized {
                            ContentUnavailableView {
                                Label("Reminder unavailable", systemImage: "bell.slash")
                            } description: {
                                Text("This item may have been removed, or you may need to reconnect and try again.")
                            } actions: {
                                if authorized { Button("Try Again") { failed = false; attempt += 1 }.buttonStyle(.borderedProminent) }
                            }
                        } else {
                            ProgressView("Opening reminder…")
                        }
                    }
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
                }
            }
        }
        .onChange(of: authorized) { _, allowed in if !allowed { dismiss() } }
        .task(id: attempt) {
            guard authorized else { return }
            do {
                switch destination.kind {
                case .task:
                    let response: TaskResponse = try await model.momentAPI.request(destination.path)
                    guard authorized, !Task.isCancelled, response.task.id == destination.itemID else { return }
                    task = response.task
                case .event:
                    let response: EventResponse = try await model.momentAPI.request(destination.path)
                    guard authorized, !Task.isCancelled, response.event.id == destination.itemID else { return }
                    event = response.event
                }
            } catch {
                if !Task.isCancelled && authorized { failed = true }
            }
        }
    }
}

enum NexdoTab: String, CaseIterable, Identifiable {
    case today, tasks, calendar, askAI, listen
    var id: String { rawValue }
    var title: String { switch self { case .today: "Today"; case .tasks: "Tasks"; case .askAI: "Ask AI"; case .calendar: "Calendar"; case .listen: "Discover" } }
    var icon: String { switch self { case .today: "sun.max"; case .tasks: "checkmark.circle"; case .askAI: "sparkles"; case .calendar: "calendar"; case .listen: "safari" } }
}

struct NexdoTabBar: View {
    @Environment(\.dynamicTypeSize) private var tabSize
    let activeTab: NexdoTab?
    let onSelect: (NexdoTab) -> Void
    let onWellness: () -> Void

    var body: some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: 4),
                            count: tabSize.isAccessibilitySize ? 3 : NexdoTab.allCases.count + 1)
        LazyVGrid(columns: columns, spacing: 2) {
            ForEach(NexdoTab.allCases) { tab in
                Button { onSelect(tab) } label: {
                    VStack(spacing: 4) {
                        Image(systemName: tab.icon)
                            .symbolVariant(tab == .listen && activeTab == tab ? .fill : .none)
                            .font(.system(size: 19, weight: activeTab == tab ? .semibold : .regular))
                        Text(tab.title).font(.caption2.weight(activeTab == tab ? .semibold : .regular))
                            .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                            .lineLimit(1).minimumScaleFactor(0.7)
                    }
                    .foregroundStyle(activeTab == tab ? Color.nexdoReadableIndigo : Color.nexdoSecondary)
                    .frame(maxWidth: .infinity, minHeight: 52)
                    .background(activeTab == tab ? Color.nexdoIndigo.opacity(0.10) : .clear, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .contentShape(Rectangle())
                }
                .accessibilityLabel(tab.title)
                .accessibilityIdentifier("navigation.\(tab.rawValue)")
                .accessibilityAddTraits(activeTab == tab ? .isSelected : [])
            }
            Button(action: onWellness) {
                Image("wellness-navigation").renderingMode(.original).resizable().scaledToFit()
                    .frame(maxWidth: 54, maxHeight: 54)
                    .frame(maxWidth: .infinity, minHeight: 52)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(activeTab == nil ? "Wellness menu" : "Wellness menu: Calorie Tracker, Pomodoro, Moments and Shopping")
            .accessibilityIdentifier("navigation.wellness")
            .accessibilityAddTraits(activeTab == nil ? .isSelected : [])
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 8)
        .padding(.top, 6)
    }
}

/// The page that has just been opened fades and settles in.
private struct TabArrival: ViewModifier {
    let tab: NexdoTab
    let animated: Bool
    func body(content: Content) -> some View {
        content.phaseAnimator([true, false], trigger: tab) { page, settled in
            // Dismissing a full-screen cover can interrupt the settling phase.
            // Never leave the entire tab host transparent.
            page.opacity(settled || !animated ? 1 : 0.92).scaleEffect(settled || !animated ? 1 : 0.985)
        } animation: { settled in settled ? .snappy(duration: 0.28) : .linear(duration: 0.001) }
    }
}

private struct IsShownTabKey: EnvironmentKey { static let defaultValue = true }
extension EnvironmentValues {
    /// False on a tab that is kept in memory behind another, which should leave its loading until it is shown.
    var isShownTab: Bool {
        get { self[IsShownTabKey.self] }
        set { self[IsShownTabKey.self] = newValue }
    }
}

private struct NexdoTabShell: View {
    @Binding var selection: NexdoTab
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(AppModel.self) private var model
    @State private var listen: ListenStore?
    @State private var showingAsk = false
    @State private var returnToToday = false
    @State private var askPrompt = ""
    @State private var briefingDestination: NexdoTab?
    @State private var pageIDs: [NexdoTab: UUID] = [:]
    @State private var showingPomodoro = false
    @State private var showingWellness = false
    @State private var wellnessChoice: NexdoTab?
    @ObservedObject private var reminderRoute = ReminderNotificationRoute.shared
    @State private var reminderDetail: ReminderPushDestination?
    @ObservedObject private var briefRoute = BriefAlertRoute.shared
    @ObservedObject private var pomodoroRoute = PomodoroNotificationRoute.shared
    private var activeTab: NexdoTab { showingAsk ? .askAI : selection }
    /// Ask AI opens over Today and has no page of its own.
    private var shownTab: NexdoTab { selection == .askAI ? .today : selection }

    private func page<Content: View>(_ tab: NexdoTab, @ViewBuilder content: () -> Content) -> some View {
        ZStack {
            content().id(pageIDs[tab])
        }
            .environment(\.isShownTab, shownTab == tab)
            .bugReportScreen(tab.rawValue)
            .toolbar(.hidden, for: .tabBar)
            .tag(tab)
    }
    /// Links lead to a tab's first screen, whatever was left open there. The tab bar returns to where it was.
    private func openStart(of tab: NexdoTab) {
        if tab != selection { pageIDs[tab] = UUID() }
        selection = tab
    }
    private func endBriefing() {
        // The tab was built for the briefing; next time it opens as usual.
        if let tab = briefingDestination { pageIDs[tab] = UUID() }
        briefingDestination = nil
    }

    var body: some View {
        // Give navigation screens a physically smaller viewport. An outer
        // safeAreaInset is not reliably retained by pushed destinations.
        VStack(spacing: 0) {
        // A tab that has been opened stays in memory, so coming back shows it at once and where it was left.
        // The system tab bar is hidden: `NexdoTabBar` below is the one people use.
        TabView(selection: Binding(get: { shownTab }, set: { selection = $0 })) {
            page(.today) {
                TodayView(onAsk: { askPrompt = ""; showingAsk = true }, onCalendar: { openStart(of: .calendar) }, onPlanWeek: { askPrompt = $0; showingAsk = true })
            }
            page(.tasks) { TasksView(briefingToday: briefingDestination == .tasks) }
            page(.calendar) { CalendarView(briefingAppointmentsOnly: briefingDestination == .calendar) }
            page(.listen) {
                if let listen, listen.owner == model.profile?.id {
                    ListenView(store: listen)
                } else { ProgressView() }
            }
        }
        .modifier(TabArrival(tab: shownTab, animated: !reduceMotion))
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipped()
        .fullScreenCover(isPresented: $showingAsk, onDismiss: {
            // Both the voice and Ask AI covers have now finished dismissing.
            // Keep the tab host mounted and rebuild just the Today stack, even
            // when the user opened Ask AI from Today itself.
            if returnToToday {
                returnToToday = false
                endBriefing()
                pageIDs[.today] = UUID()
                selection = .today
            }
            if reminderRoute.destination != nil { openReminderNotification() }
            else { openPomodoroNotification() }
        }) {
            AskNexdoView(initialPrompt: askPrompt, openBriefModule: openBriefModule).bugReportScreen("askAI")
                .presentationDetents([.fraction(0.84)])
                .presentationDragIndicator(.visible)
                .presentationCornerRadius(28)
                .presentationBackgroundInteraction(.disabled)
        }
            VStack(spacing: 0) {
                if let listen, listen.owner == model.profile?.id {
                    ListenMiniPlayer(player: listen.player) {
                        selection = .listen
                        listen.showPlayer = true
                    }
                }
                FocusSessionStrip()
                NexdoTabBar(activeTab: activeTab, onSelect: { tab in
                    if tab != activeTab { AppPerformance.selected(tab) }
                    if tab == .askAI { showingAsk = true; return }
                    if tab != selection { endBriefing() }
                    if tab == .tasks && selection != .tasks { model.taskQuery.date = .today }
                    selection = tab
                }, onWellness: { showingWellness = true })
                .background(.ultraThinMaterial)
                .overlay(alignment: .top) { Divider().opacity(0.45) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .background { Color(uiColor: .systemBackground).ignoresSafeArea(edges: .bottom) }
        }
        // On Tasks the tab bar stays at the bottom, under the keyboard, instead of riding up above it during a search.
        .ignoresSafeArea(.keyboard, edges: selection == .tasks ? .bottom : [])
        .onChange(of: model.profile?.id, initial: true) { _, owner in
            listen?.end()
            listen = owner.map { ListenStore(model: model, owner: $0) }
        }
        .onChange(of: model.aiConsent) { _, allowed in
            if !allowed { listen?.player.withdrawArticlePermission() }
        }
        .onDisappear { listen?.end() }
        .task(id: shownTab) {
            if shownTab == .tasks { await model.requestTaskHistory() }
        }
        .onChange(of: selection) { _, tab in
            if briefingDestination != tab { endBriefing() }
        }
        .onAppear { if reminderRoute.destination != nil { openReminderNotification() } else { openPomodoroNotification() } }
        .onChange(of: reminderRoute.destination, initial: true) { _, _ in openReminderNotification() }
        .sheet(item: $reminderDetail, onDismiss: { openReminderNotification() }) { destination in
            ReminderNotificationDetail(destination: destination)
        }
        .onChange(of: briefRoute.destination, initial: true) { _, pending in
            guard let pending, let id = model.profile?.id else { return }
            guard pending.owner == TaskActionCoordinator.ownerKey(id) else { briefRoute.destination = nil; return }
            openStart(of: .today)
        }
        .onChange(of: pomodoroRoute.owner) { _, _ in openPomodoroNotification() }
        .fullScreenCover(isPresented: $showingWellness, onDismiss: {
            if reminderRoute.destination != nil {
                wellnessChoice = nil
                openReminderNotification()
                return
            }
            guard let choice = wellnessChoice else { openPomodoroNotification(); return }
            wellnessChoice = nil
            switch choice {
            case .askAI: showingAsk = true
            case .tasks: model.taskQuery.date = .today; openStart(of: .tasks)
            case .today, .calendar, .listen: openStart(of: choice)
            }
        }) {
            WellnessChooserView { choice in wellnessChoice = choice; showingWellness = false }.bugReportScreen("wellness")
        }
        .fullScreenCover(isPresented: $showingPomodoro, onDismiss: { openReminderNotification() }) {
            if let owner = model.profile?.id {
                PomodoroView(api: model.momentAPI, owner: owner, onTasks: { openStart(of: .tasks) }).bugReportScreen("pomodoro")
            }
        }
    }
    private func openReminderNotification() {
        guard let pending = reminderRoute.destination, let owner = model.profile?.id else { return }
        guard pending.owner == TaskActionCoordinator.ownerKey(owner) else { reminderRoute.destination = nil; return }
        if showingAsk { returnToToday = false; showingAsk = false; return }
        if showingWellness { wellnessChoice = nil; showingWellness = false; return }
        if showingPomodoro { showingPomodoro = false; return }
        endBriefing()
        openStart(of: pending.kind == .task ? .tasks : .calendar)
        reminderDetail = pending
        reminderRoute.destination = nil
    }

    private func openBriefModule(_ tab: NexdoTab) {
        if tab == .today {
            returnToToday = true
            showingAsk = false
            return
        }
        guard tab == .tasks || tab == .calendar else { return }
        if tab == .tasks {
            // Clears any old search, status and priority filters.
            model.taskQuery.revealCreatedTask(timeZone: model.profile?.timeZone ?? TimeZone.current.identifier)
        }
        endBriefing()
        briefingDestination = tab
        pageIDs[tab] = UUID()
        selection = tab
        showingAsk = false
    }

    private func openPomodoroNotification() {
        guard let pending = pomodoroRoute.owner, let owner = model.profile?.id else { return }
        guard pending == TaskActionCoordinator.ownerKey(owner) else { pomodoroRoute.owner = nil; return }
        // Already in Pomodoro (from the Wellness chooser, say): that is where the alert leads, so it is handled.
        if pomodoroRoute.isOpen { pomodoroRoute.owner = nil; return }
        if showingAsk { showingAsk = false; return }
        if showingWellness { return }
        pomodoroRoute.owner = nil
        showingPomodoro = true
    }
}

#if DEBUG
private struct WeeklySummaryPreview: View {
    @State private var model = WeeklySummaryPreviewProtocol.model()
    @State private var selection: NexdoTab = .today
    var body: some View { NexdoTabShell(selection: $selection).environment(model) }
}

private struct ProjectsDesignPreview: View {
    @State private var model = ProjectsPreviewProtocol.model()
    @State private var selection: NexdoTab = .tasks
    var body: some View { NexdoTabShell(selection: $selection).environment(model) }
}

private struct CalendarDesignPreview: View {
    @State private var model = AppModel()
    var body: some View {
        NexdoTabShell(selection: .constant(.calendar))
            .environment(model)
            .onAppear {
                model.profile = Profile(id: "calendar-preview", name: "Preview", email: "preview@example.com", timeZone: "America/Los_Angeles")
                model.tasks = [
                    NexdoTask(id: "review", title: "Review the project proposal", status: "PLANNED", priority: "NORMAL", durationMin: 30, notes: nil, startAt: "2026-09-07T15:00:00Z", dueAt: "2026-09-06T17:00:00Z"),
                    NexdoTask(id: "prepare", title: "Prepare meeting notes", status: "PLANNED", priority: "NORMAL", durationMin: 30, notes: nil, startAt: "2026-09-07T15:30:00Z", dueAt: "2026-09-06T18:00:00Z"),
                    NexdoTask(id: "walk", title: "Morning walk", status: "PLANNED", priority: "NORMAL", durationMin: 30, notes: nil, startAt: "2026-09-07T16:00:00Z", dueAt: nil)
                ]
                model.agenda = Agenda(timeZone: "America/Los_Angeles", range: .init(days: []), tasks: model.tasks, events: [], overdue: [])
            }
    }
}

private struct TodayDesignPreview: View {
    @State private var model = ProjectsPreviewProtocol.model()
    @State private var loaded = false

    var body: some View {
        NexdoTabShell(selection: .constant(.today))
            .environment(model)
            .onAppear {
                guard !loaded else { return }
                loaded = true
                let tasks = [
                    NexdoTask(id: "pickup", title: "CALLED: GROCERY PICK UP", status: "PLANNED", priority: "NORMAL", durationMin: 30, notes: nil, startAt: "2026-09-07T15:00:00Z", dueAt: nil),
                    NexdoTask(id: "hair", title: "Hair Cuttery", status: "PLANNED", priority: "NORMAL", durationMin: 30, notes: nil, startAt: "2026-09-07T15:30:00Z", dueAt: nil),
                    NexdoTask(id: "gym", title: "Gym", status: "PLANNED", priority: "HIGH", durationMin: 45, notes: nil, startAt: "2026-09-07T16:00:00Z", dueAt: nil)
                ]
                model.profile = Profile(id: "preview", name: "Rohit Kumar", email: "preview@example.com", timeZone: "America/Los_Angeles")
                ProjectsPreviewProtocol.seedTasks(tasks)
                model.tasks = tasks
                if ProcessInfo.processInfo.arguments.contains("-ask-response-preview") {
                    model.lastAssistantPrompt = "Nexdo, brief me for the next 5 days."
                    let response = #"{"spoken":"Your five-day briefing is ready.","visual":{"summary":"Your 5-day plan is ready. Today: 0 Calendar appointments and 3 tasks. Tomorrow: 0 Calendar appointments and 0 tasks.","sections":[{"title":"At a glance","items":["Today: 0 Calendar appointments and 3 tasks.","Tomorrow: 0 Calendar appointments and 0 tasks.","Next 5 days: 0 Calendar appointments and 3 open tasks."]},{"title":"Deadlines & schedule","items":["Upcoming deadlines: none in this period.","Schedule conflicts: no calendar conflicts."]},{"title":"Top 3 focus items","items":["1. Gym — high priority","2. CALLED: GROCERY PICK UP","3. Hair Cuttery"]},{"title":"Overdue","items":["Gym"]}]}}"#
                    model.turn = try? JSONDecoder().decode(AssistantTurn.self, from: Data(response.utf8))
                }
                model.agenda = Agenda(timeZone: "America/Los_Angeles", range: .init(days: ["2026-09-07", "2026-09-08", "2026-09-09", "2026-09-10", "2026-09-11"]), tasks: tasks, events: [], overdue: [tasks[2]])
            }
    }
}

private struct TaskDesignPreview: View {
    @State private var model = ProjectsPreviewProtocol.model()
    @State private var loaded = false
    @State private var selectedTab: NexdoTab = .tasks

    var body: some View {
        Group {
            if ProcessInfo.processInfo.arguments.contains("-voice-task-design-preview") {
                AddTaskByVoiceView()
            } else if ProcessInfo.processInfo.arguments.contains("-task-editor-preview") {
                NavigationStack { TaskEditor(task: nil) }
            } else {
                NexdoTabShell(selection: $selectedTab)
            }
        }
            .environment(model)
            .onAppear {
                guard !loaded else { return }
                loaded = true
                model.profile = Profile(id: "preview", name: "Sri", email: "sri@example.com",
                                        timeZone: ProcessInfo.processInfo.arguments.contains("-voice-startup-test")
                                            ? TimeZone.autoupdatingCurrent.identifier : "America/Los_Angeles")
                var calendar = Calendar(identifier: .gregorian)
                calendar.timeZone = TimeZone(identifier: "America/Los_Angeles")!
                let today = calendar.startOfDay(for: Date())
                func scheduled(_ day: Int, _ hour: Int) -> String {
                    let date = calendar.date(byAdding: .day, value: day, to: today)!
                    return ISO8601DateFormatter().string(from: calendar.date(bySettingHour: hour, minute: 0, second: 0, of: date)!)
                }
                model.tasks = [
                    NexdoTask(id: "proposal", title: "Finish the launch proposal", status: "PLANNED", priority: "CRITICAL", durationMin: 45, notes: "Share the final draft with the launch team.", startAt: scheduled(0, 11), dueAt: scheduled(0, 23)),
                    NexdoTask(id: "notes", title: "Review product launch notes", status: "PLANNED", priority: "HIGH", durationMin: 30, notes: "Confirm open questions before the afternoon review.", startAt: nil, dueAt: scheduled(0, 15)),
                    NexdoTask(id: "followup", title: "Send client follow-up", status: "PLANNED", priority: "MEDIUM", durationMin: 15, notes: "Include the revised timeline.", startAt: nil, dueAt: nil),
                    NexdoTask(id: "briefing", title: "Prepare tomorrow’s executive briefing", status: "PLANNED", priority: "LOW", durationMin: 60, notes: "Summarize progress, risks, and decisions.", startAt: scheduled(1, 14), dueAt: nil),
                    NexdoTask(id: "done", title: "Confirm design review", status: "COMPLETED", priority: "MEDIUM", durationMin: 15, notes: nil, startAt: nil, dueAt: nil)
                ]
                if ProcessInfo.processInfo.arguments.contains("-tasks-asset-preview") {
                    model.tasks = ["Email alex@example.com", "Contact Gutter technician", "Contact Plumbers", "Return my laptop at Best Buy", "Prepare Q3 deck"].enumerated().map { index, title in
                        NexdoTask(id: "asset-\(index)", title: title, status: "PLANNED", priority: "NORMAL", durationMin: index == 4 ? 45 : 30, notes: nil, startAt: scheduled(1, 14 + index), dueAt: nil)
                    }
                    model.taskQuery.date = .tomorrow
                }
                if ProcessInfo.processInfo.arguments.contains("-task-scroll-preview") {
                    model.tasks = (-13...6).flatMap { day in
                        (0..<5).map { index in
                            NexdoTask(id: "scroll-\(day)-\(index)", title: "Day \(day) task \(index): Review the upcoming appointment and prepare the required documents", status: index == 4 ? "COMPLETED" : "PLANNED", priority: "NORMAL", durationMin: 30, notes: nil, startAt: scheduled(day, 9 + index), dueAt: nil)
                        }
                    }
                    model.taskQuery.status = "All"
                }
            }
    }
}
#endif

private struct SignInView: View {
    @Environment(AppModel.self) var model
    @State private var email = ""
    @State private var password = ""
    @State private var showsPassword = false
    @State private var showsSignUp = false
    @State private var showsPasswordReset = false
    @State private var appleNonce = ""
    @FocusState private var focusedField: Field?

    init(startWithSignUp: Bool = false) {
        _showsSignUp = State(initialValue: startWithSignUp)
    }

    private enum Field { case email, password }

    var body: some View {
        ZStack {
            Color(uiColor: .systemBackground).ignoresSafeArea()
            SignInBackdrop()

            ScrollView {
                VStack(spacing: 0) {
                    Spacer(minLength: 42)

                    NexdoLogoMark()
                        .frame(width: 116, height: 84)
                        .accessibilityHidden(true)

                    Text(model.lastSignedInFirstName.map { "Welcome back, \($0)" } ?? "Welcome back")
                        .font(.system(size: 42, weight: .bold, design: .rounded))
                        .foregroundStyle(
                            LinearGradient(
                                colors: [.nexdoBlue, .nexdoIndigo, .nexdoMagenta],
                                startPoint: .leading,
                                endPoint: .trailing
                            )
                        )
                        .multilineTextAlignment(.center)
                        .lineLimit(2)
                        .minimumScaleFactor(0.78)
                        .shadow(color: Color.nexdoIndigo.opacity(0.20), radius: 12, y: 4)
                        .padding(.top, 22)

                    Text("Your AI assistant for a smarter, more organized day.")
                        .font(.title3)
                        .foregroundStyle(Color.nexdoSecondary)
                        .multilineTextAlignment(.center)
                        .padding(.top, 8)

                    VStack(spacing: 0) {
                        HStack(spacing: 14) {
                            SignInFieldIcon(systemName: "envelope")
                            TextField("Email address", text: $email)
                                .textContentType(.username)
                                .keyboardType(.emailAddress)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .submitLabel(.next)
                                .focused($focusedField, equals: .email)
                                .onSubmit { focusedField = .password }
                                .accessibilityLabel("Email address")
                        }
                        .padding(.horizontal, 20)
                        .frame(minHeight: 72)

                        Divider().padding(.leading, 78)

                        HStack(spacing: 14) {
                            SignInFieldIcon(systemName: "lock")
                            Group {
                                if showsPassword {
                                    TextField("Password", text: $password)
                                } else {
                                    SecureField("Password", text: $password)
                                }
                            }
                            .textContentType(.password)
                            .submitLabel(.go)
                            .focused($focusedField, equals: .password)
                            .onSubmit { signIn() }
                            .accessibilityLabel("Password")

                            Button { showsPassword.toggle() } label: {
                                Image(systemName: showsPassword ? "eye.slash" : "eye")
                                    .font(.title3)
                                    .foregroundStyle(Color.nexdoSecondary)
                                    .frame(width: 44, height: 44)
                            }
                            .accessibilityLabel(showsPassword ? "Hide password" : "Show password")
                        }
                        .padding(.horizontal, 20)
                        .frame(minHeight: 72)

                        Divider().padding(.leading, 78)

                        Button("Forgot password?") {
                            showsPasswordReset = true
                        }
                        .font(.subheadline.weight(.medium))
                        .frame(maxWidth: .infinity, alignment: .trailing)
                        .padding(.horizontal, 22)
                        .frame(minHeight: 54)
                    }
                    .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 28, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 28, style: .continuous).stroke(Color.white.opacity(0.8)))
                    .shadow(color: Color.purple.opacity(0.09), radius: 25, y: 12)
                    .padding(.horizontal, 28)
                    .padding(.top, 42)

                    Button { signIn() } label: {
                        Text(model.busy ? "Signing In…" : "Sign In")
                            .font(.title3.bold())
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity, minHeight: 62)
                            .background(
                                LinearGradient(
                                    colors: [.nexdoMagenta, .nexdoIndigo, .nexdoBlue],
                                    startPoint: .leading,
                                    endPoint: .trailing
                                ),
                                in: RoundedRectangle(cornerRadius: 20, style: .continuous)
                            )
                    }
                    .buttonStyle(.plain)
                    .disabled(!canSignIn)
                    .opacity(canSignIn ? 1 : 0.55)
                    .padding(.horizontal, 28)
                    .padding(.top, 22)

                    HStack(spacing: 12) {
                        Rectangle().frame(height: 1).foregroundStyle(Color.nexdoSecondary.opacity(0.25))
                        Text("OR").font(.subheadline.weight(.semibold)).foregroundStyle(Color.nexdoSecondary)
                        Rectangle().frame(height: 1).foregroundStyle(Color.nexdoSecondary.opacity(0.25))
                    }
                    .padding(.horizontal, 36)
                    .padding(.vertical, 22)

                    SignInWithAppleButton(.continue) { request in
                        appleNonce = UUID().uuidString
                        request.requestedScopes = [.fullName, .email]
                        request.nonce = Self.sha256(appleNonce)
                    } onCompletion: { result in
                        handleApple(result)
                    }
                    .signInWithAppleButtonStyle(.black)
                    .frame(maxWidth: .infinity, minHeight: 58)
                    .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .disabled(model.busy)
                    .padding(.horizontal, 28)

                    HStack(spacing: 5) {
                        Text("New to Nexdo?")
                        Button("Create account") {
                            showsSignUp = true
                        }
                    }
                    .font(.subheadline)
                    .padding(.top, 24)

                    Label("Your password stays on this device only for this sign-in.", systemImage: "checkmark.shield")
                        .font(.footnote)
                        .foregroundStyle(Color.nexdoSecondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 32)
                        .padding(.top, 18)
                        .padding(.bottom, 34)
                }
                .frame(maxWidth: 560)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .sheet(isPresented: $showsSignUp) { SignUpView() }
        .sheet(isPresented: $showsPasswordReset) { PasswordResetView(initialEmail: email) }
        .sheet(item: $verification) { pending in
            NavigationStack { EmailVerificationView(pending: pending, showsCancel: true) }
                .presentationDetents([.large])
        }
    }

    @State private var verification: PendingEmailVerification?

    private var canSignIn: Bool {
        !model.busy && email.contains("@") && !password.isEmpty
    }

    private func signIn() {
        guard canSignIn else { return }
        focusedField = nil
        let submittedPassword = password
        password = ""
        Task { if let pending = await model.login(email: email, password: submittedPassword) { verification = pending } }
    }

    private static func sha256(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private func handleApple(_ result: Result<ASAuthorization, Error>) {
        switch result {
        case .success(let authorization):
            guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
                  let codeData = credential.authorizationCode,
                  let code = String(data: codeData, encoding: .utf8), !appleNonce.isEmpty else {
                model.error = "Apple did not return a complete authorization. Please try again."
                return
            }
            let components = credential.fullName
            let givenName = components?.givenName
            let familyName = components?.familyName
            Task { await model.loginWithApple(authorizationCode: code, rawNonce: appleNonce, givenName: givenName, familyName: familyName) }
        case .failure(let error):
            if (error as? ASAuthorizationError)?.code != .canceled { model.error = "Apple sign-in was not completed. Please try again." }
        }
    }
}

@MainActor
private final class SignupChallengeCoordinator: NSObject, ObservableObject, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? ASPresentationAnchor()
    }
    func run(url: URL, state: String) async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            session = ASWebAuthenticationSession(url: url, callbackURLScheme: "nexdo") { callback, _ in
                Task { @MainActor in
                    defer { self.session = nil }
                    let parts = callback.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }
                    let token = parts?.queryItems?.first(where: { $0.name == "token" })?.value ?? ""
                    guard parts?.host == "signup-challenge", parts?.queryItems?.first(where: { $0.name == "state" })?.value == state, !token.isEmpty else {
                        continuation.resume(throwing: CancellationError()); return
                    }
                    continuation.resume(returning: token)
                }
            }
            // This bot check needs no browser login cookies. A private session
            // avoids the system's app/website sign-in sharing consent prompt.
            session?.prefersEphemeralWebBrowserSession = true
            session?.presentationContextProvider = self
            if session?.start() != true { session = nil; continuation.resume(throwing: CancellationError()) }
        }
    }
}

private struct SignUpView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @StateObject private var signupChallenge = SignupChallengeCoordinator()
    @State private var checkingSignup = false
    @State private var existingEmail: String?
    @State private var showsExistingAccount = false
    @State private var showsPasswordReset = false
    @FocusState private var emailFocused: Bool
    @State private var name = ""
    @State private var email = ""
    @State private var password = ""
    @State private var confirmation = ""
    @State private var localError: String?

    var body: some View {
        NavigationStack {
            ZStack {
                Color(uiColor: .systemGroupedBackground).ignoresSafeArea()
                LinearGradient(colors: [.nexdoBlue.opacity(0.07), .clear, .nexdoPurple.opacity(0.06)], startPoint: .topLeading, endPoint: .bottomTrailing)
                    .ignoresSafeArea().accessibilityHidden(true)
                ScrollView {
                    VStack(spacing: 24) {
                        VStack(spacing: 12) {
                            HStack(spacing: 12) {
                                NexdoLogoMark().frame(width: 64, height: 54).accessibilityHidden(true)
                                Text("NexDo").font(.largeTitle.bold()).foregroundStyle(Color.nexdoInk)
                            }.accessibilityElement(children: .combine).accessibilityLabel("NexDo")
                            Text("Less on your mind. More done in your day.")
                                .font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                                .multilineTextAlignment(.center)
                        }
                        VStack(spacing: 8) {
                            Text("Create your account")
                                .font(.title.bold()).foregroundStyle(Color.nexdoInk)
                                .accessibilityAddTraits(.isHeader)
                            Text("Your tasks, plans, and everyday life — together.")
                                .font(.body).foregroundStyle(Color.nexdoSecondary)
                        }.multilineTextAlignment(.center)
                        VStack(spacing: 18) {
                            signupField("Full name", icon: "person") {
                                TextField("Your name", text: $name).textContentType(.name).accessibilityLabel("Full name")
                            }
                            signupField("Email address", icon: "envelope") {
                                TextField("you@example.com", text: $email)
                                    .textContentType(.username).keyboardType(.emailAddress)
                                    .textInputAutocapitalization(.never).autocorrectionDisabled().accessibilityLabel("Email address").focused($emailFocused)

                            }
                            signupField("Password", icon: "lock") {
                                RevealablePasswordField(title: "Password", text: $password)
                            }
                            signupField("Confirm password", icon: "checkmark.shield") {
                                RevealablePasswordField(title: "Confirm password", text: $confirmation)
                            }
                        }
                        .padding(20)
                        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 28))
                        .overlay(RoundedRectangle(cornerRadius: 28).stroke(Color.nexdoIndigo.opacity(0.10), lineWidth: 1))
                        .shadow(color: .black.opacity(0.04), radius: 16, y: 6)
                        Label(NewPasswordPolicy.issue(password) ?? NewPasswordPolicy.hint, systemImage: "lock.shield")
                            .font(.footnote).foregroundStyle(Color.nexdoSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                        if let localError {
                            Text(localError).font(.footnote).foregroundStyle(.red)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .accessibilityAddTraits(.updatesFrequently)
                        }
                    }
                    .padding(.horizontal, 24).padding(.top, 12).padding(.bottom, 24)
                    .frame(maxWidth: 560).frame(maxWidth: .infinity)
                }.scrollDismissesKeyboard(.interactively)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 8) {
                    Button { create() } label: {
                        HStack(spacing: 10) {
                            if model.busy || checkingSignup { ProgressView().tint(.white) }
                            Text(model.busy || checkingSignup ? "Creating Account…" : "Create Account")
                            if !model.busy && !checkingSignup { Image(systemName: "arrow.right") }
                        }
                        .font(.headline)
                        .foregroundStyle(canCreate || model.busy || checkingSignup ? Color.white : Color.nexdoSecondary)
                        .frame(maxWidth: .infinity, minHeight: 56)
                        .background {
                            if canCreate || model.busy || checkingSignup {
                                LinearGradient(colors: [.nexdoBlue, .nexdoIndigo, .nexdoPurple], startPoint: .leading, endPoint: .trailing)
                            } else { Color(uiColor: .tertiarySystemFill) }
                        }
                        .clipShape(RoundedRectangle(cornerRadius: 18))
                    }
                    .buttonStyle(.plain).disabled(!canCreate)
                    .accessibilityIdentifier("signup.create")
                    Button { closeSignUp() } label: {
                        (Text("Already have an account? ").foregroundColor(.nexdoSecondary) + Text("Sign In").foregroundColor(.nexdoIndigo))
                            .font(.subheadline).frame(minHeight: 44)
                    }.disabled(model.busy || checkingSignup)
                }
                .padding(.horizontal, 24).padding(.top, 14).padding(.bottom, 8)
                .frame(maxWidth: 560).frame(maxWidth: .infinity)
                .background(.regularMaterial)
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { closeSignUp() } } }
            .navigationDestination(item: $verification) { pending in EmailVerificationView(pending: pending) }
        }
        .onChange(of: model.profile?.id) { _, id in if id != nil { dismiss() } }
        .onChange(of: emailFocused) { _, focused in
            if !focused { checkEmail() }
        }
        .alert("Account already exists", isPresented: $showsExistingAccount) {
            Button("Yes, reset password") {
                password = ""; confirmation = ""
                showsPasswordReset = true
            }
            Button("No", role: .cancel) {}
        } message: { Text("We already have an account with this email address. Do you want to reset the password?") }
        .sheet(isPresented: $showsPasswordReset) { PasswordResetView(initialEmail: existingEmail ?? email) }
        .presentationDetents([.large])
    }

    private func signupField<Content: View>(_ title: String, icon: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Color.nexdoInk).accessibilityHidden(true)
            HStack(spacing: 12) {
                Image(systemName: icon).foregroundStyle(Color.nexdoIndigo).frame(width: 24).accessibilityHidden(true)
                content().font(.body)
            }
            .padding(.horizontal, 14).padding(.vertical, 14)
            .background(Color(uiColor: .tertiarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.nexdoSecondary.opacity(0.15), lineWidth: 1))
        }
    }
    @State private var verification: PendingEmailVerification?
    private var canCreate: Bool {
        !model.busy && !checkingSignup && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && email.contains("@") && NewPasswordPolicy.accepts(password) && password == confirmation
    }
    private func closeSignUp() {
        dismiss()
    }

    private func checkEmail() {
        let submittedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard submittedEmail.contains("@"), !checkingSignup else { return }
        Task {
            do {
                let exists = try await model.signupAccountExists(email: submittedEmail)
                guard email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == submittedEmail else { return }
                if exists { existingEmail = submittedEmail; showsExistingAccount = true }
            } catch { /* Creation retries the check and presents actionable errors. */ }
        }
    }

    private func create() {
        guard password == confirmation else { localError = "The passwords do not match."; return }
        localError = nil
        checkingSignup = true
        Task {
            defer { checkingSignup = false }
            do {
                if try await model.signupAccountExists(email: email) {
                    existingEmail = email; showsExistingAccount = true
                    return
                }
                let state = UUID().uuidString
                let url = try await model.signupChallengeURL(state: state)
                var token: String?
                if let url { token = try await signupChallenge.run(url: url, state: state) }
                if let pending = try await model.register(name: name, email: email, password: password, turnstileToken: token) { verification = pending }
            } catch is CancellationError {
                localError = "Security check cancelled. Tap Create Account to try again."
            } catch APIError.server(409, _) {
                existingEmail = email; showsExistingAccount = true
            } catch {
                localError = error.localizedDescription
            }
        }
    }
}

struct PasswordResetView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var email: String
    @State private var code = ""
    @State private var password = ""
    @State private var confirmation = ""
    @State private var codeSent = false
    @State private var complete = false
    @State private var localError: String?

    init(initialEmail: String) { _email = State(initialValue: initialEmail) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Email address", text: $email)
                        .textContentType(.username).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                } footer: { Text("Enter your account’s email address. We’ll send a six-digit code that expires after 15 minutes.") }
                if codeSent {
                    Section("Verification") {
                        TextField("6-digit code", text: $code).keyboardType(.numberPad).textContentType(.oneTimeCode)
                            .onChange(of: code) { _, value in
                                let digits = VerificationCode.sanitized(value)
                                if digits != value { code = digits }
                            }
                        RevealablePasswordField(title: "New password", text: $password)
                        RevealablePasswordField(title: "Confirm new password", text: $confirmation)
                        Text(NewPasswordPolicy.issue(password) ?? NewPasswordPolicy.hint).font(.footnote).foregroundStyle(.secondary)
                    }
                }
                if let localError { Section { Text(localError).foregroundStyle(.red) } }
                Section {
                    if codeSent {
                        Button(model.busy ? "Updating…" : "Update Password") { confirm() }
                            .disabled(model.busy || code.count != 6 || !NewPasswordPolicy.accepts(password))
                        Button("Send a new code") { requestCode() }.disabled(model.busy)
                    } else {
                        Button(model.busy ? "Sending…" : "Send Verification Code") { requestCode() }
                            .disabled(model.busy || !email.contains("@"))
                    }
                }
            }
            .navigationTitle("Reset password")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { closePasswordReset() } } }
            .alert("Password updated", isPresented: $complete) {
                Button("Sign In") { closePasswordReset() }
            } message: { Text("You can now sign in with your new password.") }
        }
        .presentationDetents([.large])
    }
    private func closePasswordReset() {
        dismiss()
    }

    private func requestCode() {
        localError = nil
        Task {
            if await model.requestPasswordReset(email: email) { codeSent = true }
            else { localError = model.error ?? "Could not send the reset code. Please try again." }
        }
    }

    private func confirm() {
        guard password == confirmation else { localError = "The passwords do not match."; return }
        localError = nil
        Task {
            if await model.confirmPasswordReset(email: email, code: code, password: password) { complete = true }
            else { localError = model.error ?? "Could not reset the password. Please try again." }
        }
    }
}

private struct RevealablePasswordField: View {
    let title: String
    @Binding var text: String
    @State private var visible = false

    var body: some View {
        HStack(spacing: 8) {
            Group {
                if visible {
                    TextField(title, text: $text)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } else {
                    SecureField(title, text: $text)
                }
            }
            .textContentType(.newPassword)
            .accessibilityLabel(title)

            Button { visible.toggle() } label: {
                Image(systemName: visible ? "eye.slash" : "eye")
                    .font(.title3)
                    .foregroundStyle(Color.nexdoSecondary)
                    .frame(width: 44, height: 44)
            }
            // Borderless keeps the toggle from activating the whole row inside a Form.
            .buttonStyle(.borderless)
            .accessibilityLabel(visible ? "Hide password" : "Show password")
        }
    }
}

private struct EmailVerificationView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let pending: PendingEmailVerification
    let showsCancel: Bool
    @State private var code = ""
    @State private var working = false
    @State private var message: String?
    @State private var errorMessage: String?
    @State private var resendAvailableAt: Date?
    @FocusState private var codeFocused: Bool

    private static let resendCooldown: TimeInterval = 60

    init(pending: PendingEmailVerification, showsCancel: Bool = false) {
        self.pending = pending
        self.showsCancel = showsCancel
        switch pending.reason {
        case .codeSent:
            _message = State(initialValue: "We sent a six-digit code to \(pending.email). It expires in 24 hours.")
        case .codeNotSent:
            _errorMessage = State(initialValue: "We couldn’t send your verification code. Send a new code to try again.")
        case .signInRequiresVerification:
            _message = State(initialValue: "Verify your email to sign in. Send a new code if you don’t have one from the last 24 hours.")
        }
    }

    var body: some View {
        ZStack {
            Color(uiColor: .systemBackground).ignoresSafeArea()
            SignInBackdrop()

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    SignInFieldIcon(systemName: "envelope.badge")
                    Text("Verify your email")
                        .font(.system(size: 34, weight: .bold, design: .rounded))
                        .foregroundStyle(Color.nexdoInk)
                        .padding(.top, 18)
                    Text("Enter the six-digit code we emailed to \(pending.email).")
                        .font(.body)
                        .foregroundStyle(Color.nexdoSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 8)

                    HStack(spacing: 14) {
                        SignInFieldIcon(systemName: "number")
                        TextField("6-digit code", text: $code)
                            .keyboardType(.numberPad)
                            .textContentType(.oneTimeCode)
                            .font(.title2.monospacedDigit().weight(.semibold))
                            .focused($codeFocused)
                            .onChange(of: code) { _, value in
                                let digits = VerificationCode.sanitized(value)
                                if digits != value { code = digits }
                            }
                            .accessibilityLabel("Verification code")
                    }
                    .padding(.horizontal, 18)
                    .frame(minHeight: 72)
                    .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 26, style: .continuous).stroke(Color.white.opacity(0.8)))
                    .shadow(color: Color.purple.opacity(0.09), radius: 25, y: 12)
                    .padding(.top, 28)

                    if let message {
                        Text(message)
                            .font(.footnote)
                            .foregroundStyle(Color.nexdoSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 12)
                    }
                    if let errorMessage {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(.red)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 8)
                    }

                    Button { verify() } label: {
                        Text(working ? "Verifying…" : "Verify Email")
                            .font(.title3.bold()).foregroundStyle(.white)
                            .frame(maxWidth: .infinity, minHeight: 60)
                            .background(LinearGradient(colors: [.nexdoMagenta, .nexdoIndigo, .nexdoBlue], startPoint: .leading, endPoint: .trailing), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(!canVerify)
                    .opacity(canVerify ? 1 : 0.55)
                    .padding(.top, 20)

                    TimelineView(.periodic(from: .now, by: 1)) { context in
                        let wait = secondsUntilResend(at: context.date)
                        Button(wait > 0 ? "Send a new code in \(wait)s" : "Send a new code") { resend() }
                            .font(.subheadline.weight(.semibold))
                            .disabled(working || wait > 0)
                            .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .padding(.top, 12)
                }
                .padding(.horizontal, 28).padding(.vertical, 28).frame(maxWidth: 560)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .navigationTitle("Verify email")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if showsCancel {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
        .onAppear { codeFocused = true }
    }

    private var canVerify: Bool { !working && VerificationCode.isComplete(code) }

    private func secondsUntilResend(at date: Date) -> Int {
        guard let resendAvailableAt else { return 0 }
        return max(0, Int(resendAvailableAt.timeIntervalSince(date).rounded(.up)))
    }

    private func verify() {
        guard canVerify else { return }
        working = true; errorMessage = nil; message = nil; codeFocused = false
        Task {
            defer { working = false }
            do { try await model.verifyEmail(email: pending.email, code: code, verificationProof: pending.verificationProof) }
            catch { errorMessage = error.localizedDescription; codeFocused = true }
        }
    }

    private func resend() {
        guard !working else { return }
        working = true; errorMessage = nil; message = nil
        Task {
            defer { working = false }
            do {
                message = try await model.resendVerificationCode(email: pending.email)
                resendAvailableAt = Date().addingTimeInterval(Self.resendCooldown)
                code = ""
                codeFocused = true
            } catch { errorMessage = error.localizedDescription }
        }
    }
}

private struct SignInFieldIcon: View {
    let systemName: String
    var body: some View {
        Image(systemName: systemName)
            .font(.title3.weight(.medium))
            .foregroundStyle(Color.nexdoIndigo)
            .frame(width: 46, height: 46)
            .background(Color.nexdoIndigo.opacity(0.08), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .accessibilityHidden(true)
    }
}

private struct SignInBackdrop: View {
    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Circle()
                    .fill(LinearGradient(colors: [.nexdoBlue.opacity(0.22), .nexdoIndigo.opacity(0.08)], startPoint: .topLeading, endPoint: .bottomTrailing))
                    .frame(width: min(geometry.size.width * 0.75, 380))
                    .blur(radius: 1)
                    .offset(x: -geometry.size.width * 0.38, y: -geometry.size.height * 0.42)
                Circle()
                    .fill(LinearGradient(colors: [.nexdoMagenta.opacity(0.14), .white.opacity(0.02)], startPoint: .topTrailing, endPoint: .bottomLeading))
                    .frame(width: min(geometry.size.width * 0.5, 260))
                    .offset(x: geometry.size.width * 0.48, y: -geometry.size.height * 0.28)
                Circle()
                    .fill(LinearGradient(colors: [.nexdoIndigo.opacity(0.16), .nexdoBlue.opacity(0.12)], startPoint: .topLeading, endPoint: .bottomTrailing))
                    .frame(width: min(geometry.size.width * 0.72, 360))
                    .offset(x: geometry.size.width * 0.38, y: geometry.size.height * 0.48)
            }
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}

struct NexdoLogoMark: View {
    var body: some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            let stroke = width * 0.23
            ZStack {
                Capsule()
                    .fill(LinearGradient(colors: [.nexdoBlue, .nexdoIndigo], startPoint: .bottomLeading, endPoint: .topTrailing))
                    .frame(width: stroke, height: width * 0.72)
                    .rotationEffect(.degrees(20))
                    .offset(x: -width * 0.25)
                Capsule()
                    .fill(LinearGradient(colors: [.nexdoIndigo, .nexdoPurple], startPoint: .top, endPoint: .bottom))
                    .frame(width: stroke, height: width * 0.72)
                    .rotationEffect(.degrees(-27))
                    .offset(x: width * 0.01, y: width * 0.05)
                Capsule()
                    .fill(LinearGradient(colors: [.nexdoPurple, .nexdoMagenta], startPoint: .bottom, endPoint: .top))
                    .frame(width: stroke, height: width * 0.72)
                    .rotationEffect(.degrees(17))
                    .offset(x: width * 0.26)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

extension Color {
    static let nexdoInk = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .label : UIColor(red: 0.03, green: 0.06, blue: 0.18, alpha: 1) })
    static let nexdoSecondary = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .secondaryLabel : UIColor(red: 0.34, green: 0.36, blue: 0.50, alpha: 1) })
    static let nexdoScheduleBlue = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.48, green: 0.73, blue: 1, alpha: 1) : UIColor(red: 0.15, green: 0.34, blue: 0.56, alpha: 1) })
    static let nexdoBlue = Color(red: 0.02, green: 0.58, blue: 0.96)
    /// Readable foreground for actions on light and dark surfaces.
    static let nexdoActionForeground = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .white : UIColor(red: 0.24, green: 0.16, blue: 0.94, alpha: 1) })
    static let nexdoIndigo = Color(red: 0.24, green: 0.16, blue: 0.94)
    /// Branded foreground for text and icons on dark surfaces; leave gradient colors unchanged.
    static let nexdoReadableIndigo = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 184.0 / 255, green: 173.0 / 255, blue: 1, alpha: 1)
            : UIColor(red: 0.24, green: 0.16, blue: 0.94, alpha: 1)
    })
    static let nexdoPurple = Color(red: 0.52, green: 0.08, blue: 0.96)
    static let nexdoMagenta = Color(red: 0.94, green: 0.08, blue: 0.78)
}

private enum TodayRange: Int, CaseIterable, Identifiable {
    case today = 1, threeDays = 3, fiveDays = 5
    var id: Int { rawValue }
    var title: String { switch self { case .today: "Today"; case .threeDays: "3 days"; case .fiveDays: "5 days" } }
}

private struct TodayScheduleItem: Identifiable {
    let id: String
    let sourceId: String
    let title: String
    let dateValue: Date
    let zone: String
    var allDay = false
    var deadlineOnly = false
    var showsDate = false
    let detail: String

    // Format only the visible rows, not every task in a collapsed schedule.
    var timeLabel: String {
        if allDay { return "All day" }
        guard dateValue != .distantFuture, let tz = TimeZone(identifier: zone) else { return "Time unavailable" }
        let time = dateValue.formatted(Date.FormatStyle(date: .omitted, time: .shortened, timeZone: tz))
        return deadlineOnly ? "Due \(time)" : time
    }

    var detailLabel: String {
        guard showsDate, dateValue != .distantFuture, let tz = TimeZone(identifier: zone) else { return detail }
        let day = dateValue.formatted(Date.FormatStyle(timeZone: tz).weekday().month().day())
        return "\(day) · \(detail)"
    }

    let task: NexdoTask?
    let isPast: Bool
}

private struct TodayView: View {
    @EnvironmentObject private var moments: ImportantMomentsStore
    @Environment(AppModel.self) private var model
    @ObservedObject private var actionCoordinator = TaskActionCoordinator.shared
    let onAsk: () -> Void
    let onCalendar: () -> Void
    let onPlanWeek: (String) -> Void
    @State private var range: TodayRange = .today
    @State private var showingAccount = false
    @State private var editing: NexdoTask?
    @State private var showingWeeklySummary = false
    @State private var showingOverdueTasks = false
    @State private var showingAttention = false
    @State private var showingDoNow = false
    @State private var selectedScheduleCheck: ScheduleIntelligenceResponse.Today.AttentionItem?

    private var timeZone: String { model.agenda?.timeZone ?? model.profile?.timeZone ?? TimeZone.current.identifier }
    private var selectedDays: Set<String> {
        CalendarDates(timeZone: timeZone).todayWindow(at: Date(), count: range.rawValue)
    }
    private var currentAnalysis: ScheduleIntelligenceResponse.Today? { model.todayAnalysis(at: Date()) }

    private func taskDetail(_ task: NexdoTask, deadlineOnly: Bool) -> String {
        if task.priority == "CRITICAL" || task.critical == true { return "Critical task" }
        return deadlineOnly ? "Task deadline" : "Planned task"
    }

    private func scheduleOrder(_ lhs: TodayScheduleItem, _ rhs: TodayScheduleItem) -> Bool {
        let lhsCritical = lhs.task?.priority == "CRITICAL" || lhs.task?.critical == true
        let rhsCritical = rhs.task?.priority == "CRITICAL" || rhs.task?.critical == true
        if lhsCritical != rhsCritical { return lhsCritical }
        return lhs.dateValue < rhs.dateValue
    }

    private var schedule: [TodayScheduleItem] {
        // Today can load independently of the five-day agenda.
        if range == .today, let snapshot = currentAnalysis {
            let tasks = Dictionary((model.tasks + (model.agenda?.tasks ?? [])).map { ($0.id, $0) },
                                   uniquingKeysWith: { first, _ in first })
            return snapshot.timeline.map { item in
                let task = item.kind == "task" ? tasks[item.sourceId] : nil
                return TodayScheduleItem(
                    id: item.id,
                    sourceId: item.sourceId,
                    title: item.title,
                    dateValue: ServerDate.parse(item.startAt) ?? .distantFuture,
                    zone: snapshot.timeZone, allDay: item.allDay, deadlineOnly: item.deadlineOnly,
                    detail: task.map { taskDetail($0, deadlineOnly: item.deadlineOnly) } ?? "Calendar appointment",
                    task: task,
                    isPast: item.past
                )
            }
        }

        guard let agenda = model.agenda else { return [] }
        let days = selectedDays
        let eventItems = agenda.events.filter { event in
            days.contains { ServerDate.occurs(event, on: $0, timeZone: agenda.timeZone) }
        }.map { event in
            TodayScheduleItem(id: "event:\(event.id)", sourceId: event.id, title: event.title, dateValue: ServerDate.parse(event.startAt) ?? .distantFuture,
                              zone: event.isDeviceCalendarEvent && event.allDay == true ? event.timeZone ?? agenda.timeZone : agenda.timeZone,
                              allDay: event.allDay == true, showsDate: range != .today,
                              detail: "Calendar appointment", task: nil,
                              isPast: (ServerDate.parse(event.endAt) ?? .distantFuture) < Date())
        }
        let taskItems = agenda.tasks.compactMap { task -> TodayScheduleItem? in
            guard let slot = task.todayPlacement(days: days, accountZone: agenda.timeZone) else { return nil }
            return TodayScheduleItem(id: "task:\(task.id)", sourceId: task.id, title: task.title, dateValue: ServerDate.parse(slot.timestamp) ?? .distantFuture,
                                     zone: agenda.timeZone, deadlineOnly: slot.deadlineOnly, showsDate: range != .today,
                                     detail: taskDetail(task, deadlineOnly: slot.deadlineOnly), task: task, isPast: false)
        }
        return (eventItems + taskItems).sorted(by: scheduleOrder)
    }

    private func remainingSchedule(_ queue: TodayActionQueue, schedule: [TodayScheduleItem]) -> [TodayScheduleItem] {
        guard range == .today else { return schedule }
        var result = schedule.filter { item in item.task.map { !$0.isDone && $0.status != "CANCELLED" && !queue.reservedTaskIDs.contains($0.id) } ?? true }
        for action in queue.laterActions {
            guard let task = model.tasks.first(where: { $0.id == action.taskId }), let date = action.notificationDate else { continue }
            result.append(TodayScheduleItem(id: "task:\(task.id)", sourceId: task.id, title: task.title, dateValue: date,
                zone: timeZone, detail: "Nexdo Action", task: task, isPast: false))
        }
        var seen = Set<String>()
        return result.sorted(by: scheduleOrder).filter { seen.insert($0.task.map { "task:\($0.id)" } ?? $0.id).inserted }
    }

    private var greeting: String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: timeZone) ?? .current
        switch calendar.component(.hour, from: Date()) {
        case 0..<12: return "Good morning"
        case 12..<17: return "Good afternoon"
        default: return "Good evening"
        }
    }

    private var dateLabel: String {
        let formatter = DateFormatter()
        formatter.timeZone = TimeZone(identifier: timeZone)
        formatter.dateFormat = "EEE, MMM d, yyyy"
        return formatter.string(from: Date())
    }

    var body: some View {
        NavigationStack {
            ZStack {
                TodayBackdrop()
                TimelineView(.periodic(from: .now, by: 60)) { context in
                let queue = model.todayQueue(actions: range == .today ? actionCoordinator.actions : [], at: context.date)
                let rows = schedule
                let appointments = rows.filter { $0.task == nil }.count
                let attention = model.todayAttention(queue: queue, at: context.date)
                ScrollView {
                    LazyVStack(spacing: 16) {
                        TodayTopBar(
                            name: model.profile?.name ?? "",
                            temperature: nil,
                            showsWeather: false,
                            add: nil,
                            account: { showingAccount = true }
                        )

                        VStack(alignment: .leading, spacing: 3) {
                            Text("\(greeting), \(ProfileName.firstName(from: model.profile?.name ?? "") ?? "there")")
                                .font(.system(.title, design: .rounded, weight: .bold))
                                .foregroundStyle(Color.nexdoInk)
                                .minimumScaleFactor(0.78)
                                .lineLimit(1)
                            Text(dateLabel)
                                .font(.body)
                                .foregroundStyle(Color.nexdoSecondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)

                        HStack(spacing: 0) {
                            ForEach(TodayRange.allCases) { option in
                                Button { range = option } label: {
                                    Text(option.title)
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(range == option ? .white : Color.nexdoInk.opacity(0.82))
                                        .frame(maxWidth: .infinity, minHeight: 44)
                                        .background(range == option ? Color(red: 0.18, green: 0.38, blue: 0.62) : .clear)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Show \(option.title)")
                                .accessibilityAddTraits(range == option ? .isSelected : [])
                            }
                        }
                        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Color.nexdoIndigo.opacity(0.12)))

                        LiveBriefEntry()

                        TodayQuickAccess(onPlanWeek: onPlanWeek) { showingWeeklySummary = true }

                        TodayIntelligenceCard(
                            range: range,
                            appointments: appointments,
                            taskCount: rows.count - appointments,
                            momentCount: range == .today ? moments.today.count : 0,
                            attention: attention,
                            schedule: remainingSchedule(queue, schedule: rows),
                            searchSchedule: rows,
                            onOpenTask: { editing = $0 },
                            onAttention: { showingAttention = true },
                            onCalendar: onCalendar
                        )

                        if !queue.upcomingActions.isEmpty {
                            TodayUpcomingActionsView(actions: queue.upcomingActions, now: context.date)
                        }

                        if range == .today, let proposal = model.protectedTime {
                            VStack(alignment: .leading, spacing: 10) {
                                Label("Make room for important work", systemImage: "lock.shield").font(.headline)
                                Text("You’ve postponed \(proposal.title) \(proposal.postponeCount) times.").font(.subheadline)
                                Text("Reserve \(proposal.durationMin) minutes at \(model.protectedTimeLabel(proposal))?")
                                Text("Nexdo will keep this block in place during replanning. You can still move it yourself.").font(.caption).foregroundStyle(.secondary)
                                HStack {
                                    Button("Reserve time") { Task { await model.respondToProtectedTime(proposal, accept: true) } }.buttonStyle(.borderedProminent)
                                    Button("Not now") { Task { await model.respondToProtectedTime(proposal, accept: false) } }
                                }.disabled(model.protectingTime)
                            }.padding(18).background(Color.nexdoIndigo.opacity(0.06), in: RoundedRectangle(cornerRadius: 20))
                        }

                        if range == .today {
                            VStack(alignment: .leading, spacing: 10) {
                                HStack {
                                    Label("Focus next", systemImage: "sparkles").font(.subheadline.bold()).foregroundStyle(Color.nexdoReadableIndigo)
                                    Spacer()
                                    Menu {
                                        Button("Other options") { showingDoNow = true }
                                        Button("Dismiss suggestion") { model.dismissPersistentNext() }
                                    } label: { Image(systemName: "ellipsis").frame(width: 44, height: 44) }
                                    .accessibilityLabel("Focus options")
                                }
                                if let recommendation = model.persistentNext?.recommendation,
                                   let best = recommendation.nextAction?.bestAction {
                                    Text(best.title).font(.headline).foregroundStyle(Color.nexdoInk).lineLimit(2)
                                    Text("\(best.focusMinutes) min\(recommendation.canStart ? " · Fits your free time" : "")")
                                        .font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                                    ViewThatFits(in: .horizontal) {
                                        HStack { focusStartButton; Spacer(); Button("Other options") { showingDoNow = true }.frame(minHeight: 44) }
                                        VStack(alignment: .leading) { focusStartButton; Button("Other options") { showingDoNow = true }.frame(minHeight: 44) }
                                    }
                                } else {
                                    Text("Find a task for the time you have.").font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                                    Button("Find my next task") { showingDoNow = true }.buttonStyle(NexdoGradientButtonStyle())
                                }
                            }
                            .padding(.horizontal, 18).padding(.bottom, 16).padding(.top, 4)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color.nexdoIndigo.opacity(0.06), in: RoundedRectangle(cornerRadius: 20))
                            .overlay(RoundedRectangle(cornerRadius: 20).stroke(Color.nexdoIndigo.opacity(0.12)))
                            .accessibilityIdentifier("today-focus-next")


                        }

                    }
                    .padding(.horizontal, 20)
                    .padding(.top, 12)
                    .padding(.bottom, 32)
                }
                .scrollIndicators(.hidden)
                .clipped()
                .refreshable { await model.refreshToday() }
                }
            }
            .toolbar(.hidden, for: .navigationBar)
            .sheet(isPresented: $showingDoNow) { DoNowView().presentationDetents([.large]).presentationDragIndicator(.visible) }
            .sheet(isPresented: $showingAccount) { AccountView() }
            .sheet(item: $editing) { task in
                NavigationStack { TaskEditor(task: task) }
                    .presentationDetents([.large])
                    .presentationCornerRadius(30)
            }
            .sheet(isPresented: $showingAttention) {
                NavigationStack {
                    TodayAttentionSheet(includeFollowUps: range == .today)
                }.presentationDetents([.fraction(0.65), .large]).presentationDragIndicator(.visible).presentationCornerRadius(36)
            }
            .navigationDestination(item: $selectedScheduleCheck) { item in
                scheduleCheckDetails(item)
            }
            .navigationDestination(isPresented: $showingOverdueTasks) {
                OverdueTasksView()
            }
            .navigationDestination(isPresented: $showingWeeklySummary) {
                WeeklySummaryView(onPlanNextWeek: onPlanWeek)
            }
        }
    }

    private var focusStartButton: some View {
        Button {
            guard let best = model.persistentNext?.recommendation?.nextAction?.bestAction else { return }
            Task {
                do { try await model.startRecommendedFocus(best); model.refreshNextAction() }
                catch { model.error = error.localizedDescription; model.refreshNextAction() }
            }
        } label: { Label("Start focus", systemImage: "play.fill").font(.subheadline.bold()).padding(.vertical, 5) }
        .buttonStyle(.borderedProminent)
        .disabled(model.persistentNext?.recommendation?.canStart != true || model.busy)
    }

    @ViewBuilder private var attentionDetails: some View {
        if range != .today || model.scheduleIntelligence == nil {
            OverdueTasksView()
        } else {
            List {
                let items = model.scheduleIntelligence?.today.attention ?? []
                if items.isEmpty {
                    ContentUnavailableView("Nothing needs attention", systemImage: "checkmark.circle")
                }
                ForEach(items.sorted { $0.id == "overdue" && $1.id != "overdue" }) { item in
                    if item.id == "overdue" {
                        NavigationLink { OverdueTasksView() } label: {
                            attentionCard(item, opensTasks: false)
                        }
                    } else if !(item.taskIds?.isEmpty ?? true) {
                        NavigationLink { scheduleCheckDetails(item) } label: {
                            attentionCard(item, opensTasks: false)
                        }
                    } else {
                        attentionCard(item, opensTasks: false)
                    }
                }
            }
            .navigationTitle("Needs your attention")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(.visible, for: .navigationBar)
            .refreshable { await model.refresh(waitForTimeZone: true); await model.refreshScheduleIntelligence() }
        }
    }

    private func scheduleCheckDetails(_ item: ScheduleIntelligenceResponse.Today.AttentionItem) -> some View {
        let tasks = (item.taskIds ?? []).compactMap { id in model.tasks.first(where: { $0.id == id }) }
        return List {
            Section {
                Text(item.explanation)
                Text(item.recommendedAction).font(.subheadline).foregroundStyle(Color.nexdoSecondary)
            }
            Section(item.requiredMinutes.flatMap { minutes in item.deadlineAt.map { "Tasks needing \(minutes) minutes by \(scheduleCheckDeadline($0))" } } ?? "Tasks in this schedule check") {
                if tasks.isEmpty {
                    Text("The affected tasks are no longer available.").foregroundStyle(Color.nexdoSecondary)
                }
                ForEach(tasks) { task in
                    NavigationLink { TaskEditor(task: task) } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(task.title).font(.body.weight(.semibold))
                            Text("\(task.durationMin) minutes\(task.dueAt.map { " · due \(scheduleCheckDeadline($0))" } ?? "")")
                                .font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                        }
                    }
                }
            }
        }
        .navigationTitle("Schedule check")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func scheduleCheckDeadline(_ value: String) -> String {
        ServerDate.parse(value).map { $0.formatted(date: .omitted, time: .shortened) } ?? value
    }

    private func attentionCard(_ item: ScheduleIntelligenceResponse.Today.AttentionItem, opensTasks: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(item.label.uppercased()).font(.caption2.bold()).foregroundStyle(.red)
            HStack {
                Text(item.title).font(.headline).foregroundStyle(Color.nexdoInk)
                if opensTasks {
                    Spacer()
                    Image(systemName: "chevron.right").foregroundStyle(Color.nexdoSecondary)
                }
            }
            Text(item.explanation).font(.subheadline).foregroundStyle(Color.nexdoSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: 16))
        .accessibilityElement(children: .combine)
    }

}

struct TodayTopBar: View {
    @Environment(AppModel.self) private var model
    @State private var showingWeather = false
    let name: String
    let temperature: Int?
    var showsWeather = true
    let add: (() -> Void)?
    let account: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            HStack(spacing: 7) {
                NexdoLogoMark().frame(width: 40, height: 30)
                VStack(alignment: .leading, spacing: -2) {
                    HStack(spacing: 3) {
                        Text("Nexdo").font(.system(size: 24, weight: .bold, design: .rounded)).foregroundStyle(Color.nexdoInk)
                        Image(systemName: "sparkles").font(.system(size: 17.28)).foregroundStyle(Color.nexdoReadableIndigo)
                    }
                    Text("GET MORE DONE WITH AI").font(.system(size: 8, weight: .bold)).tracking(0.35).foregroundStyle(Color.nexdoSecondary)
                        .lineLimit(1).minimumScaleFactor(0.8)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Nexdo")

            Spacer(minLength: 6)
            if showsWeather {
                Button { showingWeather = true } label: {
                    ZStack {
                        Circle().fill(NexdoTheme.gradient)
                        VStack(spacing: 1) {
                            Image(systemName: model.weather?.current.conditionSymbol ?? "thermometer.medium")
                                .font(.system(size: 12, weight: .semibold))
                            Text(temperature.map { "\($0)°" } ?? "–°")
                                .font(.system(size: 13, weight: .bold)).minimumScaleFactor(0.75)
                        }
                        .foregroundStyle(.white)
                    }
                    .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(temperature.map { "Current location weather, \($0) degrees Fahrenheit" } ?? "Weather temporarily unavailable")
                .accessibilityHint("Opens the five-day forecast")
            }
            if let add { TodayHeaderButton(icon: "plus", label: "Add a task", action: add) }

            Button(action: account) {
                ProfileAvatar(name: name, size: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Open account for \(name)")
        }
        .frame(minHeight: 50)
        .sheet(isPresented: $showingWeather) {
            WeatherForecastView().presentationDetents([.large]).presentationDragIndicator(.visible)
        }
    }
}

struct TodayHeaderButton: View {
    let icon: String
    let label: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: icon).font(.title3.bold()).foregroundStyle(.white)
                .frame(width: 44, height: 44).background(NexdoTheme.gradient, in: Circle())
                .shadow(color: Color.nexdoIndigo.opacity(0.20), radius: 10, y: 4)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

private struct TodayIntelligenceCard: View {
    let range: TodayRange
    let appointments: Int
    let taskCount: Int
    var momentCount: Int = 0
    let attention: TodayAttention
    let schedule: [TodayScheduleItem]
    let searchSchedule: [TodayScheduleItem]
    let onOpenTask: (NexdoTask) -> Void
    let onAttention: () -> Void
    let onCalendar: () -> Void

    @State private var showingTaskCreator = false
    @State private var scheduleExpanded = false
    @State private var showingSearch = false
    @State private var searchText = ""
    @FocusState private var searchFocused: Bool
    private var searching: Bool { showingSearch && !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var visibleSchedule: [TodayScheduleItem] {
        guard searching else { return scheduleExpanded ? schedule : Array(schedule.prefix(3)) }
        let keywords = searchText.split(whereSeparator: { $0.isWhitespace }).map(String.init)
        // searchSchedule already contains only the selected Today/3/5-day range.
        return searchSchedule.filter { item in
            guard let task = item.task else { return false }
            return keywords.allSatisfy { task.title.localizedStandardContains($0) || (task.notes?.localizedStandardContains($0) ?? false) }
        }
    }

    @ScaledMetric(relativeTo: .title) private var commitmentTitleSize: CGFloat = 28 * 0.8
    private var commitmentCount: Int { appointments + taskCount + momentCount }
    var body: some View {
        VStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 12) {
                Label(range == .today ? "Your day, in focus" : "Your next \(range.rawValue) days", systemImage: "sparkles")
                    .font(.subheadline.bold()).foregroundStyle(Color.nexdoReadableIndigo)
                Text("\(commitmentCount) commitment\(commitmentCount == 1 ? "" : "s") \(range == .today ? "today" : "ahead")")
                    .font(.system(size: commitmentTitleSize, weight: .bold, design: .rounded))
                    .foregroundStyle(Color.nexdoInk)
                    .accessibilityHeading(.h2)
                Text("\(taskCount) Task\(taskCount == 1 ? "" : "s") · \(appointments) Appointment\(appointments == 1 ? "" : "s") · \(momentCount) Moment\(momentCount == 1 ? "" : "s")")
                    .font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                    .lineLimit(1).minimumScaleFactor(0.7)

            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(18)
            .background(LinearGradient(colors: [Color.nexdoBlue.opacity(0.08), Color.nexdoMagenta.opacity(0.09)], startPoint: .topLeading, endPoint: .bottomTrailing))
            .clipShape(RoundedRectangle(cornerRadius: 24))
            .overlay(RoundedRectangle(cornerRadius: 24).stroke(Color.nexdoIndigo.opacity(0.11)))

            if !attention.isEmpty {
                Button(action: onAttention) {
                    HStack(spacing: 14) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.title2).foregroundStyle(.orange)
                            .frame(width: 48, height: 48)
                            .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 14))
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Needs attention").font(.headline).foregroundStyle(Color.nexdoInk)
                            Text(attention.summary).font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right").font(.body.weight(.medium)).foregroundStyle(Color.nexdoSecondary)
                    }
                    .padding(16).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.orange.opacity(0.07), in: RoundedRectangle(cornerRadius: 20))
                    .overlay(RoundedRectangle(cornerRadius: 20).stroke(Color.orange.opacity(0.5)))
                    .contentShape(RoundedRectangle(cornerRadius: 20))
                }.buttonStyle(.plain)
                    .accessibilityIdentifier("today-attention-summary")
                    .accessibilityHint("Review overdue tasks, due follow-ups and schedule checks")
            }


            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Text("On your schedule").font(.headline).foregroundStyle(Color.nexdoInk)
                    Spacer()
                    Button {
                        showingSearch.toggle()
                        searchFocused = showingSearch
                        if !showingSearch { searchText = "" }
                    } label: {
                        Image(systemName: "magnifyingglass")
                            .font(.body.weight(.semibold)).foregroundStyle(Color.nexdoInk)
                            .frame(width: 36, height: 36)
                            .background(Color.primary.opacity(0.08), in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(showingSearch ? "Close task search" : "Search tasks")
                    .accessibilityHint("Search tasks in the selected date range")
                    Button(action: onCalendar) { Label("View day", systemImage: "chevron.down").labelStyle(.titleAndIcon).font(.caption) }
                        .tint(.nexdoActionForeground)
                        .accessibilityLabel("Open Calendar")
                }
                .padding(.bottom, 10)

                if showingSearch {
                    HStack {
                        TextField("Search tasks by keywords", text: $searchText)
                            .focused($searchFocused).submitLabel(.search)
                            .autocorrectionDisabled()
                            .onSubmit { searchFocused = false }
                        if !searchText.isEmpty {
                            Button { searchText = "" } label: { Image(systemName: "xmark.circle.fill") }
                                .accessibilityLabel("Clear task search")
                        }
                    }
                    .padding(10).background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 10))
                    .padding(.bottom, 12)
                }

                if visibleSchedule.isEmpty {
                    if searching {
                        emptySchedule
                    } else {
                        Button { showingTaskCreator = true } label: { emptySchedule }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Your schedule is clear. Create a task")
                            .accessibilityHint("Opens the manual task creation screen")
                            .accessibilityIdentifier("today-empty-schedule-create-task")
                    }
                } else {
                    ForEach(Array(visibleSchedule.enumerated()), id: \.element.id) { index, item in
                        if index > 0 { Divider().opacity(0.55) }
                        if let task = item.task {
                            Button { onOpenTask(task) } label: { TodayScheduleRow(item: item) }.buttonStyle(.plain)
                        } else {
                            Button(action: onCalendar) { TodayScheduleRow(item: item) }.buttonStyle(.plain)
                        }
                    }
                    if !searching && schedule.count > 3 {
                        Button(scheduleExpanded ? "Show less" : "View \(schedule.count - 3) more") {
                            withAnimation(.easeInOut(duration: 0.2)) { scheduleExpanded.toggle() }
                        }
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .padding(.top, 8)
                        .tint(.nexdoReadableIndigo)
                        .accessibilityIdentifier("today-schedule-expand")
                        .accessibilityHint(scheduleExpanded ? "Shows the first three schedule items" : "Shows all schedule items here")
                    }
                }


            }
            .padding(18)
            .background(Color(uiColor: .secondarySystemGroupedBackground))
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).stroke(Color.nexdoIndigo.opacity(0.11)))
        }
        .shadow(color: Color.nexdoIndigo.opacity(0.09), radius: 24, y: 10)
        .accessibilityElement(children: .contain)
        .onChange(of: range) { _, _ in scheduleExpanded = false }
        .sheet(isPresented: $showingTaskCreator) {
            NavigationStack { TaskEditor(task: nil) }
        }
    }
    private var emptySchedule: some View {
        VStack(spacing: 9) {
            Image(systemName: "calendar.badge.checkmark").font(.title2).foregroundStyle(Color.nexdoReadableIndigo)
            Text(searching ? "No matching tasks" : "Your schedule is clear").font(.headline).foregroundStyle(Color.nexdoInk)
            Text(searching ? "Try different keywords or select a wider date range." : "Add a task or enjoy the open space.").font(.subheadline).foregroundStyle(Color.nexdoSecondary)
        }
        .frame(maxWidth: .infinity).padding(.vertical, 28)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

}

private struct TodayScheduleRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let item: TodayScheduleItem
    private var isCritical: Bool { item.task?.priority == "CRITICAL" || item.task?.critical == true }
    var body: some View {
        let layout = typeSize >= .xxLarge
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 5))
            : AnyLayout(HStackLayout(spacing: 12))
        layout {
            Text(item.timeLabel)
                .font(.caption.weight(.semibold)).foregroundStyle(Color.nexdoScheduleBlue)
                .lineLimit(1).minimumScaleFactor(0.8)
                .layoutPriority(1)
                .frame(minWidth: 64, alignment: .leading)
            HStack(spacing: 12) {
                Image(systemName: item.task == nil ? "calendar" : "checkmark.square.fill")
                    .font(.headline).foregroundStyle(item.task == nil ? Color.nexdoReadableIndigo : Color.green)
                    .frame(width: 28, height: 28)
                    .background((item.task == nil ? Color.nexdoIndigo : Color.green).opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.title).font(.subheadline.weight(.semibold)).foregroundStyle(isCritical ? Color.red : Color.nexdoInk).lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                    Text(item.detailLabel).font(.caption2).foregroundStyle(Color.nexdoSecondary)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Color.nexdoSecondary.opacity(0.45))
            }
        }
        .padding(.vertical, 12)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(item.timeLabel), \(item.title), \(item.detailLabel)")
        .accessibilityHint(item.task == nil ? "Opens Calendar" : "Opens task details")
    }
}

struct TodayBackdrop: View {
    var subtle = false
    var body: some View {
        ZStack {
            Color(uiColor: subtle ? .systemBackground : .systemGroupedBackground)
            LinearGradient(colors: [Color.nexdoBlue.opacity(0.10), Color.nexdoMagenta.opacity(0.08), Color.clear], startPoint: .topLeading, endPoint: .center)
            Circle().fill(Color.nexdoBlue.opacity(0.12)).frame(width: 280).blur(radius: 18).offset(x: -170, y: -360).opacity(subtle ? 0.25 : 1)
            Circle().fill(Color.nexdoMagenta.opacity(0.10)).frame(width: 260).blur(radius: 18).offset(x: 190, y: -250).opacity(subtle ? 0.25 : 1)
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}

struct TasksView: View {
    let briefingToday: Bool
    init(briefingToday: Bool = false) { self.briefingToday = briefingToday }
    @Environment(AppModel.self) var model
    @EnvironmentObject private var moments: ImportantMomentsStore
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.isShownTab) private var isShownTab
    @AppStorage("nexdo.taskDisplayOrders") private var displayOrders = Data()
    @State private var showingProjects = false
    @State private var adding = false
    @State private var account = false
    @State private var filters = false
    @State private var voice = false
    @State private var voicePresentationID = UUID()
    @State private var searching = false
    @FocusState private var searchFocused: Bool
    @State private var editing: NexdoTask?
    @State private var completingTask: NexdoTask?
    @State private var departingTaskID: String?
    @State private var momentTasks: [NexdoTask] = []
    @State private var momentTasksKey: String?
    private var momentsKey: String {
        "\(model.profile?.id ?? ""):\(zone):\(moments.scheduleRevision):\(CalendarDates(timeZone: zone).key(Date()))"
    }

    private var zone: String { model.profile?.timeZone ?? model.agenda?.timeZone ?? TimeZone.current.identifier }
    private var calendar: Calendar {
        var value = Calendar(identifier: .gregorian)
        value.timeZone = TimeZone(identifier: zone) ?? .current
        value.firstWeekday = 2
        return value
    }
    private let accent = LinearGradient(colors: [Color(red: 0.68, green: 0.20, blue: 1), .nexdoIndigo, Color(red: 0.36, green: 0.46, blue: 1)], startPoint: .leading, endPoint: .trailing)

    var body: some View {
        @Bindable var model = model
        let _ = model.minute
        // Keep the original row until the save succeeds and its exit animation finishes.
        let displayedTasks = model.tasks.map { task in
            completingTask?.id == task.id ? completingTask! : task
        }
        let includeMoments = (!briefingToday || model.taskQuery.date != .today) && momentTasksKey == momentsKey
        let snapshot = model.taskQuery.snapshot(displayedTasks + (includeMoments ? momentTasks : []), timeZone: zone, includeTodayCommitments: briefingToday)
        NavigationStack {
            ZStack {
                // Light: the original lilac-to-pink wash. Dark: the same tints over the system background, so
                // the adaptive ink on it stays readable.
                LinearGradient(colors: [TasksBackdrop.top, TasksBackdrop.middle, Color(uiColor: .systemBackground)], startPoint: .topLeading, endPoint: .bottomTrailing)
                    .ignoresSafeArea()
                VStack(alignment: .leading, spacing: 16) {
                    TodayTopBar(name: model.profile?.name ?? "", temperature: nil, showsWeather: false, add: nil, account: { account = true })
                        .padding(.top, 8)
                    header
                    HStack(spacing: 0) {
                        taskTab("Tasks", projects: false)
                        taskTab("Folders", projects: true)
                    }
                    .padding(4)
                    .background(Color.nexdoIndigo.opacity(0.06), in: Capsule())
                    .onChange(of: showingProjects) { _, _ in searchFocused = false }
                    .onChange(of: isShownTab) { _, shown in
                        // An empty search is not waiting here on the way back.
                        if !shown && model.taskQuery.search.isEmpty { searching = false; searchFocused = false }
                    }

                    if showingProjects {
                        ProjectsView()
                    } else {
                        List {
                            Group {
                                if searching || !model.taskQuery.search.isEmpty { searchField }
                                creationActions
                                ViewThatFits(in: .horizontal) {
                                    datePills(snapshot)
                                    ScrollView(.horizontal) { datePills(snapshot) }.scrollIndicators(.hidden)
                                }
                                if model.taskQuery.date == .all && model.taskQuery.search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                    VStack(alignment: .leading, spacing: 6) {
                                        HStack {
                                            Text("History range").font(.subheadline.bold())
                                            Spacer()
                                            Picker("History range", selection: $model.taskQuery.historyRange) {
                                                ForEach(TaskHistoryRange.allCases) { Text($0.rawValue).tag($0) }
                                            }.pickerStyle(.menu).labelsHidden().tint(.nexdoIndigo)
                                        }
                                        Text(model.taskQuery.historyRange == .allTime ? "All open and completed tasks, with open tasks first." : model.taskQuery.historyRange == .thisMonth ? "Tasks scheduled within this calendar month." : model.taskQuery.historyRange == .lastMonth ? "Previous calendar month, plus upcoming open tasks." : "History through today, plus upcoming open tasks.")
                                            .font(.caption).foregroundStyle(Color.nexdoSecondary)
                                    }
                                }
                                taskSections(snapshot)
                            }
                            .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 8, trailing: 0))
                            .listRowSeparator(.hidden)
                            .listRowBackground(Color.clear)
                        }
                        .animation(reduceMotion ? .easeOut(duration: 0.15) : .easeInOut(duration: 0.25),
                                   value: snapshot.sections.flatMap { $0.tasks.map(\.id) })
                        .listStyle(.plain)
                        .scrollContentBackground(.hidden)
                        .environment(\.defaultMinListRowHeight, 0)
                        .buttonStyle(.plain)
                        .scrollIndicators(.hidden)
                        .scrollDismissesKeyboard(.interactively)
                        .refreshable { await model.refreshTasks(); await moments.refresh() }
                    }
                }
                .padding(.horizontal, 20)
            }
            .task(id: momentsKey) {
                let key = momentsKey
                let saved = moments.moments
                let timeZone = zone
                let entries = await Task.detached(priority: .userInitiated) {
                    MomentSchedule.tasks(saved, timeZone: timeZone)
                }.value
                guard !Task.isCancelled, key == momentsKey else { return }
                momentTasks = entries; momentTasksKey = key
            }
            .toolbar(.hidden, for: .navigationBar)
            .sheet(isPresented: $adding) { NavigationStack { TaskEditor(task: nil) } }
            .fullScreenCover(isPresented: $voice) { AddTaskByVoiceView().id(voicePresentationID) }
            .sheet(isPresented: $account) { AccountView() }
            .sheet(item: $editing) { task in
                NavigationStack { TaskEditor(task: task) }
                    .presentationDetents([.large])
                    .presentationCornerRadius(30)
            }
            .sheet(isPresented: $filters) {
                NavigationStack {
                    Form {
                        Picker("Status", selection: $model.taskQuery.status) {
                            ForEach(["Open", "Completed", "All"], id: \.self) { Text($0) }
                        }
                        Picker("Priority", selection: $model.taskQuery.priority) {
                            Text("All").tag("All")
                            ForEach(Array(Set(model.tasks.map(\.priority))).sorted(), id: \.self) { Text($0.capitalized).tag($0) }
                        }
                        if model.taskQuery.date != .all { Toggle("Earliest due first", isOn: $model.taskQuery.earliestFirst) }
                        Button("Reset filters") { model.taskQuery.status = "Open"; model.taskQuery.priority = "All"; model.taskQuery.earliestFirst = true }
                    }
                    .navigationTitle("Task filters")
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { closeFilters() } } }
                }.presentationDetents([.medium, .large])
            }
        }
    }

    private func taskTab(_ title: String, projects: Bool) -> some View {
        Button { showingProjects = projects } label: {
            Text(title).font(.subheadline.weight(.semibold))
                .foregroundStyle(showingProjects == projects ? Color.white : Color.nexdoInk)
                .frame(maxWidth: .infinity, minHeight: 40)
                .background(showingProjects == projects ? AnyShapeStyle(accent) : AnyShapeStyle(Color.clear), in: Capsule())
        }.buttonStyle(.plain).accessibilityAddTraits(showingProjects == projects ? .isSelected : [])
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Tasks").font(.system(.largeTitle, design: .default, weight: .bold))
                    .foregroundStyle(Color.nexdoInk).accessibilityHeading(.h1)
                Text("Turn intent into action.").font(.subheadline).foregroundStyle(Color.nexdoSecondary)
            }
            Spacer(minLength: 0)
            if !showingProjects {
                headerButton("slider.horizontal.3", label: "Task filters") { filters = true }
                headerButton("magnifyingglass", label: "Search tasks") {
                    searching.toggle()
                    if searching { model.taskQuery.beginSearch() }
                    else { model.taskQuery.endSearch() }
                    searchFocused = searching
                }
            }
        }
    }

    private func headerButton(_ icon: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).font(.title3)
                .frame(width: 44, height: 44)
                .background(Color.nexdoIndigo.opacity(0.06), in: RoundedRectangle(cornerRadius: 15))
                .overlay(RoundedRectangle(cornerRadius: 15).stroke(Color.nexdoIndigo.opacity(0.14)))
        }.buttonStyle(.plain).foregroundStyle(Color.nexdoIndigo).accessibilityLabel(label)
    }

    private var searchField: some View {
        HStack {
            Image(systemName: "magnifyingglass").foregroundStyle(Color.nexdoSecondary)
            TextField("Search your tasks", text: Bindable(model).taskQuery.search)
                .focused($searchFocused).submitLabel(.search).autocorrectionDisabled()
                .accessibilityLabel("Search tasks")
            Button { model.taskQuery.endSearch(); searching = false; searchFocused = false } label: {
                Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44)
            }.accessibilityLabel("Close search")
        }.padding(.leading, 14).background(.background.opacity(0.85), in: RoundedRectangle(cornerRadius: 16))
    }

    private var creationActions: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 12)) : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            creationCard(title: "Add by Voice", subtitle: "Tap and speak", icon: "mic.fill", isVoice: true) { voicePresentationID = UUID(); voice = true }
            creationCard(title: "Add Manually", subtitle: "Type a task", icon: "plus", isVoice: false) { adding = true }
        }
    }

    private func creationCard(title: String, subtitle: String, icon: String, isVoice: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: icon).font(.system(size: 24, weight: .medium))
                    .foregroundStyle(isVoice ? Color.white : Color.nexdoBlue)
                    .frame(width: 42, height: 42)
                    .background(isVoice ? AnyShapeStyle(accent) : AnyShapeStyle(Color.nexdoBlue.opacity(0.15)), in: Circle())
                VStack(alignment: .leading, spacing: 5) {
                    Text(title).font(.system(.footnote, design: .default, weight: .semibold)).foregroundStyle(Color.nexdoInk)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 1).minimumScaleFactor(0.85)
                    Text(subtitle).font(.caption).foregroundStyle(Color.nexdoSecondary)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 1).minimumScaleFactor(0.85)
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .padding(12).frame(maxWidth: .infinity, minHeight: 72, alignment: .leading)
            .background(isVoice ? Color.nexdoIndigo.opacity(0.05) : Color(uiColor: .systemBackground).opacity(0.7), in: RoundedRectangle(cornerRadius: 20))
            .overlay(RoundedRectangle(cornerRadius: 20).stroke(Color.nexdoIndigo.opacity(0.16)))
        }.buttonStyle(.plain).accessibilityLabel(title).accessibilityHint(subtitle)
    }

    /// Finished tasks belong to these filters and are still on their way, so any total would be too low.
    private var countsPending: Bool { model.taskHistoryPending && model.taskQuery.status != "Open" }

    private func datePills(_ snapshot: TaskListSnapshot) -> some View {
        HStack(spacing: 7) {
            ForEach([TaskDateFilter.today, .tomorrow, .week, .all]) { filter in
                let selected = model.taskQuery.date == filter
                Button {
                    searchFocused = false
                    model.taskQuery.selectDate(filter, searching: searching || !model.taskQuery.search.isEmpty)
                } label: {
                    HStack(spacing: 5) {
                        Text(filter.rawValue)
                        if filter != .all && !countsPending {
                            Text("\(snapshot.counts[filter, default: 0])").font(.caption)
                                .padding(.horizontal, 5).padding(.vertical, 2)
                                .background(selected ? Color.white.opacity(0.25) : Color.nexdoIndigo.opacity(0.08), in: Capsule())
                        }
                    }
                    .font(.system(.footnote, design: .default)).foregroundStyle(selected ? Color.white : Color.nexdoSecondary)
                    .padding(.horizontal, 8).frame(minHeight: 44)
                    .background(selected ? AnyShapeStyle(accent) : AnyShapeStyle(Color(uiColor: .systemBackground).opacity(0.8)), in: Capsule())
                    .overlay(Capsule().stroke(selected ? Color.clear : Color.nexdoIndigo.opacity(0.16)))
                }.buttonStyle(.plain).accessibilityLabel(countsPending ? filter.rawValue : "\(filter.rawValue), \(snapshot.counts[filter, default: 0]) items")
                    .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
    }

    @ViewBuilder private func taskSections(_ snapshot: TaskListSnapshot) -> some View {
        if model.tasksLoading && (model.tasks.isEmpty || (countsPending && snapshot.tasks.isEmpty)) {
            ProgressView("Loading tasks…").frame(maxWidth: .infinity).padding(30)
        } else {
            if model.tasksLoadFailed {
                VStack(spacing: 8) {
                    Text("Couldn’t load your tasks.")
                    Button("Retry") { Task { await model.refreshTasks() } }.frame(minHeight: 44)
                }.frame(maxWidth: .infinity).padding()
            }
            if snapshot.tasks.isEmpty && !model.tasksLoadFailed && !model.tasksLoading {
                ContentUnavailableView {
                    Label(model.taskQuery.search.isEmpty ? model.taskQuery.date.emptyTitle : "No matching tasks", systemImage: "checklist")
                } description: { Text("Try another filter or add a task.") } actions: {
                    Button("Add Manually") { adding = true }.buttonStyle(.bordered)
                }
            }
            ForEach(snapshot.sections) { group in
                    Group {
                        HStack(spacing: 12) {
                            Image(systemName: "calendar").font(.title2).foregroundStyle(Color.nexdoBlue)
                                .frame(width: 36, height: 40)
                            VStack(alignment: .leading, spacing: 2) {
                            Text(group.isDone && model.taskQuery.status == "All" ? "Completed · \(sectionTitle(group.date))" : sectionTitle(group.date)).font(.title3.bold()).foregroundStyle(Color.nexdoInk).accessibilityHeading(.h2)
                            // Only under Today, Yesterday and Tomorrow: any other day's title is already the date (as on Android, ca4d583).
                            if group.date != .distantFuture && sectionDate(group.date) != sectionTitle(group.date) {
                                Text(sectionDate(group.date))
                                    .font(.caption).foregroundStyle(Color.nexdoSecondary)
                            }
                            }
                            Spacer()
                            Text("\(group.tasks.count) \(group.tasks.count == 1 ? "item" : "items")").font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                        }.padding(12).background(Color(uiColor: .secondarySystemGroupedBackground).opacity(0.65), in: RoundedRectangle(cornerRadius: 16))
                        ForEach(orderedTasks(group.tasks)) { task in
                            if let id = MomentSchedule.momentID(task.id),
                               let moment = moments.moments.first(where: { $0.id == id }) {
                                Button { moments.route = moment } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: moment.icon).font(.title2).foregroundStyle(.pink)
                                            .frame(width: 44, height: 44).background(.pink.opacity(0.1), in: RoundedRectangle(cornerRadius: 14))
                                        VStack(alignment: .leading, spacing: 5) {
                                            Text(moment.title).font(.subheadline.weight(.medium)).foregroundStyle(Color.nexdoInk)
                                            Text("All day · \(moment.typeLabel) · Moment").font(.caption).foregroundStyle(Color.nexdoSecondary)
                                        }
                                        Spacer()
                                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(Color.nexdoSecondary)
                                    }.padding(14).frame(maxWidth: .infinity, alignment: .leading)
                                        .background(.background.opacity(0.8), in: RoundedRectangle(cornerRadius: 18))
                                }.buttonStyle(.plain).accessibilityHint("Opens Moment")
                            } else {
                                taskCard(task)
                                    .draggable("nexdo-task:" + task.id)
                                    .dropDestination(for: String.self) { items, _ in
                                        guard items.count == 1, let payload = items.first, payload.hasPrefix("nexdo-task:") else { return false }
                                        return reorderTask(String(payload.dropFirst("nexdo-task:".count)), to: task.id, tasks: group.tasks)
                                    }
                                    .accessibilityAction(named: "Move up") { moveTask(task.id, offset: -1, tasks: group.tasks) }
                                    .accessibilityAction(named: "Move down") { moveTask(task.id, offset: 1, tasks: group.tasks) }
                                    .accessibilityHint("Touch and hold to reorder within this date. Scheduled time stays the same.")
                            }
                        }
                    }
            }
        }
    }

    private var savedDisplayOrders: [String: [String]] {
        (try? JSONDecoder().decode([String: [String]].self, from: displayOrders)) ?? [:]
    }
    private func orderedTasks(_ tasks: [NexdoTask]) -> [NexdoTask] {
        let saved = (model.profile?.id).flatMap { savedDisplayOrders[$0] } ?? []
        let byID = Dictionary(tasks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        return TaskDisplayOrder.sorted(tasks.map(\.id), saved: saved).compactMap { byID[$0] }
    }
    @discardableResult private func reorderTask(_ source: String, to target: String, tasks: [NexdoTask]) -> Bool {
        guard let owner = model.profile?.id,
              MomentSchedule.momentID(source) == nil, MomentSchedule.momentID(target) == nil,
              let reordered = TaskDisplayOrder.moving(source, to: target, in: orderedTasks(tasks).map(\.id)) else { return false }
        var orders = savedDisplayOrders
        let visible = Set(reordered)
        orders[owner] = (orders[owner] ?? []).filter { !visible.contains($0) } + reordered
        guard let encoded = try? JSONEncoder().encode(orders) else { return false }
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) { displayOrders = encoded }
        return true
    }
    private func moveTask(_ id: String, offset: Int, tasks: [NexdoTask]) {
        let ids = orderedTasks(tasks).filter { MomentSchedule.momentID($0.id) == nil }.map(\.id)
        guard let index = ids.firstIndex(of: id), ids.indices.contains(index + offset) else { return }
        reorderTask(id, to: ids[index + offset], tasks: tasks)
    }

    private func taskCard(_ task: NexdoTask) -> some View {
        let completing = completingTask?.id == task.id && !task.isDone
        return HStack(spacing: 8) {
            Button { completeWithAnimation(task) } label: {
                Image(systemName: task.isDone || completing ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 21, weight: .regular)).foregroundStyle(task.isDone || completing ? Color.nexdoIndigo : Color.nexdoSecondary)
                    .scaleEffect(completing && !reduceMotion ? 1.12 : 1)
                    .animation(reduceMotion ? nil : .spring(response: 0.25, dampingFraction: 0.6), value: completing)
                    .frame(width: 32, height: 44)
            }.buttonStyle(.plain).disabled(model.busy || completingTask != nil)
                .accessibilityLabel("\(task.isDone ? "Restore" : "Complete") \(task.title)")
            Button { editing = task } label: {
                HStack(spacing: 8) {
                    taskThumbnail(task).frame(width: 44, height: 44).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 5) {
                        Text(task.title).font(.subheadline.weight(.medium)).foregroundStyle(Color.nexdoInk).strikethrough(task.isDone || completing)
                        Text(taskSubtitle(task)).font(.caption).foregroundStyle(Color.nexdoSecondary)
                        if let project = model.projects.first(where: { $0.id == task.projectId }) {
                            Label(project.name, systemImage: "folder.fill").font(.caption).foregroundStyle(Color.nexdoSecondary)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.right").font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                }.frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(.plain).disabled(completingTask?.id == task.id).accessibilityHint("Opens task editor")
        }.padding(.horizontal, 10).padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 66)
            .background(.background.opacity(0.8), in: RoundedRectangle(cornerRadius: 18))
            .overlay(RoundedRectangle(cornerRadius: 18).stroke(Color.nexdoIndigo.opacity(0.05)))
            .offset(x: departingTaskID == task.id && !reduceMotion ? 80 : 0)
            .opacity(departingTaskID == task.id ? 0 : 1)
    }

    private func completeWithAnimation(_ task: NexdoTask) {
        guard completingTask == nil, !model.busy else { return }
        completingTask = task
        Task { @MainActor in
            await model.complete(task)
            let succeeded = model.tasks.first(where: { $0.id == task.id })?.isDone == !task.isDone
            if succeeded && !task.isDone {
                // The save is confirmed before the row exits. A failed save leaves it in place.
                withAnimation(.easeInOut(duration: reduceMotion ? 0.15 : 0.25)) { departingTaskID = task.id }
                try? await Task.sleep(for: .milliseconds(reduceMotion ? 150 : 250))
            }
            withAnimation(reduceMotion ? .easeOut(duration: 0.15) : .easeInOut(duration: 0.25)) {
                completingTask = nil
                departingTaskID = nil
            }
        }
    }

    @ViewBuilder private func taskThumbnail(_ task: NexdoTask) -> some View {
        switch TaskThumbnail.resolve(task.title, category: task.category?.name) {
        case .item(let image):
            Text(image).font(.system(size: 29)).frame(width: 44, height: 44)
                .background(Color.nexdoBlue.opacity(0.11), in: RoundedRectangle(cornerRadius: 14))
        case .retailer(let name):
            StoreBrandLogo(api: model.momentAPI, listID: "", identity: name, size: 44, taskRetailer: name)
                .id(name)
        case .basket:
            Text("🛍️").font(.system(size: 28)).frame(width: 44, height: 44)
                .background(Color.green.opacity(0.11), in: RoundedRectangle(cornerRadius: 14))
        case nil:
            let appearance = taskIcon(task)
            Image(systemName: appearance.0).font(.system(size: 23, weight: .medium))
                .foregroundStyle(appearance.1).frame(width: 44, height: 44)
                .background(appearance.1.opacity(0.11), in: RoundedRectangle(cornerRadius: 14))
        }
    }

    private func taskIcon(_ task: NexdoTask) -> (String, Color) {
        let symbol = TaskRowIcon.symbol(for: task.title)
        switch symbol {
        case "envelope": return (symbol, .pink)
        case "phone": return (symbol, .green)
        case "laptopcomputer": return (symbol, .orange)
        case "calendar": return (symbol, .purple)
        default: return (symbol, .nexdoBlue)
        }
    }

    private func sectionDate(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.timeZone = calendar.timeZone
        formatter.dateFormat = "EEEE, MMM d"
        return formatter.string(from: date)
    }

    private func sectionTitle(_ date: Date) -> String {
        if date == .distantFuture { return "Unscheduled" }
        if calendar.isDate(date, inSameDayAs: Date()) { return "Today" }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: Date()), calendar.isDate(date, inSameDayAs: yesterday) { return "Yesterday" }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: Date()), calendar.isDate(date, inSameDayAs: tomorrow) { return "Tomorrow" }
        let formatter = DateFormatter()
        formatter.timeZone = calendar.timeZone
        formatter.dateFormat = "EEEE, MMM d"
        return formatter.string(from: date)
    }
    private func taskSubtitle(_ task: NexdoTask) -> String {
        var parts: [String] = []
        if let value = task.startAt ?? task.dueAt {
            parts.append(ServerDate.time(value, timeZone: task.timeZone ?? zone))
        } else { parts.append("Unscheduled") }
        if task.durationMin > 0 {
            parts.append(task.durationMin % 60 == 0 ? "\(task.durationMin / 60) hr" : "\(task.durationMin) min")
        }
        return parts.joined(separator: " · ")
    }
    private func closeFilters() { filters = false }
}

struct TaskEditor: View {
    @Environment(AppModel.self) var model
    @Environment(\.dismiss) var dismiss
    let task: NexdoTask?
    var initialProjectID: String? = nil
    @State private var projectID: String?
    @State private var projectInitialized = false
    @State private var title = ""
    @State private var submissionID = UUID().uuidString
    @State private var checkingAvailability = false
    @State private var notes = ""
    @State private var duration = 30
    @State private var notesExpanded = false
    @State private var dateChoice: TaskCreationDate = .today
    @State private var dateExplicitlyChosen = false
    @State private var customDate = Date()
    @State private var showingDatePicker = false
    @State private var showingCustomEstimate = false
    @State private var showingVoice = false
    @State private var voicePresentationID = UUID()
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @ScaledMetric(relativeTo: .title3) private var taskNameSize: CGFloat = 20 * 0.8
    @FocusState private var focusedField: Field?

    private enum Field { case title, notes }
    private let commonDurations = [15, 30, 45, 60]

    var body: some View {
        if let task {
            TaskDetailsView(task: task).toolbar(.hidden, for: .navigationBar)
        } else {
            creationForm
        }
    }

    private var creationForm: some View {
        VStack(spacing: 0) {
            creationHeader
            GeometryReader { viewport in
                let spacing = min(23, max(14, 14 + (viewport.size.height - 520) / 14))
                ScrollView {
                    VStack(alignment: .leading, spacing: spacing) {
                        TaskEditorLabel(title: "TASK NAME", icon: "list.bullet")
                        TextField("Task name", text: $title, prompt: Text("What needs to get done?").foregroundStyle(Color(uiColor: .secondaryLabel)), axis: .vertical)
                            .font(.system(size: taskNameSize, weight: .semibold)).lineLimit(1...3)
                            .focused($focusedField, equals: .title)
                            .accessibilityLabel("Task name")
                            .padding(.horizontal, 12).padding(.vertical, 10)
                            .frame(minHeight: 44)
                            .background(TaskCreationStyle.input, in: RoundedRectangle(cornerRadius: 14))
                            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(focusedField == .title ? TaskCreationStyle.accent : TaskCreationStyle.border, lineWidth: focusedField == .title ? 2 : 1))

                        Divider().opacity(0.45)
                        notesRow

                        Divider().opacity(0.45)
                        TaskEditorLabel(title: "FOLDER", icon: "folder")
                        ProjectAssignmentField(projectID: $projectID, disclosureIcon: "chevron.right")

                        Divider().opacity(0.45)
                        TaskEditorLabel(title: "DATE", icon: "calendar")
                        dateButtons
                        if let detected = DeterministicTaskActionDetector().detect(title: title) {
                            Text("Nexdo Action: contact \(detected.contactName). Schedule: \(resolvedCreationDate.formatted(date: .abbreviated, time: .shortened)).")
                                .font(.caption).foregroundStyle(Color.nexdoSecondary)
                        }

                        Divider().opacity(0.45)
                        estimateSection
                    }
                    .padding(.horizontal, 18).padding(.top, 18).padding(.bottom, spacing + 4)
                    .background(TaskCreationStyle.card, in: RoundedRectangle(cornerRadius: 24))
                    .overlay(RoundedRectangle(cornerRadius: 24).strokeBorder(TaskCreationStyle.border))
                    .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 12)
                }
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .background { NexdoTaskBackdrop() }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Button(action: save) {
                HStack(spacing: 10) {
                    if model.busy { ProgressView().tint(.white) }
                    Text(model.busy ? "Creating…" : "Create Task")
                    if !model.busy { Image(systemName: "arrow.right").accessibilityHidden(true) }
                }
                .font(.headline.weight(.bold)).foregroundStyle(.white)
                .frame(maxWidth: .infinity, minHeight: 50)
                .padding(.vertical, 2)
                .background(TaskCreationStyle.actionGradient, in: RoundedRectangle(cornerRadius: 17))
                .opacity(canSave ? 1 : 0.88)
            }
            .buttonStyle(TaskCreateButtonStyle()).disabled(!canSave || checkingAvailability)
            .padding(.horizontal, 16).padding(.vertical, 12)
            .background(.ultraThinMaterial)
        }
        .foregroundStyle(Color.primary)
        .tint(TaskCreationStyle.accent)
        .onAppear { if !projectInitialized { projectID = initialProjectID; projectInitialized = true } }
        .toolbar(.hidden, for: .navigationBar)
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) { Spacer(); Button("Done") { focusedField = nil } }
        }
        .onDisappear { focusedField = nil }
        .interactiveDismissDisabled(model.busy || checkingAvailability)
        .disabled(checkingAvailability)
        .fullScreenCover(isPresented: $showingVoice) { AddTaskByVoiceView(projectID: projectID).id(voicePresentationID) }
        .sheet(isPresented: $showingDatePicker) {
            NavigationStack {
                DatePicker("Task date", selection: $customDate, displayedComponents: .date)
                    .datePickerStyle(.graphical).padding()
                    .navigationTitle("Select Date").navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showingDatePicker = false } } }
            }
            .environment(\.timeZone, accountTimeZone)
            .presentationDetents([.medium, .large])
        }
    }

    private var creationHeader: some View {
        let heading = Text("Create New Task")
            .font(.title3.bold()).multilineTextAlignment(.center)
            .accessibilityAddTraits(.isHeader)
        return Group {
            if typeSize.isAccessibilitySize {
                VStack(spacing: 8) { heading; headerControls }
            } else {
                ZStack { heading.padding(.horizontal, 76); headerControls }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
        .background(.ultraThinMaterial)
    }

    private var headerControls: some View {
        HStack {
            Button("Close", action: closeTaskEditor)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(TaskCreationStyle.accent)
                .padding(.horizontal, 15).frame(minHeight: 44)
                .background(TaskCreationStyle.card, in: Capsule())
                .overlay(Capsule().strokeBorder(TaskCreationStyle.border))
                .disabled(model.busy)
            Spacer()
            Button {
                focusedField = nil
                voicePresentationID = UUID()
                showingVoice = true
            } label: {
                Image(systemName: "mic.fill")
                    .font(.title3.weight(.semibold)).foregroundStyle(.white)
                    .frame(width: 44, height: 44)
                    .background(TaskCreationStyle.voiceGradient, in: Circle())
                    .padding(9)
                    .background {
                        if reduceMotion || scenePhase != .active || showingVoice || model.busy || checkingAvailability {
                            microphoneHalo(expanded: false)
                        } else {
                            PhaseAnimator([false, true]) { expanded in
                                microphoneHalo(expanded: expanded)
                            } animation: { _ in .easeInOut(duration: 1.15) }
                        }
                    }
                    .contentShape(Circle())
            }
            .accessibilityLabel("Add task by voice")
            .accessibilityIdentifier("task-editor-voice")
            .disabled(model.busy || checkingAvailability)
        }.buttonStyle(.plain)
    }

    private func microphoneHalo(expanded: Bool) -> some View {
        ZStack {
            Circle().fill(TaskCreationStyle.accent.opacity(expanded ? 0.08 : 0.20))
                .scaleEffect(expanded ? 0.92 : 0.80)
            Circle().fill(TaskCreationStyle.accent.opacity(expanded ? 0.05 : 0.12))
                .scaleEffect(expanded ? 1.07 : 0.92)
        }
        .allowsHitTesting(false)
    }

    private var notesRow: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                    notesExpanded.toggle()
                }
                if !notesExpanded && focusedField == .notes { focusedField = nil }
            } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 5) {
                        TaskEditorLabel(title: "NOTES", icon: "text.alignleft")
                        if !notesExpanded {
                            Text(notes.isEmpty ? "Add a note (optional)" : notes)
                                .font(.subheadline).foregroundStyle(Color.nexdoSecondary).lineLimit(1)
                        }
                    }
                    Spacer()
                    Image(systemName: notesExpanded ? "chevron.down" : "chevron.right")
                        .font(.subheadline.weight(.semibold)).accessibilityHidden(true)
                }
                .frame(minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(notesExpanded ? "Expanded" : "Collapsed")
            if notesExpanded {
                TextField("Task notes", text: $notes, prompt: Text("Add context, links, or a definition of done…").foregroundStyle(Color(uiColor: .secondaryLabel)), axis: .vertical)
                    .lineLimit(3...12).focused($focusedField, equals: .notes)
                    .padding(12)
                    .background(TaskCreationStyle.input, in: RoundedRectangle(cornerRadius: 14))
                    .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(TaskCreationStyle.border))
            }
        }
    }

    private var estimateSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                TaskEditorLabel(title: "TIME ESTIMATE", icon: "clock")
                Spacer()
                Button(commonDurations.contains(duration) ? "Custom" : "\(duration)m") {
                    focusedField = nil
                    showingCustomEstimate = true
                }
                .font(.footnote.weight(.semibold))
                .frame(minHeight: 44)
                .accessibilityLabel("Custom estimate")
                .accessibilityValue("\(duration) minutes")
            }
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 9)) : AnyLayout(HStackLayout(spacing: 9))
            layout {
                ForEach(commonDurations, id: \.self) { minutes in
                    Button("\(minutes)m") { duration = minutes }
                        .buttonStyle(TaskDurationButtonStyle(selected: duration == minutes))
                        .accessibilityLabel("\(minutes) minutes")
                        .accessibilityAddTraits(duration == minutes ? .isSelected : [])
                }
            }
        }
        .sheet(isPresented: $showingCustomEstimate) {
            NavigationStack {
                Form {
                    Stepper(value: $duration, in: 5...480, step: 5) {
                        Text("\(duration) minutes")
                    }
                }
                .navigationTitle("Custom estimate").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { showingCustomEstimate = false } }
                }
            }
            .presentationDetents([.medium])
        }
    }

    private var accountTimeZone: TimeZone {
        TimeZone(identifier: model.profile?.timeZone ?? "") ?? .current
    }

    private var dateButtons: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 9)) : AnyLayout(HStackLayout(spacing: 9))
        return layout {
            ForEach(TaskCreationDate.allCases) { choice in
                Button {
                    focusedField = nil
                    dateChoice = choice
                    dateExplicitlyChosen = true
                    if choice == .custom { showingDatePicker = true }
                } label: {
                    Text(choice == .custom && dateChoice == .custom ? customDateLabel : choice.rawValue)
                        .padding(.horizontal, 6).padding(.vertical, 4)
                }
                .buttonStyle(TaskDurationButtonStyle(selected: dateChoice == choice))
                .accessibilityLabel(choice.rawValue)
                .accessibilityValue(choice == .custom && dateChoice == .custom ? customDateLabel : "")
                .accessibilityAddTraits(dateChoice == choice ? .isSelected : [])
            }
        }
    }

    private var customDateLabel: String {
        let formatter = DateFormatter()
        formatter.timeZone = accountTimeZone
        formatter.dateFormat = "MMM d, yyyy"
        return formatter.string(from: customDate)
    }

    private var canSave: Bool {
        !model.busy && !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var resolvedCreationDate: Date {
        if !dateExplicitlyChosen, let date = DeterministicTaskActionDetector().detect(title: title)?.scheduledAt { return date }
        let proposed = dateChoice.resolve(customDate: customDate, timeZone: accountTimeZone)
        guard task == nil else { return proposed }
        return TaskCreationSpacing.start(at: proposed, durationMin: duration, tasks: model.tasks)
    }

    private func save() {
        guard canSave, !checkingAvailability else { return }
        focusedField = nil
        checkingAvailability = true
        Task {
            defer { checkingAvailability = false }

            if await model.saveTask(id: task?.id, title: title.trimmingCharacters(in: .whitespacesAndNewlines), notes: notes, duration: duration, scheduledAt: task == nil || dateExplicitlyChosen ? resolvedCreationDate : nil, projectId: projectID, submissionID: submissionID) {
                dismiss()
            }
        }
    }

    private func closeTaskEditor() {
        focusedField = nil
        dismiss()
    }
}

private enum TaskFilter: String, CaseIterable, Identifiable {
    case open, completed, all
    var id: String { rawValue }
    var title: String { switch self { case .open: "Open"; case .completed: "Done"; case .all: "All" } }
    var emptyTitle: String { self == .completed ? "No completed tasks yet" : "You’re all clear" }
    var emptyMessage: String { self == .completed ? "Completed work will appear here." : "Create a task when something new comes up." }
}

enum NexdoTheme {
    static let gradient = LinearGradient(colors: [.nexdoMagenta, .nexdoIndigo, .nexdoBlue], startPoint: .leading, endPoint: .trailing)
    static let saveGradient = LinearGradient(colors: [.nexdoBlue, .nexdoIndigo, .nexdoMagenta], startPoint: .leading, endPoint: .trailing)
}

struct NexdoGradientButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(.white)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .frame(minHeight: 44)
            .background(NexdoTheme.saveGradient, in: Capsule())
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.45)
    }
}

private struct TasksHero: View {
    let openCount: Int
    let completedCount: Int
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("MAKE SPACE FOR WHAT MATTERS")
                        .font(.system(size: 10, weight: .bold))
                        .tracking(1.3)
                        .foregroundStyle(Color.nexdoIndigo)
                    Text("Your tasks,\nin clear focus.")
                        .font(.system(size: 31, weight: .bold, design: .rounded))
                        .foregroundStyle(Color.nexdoInk)
                }
                Spacer()
                ZStack {
                    Circle().fill(NexdoTheme.gradient).frame(width: 58, height: 58)
                    Image(systemName: "checklist")
                        .font(.title2.bold())
                        .foregroundStyle(.white)
                }
                .shadow(color: Color.nexdoIndigo.opacity(0.2), radius: 14, y: 6)
            }

            HStack(spacing: 12) {
                TaskMetric(value: openCount, label: "Open", icon: "circle.dotted")
                TaskMetric(value: completedCount, label: "Done", icon: "checkmark.circle.fill")
            }
        }
        .padding(22)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 26, style: .continuous).stroke(Color(uiColor: .secondarySystemGroupedBackground).opacity(0.9)))
        .shadow(color: Color.nexdoIndigo.opacity(0.08), radius: 22, y: 10)
    }
}

private struct TaskMetric: View {
    let value: Int
    let label: String
    let icon: String
    var body: some View {
        HStack(spacing: 9) {
            Image(systemName: icon).foregroundStyle(Color.nexdoIndigo)
            Text("\(value)").font(.headline.bold()).foregroundStyle(Color.nexdoInk)
            Text(label).font(.caption).foregroundStyle(Color.nexdoSecondary)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 12)
        .background(Color(uiColor: .secondarySystemGroupedBackground).opacity(0.65), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

/// The Tasks backdrop's tints. Built here, outside any view: a dynamic color made inside a view's body is main-actor
/// isolated, and SwiftUI resolves colors off the main thread, which stopped the app the first time it drew in light mode.
private enum TasksBackdrop {
    static let top = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.07, green: 0.07, blue: 0.12, alpha: 1) : UIColor(red: 0.973, green: 0.977, blue: 1, alpha: 1) })
    static let middle = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.11, green: 0.06, blue: 0.10, alpha: 1) : UIColor(red: 1, green: 0.914, blue: 0.969, alpha: 1) })
}

enum TaskCreationStyle {
    static let card = Color(uiColor: .secondarySystemGroupedBackground)
    static let input = Color(uiColor: .systemGray6)
    static let border = Color(uiColor: .separator)
    static let accent = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.72, green: 0.68, blue: 1, alpha: 1)
            : UIColor(red: 0.24, green: 0.16, blue: 0.78, alpha: 1)
    })
    static let actionGradient = LinearGradient(colors: [
        Color(red: 0.34, green: 0.17, blue: 0.95),
        Color(red: 0.24, green: 0.14, blue: 0.77),
    ], startPoint: .top, endPoint: .bottom)
    static let voiceGradient = LinearGradient(colors: [
        Color(red: 0.53, green: 0.30, blue: 0.95),
        Color(red: 0.30, green: 0.17, blue: 0.85),
        Color(red: 0.13, green: 0.36, blue: 0.90),
    ], startPoint: .topLeading, endPoint: .bottomTrailing)
    static let selectedGradient = LinearGradient(colors: [
        Color(red: 0.57, green: 0.10, blue: 0.54),
        Color(red: 0.35, green: 0.19, blue: 0.75),
        Color(red: 0.08, green: 0.30, blue: 0.68)
    ], startPoint: .leading, endPoint: .trailing)
}

struct TaskEditorLabel: View {
    let title: String
    let icon: String
    var body: some View {
        Label(title, systemImage: icon)
            .font(.caption.weight(.semibold))
            .tracking(0.8)
            .foregroundStyle(TaskCreationStyle.accent)
    }
}

private struct TaskCreateButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.85 : 1)
    }
}

private struct TaskDurationButtonStyle: ButtonStyle {
    let selected: Bool
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(selected ? Color.white : Color.primary)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(selected ? AnyShapeStyle(TaskCreationStyle.selectedGradient) : AnyShapeStyle(TaskCreationStyle.input), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 13).stroke(selected ? Color.clear : TaskCreationStyle.border))
            .scaleEffect(configuration.isPressed ? 0.96 : 1)
    }
}

struct NexdoTaskBackdrop: View {
    var body: some View {
        ZStack {
            Color(uiColor: .systemGroupedBackground)
            Circle().fill(Color.nexdoBlue.opacity(0.13)).frame(width: 310).blur(radius: 8).offset(x: -185, y: -330)
            Circle().fill(Color.nexdoMagenta.opacity(0.11)).frame(width: 270).blur(radius: 10).offset(x: 190, y: -170)
            Circle().fill(Color.nexdoIndigo.opacity(0.10)).frame(width: 330).blur(radius: 14).offset(x: 170, y: 420)
        }
        .ignoresSafeArea()
    }
}

private struct EventRow: View {
    let event: CalendarEvent
    let timeZone: String
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(event.title, systemImage: "calendar")
            if event.allDay == true { Text("All day").font(.caption) }
            else {
                Text(ServerDate.time(event.startAt, timeZone: timeZone)).font(.caption).foregroundStyle(.secondary)
            }
        }.padding(.vertical, 4)
    }
}

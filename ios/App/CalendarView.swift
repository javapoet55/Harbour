import SwiftUI
import EventKit

struct CalendarView: View {
    private enum Mode: String, CaseIterable { case schedule = "Schedule", week = "Week", month = "Month" }
    private enum Range: String, CaseIterable { case today = "Today", three = "Next 3 days", seven = "Next 7 days", week = "This week" }
    @Environment(AppModel.self) private var model
    @EnvironmentObject private var moments: ImportantMomentsStore
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var colorContrast
    // Calendar accents and separators need their own dark-mode contrast over the backdrop.
    private var calendarAccent: Color {
        colorScheme == .dark ? Color(red: 0.70, green: 0.64, blue: 1.0) : .nexdoIndigo
    }
    private var calendarSeparator: Color {
        if colorScheme == .dark { return .white.opacity(colorContrast == .increased ? 0.60 : 0.32) }
        return Color.nexdoIndigo.opacity(colorContrast == .increased ? 0.40 : 0.16)
    }
    private var separatorWidth: CGFloat {
        colorContrast == .increased ? 2 : (colorScheme == .dark ? 1 : 0.5)
    }
    private func separatorStyle(vertical: Bool = false) -> LinearGradient {
        // Keep light-mode guides quiet; retain the stronger accessible/night appearance.
        let colors: [Color] = colorScheme == .light && colorContrast != .increased
            ? [Color.nexdoIndigo.opacity(0.03), Color.nexdoIndigo.opacity(0.12), Color.nexdoIndigo.opacity(0.03)]
            : [calendarSeparator, calendarSeparator]
        return LinearGradient(colors: colors,
                              startPoint: vertical ? .top : .leading,
                              endPoint: vertical ? .bottom : .trailing)
    }
    private var calendarRule: some View {
        Rectangle().fill(separatorStyle()).frame(height: separatorWidth).accessibilityHidden(true)
    }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var mode: Mode = .schedule
    @State private var range: Range = .three
    @State private var selected = Date()
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isShownTab) private var isShownTab
    /// What the last load answered, and when. `missedChange` marks one that happened while another tab was shown.
    @State private var loaded: (requestID: String, at: Date)?
    @State private var missedChange = false
    /// Coming back to the app loads this calendar and refreshes the app's agenda. The load answers for both, unless
    /// that agenda turns out to know something the load did not.
    @State private var returned = false
    @State private var uncheckedAgenda: Agenda?
    @State private var today: String?
    @State private var appleEvents: [CalendarEvent] = []
    @State private var appleRangeID: String?
    @State private var dataOwner: String?
    @State private var showingAppleCalendars = false
    @State private var showingConnectionPrompt = false
    @State private var openConnectionSettings = false
    @State private var navigateAfterPrompt = false
    @State private var promptedAccount: String?
    @State private var data: Agenda?
    @State private var dataRevision = UUID()
    @State private var dayIndex = CalendarDayIndex()
    @State private var indexedRangeID: String?
    private var indexRequestID: String { requestID + ":" + dataRevision.uuidString + ":" + String(moments.scheduleRevision) }
    @State private var loading = false
    @State private var failure: String?
    @State private var ask = false
    @State private var addingVoice = false
    @State private var showingVoiceConsent = false
    @State private var addingManually = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var conflicts = false
    @State private var expanded = false
    @State private var expandedUpcomingDays: Set<String> = []
    @State private var expandedEmptyDays: Set<String> = []
    @State private var showTasks = true
    @State private var showEvents = true
    @State private var criticalOnly = false
    @State private var completedOnly = false
    @State private var eventDetail: CalendarEvent?
    @State private var searching = false
    @State private var searchText = ""
    @FocusState private var searchFocused: Bool
    private var hasSearch: Bool { !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    init(briefingAppointmentsOnly: Bool = false) {
        _range = State(initialValue: briefingAppointmentsOnly ? .today : .three)
        _showTasks = State(initialValue: !briefingAppointmentsOnly)
    }

    private var zone: String { model.profile?.timeZone ?? model.agenda?.timeZone ?? TimeZone.current.identifier }
    private var dates: CalendarDates { CalendarDates(timeZone: zone) }
    private var visibleDays: [Date] {
        switch mode {
        case .week: return dates.week(selected)
        case .month: return dates.month(selected)
        case .schedule:
            if range == .week { return dates.week(selected) }
            return (0..<(range == .today ? 1 : range == .three ? 3 : 7)).map { dates.addingDays($0, to: dates.calendar.startOfDay(for: selected)) }
        }
    }
    private var requestID: String { "\(model.profile?.id ?? ""):\(zone):\(dates.key(visibleDays[0])):\(visibleDays.count)" }
    private var currentData: Agenda? {
        let server = data.flatMap { value in
            dataOwner == model.profile?.id && value.timeZone == zone &&
                visibleDays.allSatisfy({ value.range.days.contains(dates.key($0)) }) ? value : nil
        }
        let hasDeviceData = appleRangeID == requestID && EKEventStore.authorizationStatus(for: .event) == .fullAccess
        guard server != nil || hasDeviceData else { return nil }
        return Agenda(timeZone: zone, range: .init(days: visibleDays.map(dates.key)),
                      tasks: server?.tasks ?? [],
                      events: (server?.events ?? []) + (hasDeviceData ? appleEvents : []),
                      overdue: server?.overdue ?? [])
    }
    private var openTasks: [NexdoTask] { model.tasks.filter { !$0.isDone && $0.status != "CANCELLED" } }
    private func overdue(_ task: NexdoTask) -> Bool {
        guard !task.isDone, let due = task.dueAt.flatMap({ ServerDate.day($0, timeZone: zone) }) else { return false }
        return due < dates.key(Date())
    }
    private func matches(_ task: NexdoTask) -> Bool {
        showTasks && (!criticalOnly || task.critical == true || task.priority == "CRITICAL")
            && CalendarSearch.matches(task.title, query: searchText)
    }
    private func tasks(_ day: Date) -> [NexdoTask] {
        guard indexedRangeID == requestID else { return [] }
        return (dayIndex.tasks[dates.key(day)] ?? []).filter {
            matches($0) && $0.isDone == completedOnly && $0.status != "CANCELLED"
        }
    }
    private func events(_ day: Date) -> [CalendarEvent] {
        guard showEvents, !criticalOnly, indexedRangeID == requestID else { return [] }
        return (dayIndex.events[dates.key(day)] ?? []).filter {
            CalendarSearch.matches($0.title, query: searchText) && (!completedOnly || $0.completedAt != nil)
        }
    }
    private var backlog: [NexdoTask] { openTasks.filter { matches($0) && ($0.startAt == nil || overdue($0)) } }
    private func label(_ date: Date, _ format: String) -> String {
        let f = DateFormatter(); f.calendar = dates.calendar; f.timeZone = dates.calendar.timeZone; f.dateFormat = format
        return f.string(from: date)
    }
    private func count(_ day: Date) -> Int { tasks(day).count + events(day).count }
    private func itemCount(_ count: Int) -> String { "\(count) \(count == 1 ? "item" : "items")" }

    var body: some View {
        let _ = model.minute
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 24) {
                        calendarHeader
                        if searching { searchField }
                        segments
                        if mode == .schedule { if !hasSearch && !completedOnly { intelligence } }
                        else { dateNavigation; dateGrid }
                        if let failure {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(failure).font(.subheadline)
                                Button("Retry") { Task { await load() } }
                            }.foregroundStyle(Color.nexdoSecondary)
                        }
                        if loading { ProgressView("Loading calendar…").frame(maxWidth: .infinity) }
                        if currentData != nil || indexedRangeID == requestID {
                            if mode == .schedule {
                                VStack(alignment: .leading, spacing: 10) {
                                    upcoming
                                    if completedOnly {
                                        DatePicker("Starting date", selection: $selected, displayedComponents: .date)
                                        Text("Events appear after their end time. Choose a date to view past appointments.").font(.caption).foregroundStyle(Color.nexdoSecondary)
                                    }
                                    summary
                                    if hasSearch { searchResults }
                                    else if completedOnly {
                                        ForEach(visibleDays, id: \.self) { day in daySection(day, relative: true) }
                                    } else {
                                        ForEach(visibleDays, id: \.self) { day in upcomingCard(day) }
                                    }
                                }
                                if !completedOnly {
                                DisclosureGroup(isExpanded: $expanded) {
                                    if backlog.isEmpty { Text("No unscheduled or overdue tasks.").font(.subheadline).padding(.vertical) }
                                    ForEach(backlog) { task in
                                        NavigationLink { TaskDetailsView(task: task) } label: {
                                            HStack { Text(task.title); Spacer(); if overdue(task) { badge("Overdue", color: .orange) } }
                                                .font(.subheadline).padding(.vertical, 10)
                                        }
                                    }
                                } label: {
                                    HStack(spacing: 10) {
                                        Image(systemName: "clock").foregroundStyle(calendarAccent)
                                        Text("Unscheduled & overdue").font(.subheadline.weight(.semibold))
                                        Spacer(minLength: 0)
                                        Text("\(backlog.count)")
                                            .font(.subheadline.weight(.bold))
                                            .foregroundStyle(.white)
                                            .padding(8)
                                            .frame(minWidth: 32, minHeight: 32)
                                            .background(Color.nexdoIndigo, in: Circle())
                                    }
                                    .accessibilityElement(children: .ignore)
                                    .accessibilityLabel("Unscheduled & overdue, \(backlog.count) tasks")
                                }
                                    .padding(16).background(calendarAccent.opacity(0.10), in: RoundedRectangle(cornerRadius: 16))
                                    .overlay(RoundedRectangle(cornerRadius: 16).stroke(calendarAccent.opacity(0.18)))
                                }
                            } else {
                                if hasSearch { searchResults }
                                else {
                                if mode == .week {
                                    let plannedMinutes = tasks(selected).filter { scheduled($0, selected) }.reduce(0) { $0 + $1.durationMin }
                                    summaryCard("Your \(label(selected, "EEEE"))",
                                                detail: itemCount(count(selected)) + (plannedMinutes > 0 ? " · \(plannedMinutes) min planned" : ""))
                                }
                                daySection(selected, relative: false)
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 24).padding(.top, 14).padding(.bottom, 24)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipped()
                .scrollDismissesKeyboard(.interactively)
                .refreshable {
                    async let analysis: Void = model.refreshScheduleIntelligence()
                    await model.refresh(); await moments.refresh(); await load()
                    await analysis
                }
            }
            // Keep the scroll viewport inside the tab shell's safe area. Only
            // the decorative background extends underneath system/tab bars.
            .safeAreaPadding(.bottom, 16)
            .background { TodayBackdrop(subtle: true) }
            .foregroundStyle(Color.nexdoInk)
            .toolbar(.hidden, for: .navigationBar)
            .onAppear {
                #if DEBUG
                if ProcessInfo.processInfo.arguments.contains("-calendar-design-preview") {
                    selected = ServerDate.parse("2026-09-07T19:00:00Z")!
                    if ProcessInfo.processInfo.arguments.contains("-calendar-week") { mode = .week }
                    if ProcessInfo.processInfo.arguments.contains("-calendar-month") { mode = .month }
                }
                #endif
            }
            .task(id: model.profile?.id) { await offerCalendarConnection() }
            // Leaving the tab ends the visit that "Not now" was for.
            .onChange(of: isShownTab) { _, shown in if !shown { promptedAccount = nil } }
            .navigationDestination(isPresented: $openConnectionSettings) {
                ProfileSettingsView(openCalendarSettings: true)
                    .toolbar(.visible, for: .navigationBar)
            }
            .sheet(isPresented: $showingConnectionPrompt, onDismiss: {
                if navigateAfterPrompt {
                    navigateAfterPrompt = false
                    openConnectionSettings = true
                }
            }) {
                calendarConnectionPrompt
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
            }
            .onChange(of: requestID) { _, _ in expandedUpcomingDays.removeAll() }
            .task(id: requestID) { selectTodayAfterMidnight(); await loadIfStale() }
            .task(id: indexRequestID) { await rebuildDayIndex() }
            .task {
                #if DEBUG
                if ProcessInfo.processInfo.arguments.contains("-calendar-design-preview") { return }
                #endif
                await model.refreshScheduleIntelligenceIfStale()
            }
            .onChange(of: scenePhase) { _, phase in if phase == .active { returned = isShownTab; changed() } }
            .onReceive(NotificationCenter.default.publisher(for: .EKEventStoreChanged)) { _ in changed() }
            .onReceive(NotificationCenter.default.publisher(for: AppleCalendarSelection.changed)) { _ in changed() }
            .sheet(isPresented: $showingAppleCalendars) {
                NavigationStack {
                    AppleCalendarSelectionView()
                        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showingAppleCalendars = false } } }
                }
            }
            .onReceive(model.agendaChanges) { agendaChanged($0) }
            .sheet(isPresented: $ask) {
                AskNexdoView(initialPrompt: "Help fix my schedule around \(dates.key(selected)). Analyze tasks, due dates, calendar commitments, available time, priority, and overdue work. Propose an improved schedule for my approval.")
                    .presentationDetents([.large]).presentationDragIndicator(.visible)
            }
            .fullScreenCover(isPresented: $addingVoice, onDismiss: { Task { await load() } }) { AddTaskByVoiceView(calendarOnly: true) }
            .sheet(isPresented: $addingManually, onDismiss: { Task { await load() } }) { NavigationStack { CalendarEventEditor() } }
            .sheet(isPresented: $conflicts) { conflictSheet }
            .sheet(item: $eventDetail) { event in
                CalendarEventDetailsView(event: event, fallbackTimeZone: zone) {
                    await load()
                }
            }
        }
    }

    /// Only prompt after a successful status refresh. Empty events or an offline
    /// response do not mean that the user has never connected a calendar.
    @MainActor private func offerCalendarConnection() async {
        guard let owner = model.profile?.id, promptedAccount != owner else { return }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-calendar-design-preview") { return }
        #endif
        guard await model.loadCalendarConnections(), !Task.isCancelled,
              model.profile?.id == owner else { return }
        guard model.calendarConnections.isEmpty,
              EKEventStore.authorizationStatus(for: .event) != .fullAccess else { return }
        // Do not repeatedly interrupt this visit after Not now or a swipe dismissal.
        promptedAccount = owner
        showingConnectionPrompt = true
    }

    private var calendarConnectionPrompt: some View {
        ScrollView {
            VStack(spacing: 18) {
                Image(systemName: "calendar.badge.plus")
                    .font(.system(size: 42)).foregroundStyle(calendarAccent)
                    .padding(18).background(calendarAccent.opacity(0.12), in: Circle())
                    .accessibilityHidden(true)
                Text("Connect your calendar")
                    .font(.title2.bold()).accessibilityAddTraits(.isHeader)
                Text("Connect your Google, Apple or Outlook calendar to sync your tasks and calendar events.")
                    .font(.body).foregroundStyle(Color.nexdoSecondary)
                Text("Apple Calendar displays your selected events in NexDo. Google and Outlook sync options are available in Settings.")
                    .font(.footnote).foregroundStyle(Color.nexdoSecondary)
            }
            .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(24)
        }
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 8) {
                Button {
                    navigateAfterPrompt = true
                    showingConnectionPrompt = false
                } label: {
                    Text("Yes, connect calendar").font(.headline)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 16).padding(.vertical, 14)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(
                            // Deeper brand blue and red keep white text readable in both appearances.
                            LinearGradient(colors: [Color(red: 0.02, green: 0.43, blue: 0.78),
                                                    .nexdoIndigo,
                                                    Color(red: 0.78, green: 0.08, blue: 0.20)],
                                           startPoint: .leading, endPoint: .trailing),
                            in: Capsule()
                        )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("calendar-connect-prompt-yes")
                Button("Not now") { showingConnectionPrompt = false }
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .accessibilityIdentifier("calendar-connect-prompt-dismiss")
            }.padding(.horizontal, 24).padding(.bottom, 12).background(.background)
        }
        .foregroundStyle(Color.nexdoInk)
        .background(.background)
        .accessibilityIdentifier("calendar-connect-prompt")
    }

    private var calendarHeader: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 10) {
                Text("Calendar").font(.largeTitle.bold())
                Spacer(minLength: 0)
                NavigationLink {
                    ProfileSettingsView(openCalendarSettings: true)
                        .toolbar(.visible, for: .navigationBar)
                } label: {
                    Image(systemName: "gearshape").font(.title3)
                        .frame(width: 44, height: 44)
                        .background(calendarAccent.opacity(0.09), in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Calendar settings")
                .accessibilityIdentifier("calendar-settings")
                Button {
                    searching = true
                    searchFocused = true
                } label: {
                    Image(systemName: "magnifyingglass").font(.title3)
                        .frame(width: 44, height: 44)
                        .background(calendarAccent.opacity(0.09), in: Circle())
                }.buttonStyle(.plain).accessibilityLabel("Search calendar")
            }
            Text("Plan your time. Make it happen.").font(.subheadline).foregroundStyle(Color.nexdoSecondary)
        }
    }

    private var searchField: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                HStack {
                    Image(systemName: "magnifyingglass").foregroundStyle(Color.nexdoSecondary)
                    TextField("Search events and tasks", text: $searchText)
                        .focused($searchFocused)
                        .submitLabel(.search)
                        .autocorrectionDisabled()
                        .onSubmit { searchFocused = false }
                        .accessibilityLabel("Search calendar by keyword")
                    if !searchText.isEmpty {
                        Button { searchText = ""; searchFocused = true } label: {
                            Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44)
                        }.accessibilityLabel("Clear calendar search")
                    }
                }
                .padding(.leading, 12).frame(minHeight: 48)
                .background(.background.opacity(0.9), in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(calendarAccent.opacity(0.18)))
                Button("Cancel") { searchFocused = false; searchText = ""; searching = false }
                    .frame(minHeight: 44)
            }
            Text("Searching \(label(visibleDays[0], "MMM d"))–\(label(visibleDays.last!, "MMM d, yyyy")) · Current filters apply")
                .font(.caption).foregroundStyle(Color.nexdoSecondary)
        }
        .task { searchFocused = true }
    }

    private var searchResults: some View {
        VStack(alignment: .leading, spacing: 24) {
            if !visibleDays.contains(where: { count($0) > 0 }) {
                Text("No matching events or tasks in this date range. Try another keyword, date range, or filter.")
                    .font(.subheadline).foregroundStyle(Color.nexdoSecondary)
            }
            ForEach(visibleDays.filter { count($0) > 0 }, id: \.self) { day in
                daySection(day, relative: true)
            }
        }
    }

    private var segments: some View {
        HStack(spacing: 0) {
            ForEach(Mode.allCases, id: \.self) { option in
                Button { withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { mode = option } } label: {
                    Text(option.rawValue).font(.subheadline).frame(maxWidth: .infinity, minHeight: 48)
                        .foregroundStyle(mode == option ? .white : calendarAccent)
                        .background(mode == option ? AnyShapeStyle(NexdoTheme.saveGradient) : AnyShapeStyle(Color.clear), in: RoundedRectangle(cornerRadius: 11))
                }.buttonStyle(.plain).accessibilityAddTraits(mode == option ? .isSelected : [])
            }
        }.background(calendarAccent.opacity(0.07), in: RoundedRectangle(cornerRadius: 12))
    }
    private var reviewableConflicts: [ScheduleIntelligenceResponse.Today.AttentionItem] {
        guard model.intelligenceError == nil,
              let info = model.scheduleIntelligence?.today,
              info.day == dates.key(Date()), info.timeZone == zone else { return [] }
        // Overdue and blocked tasks have their own task review flows.
        return info.attention.filter { $0.id != "overdue" && !$0.id.hasPrefix("dependency:") }
    }
    private var intelligence: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Schedule Intelligence", systemImage: "sparkles").font(.subheadline.bold())
                Spacer(minLength: 4)
                if !reviewableConflicts.isEmpty {
                    Button { conflicts = true } label: { Text("Review conflicts").font(.caption.weight(.semibold)).frame(minHeight: 44) }
                }
            }.foregroundStyle(Color.blue)
            if let info = model.scheduleIntelligence?.today, info.day == dates.key(Date()) {
                if !reviewableConflicts.isEmpty {
                    Label("Review schedule conflicts", systemImage: "exclamationmark.triangle").font(.headline)
                } else if info.appointments == 0 && info.tasks == 0 {
                    Text("Your schedule is clear").font(.headline)
                } else {
                    Text("Your schedule today").font(.headline)
                }
                Text("\(info.appointments) calendar commitment\(info.appointments == 1 ? "" : "s") today · \(DurationDisplay.durationLabel(info.availableMinutes)) of usable time remain")
                    .font(.caption).foregroundStyle(Color.nexdoSecondary)
            } else if !model.intelligenceLoading && model.intelligenceError == nil {
                Text("Review your schedule").font(.headline)
                Text("Load today’s conflicts and available time.").font(.caption).foregroundStyle(Color.nexdoSecondary)
            }
            intelligenceStatus(allowCreation: true)
            calendarCreationCards
        }.padding(14).background(Color.nexdoBlue.opacity(0.045), in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.nexdoBlue.opacity(0.2)))
    }
    private var calendarCreationCards: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 10))
        let needsPermission = !model.aiConsent || !model.voiceConsent
        return layout {
            calendarCreationCard("Add by Voice", subtitle: "Tap and speak", voice: true) {
                guard model.profile != nil else { return }
                if needsPermission { showingVoiceConsent = true }
                else { addingVoice = true }
            }
            .accessibilityHint(needsPermission ? "Review voice permissions" : "Start dictating an event")
            .alert("Use Add by Voice?", isPresented: $showingVoiceConsent) {
                Button("Not now", role: .cancel) {}
                Button("Allow and start") {
                    guard model.profile != nil else { return }
                    model.aiConsent = true
                    model.voiceConsent = true
                    addingVoice = true
                }
            } message: {
                Text("NexDo shares your first name and transcript with OpenAI for AI voice replies. Events save automatically unless there’s a conflict.")
            }
            calendarCreationCard("Add Manually", subtitle: "Type an event", voice: false) { addingManually = true }
        }
    }
    private func calendarCreationCard(_ title: String, subtitle: String, voice: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: voice ? "mic.fill" : "plus").font(.title2)
                    .foregroundStyle(voice ? Color.white : calendarAccent)
                    .frame(width: 38, height: 38)
                    .background(voice ? AnyShapeStyle(LinearGradient(colors: [.nexdoIndigo, .nexdoBlue], startPoint: .leading, endPoint: .trailing)) : AnyShapeStyle(Color.nexdoMagenta.opacity(0.07)), in: Circle())
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(.caption.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
                    Text(subtitle).font(.caption2).foregroundStyle(Color.nexdoSecondary).lineLimit(1)
                }
            }.frame(maxWidth: .infinity, minHeight: 64).padding(8)
                .background(voice ? calendarAccent.opacity(0.05) : Color(uiColor: .systemBackground), in: RoundedRectangle(cornerRadius: 18))
                .overlay(RoundedRectangle(cornerRadius: 18).stroke(calendarAccent.opacity(0.18)))
        }.buttonStyle(.plain)
    }
    @ViewBuilder private func intelligenceStatus(allowCreation: Bool = false) -> some View {
        if model.intelligenceLoading {
            ProgressView("Reviewing your schedule…").font(.subheadline)
        } else if let message = model.intelligenceError {
            Text(message).font(.subheadline).foregroundStyle(Color.nexdoSecondary)
            if model.scheduleIntelligence != nil {
                Text("Showing the last successful review.").font(.caption).foregroundStyle(Color.nexdoSecondary)
            }
            Button("Retry schedule intelligence") { Task { await model.refreshScheduleIntelligence() } }
                .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
        } else if model.scheduleIntelligence?.today.day != dates.key(Date()) {
            Button(allowCreation ? "Create Appointments" : "Review schedule") {
                if allowCreation { addingManually = true }
                else { Task { await model.refreshScheduleIntelligence() } }
            }
                .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
        }
    }
    private var upcoming: some View {
        HStack {
            Text(completedOnly ? "Completed" : "Upcoming").font(.title2.bold()); Spacer()
            Menu { ForEach(Range.allCases, id: \.self) { value in Button(value.rawValue) { range = value } } } label: {
                HStack { Text(range.rawValue); Image(systemName: "chevron.down").font(.caption2) }.font(.subheadline).padding(12)
            }.background(.background.opacity(0.8), in: RoundedRectangle(cornerRadius: 12))
            filters
        }
    }
    private var filters: some View {
        Menu {
            Toggle("Tasks", isOn: $showTasks)
            Toggle("Calendar events", isOn: $showEvents)
            Toggle("Completed", isOn: $completedOnly)
                .onChange(of: completedOnly) { _, enabled in if enabled { criticalOnly = false } }
            Toggle("Critical only", isOn: $criticalOnly)
            Button("Apple calendars…") { showingAppleCalendars = true }
            Button("Reset filters") { showTasks = true; showEvents = true; criticalOnly = false; completedOnly = false }
        } label: {
            Image(systemName: "slider.horizontal.3").frame(width: 44, height: 44)
                .background(.background.opacity(0.8), in: RoundedRectangle(cornerRadius: 14))
                .overlay(RoundedRectangle(cornerRadius: 14).stroke(calendarAccent.opacity(0.18)))
        }.accessibilityLabel("Calendar filters\((!showTasks || !showEvents || criticalOnly || completedOnly) ? ", active" : "")")
    }
    private var summary: some View {
        let total = visibleDays.reduce(0) { $0 + count($1) }
        let deadlines = Set(visibleDays.flatMap { day in tasks(day).filter { $0.dueAt.flatMap { ServerDate.day($0, timeZone: zone) } == dates.key(day) }.map(\.id) }).count
        let title = "\(itemCount(total)) · \(deadlines) \(deadlines == 1 ? "deadline" : "deadlines")"
        let overdueCount = openTasks.filter { overdue($0) }.count
        let period = visibleDays.contains { dates.calendar.isDate($0, inSameDayAs: Date()) } ? "Includes today" : label(visibleDays[0], "MMM d")
        return VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.subheadline.bold()).foregroundStyle(calendarAccent)
            if completedOnly {
                Text("Completed tasks and events in the selected dates")
            } else if overdueCount > 0 {
                Text("\(overdueCount) overdue \(overdueCount == 1 ? "task" : "tasks") overall · \(period)")
            }
        }.font(.caption).foregroundStyle(Color.nexdoSecondary).padding(.bottom, 4)
    }

    private func upcomingCount(_ total: Int) -> some View {
        let foreground: Color = total == 0 ? .nexdoSecondary : calendarAccent
        let background: Color = total == 0 ? .secondary : calendarAccent
        return Text(itemCount(total))
            .font(.subheadline.weight(.semibold)).monospacedDigit()
            .foregroundStyle(foreground)
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(background.opacity(0.13), in: Capsule())
            .fixedSize(horizontal: true, vertical: true)
    }

    private func upcomingDayName(_ name: String, deadline: String?) -> some View {
        let amber: Color = colorScheme == .dark ? .yellow : Color(red: 0.55, green: 0.28, blue: 0)
        return VStack(alignment: .leading, spacing: 3) {
            Text(name).font(.headline)
            if let deadline {
                SwiftUI.Label(deadline, systemImage: "flag.fill")
                    .font(.caption.bold()).foregroundStyle(amber)
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func upcomingHeader(_ day: Date, name: String, today: Bool, total: Int,
                                deadline: String?, isOpen: Bool) -> some View {
        let layout = typeSize >= .xxLarge
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            : AnyLayout(HStackLayout(spacing: 8))
        let tileColor: Color = today ? calendarAccent.opacity(0.16) : Color.secondary.opacity(0.09)
        return HStack(spacing: 12) {
            VStack(spacing: 0) {
                Text(label(day, "MMM").uppercased()).font(.caption2.bold())
                Text(label(day, "d")).font(.title3.bold()).monospacedDigit()
            }
            .foregroundStyle(today ? calendarAccent : Color.primary)
            .frame(minWidth: 46, minHeight: 48)
            .padding(.horizontal, 2)
            .background(tileColor, in: RoundedRectangle(cornerRadius: 11))
            layout {
                upcomingDayName(name, deadline: deadline)
                upcomingCount(total)
            }
            Image(systemName: isOpen ? "chevron.up" : "chevron.down")
                .font(.caption.bold()).foregroundStyle(Color.nexdoSecondary)
                .padding(.leading, 8)
        }.padding(12).contentShape(Rectangle())
    }

    private func upcomingCard(_ day: Date) -> some View {
        let key = dates.key(day)
        let isOpen = expandedUpcomingDays.contains(key)
        let total = count(day)
        let due = tasks(day).filter { $0.dueAt.flatMap { ServerDate.day($0, timeZone: zone) } == key }.count
        let today = dates.calendar.isDate(day, inSameDayAs: Date())
        let tomorrow = dates.calendar.isDate(day, inSameDayAs: dates.addingDays(1, to: Date()))
        let name = today ? "Today" : tomorrow ? "Tomorrow" : label(day, "EEEE")
        let deadline = "\(due) \(due == 1 ? "deadline" : "deadlines")"
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        let description = dayTitle(day, true) + ", " + itemCount(total) + (due > 0 ? ", " + deadline : "")
        return VStack(spacing: 0) {
            Button {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                    if isOpen { expandedUpcomingDays.remove(key) }
                    else { expandedUpcomingDays.insert(key) }
                }
            } label: {
                upcomingHeader(day, name: name, today: today, total: total,
                               deadline: due > 0 ? deadline : nil, isOpen: isOpen)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(description)
            .accessibilityValue(isOpen ? "Expanded" : "Collapsed")
            .accessibilityHint(isOpen ? "Collapse this day" : "Expand this day")
            .accessibilityIdentifier("calendar.upcoming." + key)
            if isOpen {
                dayContents(day).padding(.horizontal, 10).padding(.bottom, 6)
            }
        }
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: shape)
        .overlay(shape.stroke(calendarSeparator.opacity(colorContrast == .increased ? 1 : 0.5), lineWidth: separatorWidth)
            .allowsHitTesting(false))
    }

    private func summaryCard(_ title: String, detail: String) -> some View {
        HStack(spacing: 14) {
            Image(systemName: "sparkles").font(.title2).foregroundStyle(calendarAccent)
            VStack(alignment: .leading, spacing: 8) { Text(title).font(.headline).foregroundStyle(calendarAccent); Text(detail).font(.subheadline).foregroundStyle(Color.nexdoSecondary) }
            Spacer(minLength: 0)
        }.padding(20).frame(maxWidth: .infinity, alignment: .leading).background(calendarAccent.opacity(0.075), in: RoundedRectangle(cornerRadius: 16))
    }
    private var dateNavigation: some View {
        HStack {
            Button { shift(-1) } label: { Image(systemName: "chevron.left").frame(width: 44, height: 44) }.accessibilityLabel("Previous \(mode == .week ? "week" : "month")")
            Spacer(minLength: 0)
            Text(mode == .month ? label(selected, "MMMM yyyy") : "\(label(visibleDays[0], "MMM d")) – \(label(visibleDays.last!, "MMM d, yyyy"))").font(.headline).multilineTextAlignment(.center)
            Spacer(minLength: 0)
            Button { shift(1) } label: { Image(systemName: "chevron.right").frame(width: 44, height: 44) }.accessibilityLabel("Next \(mode == .week ? "week" : "month")")
            Button("Today") { selected = Date() }.font(.subheadline).foregroundStyle(calendarAccent).frame(minHeight: 44)
        }.buttonStyle(.plain)
    }
    private var dateGrid: some View {
        VStack(spacing: 18) {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: mode == .month ? 10 : 0) {
                ForEach(Array((mode == .week ? ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"] : ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"]).enumerated()), id: \.offset) { _, day in Text(day).font(.caption2).foregroundStyle(Color.nexdoSecondary).frame(height: 28) }
                ForEach(visibleDays, id: \.self) { day in
                    Button { selected = day } label: {
                        VStack(spacing: 2) {
                            Text(label(day, "d")).font(.body).frame(width: 38, height: 38)
                                .foregroundStyle(dates.calendar.isDate(day, inSameDayAs: selected) ? .white : Color.nexdoInk.opacity(mode == .month && !dates.calendar.isDate(day, equalTo: selected, toGranularity: .month) ? 0.4 : 1))
                                .background(dates.calendar.isDate(day, inSameDayAs: selected) ? Color(red: 0.18, green: 0.36, blue: 0.59) : .clear, in: Circle())
                            HStack(spacing: 3) {
                                if !events(day).isEmpty || tasks(day).contains(where: { scheduled($0, day) }) { Circle().fill(.blue).frame(width: 4, height: 4) }
                                if tasks(day).contains(where: { overdue($0) }) { Circle().fill(.orange).frame(width: 4, height: 4) }
                                if tasks(day).contains(where: { $0.critical == true || $0.priority == "CRITICAL" }) { Circle().fill(.red).frame(width: 4, height: 4) }
                            }.frame(height: 5)
                        }.frame(maxWidth: .infinity, minHeight: 48).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityLabel("\(label(day, "EEEE, MMMM d, yyyy")), \(indexedRangeID != requestID ? "loading" : itemCount(count(day)))")
                        .accessibilityIdentifier("calendar-day-\(dates.key(day))")
                        .accessibilityAddTraits(dates.calendar.isDate(day, inSameDayAs: selected) ? .isSelected : [])
                }
            }
            Text("Blue: planned · Amber: overdue · Red: critical").font(.caption).foregroundStyle(Color.nexdoSecondary).padding(.top, 4)
        }
    }
    private func shift(_ direction: Int) {
        selected = mode == .week ? dates.addingDays(direction * 7, to: selected) : dates.calendar.date(byAdding: .month, value: direction, to: selected)!
    }
    private func daySection(_ day: Date, relative: Bool) -> some View {
        let empty = count(day) == 0
        let key = "\(zone):\(dates.key(day))"
        let isExpanded = !relative || !empty || expandedEmptyDays.contains(key)
        return VStack(alignment: .leading, spacing: 0) {
            if relative && empty {
                Button {
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                        if expandedEmptyDays.contains(key) { expandedEmptyDays.remove(key) }
                        else { expandedEmptyDays.insert(key) }
                    }
                } label: {
                    HStack {
                        Text(dayTitle(day, relative)).font(.headline)
                        Spacer()
                        Text(itemCount(0)).font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                        Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                            .font(.caption.weight(.semibold)).foregroundStyle(Color.nexdoSecondary)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(isExpanded ? "Expanded" : "Collapsed")
                .accessibilityHint("Double tap to \(isExpanded ? "collapse" : "expand") this day")
            } else {
            HStack {
                Text(dayTitle(day, relative)).font(.headline)
                Spacer()
                Text(itemCount(count(day))).font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                if !relative { filters }
            }.padding(.bottom, 16)
            }
            if isExpanded { dayContents(day) }
        }
    }

    private func dayContents(_ day: Date) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            calendarRule
            if count(day) == 0 {
                Text(!showTasks || !showEvents || criticalOnly || completedOnly ? "No items match your filters." : "Nothing scheduled. Room to breathe.")
                    .font(.subheadline).foregroundStyle(Color.nexdoSecondary).padding(.vertical, 26).frame(maxWidth: .infinity, alignment: .leading)
            }
            ForEach(rows(day)) { row in
                if let task = row.task {
                    NavigationLink { TaskDetailsView(task: task) } label: { timeline(row) }.buttonStyle(.plain)
                } else if let event = row.event {
                    Button {
                        if let id = MomentSchedule.momentID(event.id), event.source == "moment" {
                            moments.route = moments.moments.first { $0.id == id }
                        } else { eventDetail = event }
                    } label: { timeline(row) }.buttonStyle(.plain)
                }
            }
        }
    }
    private func dayTitle(_ day: Date, _ relative: Bool) -> String {
        guard relative else { return label(day, "EEEE, MMM d") }
        let prefix = dates.calendar.isDate(day, inSameDayAs: Date()) ? "Today · " : dates.calendar.isDate(day, inSameDayAs: dates.addingDays(1, to: Date())) ? "Tomorrow · " : ""
        return prefix + label(day, "EEE, MMM d")
    }
    private struct Row: Identifiable {
        let id: String; let title: String; let at: Date; let time: String; let detail: String
        let task: NexdoTask?; let event: CalendarEvent?; let deadline: Bool
    }
    private func scheduled(_ task: NexdoTask, _ day: Date) -> Bool { task.startAt.flatMap { ServerDate.day($0, timeZone: zone) } == dates.key(day) }
    private func rows(_ day: Date) -> [Row] {
        let taskRows = tasks(day).map { task in
            let isScheduled = scheduled(task, day)
            let value = (isScheduled ? task.startAt : task.dueAt) ?? ""
            return Row(id: "task:\(task.id)", title: task.title, at: ServerDate.parse(value) ?? .distantFuture,
                       time: (isScheduled ? "" : "Due ") + ServerDate.time(value, timeZone: zone),
                       detail: isScheduled ? "\(task.durationMin) min · Task\(task.recurrence == nil ? "" : " · Repeats")" : "Task deadline",
                       task: task, event: nil, deadline: task.dueAt.flatMap { ServerDate.day($0, timeZone: zone) } == dates.key(day))
        }
        let eventRows = events(day).map { event in
            let start = max(ServerDate.parse(event.startAt) ?? day, dates.calendar.startOfDay(for: day))
            let end = min(ServerDate.parse(event.endAt) ?? start, dates.addingDays(1, to: dates.calendar.startOfDay(for: day)))
            return Row(id: "event:\(event.id)", title: event.title, at: event.allDay == true ? dates.calendar.startOfDay(for: day) : start,
                       time: event.allDay == true ? "All day" : ServerDate.time(ISO8601DateFormatter().string(from: start), timeZone: zone),
                       detail: event.source == "moment" ? (event.notes ?? "Moment") : event.allDay == true ? "Calendar event" : "\(max(0, Int(end.timeIntervalSince(start) / 60))) min · Event", task: nil, event: event, deadline: false)
        }
        return (taskRows + eventRows).sorted { $0.at == $1.at ? $0.id < $1.id : $0.at < $1.at }
    }
    private func timelineIcon(_ symbol: String, tint: Color) -> some View {
        Image(systemName: symbol)
            .font(.title3)
            .foregroundStyle(tint)
            .frame(width: 32, height: 36)
            .background(tint.opacity(colorScheme == .dark ? 0.18 : 0.11), in: RoundedRectangle(cornerRadius: 10))
    }

    private func timeline(_ row: Row) -> some View {
        let late = row.task.map { overdue($0) } ?? false
        let critical = row.task.map { $0.critical == true || $0.priority == "CRITICAL" } ?? false
        let color: Color = critical ? .red : late ? .orange : calendarAccent
        return HStack(spacing: 10) {
            Text(row.time).font(.caption).frame(width: 64, alignment: .leading)
            ZStack {
                Rectangle().fill(separatorStyle(vertical: true)).frame(width: separatorWidth).accessibilityHidden(true)
                Circle().fill(color).frame(width: 8, height: 8)
            }.frame(width: 8)
            if let event = row.event {
                if event.source == "moment" {
                    Image(systemName: moments.moments.first { $0.id == MomentSchedule.momentID(event.id) }?.icon ?? "gift.fill")
                        .font(.title3).foregroundStyle(.pink).frame(width: 32, height: 36)
                        .accessibilityLabel("Moment")
                } else if event.source?.lowercased() == "harbor" {
                    timelineIcon("calendar", tint: colorScheme == .dark
                        ? Color(red: 0.33, green: 0.91, blue: 0.84)
                        : Color(red: 0.0, green: 0.38, blue: 0.36))
                        .accessibilityLabel("NexDo Calendar")
                } else { CalendarEventProviderIcon(source: event.source) }
            } else {
                timelineIcon("checkmark.square", tint: color)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 7) {
                Text(row.title).font(.body).fixedSize(horizontal: false, vertical: true)
                Text(row.detail).font(.caption).foregroundStyle(Color.nexdoSecondary)
                if let location = row.event?.location?.trimmingCharacters(in: .whitespacesAndNewlines), !location.isEmpty {
                    Label(location, systemImage: "mappin.and.ellipse")
                        .font(.caption).foregroundStyle(Color.nexdoSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack { if completedOnly || row.event?.completedAt != nil { badge("Completed", color: .green) }; if late { badge("Overdue", color: .orange) }; if critical { badge("Critical", color: .red) }; if row.deadline { badge("Deadline", color: calendarAccent) } }
                calendarRule.padding(.top, 10)
            }.padding(.top, 18).padding(.bottom, 4)
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.caption).foregroundStyle(Color.nexdoSecondary)
        }.fixedSize(horizontal: false, vertical: true).contentShape(Rectangle())
    }
    private func badge(_ text: String, color: Color) -> some View {
        Text(text).font(.caption2).foregroundStyle(color).padding(.horizontal, 8).padding(.vertical, 4).background(color.opacity(colorScheme == .dark ? 0.18 : 0.12), in: Capsule())
    }
    private var conflictSheet: some View {
        NavigationStack {
            List {
                if let info = model.scheduleIntelligence?.today, info.day == dates.key(Date()) {
                    Section("Today’s schedule review") {
                        if reviewableConflicts.isEmpty { Text("No conflicts reported by schedule intelligence.") }
                        ForEach(reviewableConflicts) { item in
                            VStack(alignment: .leading, spacing: 8) {
                                Text(item.label).font(.caption).foregroundStyle(.secondary)
                                Text(item.title).font(.headline)
                                Text(item.explanation)
                                Text(item.recommendedAction).font(.subheadline)
                            }.padding(.vertical, 6)
                        }
                    }
                }
                Section { intelligenceStatus() }
            }.navigationTitle("Schedule review").navigationBarTitleDisplayMode(.inline).toolbar { Button("Done") { conflicts = false } }
        }
    }
    private func eventDate(_ value: String) -> String { ServerDate.parse(value).map { label($0, "EEE, MMM d, yyyy h:mm a") } ?? "Unavailable" }
    private func rebuildDayIndex() async {
        let revision = indexRequestID
        let rangeID = requestID
        let days = visibleDays.map(dates.key)
        let timeZone = zone
        let snapshot = currentData
        let savedMoments = moments.moments
        let worker = Task.detached(priority: .userInitiated) {
            let momentEvents = MomentSchedule.events(savedMoments, days: days, timeZone: timeZone)
            return CalendarDayIndex(days: days, timeZone: timeZone,
                             tasks: snapshot?.tasks ?? [], events: (snapshot?.events ?? []) + momentEvents)
        }
        let index = await withTaskCancellationHandler { await worker.value } onCancel: { worker.cancel() }
        guard !Task.isCancelled, revision == indexRequestID else { return }
        dayIndex = index; indexedRangeID = rangeID
    }
    @State private var loadToken = UUID()
    /// Something behind the calendar changed: load now if it can be seen, otherwise when it next is.
    private func changed() {
        if isShownTab { Task { await load() } } else { missedChange = true }
    }
    private func agendaChanged(_ change: AppModel.AgendaChange) {
        guard change == .read, returned, isShownTab, let agenda = model.agenda else { changed(); return }
        returned = false
        if loading { uncheckedAgenda = agenda } else { check(agenda) }
    }
    /// Loads again only when the agenda shows something else on these days, or the load it is compared with failed.
    private func check(_ agenda: Agenda) {
        guard failure == nil, let data, let loaded, loaded.requestID == requestID,
              data.agrees(with: agenda) ?? (Date().timeIntervalSince(loaded.at) < 30) else { changed(); return }
    }
    /// On opening the tab and on choosing other days. Coming straight back does not load the same days again.
    private func loadIfStale() async {
        if !missedChange, failure == nil, let loaded, loaded.requestID == requestID, Date().timeIntervalSince(loaded.at) < 30 { return }
        await load()
    }
    /// The tab outlives midnight. If it was left on what was then today, it opens on today.
    private func selectTodayAfterMidnight() {
        let now = dates.key(Date())
        if let today, today != now, dates.key(selected) == today { selected = Date() }
        today = now
    }
    private func load() async {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-calendar-design-preview") {
            dataOwner = model.profile?.id
            let previewEvents: [CalendarEvent]
            if ProcessInfo.processInfo.arguments.contains("-calendar-stress-preview") {
                let days = visibleDays
                previewEvents = (0..<2000).map { index in
                    let start = dates.calendar.startOfDay(for: days[index % days.count]).addingTimeInterval(12 * 3600)
                    return DeviceCalendarEvent.make(identifier: "preview-\(index)", calendarID: "preview",
                        title: "Preview appointment \(index)", start: start, end: start.addingTimeInterval(1800),
                        allDay: false, timeZone: zone)
                }
            } else { previewEvents = [] }
            data = Agenda(timeZone: zone, range: .init(days: visibleDays.map(dates.key)), tasks: model.tasks, events: previewEvents, overdue: model.tasks.filter { overdue($0) })
            dataRevision = UUID()
            return
        }
        #endif
        let token = UUID(); loadToken = token
        let days = visibleDays; let requested = requestID
        loading = true; failure = nil; missedChange = false
        let owner = model.profile?.id
        if let owner {
            // Pad the query for floating all-day dates when device and profile zones differ.
            let device = await AppleCalendarService.shared.events(
                start: dates.addingDays(-1, to: days[0]),
                end: dates.addingDays(2, to: days[days.count - 1]),
                selectedIDs: AppleCalendarSelection.selectedIDs(owner: owner))
            guard !Task.isCancelled, token == loadToken, requestID == requested else { return }
            appleEvents = device
            appleRangeID = requested
        } else {
            appleEvents = []; appleRangeID = nil
        }
        dataRevision = UUID()
        do {
            let result = try await model.calendarAgenda(from: dates.key(days[0]), days: days.count)
            guard !Task.isCancelled, token == loadToken, requestID == requested else { return }
            guard days.allSatisfy({ result.range.days.contains(dates.key($0)) }) else { throw APIError.invalidResponse }
            data = result; dataOwner = owner; dataRevision = UUID(); loading = false
            loaded = (requested, Date())
            if let agenda = uncheckedAgenda { uncheckedAgenda = nil; check(agenda) }
        } catch {
            guard !Task.isCancelled, token == loadToken, requestID == requested else { return }
            let again = uncheckedAgenda != nil
            uncheckedAgenda = nil
            defer { if again { changed() } }
            loading = false; failure = "Couldn’t refresh online calendars and tasks.\(currentData == nil ? "" : " Available calendar data is still shown.")"
        }
    }
}

struct CalendarEventEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var notes = ""
    @State private var location = ""
    @State private var schedule = ManualEventSchedule(start: Date().addingTimeInterval(3600))
    @State private var saving = false
    @State private var failure: String?
    @State private var requestID = UUID()
    @State private var repeatFrequency = "none"
    @State private var repeatUntil = Date().addingTimeInterval(90 * 86400)
    @State private var weekdays: Set<Int> = []
    private enum Selector: String, Identifiable {
        case date = "Event date", start = "Starts", end = "Ends"
        var id: String { rawValue }
    }
    @State private var picker: Selector?
    @State private var showLocation = false
    @State private var showNotes = false
    @Environment(\.dynamicTypeSize) private var typeSize
    private var zone: TimeZone { TimeZone(identifier: model.profile?.timeZone ?? "") ?? .current }
    private var accent: Color { TaskCreationStyle.accent }
    private var brand: LinearGradient {
        LinearGradient(colors: [Color(red: 0.49, green: 0.22, blue: 0.87), .nexdoIndigo,
                                Color(red: 0.14, green: 0.39, blue: 0.86)], startPoint: .leading, endPoint: .trailing)
    }
    private var start: Date { schedule.start }
    private var end: Date { schedule.end }
    private var startBinding: Binding<Date> {
        Binding(get: { start }, set: { date in
            schedule.moveStart(to: date)
            repeatUntil = max(date, min(repeatUntil, date.addingTimeInterval(365 * 86400)))
            failure = nil
        })
    }
    private func formatted(_ value: Date, _ template: String) -> String {
        let format = DateFormatter()
        format.timeZone = zone
        format.setLocalizedDateFormatFromTemplate(template)
        return format.string(from: value)
    }
    private var canSave: Bool {
        !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && title.count <= 200 &&
        notes.count <= 4000 && location.count <= 200 && schedule.isValid &&
        (repeatFrequency != "weekdays" || !weekdays.isEmpty) && !saving
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 15) {
                dayCard
                timeCard
                optionsCard
            }.padding(16).disabled(saving)
        }
        .scrollDismissesKeyboard(.interactively)
        .background { TodayBackdrop(subtle: true) }
        .foregroundStyle(Color.nexdoInk)
        .navigationTitle("Create New Event").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button { dismiss() } label: { Image(systemName: "xmark") }
                    .disabled(saving).accessibilityLabel("Close")
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { createBar }
        .sheet(item: $picker) { field in
            NavigationStack {
                ScrollView {
                    if field == .end {
                        VStack(spacing: 12) {
                            DatePicker("Time", selection: $schedule.end, in: start..., displayedComponents: .hourAndMinute)
                                .datePickerStyle(.compact)
                                .accessibilityIdentifier("event-end-time")
                            Divider()
                            DatePicker("End date", selection: $schedule.end, in: start..., displayedComponents: .date)
                                .datePickerStyle(.graphical)
                                .accessibilityIdentifier("event-end-date")
                        }
                        .padding(.horizontal, 20)
                        .padding(.top, 12)
                        .padding(.bottom, 32)
                    } else if field == .date {
                        DatePicker("Event date", selection: startBinding, displayedComponents: .date)
                            .datePickerStyle(.graphical).padding()
                    } else {
                        DatePicker("Starts", selection: startBinding, displayedComponents: .hourAndMinute)
                            .datePickerStyle(.wheel).labelsHidden()
                    }
                }
                .navigationTitle(field.rawValue).navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { picker = nil } } }
            }
            .presentationDetents(field == .end ? [.fraction(0.78), .large] : [.medium, .large])
        }
        .environment(\.timeZone, zone)
        .tint(accent).interactiveDismissDisabled(saving)
        .onAppear {
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-calendar-repeat-preview") { repeatFrequency = "weekdays"; weekdays = [1, 3, 5] }
            #endif
        }
    }

    private var dayCard: some View {
        VStack(alignment: .leading, spacing: 18) {
            TextField("Type Event Title here", text: $title, axis: .vertical)
                .font(.title.bold()).lineLimit(1...4).frame(minHeight: 44)
                .accessibilityLabel("Event title").accessibilityIdentifier("event-title")
            Button { picker = .date } label: {
                HStack(spacing: 14) {
                    VStack(spacing: 0) {
                        Text(formatted(start, "MMM").uppercased()).font(.caption.bold()).tracking(1)
                            .padding(.horizontal, 7).padding(.vertical, 4).frame(minWidth: 60, maxWidth: .infinity)
                            .foregroundStyle(.white).background(brand)
                        Text(formatted(start, "d")).font(.title2.bold()).padding(.vertical, 5)
                    }.fixedSize().background(Color(uiColor: .systemBackground))
                        .clipShape(RoundedRectangle(cornerRadius: 13))
                        .shadow(color: .indigo.opacity(0.1), radius: 6, y: 3).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(formatted(start, "EEEEyMMMd")).font(.headline)
                        Text(zone.localizedName(for: .generic, locale: .current) ?? zone.identifier)
                            .font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                    }.multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right").foregroundStyle(accent)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("event-date")
        }
        .padding(20).padding(.bottom, 9)
        .background {
            ZStack(alignment: .bottomTrailing) {
                LinearGradient(colors: [accent.opacity(0.08), .indigo.opacity(0.15), .blue.opacity(0.13)],
                               startPoint: .topLeading, endPoint: .bottomTrailing)
                Ellipse().fill(.blue.opacity(0.14)).frame(width: 340, height: 84)
                    .rotationEffect(.degrees(-14)).offset(x: 48, y: 43)
                Ellipse().fill(.purple.opacity(0.16)).frame(width: 250, height: 95)
                    .rotationEffect(.degrees(-36)).offset(x: 90, y: 45)
            }.clipShape(RoundedRectangle(cornerRadius: 24)).allowsHitTesting(false)
        }
        .manualEventSurface()
    }

    private func clock(_ field: Selector, value: Date) -> some View {
        Button { picker = field } label: {
            VStack(alignment: .leading, spacing: 5) {
                Text(field.rawValue).font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                Text(formatted(value, "jmm")).font(.title2.bold())
                if field == .end && formatted(start, "yMd") != formatted(end, "yMd") {
                    Text(formatted(end, "yMMMd")).font(.footnote).foregroundStyle(accent)
                }
            }.frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
                .multilineTextAlignment(.leading).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityIdentifier(field == .start ? "event-start" : "event-end")
    }

    private var timeCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            let stacked = typeSize >= .xxLarge
            let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 14))
            layout {
                clock(.start, value: start)
                Image(systemName: stacked ? "arrow.down" : "arrow.right").foregroundStyle(accent).accessibilityHidden(true)
                clock(.end, value: end)
            }
            Divider()
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 7), count: typeSize.isAccessibilitySize ? 1 : (stacked ? 2 : 4)), spacing: 8) {
                ForEach([15, 30, 60, 0], id: \.self) { minutes in
                    let selected = minutes == 0 ? ![15, 30, 60].contains(schedule.minutes) : schedule.minutes == minutes
                    Button {
                        if minutes == 0 { picker = .end }
                        else { schedule.selectDuration(minutes); failure = nil }
                    } label: {
                        Text(minutes == 0 ? "Custom" : minutes == 60 ? "1 hr" : "\(minutes) min")
                            .font(.subheadline.weight(.semibold)).minimumScaleFactor(0.85)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .foregroundStyle(selected ? Color.white : Color.nexdoInk)
                            .background(selected ? AnyShapeStyle(brand) : AnyShapeStyle(accent.opacity(0.1)), in: RoundedRectangle(cornerRadius: 12))
                    }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
                        .accessibilityIdentifier("event-duration-\(minutes)")
                }
            }
            if !schedule.isValid {
                Text(end <= start ? "The end time must be after the start time." : "Events can last up to 7 days.")
                    .font(.footnote).foregroundStyle(.red)
            }
        }.padding(16).manualEventSurface()
    }

    private var optionsCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                Image(systemName: "repeat").foregroundStyle(accent).frame(width: 24)
                Text("Repeat")
                Spacer(minLength: 0)
                Picker("Repeat", selection: $repeatFrequency) {
                    Text("Never").tag("none")
                    Text("Daily").tag("daily")
                    Text("Weekly").tag("weekly")
                    Text("Monthly").tag("monthly")
                    Text("Selected days").tag("weekdays")
                }.pickerStyle(.menu).labelsHidden().accessibilityIdentifier("event-repeat")
            }.frame(minHeight: 58)
            VStack(alignment: .leading, spacing: 12) {
                if repeatFrequency == "weekdays" {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 64))], spacing: 8) {
                        ForEach([1, 2, 3, 4, 5, 6, 0], id: \.self) { day in
                            Button { if weekdays.contains(day) { weekdays.remove(day) } else { weekdays.insert(day) } } label: {
                                Text(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][day])
                                    .font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 44)
                                    .foregroundStyle(weekdays.contains(day) ? Color.white : TaskCreationStyle.accent)
                                    .background(weekdays.contains(day) ? TaskCreationStyle.accent : TaskCreationStyle.input, in: RoundedRectangle(cornerRadius: 12))
                            }.buttonStyle(.plain).accessibilityAddTraits(weekdays.contains(day) ? .isSelected : [])
                        }
                    }
                }
                if repeatFrequency != "none" {
                    DatePicker("Repeat until", selection: $repeatUntil, in: start...start.addingTimeInterval(365 * 86400), displayedComponents: .date)
                    Text(repeatFrequency == "monthly" ? "Repeats on the same date each month. Months without that date are skipped." : "Repeats at the same local time through this date.")
                        .font(.caption).foregroundStyle(Color.nexdoSecondary)
                }
            }.padding(.bottom, repeatFrequency == "none" ? 0 : 14)
            Divider()
            optionalField("Location", icon: "mappin.and.ellipse", value: $location, expanded: $showLocation)
            Divider()
            optionalField("Notes", icon: "text.alignleft", value: $notes, expanded: $showNotes)
        }.padding(.horizontal, 16).manualEventSurface()
    }

    private func optionalField(_ name: String, icon: String, value: Binding<String>, expanded: Binding<Bool>) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { expanded.wrappedValue.toggle() } label: {
                HStack(spacing: 12) {
                    Image(systemName: icon).foregroundStyle(accent).frame(width: 24)
                    Text(expanded.wrappedValue || !value.wrappedValue.isEmpty ? name : "Add " + name.lowercased())
                    Spacer()
                    Image(systemName: expanded.wrappedValue ? "minus" : value.wrappedValue.isEmpty ? "plus" : "chevron.down")
                        .foregroundStyle(accent)
                }.frame(minHeight: 58).contentShape(Rectangle())
            }.buttonStyle(.plain)
            if expanded.wrappedValue {
                TextField("Add " + name.lowercased(), text: value, axis: .vertical)
                    .lineLimit(name == "Notes" ? 3...6 : 1...3).padding(13)
                    .background(TaskCreationStyle.input, in: RoundedRectangle(cornerRadius: 13))
                    .accessibilityLabel(name).padding(.bottom, 14)
            } else if !value.wrappedValue.isEmpty {
                Text(value.wrappedValue).lineLimit(1).font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                    .padding(.leading, 36).padding(.bottom, 12)
            }
        }
    }

    private var createBar: some View {
        VStack(spacing: 8) {
            if let failure { Text(failure).font(.subheadline).foregroundStyle(.red) }
            Button { saveEvent() } label: {
                HStack {
                    if saving { ProgressView().tint(.white) } else { Image(systemName: "plus") }
                    Text(saving ? "Creating…" : "Create Event")
                }.font(.headline).foregroundStyle(canSave || saving ? Color.white : Color.secondary)
                    .frame(maxWidth: .infinity, minHeight: 54)
                    .background(canSave || saving ? AnyShapeStyle(brand) : AnyShapeStyle(TaskCreationStyle.input), in: RoundedRectangle(cornerRadius: 17))
            }.buttonStyle(.plain).disabled(!canSave).accessibilityIdentifier("event-create")
        }.padding(.horizontal, 16).padding(.vertical, 12).background(.regularMaterial)
    }

    private func saveEvent() {
        guard canSave else { return }
        guard start > Date() else { failure = "Choose a future start time."; return }
        saving = true; failure = nil
        Task {
            defer { saving = false }

            do {
                try await model.createCalendarEvent(title: title.trimmingCharacters(in: .whitespacesAndNewlines), notes: notes, location: location, start: start, end: end, requestID: requestID, repeatFrequency: repeatFrequency, repeatUntil: repeatUntil, weekdays: weekdays.sorted())
                dismiss()
            } catch is CancellationError { /* Keep the form open with the user’s entries. */ }
            catch { failure = error.localizedDescription }
        }
    }

}

private extension View {
    func manualEventSurface() -> some View {
        background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 24))
            .shadow(color: .indigo.opacity(0.05), radius: 12, y: 5)
    }
}

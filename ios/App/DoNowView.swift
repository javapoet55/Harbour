import SwiftUI

struct DoNowView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var recommendation: DoNowRecommendation?
    @State private var loading = false
    @State private var starting = false
    @State private var error: String?
    @State private var customMinutes = ""
    @State private var requestedUntil: Date?
    @Environment(\.colorScheme) private var colorScheme
    @State private var adjustingTime = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    #if DEBUG
    @State private var previewFocus: DoNowRecommendation.Choice?
    #endif
    private var isDesignPreview: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("-focus-next-design-preview")
        #else
        false
        #endif
    }
    private var requestedMinutes: Int? { requestedUntil.map { max(0, Int(ceil($0.timeIntervalSinceNow / 60))) } }

    var body: some View {
        let _ = model.minute
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    variantCContent
                }.padding(24)
            }
            .navigationTitle("What should I do now?").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.disabled(starting) } }
            .tint(.nexdoReadableIndigo)
            .interactiveDismissDisabled(starting)
            .task {
                if isDesignPreview { await refresh(); return }
                await refresh()
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(60)) } catch { return }
                    if scenePhase == .active { await refresh() }
                }
            }
            .onChange(of: scenePhase) { _, phase in if phase == .active && !isDesignPreview { Task { await refresh() } } }
        }
    }

    @ViewBuilder private var variantCContent: some View {
        if loading {
            ProgressView("Finding your best next step…")
                .accessibilityIdentifier("focus-next-loading")
                .frame(maxWidth: .infinity, minHeight: 90)
        }
        if let error {
            Label(error, systemImage: "exclamationmark.circle")
                .font(.subheadline).foregroundStyle(.red)
                .fixedSize(horizontal: false, vertical: true)
            Button("Refresh recommendation") { Task { await refresh() } }
                .disabled(loading || starting)
        }

        if let recommendation, let next = recommendation.nextAction {
            if let best = next.bestAction {
                variantCHero(best, next: next, recommendation: recommendation)
                if !recommendation.canStart {
                    Label("Refresh your calendar before starting a recommended session.", systemImage: "calendar.badge.exclamationmark")
                        .font(.caption).foregroundStyle(Color.nexdoSecondary)
                }
            } else {
                variantCEmpty(next)
            }

            variantCAvailability(next)
            variantCTimeControls

            if next.bestAction != nil && !next.alternatives.isEmpty {
                Text("Other options").font(.headline).accessibilityAddTraits(.isHeader)
                ForEach(Array(next.alternatives.prefix(2))) { choice in
                    Button { Task { await start(choice) } } label: {
                        HStack(spacing: 12) {
                            choiceLabel(choice, zone: recommendation.timeZone)
                            Spacer(minLength: 6)
                            Image(systemName: "play.fill")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(Color.nexdoReadableIndigo)
                                .frame(width: 44, height: 44)
                                .background(Color.nexdoIndigo.opacity(0.12), in: Circle())
                                .accessibilityHidden(true)
                        }
                        .padding(15)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18))
                        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(Color.secondary.opacity(0.18)) }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!recommendation.canStart || starting || loading)
                    .accessibilityIdentifier("focus-next-alternative")
                    .accessibilityHint("Starts a \(choice.focusMinutes)-minute focus session")
                }
            }
        } else {
            variantCTimeControls
        }

        Divider()
        DisclosureGroup("Calendar & working hours") {
            VStack(alignment: .leading, spacing: 8) {
                if let recommendation, recommendation.nextAction?.bestAction == nil {
                    Text(recommendation.summary)
                }
                Text("Auto uses your current opening within saved working hours. Enter minutes to work outside those hours. Appointments and buffers still apply.")
                Text("Unreserved time today may include several gaps. Unscheduled tasks have not reserved time in your calendar.")
            }
            .font(.caption).foregroundStyle(Color.nexdoSecondary)
            .padding(.top, 8)
        }
        .font(.subheadline)
        .foregroundStyle(Color.nexdoInk)
        .accessibilityIdentifier("focus-next-calendar-details")
    }

    private func variantCHero(_ choice: DoNowRecommendation.Choice, next: DoNowRecommendation.Next, recommendation: DoNowRecommendation) -> some View {
        let isOverdue = choice.reasons.contains { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "overdue" }
            || (choice.dueAt.flatMap(ServerDate.parse).map { $0 < Date() } ?? false)
        #if DEBUG
        let continuing = isDesignPreview ? previewFocus?.taskId == choice.taskId : model.focusSession?.taskID == choice.taskId
        #else
        let continuing = model.focusSession?.taskID == choice.taskId
        #endif
        return variantCCard {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .center, spacing: 8) {
                    variantCHeroLabel(continuing: next.continuingFocus)
                    Spacer(minLength: 4)
                    if isOverdue { variantCOverdueBadge }
                }
                VStack(alignment: .leading, spacing: 8) {
                    variantCHeroLabel(continuing: next.continuingFocus)
                    if isOverdue { variantCOverdueBadge }
                }
            }
            Text(choice.title)
                .font(.title.bold())
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("focus-next-title")
            Label("\(choice.focusMinutes) min\(choice.partial ? " focus block" : "")" + (choice.dueAt.map { " · Due \(deadline($0, zone: recommendation.timeZone))" } ?? ""), systemImage: "clock")
                .font(.subheadline.weight(.medium))
                .fixedSize(horizontal: false, vertical: true)
            if let reason = choice.reasons.first, reason.lowercased() != "overdue" {
                Text(reason).font(.caption).fixedSize(horizontal: false, vertical: true)
            }
            Button {
                if continuing { dismiss() }
                else { Task { await start(choice) } }
            } label: {
                variantCAction(continuing ? "Continue focus" : starting ? "Starting…" : "Start focus", icon: "play.fill")
                    .opacity(!continuing && (!recommendation.canStart || starting || loading) ? 0.58 : 1)
            }
            .buttonStyle(.plain)
            .disabled(!continuing && (!recommendation.canStart || starting || loading))
            .accessibilityIdentifier("focus-next-start")
            .accessibilityHint(continuing ? "Returns to your active focus session" : "Starts a \(choice.focusMinutes)-minute focus session")
        }
    }

    private func variantCAction(_ title: String, icon: String) -> some View {
        Label(title, systemImage: icon)
            .font(.headline)
            .multilineTextAlignment(.center)
            .foregroundStyle(Color(red: 0.24, green: 0.14, blue: 0.72))
            .frame(maxWidth: .infinity, minHeight: 52)
            .padding(.vertical, 3)
            .background(Color.white, in: RoundedRectangle(cornerRadius: 16))
    }

    private func variantCEmpty(_ next: DoNowRecommendation.Next) -> some View {
        let dayOff = next.outsideWorkingDay == true
        let outside = dayOff || next.outsideWorkingHours == true
        let noOpening = next.availableWindowMinutes == 0
        let title = outside ? "Have time now?" : noOpening ? "No opening right now" : "No task fits this opening"
        let detail = dayOff ? "Today is a nonworking day." : outside ? "Outside working hours"
            : noOpening ? "Your calendar has no free time right now." : "Try a different amount of time or check your tasks."
        return variantCCard {
            variantCHeroLabel(continuing: false)
            Text(title).font(.title.bold())
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("focus-next-empty-title")
            Label(detail, systemImage: outside ? "moon.stars" : "calendar")
                .font(.subheadline.weight(.medium))
                .fixedSize(horizontal: false, vertical: true)
            if outside {
                Button {
                    // Declare availability only on tap. The scheduler still checks conflicts.
                    customMinutes = "30"
                    applyVariantCTime()
                } label: {
                    variantCAction("Find a task for 30 min", icon: "clock")
                }
                .buttonStyle(.plain)
                .disabled(loading || starting)
                .accessibilityIdentifier("focus-next-quick-window")
                .accessibilityHint("Checks your calendar without changing working hours or starting a timer")
            } else {
                Button {
                    Task { await refresh() }
                } label: {
                    variantCAction("Check again", icon: "arrow.clockwise")
                }
                .buttonStyle(.plain)
                .disabled(loading || starting)
            }
        }
    }

    private func variantCCard<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 16, content: content)
        .foregroundStyle(Color.white)
        .padding(22)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            LinearGradient(
                colors: colorScheme == .dark
                    ? [Color(red: 0.20, green: 0.11, blue: 0.56), Color(red: 0.31, green: 0.21, blue: 0.70)]
                    : [Color(red: 0.20, green: 0.13, blue: 0.72), Color(red: 0.34, green: 0.24, blue: 0.86)],
                startPoint: .topLeading, endPoint: .bottomTrailing
            ),
            in: RoundedRectangle(cornerRadius: 25)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("focus-next-recommendation")
    }

    private func variantCHeroLabel(continuing: Bool) -> some View {
        Label(continuing ? "Keep your focus" : "Your next best step", systemImage: "sparkles")
            .font(.caption.weight(.semibold))
            .textCase(.uppercase)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var variantCOverdueBadge: some View {
        Text("Overdue")
            .font(.caption.weight(.semibold))
            .foregroundStyle(Color(red: 1, green: 0.94, blue: 0.78))
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(Color.black.opacity(0.22), in: Capsule())
            .fixedSize()
    }

    private func variantCAvailability(_ next: DoNowRecommendation.Next) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if let remaining = next.remainingWorkingMinutesToday {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .top, spacing: 14) {
                        variantCMetric(requestedMinutes == nil ? "Free now" : "Available window", minutes: next.availableWindowMinutes)
                        Rectangle().fill(Color.secondary.opacity(0.2)).frame(width: 1, height: 42).accessibilityHidden(true)
                        variantCMetric("Unreserved today", minutes: remaining)
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        variantCMetric(requestedMinutes == nil ? "Free now" : "Available window", minutes: next.availableWindowMinutes)
                        Divider()
                        variantCMetric("Unreserved today", minutes: remaining)
                    }
                }
            } else {
                variantCMetric(requestedMinutes == nil ? "Free now" : "Available window", minutes: next.availableWindowMinutes)
            }
            if next.bestAction != nil, next.outsideWorkingDay == true || next.outsideWorkingHours == true {
                Label(next.outsideWorkingDay == true ? "Not a selected working day" : "Outside working hours", systemImage: "info.circle")
                    .font(.caption).foregroundStyle(Color.nexdoSecondary)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(Color.secondary.opacity(0.18), lineWidth: 1) }
        .accessibilityIdentifier("focus-next-availability")
    }

    private func variantCMetric(_ title: String, minutes: Int) -> some View {
        let total = max(0, minutes)
        let abbreviated = total >= 60
            ? "\(total / 60)h\(total % 60 == 0 ? "" : " \(total % 60)m")"
            : "\(total)m"
        return VStack(alignment: .leading, spacing: 5) {
            Text(title.uppercased()).font(.caption2.weight(.semibold)).foregroundStyle(Color.nexdoSecondary)
            Text(abbreviated).font(.title3.bold()).monospacedDigit().foregroundStyle(Color.nexdoInk)
                .fixedSize(horizontal: true, vertical: false)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(title), \(DurationDisplay.durationLabel(total))")
    }

    private var variantCTimeControls: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 8) {
                Label(requestedMinutes.map { "\($0) min remaining" } ?? "Calendar opening", systemImage: "clock")
                    .font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                Spacer(minLength: 0)
                Button(adjustingTime ? "Close" : "Adjust time") {
                    if !adjustingTime { customMinutes = requestedMinutes.map { String($0) } ?? "" }
                    withAnimation(reduceMotion ? nil : .snappy) { adjustingTime.toggle() }
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.nexdoReadableIndigo)
                .frame(minHeight: 44)
                .accessibilityIdentifier("focus-next-adjust")
                .disabled(loading || starting)
            }
            if adjustingTime {
                HStack(spacing: 10) {
                    TextField("Available minutes", text: $customMinutes)
                        .keyboardType(.numberPad)
                        .textFieldStyle(.roundedBorder)
                        .accessibilityIdentifier("focus-next-minutes")
                    Button("Update") { applyVariantCTime() }
                        .tint(.nexdoIndigo)
                        .buttonStyle(.borderedProminent)
                        .accessibilityIdentifier("focus-next-update")
                }
                .disabled(loading || starting)
                Text("Enter 1–480 minutes, or leave blank for Auto.")
                    .font(.caption).foregroundStyle(Color.nexdoSecondary)
            }
            if requestedMinutes != nil {
                Button("Use my calendar opening") {
                    customMinutes = ""; requestedUntil = nil; adjustingTime = false
                    Task { await refresh() }
                }
                .font(.subheadline)
                .disabled(loading || starting)
                .accessibilityIdentifier("focus-next-auto")
            }
        }
    }

    @MainActor private func applyVariantCTime() {
        let input = customMinutes.trimmingCharacters(in: .whitespacesAndNewlines)
        if input.isEmpty {
            requestedUntil = nil
        } else {
            guard let value = Int(input), (1...480).contains(value) else {
                error = "Enter between 1 and 480 minutes."; return
            }
            requestedUntil = Date().addingTimeInterval(Double(value * 60))
        }
        adjustingTime = false
        Task { await refresh() }
    }

    #if DEBUG
    // Local QA fixture: no account, AI requests, or calendar mutations.
    private func previewRecommendation() -> DoNowRecommendation {
        let arguments = ProcessInfo.processInfo.arguments
        let outside = arguments.contains("-focus-outside") && requestedMinutes == nil
        let available = requestedMinutes ?? (outside ? 0 : 148)
        let title = arguments.contains("-focus-long") ? "Pick up library books and return the borrowed reference materials before closing" : "Pick up library books"
        let best = DoNowRecommendation.Choice(taskId: "preview-1", title: title,
            durationMin: 30, focusMinutes: 30, partial: false, dueAt: "2025-12-28T23:30:00Z", reasons: ["overdue"])
        let alternative = DoNowRecommendation.Choice(taskId: "preview-2", title: "Review documents",
            durationMin: 30, focusMinutes: 30, partial: false, dueAt: "2025-12-28T23:00:00Z", reasons: [])
        let next = DoNowRecommendation.Next(bestAction: available >= 30 ? (previewFocus ?? best) : nil,
            alternatives: available >= 30 && previewFocus == nil ? [alternative] : [], outsideWorkingDay: false, outsideWorkingHours: outside,
            remainingWorkingMinutesToday: 148, availableWindowMinutes: available, continuingFocus: previewFocus != nil)
        return DoNowRecommendation(generatedAt: "2025-12-28T22:00:00Z", timeZone: "America/Los_Angeles",
            summary: "No task fits this opening.", nextAction: next,
            recommendedActions: available >= 30 ? [.init(type: "START_FOCUS")] : [])
    }
    #endif

    private func choiceLabel(_ choice: DoNowRecommendation.Choice, zone: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(choice.title).font(.headline).foregroundStyle(Color.nexdoInk)
            Text("~\(choice.focusMinutes) min\(choice.partial ? " focus block" : "")" + (choice.dueAt.map { " · Due \(deadline($0, zone: zone))" } ?? ""))
                .font(.subheadline)
                .foregroundStyle(Color.nexdoSecondary)
        }
    }
    private func deadline(_ value: String, zone: String) -> String {
        guard let date = ServerDate.parse(value) else { return "date unavailable" }
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = TimeZone(identifier: zone) ?? .current
        let format = DateFormatter(); format.timeZone = calendar.timeZone
        format.dateStyle = calendar.isDate(date, inSameDayAs: Date()) ? .none : .short
        format.timeStyle = .short
        return format.string(from: date)
    }
    @MainActor private func refresh() async {
        guard !loading, !starting else { return }
        #if DEBUG
        if isDesignPreview {
            if ProcessInfo.processInfo.arguments.contains("-focus-error") && error == nil {
                loading = true
                try? await Task.sleep(for: .seconds(7))
                loading = false
                error = "Calendar unavailable"
                return
            }
            error = nil
            recommendation = previewRecommendation()
            return
        }
        #endif
        loading = true; error = nil; recommendation = nil
        defer { loading = false }
        do {
            guard requestedMinutes != 0 else { error = "That free-time window has ended. Update your available minutes or use your calendar opening."; return }
            recommendation = try await model.recommendDoNow(minutes: requestedMinutes)
        }
        catch { self.error = error.localizedDescription }
    }
    @MainActor private func start(_ choice: DoNowRecommendation.Choice) async {
        guard !starting, !loading else { return }
        #if DEBUG
        if isDesignPreview {
            previewFocus = choice
            recommendation = previewRecommendation()
            return
        }
        #endif
        if let requestedMinutes, choice.focusMinutes > requestedMinutes {
            await refresh()
            error = "Your available time has changed. Choose from the refreshed options."
            return
        }
        starting = true; error = nil
        defer { starting = false }
        do { try await model.startRecommendedFocus(choice); dismiss() }
        catch { self.error = error.localizedDescription; recommendation = nil }
    }
}

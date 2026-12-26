import SwiftUI

struct CalendarEventDetailsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State var event: CalendarEvent
    let fallbackTimeZone: String
    let onChange: () async -> Void
    @State private var openedTrip = false
    @State private var busy = false
    @State private var editing = false
    @State private var deleting = false
    @State private var message: String?
    @State private var taskAdded = false
    @State private var deleted = false
    private struct EventResponse: Decodable, Sendable { let event: CalendarEvent; let warnings: [String]? }
    private struct MutationResponse: Decodable, Sendable { let success: Bool; let warnings: [String]? }
    private struct TaskResponse: Decodable, Sendable { let taskId: String }
    private var path: String { "/api/calendar/events/\(event.id)" }
    private var editable: Bool { event.source == "harbor" && event.connectionId == nil }
    private var calendarName: String { event.isDeviceCalendarEvent ? "Apple Calendar" : event.source == "harbor" ? "NexDo" : (event.source ?? "Calendar").capitalized }
    private var eventLocation: String { event.location?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
    private var status: String { event.completedAt != nil ? "Completed" : ((ServerDate.parse(event.endAt) ?? .distantFuture) < Date() ? "Past" : "Upcoming") }

    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var typeSize
    private var accent: Color { scheme == .dark ? Color(red: 0.73, green: 0.68, blue: 1) : Color.nexdoIndigo }
    private var brand: LinearGradient {
        LinearGradient(colors: [Color(red: 0.46, green: 0.2, blue: 0.86), .nexdoIndigo,
                                Color(red: 0.14, green: 0.39, blue: 0.86)], startPoint: .leading, endPoint: .trailing)
    }
    private var zone: TimeZone {
        event.timeZone.flatMap { TimeZone(identifier: $0) } ?? TimeZone(identifier: fallbackTimeZone) ?? .current
    }
    private var notes: String { event.notes?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }

    var body: some View {
        let _ = model.minute
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    dayCard
                    if event.isDeviceCalendarEvent {
                        Text("On this iPhone · Edit this event in Apple Calendar.")
                            .font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                    }
                    VStack(spacing: 0) {
                        field("Location", value: eventLocation, icon: "mappin.and.ellipse", color: accent)
                        Divider().padding(.leading, 46)
                        field("Notes", value: notes, icon: "doc.text", color: .blue)
                    }.padding(.horizontal, 16).eventCard()
                    VStack(spacing: 0) {
                        if !event.isDeviceCalendarEvent {
                            Button { Task { await addTask() } } label: {
                                row(taskAdded ? "Added to Tasks" : "Add to Tasks", icon: "checklist",
                                    color: accent, accessory: taskAdded ? "checkmark" : "chevron.right")
                            }.disabled(busy || taskAdded)
                            Divider().padding(.leading, 46)
                        }
                        Button {
                            if let date = ServerDate.parse(event.startAt),
                               let url = URL(string: "calshow:\(date.timeIntervalSinceReferenceDate)") { openURL(url) }
                        } label: {
                            row("Open in Calendar", icon: "calendar", color: .blue, accessory: "arrow.up.right")
                        }
                    }.padding(.horizontal, 16).eventCard()
                }.buttonStyle(.plain).padding(18)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if !event.isDeviceCalendarEvent { bottomActions }
            }
            .background { TodayBackdrop(subtle: true) }
            .foregroundStyle(Color.nexdoInk)
            .navigationTitle("Event Details").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button { dismiss() } label: { Image(systemName: "chevron.left") }.accessibilityLabel("Back") }
                if editable {
                    ToolbarItem(placement: .primaryAction) { Button("Edit") { editing = true }.disabled(busy) }
                }
            }
            .overlay { if busy { ProgressView().padding(22).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18)) } }
            .confirmationDialog("Delete this event?", isPresented: $deleting, titleVisibility: .visible) {
                Button("Delete Event", role: .destructive) { Task { await deleteEvent() } }
            }
            // The binding closes the screen after a delete; OK only clears the message. Both used to call
            // dismiss(), so OK dismissed twice and could close the screen underneath as well.
            .alert("Event Details", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil; if deleted { dismiss() } } })) { Button("OK") { message = nil } } message: { Text(message ?? "") }
            .sheet(isPresented: $editing) { CalendarEventDetailsEditor(event: event) { body in try await update(body) } }
            .task {
                if !openedTrip, let url = AppEnvironment.shoppingTrip(event.id) {
                    openedTrip = true
                    openURL(url)
                }
                guard !event.isDeviceCalendarEvent else { return }
                #if DEBUG
                if ProcessInfo.processInfo.arguments.contains("-event-details-preview") { return }
                #endif
                do { let result: EventResponse = try await model.momentAPI.request(path); event = result.event }
                catch { message = error.localizedDescription }
            }
        }
    }
    private var dayCard: some View {
        let badge: Color = status == "Past" ? Color.nexdoSecondary :
            (scheme == .dark ? .mint : Color(red: 0.02, green: 0.42, blue: 0.26))
        return VStack(alignment: .leading, spacing: 16) {
            HStack {
                HStack(spacing: 7) {
                    Circle().fill(.blue).frame(width: 9, height: 9)
                    Text(calendarName).font(.subheadline.weight(.medium))
                }
                Spacer(minLength: 4)
                Text(status).font(.caption.weight(.semibold)).foregroundStyle(badge)
                    .padding(.horizontal, 11).padding(.vertical, 6)
                    .background(badge.opacity(0.1), in: Capsule())
            }
            Text(event.title).font(.title.bold()).strikethrough(event.completedAt != nil)
                .fixedSize(horizontal: false, vertical: true)
            if let card = EventDayCard(startAt: event.startAt, endAt: event.endAt, allDay: event.allDay == true, zone: zone) {
                let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(spacing: 14))
                layout {
                    VStack(spacing: 0) {
                        Text(card.month).font(.caption2.bold()).tracking(1)
                            .foregroundStyle(.white).padding(.horizontal, 6).padding(.vertical, 4)
                            .frame(maxWidth: .infinity).background(brand)
                        Text(card.day).font(.title2.bold()).padding(.vertical, 4)
                    }
                    .frame(minWidth: 58).fixedSize().background(Color(uiColor: .systemBackground))
                    .clipShape(RoundedRectangle(cornerRadius: 13)).shadow(color: .indigo.opacity(0.09), radius: 5, y: 2)
                    .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(card.date).font(.subheadline.weight(.medium))
                        Text(card.range).font(.headline)
                        Text(card.detail).font(.footnote).foregroundStyle(Color.nexdoSecondary)
                    }.fixedSize(horizontal: false, vertical: true)
                }
            } else {
                Text(event.startAt + " – " + event.endAt).font(.subheadline)
            }
            if let url = AppEnvironment.shoppingTrip(event.id) {
                Link("Review shopping list", destination: url).foregroundStyle(accent)
            }
        }
        .padding(20).frame(maxWidth: .infinity, alignment: .leading)
        .background {
            ZStack(alignment: .bottomTrailing) {
                LinearGradient(colors: [.clear, accent.opacity(0.08), Color.blue.opacity(0.1)],
                               startPoint: .topLeading, endPoint: .bottomTrailing)
                Ellipse().fill(.purple.opacity(0.08)).frame(width: 280, height: 140)
                    .rotationEffect(.degrees(-49)).offset(x: 148, y: 35)
                Ellipse().fill(.blue.opacity(0.08)).frame(width: 300, height: 135)
                    .rotationEffect(.degrees(-30)).offset(x: 112, y: 77)
            }.clipShape(RoundedRectangle(cornerRadius: 24)).allowsHitTesting(false)
        }.eventCard()
    }

    @ViewBuilder private func field(_ title: String, value: String, icon: String, color: Color) -> some View {
        if editable {
            Button { editing = true } label: {
                row(value.isEmpty ? "Add " + title.lowercased() : title, value: value, icon: icon,
                    color: color, accessory: value.isEmpty ? "plus" : "chevron.right")
            }.disabled(busy)
        } else {
            row(title, value: value.isEmpty ? "No " + title.lowercased() + " added" : value, icon: icon, color: color)
        }
    }

    private func row(_ title: String, value: String = "", icon: String, color: Color, accessory: String? = nil) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon).font(.body).foregroundStyle(color)
                .frame(width: 34, height: 34).background(color.opacity(0.1), in: RoundedRectangle(cornerRadius: 11))
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.body.weight(.medium))
                if !value.isEmpty { Text(value).font(.subheadline).foregroundStyle(Color.nexdoSecondary) }
            }.multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let accessory { Image(systemName: accessory).font(.subheadline).foregroundStyle(Color.nexdoSecondary) }
        }.padding(.vertical, 12).frame(minHeight: 60).contentShape(Rectangle())
    }

    private var bottomActions: some View {
        let complete = event.completedAt == nil
        return HStack(spacing: 12) {
            Button { Task { await setCompletion(complete) } } label: {
                Label(complete ? "Mark Complete" : "Mark Incomplete", systemImage: complete ? "checkmark.circle" : "arrow.uturn.backward")
                    .font(.headline).multilineTextAlignment(.center).foregroundStyle(.white)
                    .padding(10).frame(maxWidth: .infinity, minHeight: 54)
                    .background(brand, in: RoundedRectangle(cornerRadius: 17))
            }.accessibilityIdentifier("event-details-completion")
            if editable {
                Button(role: .destructive) { deleting = true } label: {
                    Image(systemName: "trash").font(.title3).foregroundStyle(.red)
                        .frame(width: 54, height: 54).background(.red.opacity(0.09), in: RoundedRectangle(cornerRadius: 17))
                }.accessibilityLabel("Delete Event").accessibilityIdentifier("event-details-delete")
            }
        }.buttonStyle(.plain).disabled(busy).padding(.horizontal, 18).padding(.vertical, 14)
            .background(Color(uiColor: .secondarySystemGroupedBackground)).overlay(alignment: .top) { Divider() }
    }
    private func update(_ body: Data) async throws {
        let owner = model.profile?.id
        let result: EventResponse = try await model.momentAPI.request(path, method: "PATCH", body: body)
        guard owner == model.profile?.id else { return }
        model.calendarDidChange(eventID: event.id, replacement: result.event)
        event = result.event
        if let warnings = result.warnings, !warnings.isEmpty { message = warnings.joined(separator: "\n") }
        await onChange()
    }
    private func setCompletion(_ completed: Bool) async {
        busy = true; defer { busy = false }
        do { try await update(JSONSerialization.data(withJSONObject: ["completed": completed])) }
        catch { message = error.localizedDescription }
    }
    private func addTask() async {
        busy = true; defer { busy = false }
        do {
            let _: TaskResponse = try await model.momentAPI.request(path + "/task", method: "POST")
            taskAdded = true; message = "Added to your tasks."; await model.refresh()
        } catch { message = error.localizedDescription }
    }
    private func deleteEvent() async {
        busy = true; defer { busy = false }
        do {
            let owner = model.profile?.id
            let result: MutationResponse = try await model.momentAPI.request(path, method: "DELETE")
            guard owner == model.profile?.id else { return }
            model.calendarDidChange(eventID: event.id)
            deleted = true
            await onChange()
            if let warnings = result.warnings, !warnings.isEmpty { message = warnings.joined(separator: "\n") }
            else { dismiss() }
        } catch { message = error.localizedDescription }
    }
}

private extension View {
    func eventCard() -> some View {
        // The system card surface: white in light mode, dark grey in dark mode, where nexdoInk turns white.
        background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 26))
            .shadow(color: .indigo.opacity(0.035), radius: 14, y: 6)
    }
}

private struct CalendarEventDetailsEditor: View {
    @Environment(\.dismiss) private var dismiss
    let event: CalendarEvent
    let save: (Data) async throws -> Void
    @State private var title = ""
    @State private var notes = ""
    @State private var location = ""
    @State private var saving = false
    @State private var start = Date()
    @State private var end = Date()
    @State private var error: String?
    var body: some View {
        NavigationStack {
            Form {
                TextField("Title", text: $title)
                TextField("Location", text: $location)
                Section("Time") {
                    DatePicker("Start", selection: $start, displayedComponents: event.allDay == true ? [.date] : [.date, .hourAndMinute])
                    DatePicker("End", selection: $end, displayedComponents: event.allDay == true ? [.date] : [.date, .hourAndMinute])
                }
                Section("Notes") { TextEditor(text: $notes).frame(minHeight: 140) }
                if let error { Text(error).foregroundStyle(.red) }
            }.navigationTitle("Edit Event").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save") { Task {
                            saving = true; defer { saving = false }
                            do {
                                var payload = ["title": title.trimmingCharacters(in: .whitespacesAndNewlines), "notes": notes, "location": location]
                                if start != ServerDate.parse(event.startAt) || end != ServerDate.parse(event.endAt) {
                                    let formatter = ISO8601DateFormatter()
                                    payload["startAt"] = formatter.string(from: start)
                                    payload["endAt"] = formatter.string(from: end)
                                }
                                try await save(JSONSerialization.data(withJSONObject: payload))
                                dismiss()
                            } catch { self.error = error.localizedDescription }
                        }}.disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }.onAppear { title = event.title; notes = event.notes ?? ""; location = event.location ?? ""; start = ServerDate.parse(event.startAt) ?? Date(); end = ServerDate.parse(event.endAt) ?? Date() }
        }.interactiveDismissDisabled(saving)
    }
}

import SwiftUI
import MessageUI
import AuthenticationServices

struct TaskActionCard: View {
    @ObservedObject private var coordinator = TaskActionCoordinator.shared
    let task: NexdoTask
    @State private var showing = false
    @State private var showingHistory = false
    @Environment(AppModel.self) private var model
    var body: some View {
        let _ = model.minute
        if let action = coordinator.action(for: task.id), !task.isDone, task.status != "CANCELLED" {
            let canExecute = action.status != .completed && action.status != .executing
            Button { showing = true } label: {
                VStack(alignment: .leading, spacing: 6) {
                    Label("NexDo Execute", systemImage: "sparkles").font(.subheadline.bold()).foregroundStyle(Color.nexdoReadableIndigo)
                    Text("Contact \(action.contactName)").font(.headline).foregroundStyle(Color.nexdoInk)
                    Text("Call • Message • Email").font(.subheadline).foregroundStyle(Color.nexdoSecondary)
                    if action.status == .cancelled {
                        Text("Reminder dismissed. Tap to take action.").font(.caption).foregroundStyle(Color.nexdoSecondary)
                    } else if action.status == .completed || action.status == .executing {
                        Text("Review the outcome or mark your task complete.").font(.caption).foregroundStyle(Color.nexdoSecondary)
                    } else if let date = action.notificationDate, date > Date(), action.status == .scheduled || action.status == .pending {
                        Text("Reminder: \(date.formatted(date: .abbreviated, time: .shortened))").font(.caption).foregroundStyle(Color.nexdoSecondary)
                    } else {
                        Text("Set a schedule to receive an action reminder.").font(.caption).foregroundStyle(Color.nexdoSecondary)
                    }
                    if let notice = coordinator.notice { Text(notice).font(.caption).foregroundStyle(.orange) }
                    Label(canExecute ? "Do it for me" : "Review outcome", systemImage: canExecute ? "sparkles" : "checkmark.circle")
                        .font(.subheadline.bold()).foregroundStyle(Color.nexdoReadableIndigo)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(Color.nexdoReadableIndigo.opacity(0.10), in: RoundedRectangle(cornerRadius: 12))
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(16)
                .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18))
                .overlay(RoundedRectangle(cornerRadius: 18).stroke(Color.nexdoIndigo.opacity(0.18)))
            }
            .buttonStyle(.plain).accessibilityLabel("\(canExecute ? "Do it for me" : "Review outcome"): \(action.contactName)")
            .accessibilityIdentifier("taskAction.card")
            .sheet(isPresented: $showing) {
                TaskActionView(actionID: action.id, preferred: action.preferredAction, startSelectedAction: canExecute && action.preferredAction != nil)
            }
        } else if task.isDone, let detection = DeterministicTaskActionDetector().detect(title: task.title) {
            Button("Follow-up preparation and outcome history") { showingHistory = true }
                .sheet(isPresented: $showingHistory) {
                    FollowUpPreparationView(task: task, action: TaskAction(taskId: task.id, title: task.title, detection: detection, scheduledAt: task.startAt.flatMap(ServerDate.parse)), saved: { _ in })
                }
        } else if !task.isDone && task.status != "CANCELLED" && (task.subtasks ?? []).isEmpty && TaskActionClarification.isCandidate(task.title) {
            ClarifyTaskActionCard(task: task)
        }
    }
}

private struct ClarifyTaskActionCard: View {
    @Environment(AppModel.self) private var model
    @ObservedObject private var coordinator = TaskActionCoordinator.shared
    let task: NexdoTask
    @State private var contact = ""
    @State private var nextStep = ""
    @State private var contactMode = false
    @State private var saving = false
    @State private var failure: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("What would you like to do about “\(task.title)”?").font(.headline)
            Picker("Next step type", selection: $contactMode) {
                Text("Work on it").tag(false)
                Text("Contact someone").tag(true)
            }.pickerStyle(.segmented)
            if contactMode {
                TextField("Person or business to contact", text: $contact).textFieldStyle(.roundedBorder)
                ViewThatFits(in: .horizontal) {
                    HStack { choices }
                    VStack(alignment: .leading) { choices }
                }
                Text("You’ll review the contact before calling or sending.").font(.caption).foregroundStyle(.secondary)
            } else {
                TextField("First step, e.g. Draft three presentation slides", text: $nextStep, axis: .vertical).textFieldStyle(.roundedBorder)
                Button("Save next step") {
                    guard let title = TaskActionClarification.nextStepTitle(nextStep) else { return }
                    saving = true; failure = nil
                    Task {
                        let saved = await model.saveClarifiedStep(task, title: title)
                        saving = false
                        if !saved { failure = "Couldn’t save your next step. Please try again." }
                    }
                }.buttonStyle(.borderedProminent).disabled(saving || TaskActionClarification.nextStepTitle(nextStep) == nil)
                Text("Describe one small action. Save it, then use Start Focus Session below when you’re ready.").font(.caption).foregroundStyle(.secondary)
            }
            if saving { ProgressView("Updating your next step…") }
            if let failure { Text(failure).font(.caption).foregroundStyle(.red) }
        }.padding(16).background(Color.nexdoIndigo.opacity(0.06), in: RoundedRectangle(cornerRadius: 18))
        .onAppear { contact = task.title }
    }
    @ViewBuilder private var choices: some View {
        ForEach(["Call", "Message", "Email"], id: \.self) { verb in
            Button(verb) {
                guard let title = TaskActionClarification.title(verb: verb, contact: contact) else { failure = "Enter a short person or business name to continue."; return }
                saving = true; failure = nil
                Task {
                    let saved = await model.saveTask(id: task.id, title: title, notes: task.notes ?? "", duration: task.durationMin)
                    saving = false
                    if saved, let owner = model.profile?.id {
                        coordinator.synchronize(tasks: model.tasks, userID: owner)
                        if let action = coordinator.action(for: task.id) { coordinator.open(action) }
                    } else { failure = "Couldn’t update this task. Please try again." }
                }
            }.buttonStyle(.bordered).disabled(saving || contact.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }
}

struct TaskActionView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @ObservedObject private var coordinator = TaskActionCoordinator.shared
    let actionID: String
    let preferred: TaskActionChannel?
    var startSelectedAction = false
    @State private var resumeAfterSelection = false
    @State private var checking = true
    @State private var businessFlow = false
    @State private var businessRun: TaskAgentRun?
    @State private var businessDraft: String?
    @State private var showingTask = false
    @State private var showingPreparation = false
    @State private var pickingContact = false
    @State private var enteringDetails = false
    @State private var manualName = ""
    @State private var manualPhone = ""
    @State private var manualEmail = ""
    @State private var checkFailed = false
    @State private var channel: TaskActionChannel?
    @State private var contacts: [ActionContact] = []
    @State private var contact: ActionContact?
    @State private var addresses: [ActionContact.Address] = []
    @State private var selectedAddress: ActionContact.Address?
    @State private var busy = false
    @State private var error: String?
    @State private var receipt: String?
    @State private var confirmCall = false
    @State private var composer: Composer?
    @State private var executeEmailTarget: ExecuteEmailTarget?
    @State private var nativeEmailRequested = false
    private let resolver: any TaskActionContactResolver = AppleTaskActionContacts()
    private let emailService: any TaskActionEmailService = NativeTaskActionEmailService()
    private struct Composer: Identifiable {
        let id = UUID()
        let channel: TaskActionChannel
        let recipient: String
        let name: String
        let context: String?
        let body: String?
    }
    private var action: TaskAction? { coordinator.actions.first { $0.id == actionID } }
    private var task: NexdoTask? { model.tasks.first { $0.id == action?.taskId } }
    private var usable: Bool { task.map { !$0.isDone && $0.status != "CANCELLED" } ?? false }
    private var isRoutedAction: Bool { coordinator.route?.id == actionID }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let action, usable {
                        Text("Contact \(contact?.name ?? action.contactName)").font(.title2.bold())
                        if let task {
                            Button { showingPreparation = true } label: {
                                VStack(alignment: .leading, spacing: 6) {
                                    Label("Prepare and follow up", systemImage: "list.clipboard").font(.headline)
                                    Text(action.preparation?.purpose.isEmpty == false ? action.preparation!.purpose : "Add the purpose, notes, checklist and message draft.").font(.subheadline)
                                    if let prep = action.preparation {
                                        Text("\(prep.checklist.filter(\.done).count) of \(prep.checklist.count) steps ready · Record outcome").font(.caption)
                                    }
                                }.frame(maxWidth: .infinity, alignment: .leading).padding(14)
                                    .background(Color.nexdoIndigo.opacity(0.08), in: RoundedRectangle(cornerRadius: 14))
                            }.buttonStyle(.plain).accessibilityIdentifier("taskAction.preparation")
                            Button("Complete or record outcome") { showingPreparation = true }.font(.subheadline)
                            Text(task.title).font(.caption).foregroundStyle(.secondary)
                        }
                        // Above the buttons it refers to ("…or enter details below").
                        if let error { Text(error).foregroundStyle(.red).accessibilityIdentifier("taskAction.error") }
                        if checking { ProgressView("Checking next action…") }
                        else if checkFailed {
                            Text("Couldn’t check this task. Please retry.")
                            Button("Retry") { Task { await loadDestination() } }
                        } else if businessFlow && contact == nil {
                            Text("Choose a business before calling or sending a message.").foregroundStyle(Color.nexdoSecondary)
                            Button(businessRun?.candidates.isEmpty == false ? "Choose a business" : "Find businesses") { showingTask = true }
                                .buttonStyle(.borderedProminent)
                        } else {
                        Text(contact == nil ? "Choose a contact or enter a phone number or email address." : "Choose how to contact \(contact!.name).").foregroundStyle(Color.nexdoSecondary)
                        ForEach(availableChannels, id: \.self) { option in
                            Button { resolve(option) } label: {
                                HStack {
                                    Label(title(option), systemImage: icon(option))
                                    Spacer()
                                    if (channel ?? preferred) == option { Image(systemName: "checkmark") }
                                }.padding(14).frame(maxWidth: .infinity)
                                    .background(Color.nexdoIndigo.opacity(0.08), in: RoundedRectangle(cornerRadius: 14))
                            }.buttonStyle(.plain).disabled(busy)
                                .accessibilityIdentifier("taskAction.\(option.rawValue)")
                                .accessibilityLabel("\(title(option)) \(action.contactName)")
                        }
                        }
                        if !checking && !checkFailed {
                            if businessFlow {
                                if contact != nil { Button("Change business") { showingTask = true } }
                                Button("Choose someone from Contacts") { pickingContact = true }
                            } else {
                                // White on the indigo fill: the screen's nexdoInk foreground made it black on dark indigo.
                                Button("Choose contact") { pickingContact = true }.buttonStyle(.borderedProminent).foregroundStyle(.white)
                                Button("Enter contact details") {
                                    // The name as looked up ("plumber"), not as written in the task ("the plumber").
                                    manualName = contact?.name ?? DeterministicTaskActionDetector.contactSearchName(action.contactName)
                                    manualPhone = contact?.phones.first?.value ?? ""
                                    manualEmail = contact?.emails.first?.value ?? ""
                                    enteringDetails = true
                                }
                            }
                        }
                        if busy { ProgressView("Finding contact…") }
                        if !contacts.isEmpty {
                            Text("Choose the correct contact").font(.headline)
                            ForEach(contacts) { candidate in
                                Button { choose(candidate) } label: {
                                    VStack(alignment: .leading) {
                                        Text(candidate.name)
                                        Text(candidate.phones.first?.value ?? candidate.emails.first?.value ?? "No contact details")
                                            .font(.caption).foregroundStyle(.secondary)
                                    }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 8)
                                }.accessibilityIdentifier("taskAction.contact.\(candidate.id)")
                            }
                        }
                        if !addresses.isEmpty {
                            Text("Choose \(channel == .email ? "an email address" : "a phone number")").font(.headline)
                            ForEach(addresses) { address in
                                Button("\(address.label): \(address.value)") { prepare(address) }
                                    .padding(.vertical, 8).accessibilityIdentifier("taskAction.address.\(address.id)")
                            }
                        }
                        if let receipt { Text(receipt).foregroundStyle(.secondary).accessibilityIdentifier("taskAction.receipt") }
                        if action.status == .executing || action.status == .completed {
                            Button("Record outcome and complete") { showingPreparation = true }
                                .disabled(busy).accessibilityIdentifier("taskAction.completeTask")
                        }
                        Divider()
                        Button("Remind me in 15 minutes") { coordinator.snooze(actionID); closeAction() }
                            .accessibilityIdentifier("taskAction.snooze").disabled(busy)
                        Button("Dismiss") { coordinator.dismiss(actionID); closeAction() }
                            .accessibilityIdentifier("taskAction.dismiss").disabled(busy)
                        if let notice = coordinator.notice {
                            Text(notice).font(.caption).foregroundStyle(.orange)
                            Button("Retry reminders") { coordinator.retryNotifications() }
                        }
                    } else {
                        ContentUnavailableView("Task unavailable", systemImage: "checkmark.circle", description: Text("This task may be completed, deleted, or rescheduled. Open your task list to check it."))
                        Button("Close") { closeAction() }
                    }
                }.padding(20)
            }
            .navigationTitle("NexDo Execute").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { closeAction() } } }
            .foregroundStyle(Color.nexdoInk).tint(Color.nexdoReadableIndigo)
            .confirmationDialog("Call \(contact?.name ?? action?.contactName ?? "this contact")?", isPresented: $confirmCall, titleVisibility: .visible) {
                Button("Call") { placeCall() }
                Button("Cancel", role: .cancel) {}
            } message: { Text(selectedAddress?.value ?? "") }
            .sheet(item: $composer) { draft in
                if draft.channel == .message {
                    ActionMessageComposer(recipient: draft.recipient,
                        body: draft.body ?? ("Hi \(draft.name), " + (draft.context.map { "following up regarding \($0)." } ?? "just checking in.")), finished: finishCompose)
                        .ignoresSafeArea()
                        .interactiveDismissDisabled()
                } else {
                    ActionEmailComposer(draft: emailService.draft(recipient: draft.recipient, name: draft.name, context: draft.context, body: draft.body), finished: finishCompose)
                        .ignoresSafeArea()
                        .interactiveDismissDisabled()
                }
            }
        }
        .sheet(item: $executeEmailTarget, onDismiss: {
            if nativeEmailRequested { nativeEmailRequested = false; if let address = selectedAddress { prepare(address, nativeEmail: true) } }
        }) { target in
            ExecuteEmailReview(target: target, onNative: { nativeEmailRequested = true; executeEmailTarget = nil }, onAccepted: {
                if coordinator.approveExecution(actionID) { coordinator.update(actionID) { $0.transition(to: .completed) } }
                receipt = "Email provider accepted the email. Delivery is not verified."
            })
        }
        .sheet(isPresented: $showingPreparation, onDismiss: { Task { await loadDestination() } }) {
            if let task, let action {
                FollowUpPreparationView(task: task, action: action,
                    initialContact: contact.map { TaskActionRecipient(name: $0.name, phone: $0.phones.count == 1 ? $0.phones[0].value : "", email: $0.emails.count == 1 ? $0.emails[0].value : "") }) { preparation in
                    coordinator.update(actionID) { $0.preparation = preparation }
                }
            }
        }
        .sheet(isPresented: $showingTask, onDismiss: { Task { await loadDestination(); if startSelectedAction, let preferred, contact != nil { resolve(preferred) } } }) {
            if let task { TaskDetailsView(task: task) }
        }
        .sheet(isPresented: $pickingContact, onDismiss: resumeSelectedChannel) {
            ActionContactPicker(selected: { value in
                pickingContact = false
                error = nil; businessFlow = false; businessDraft = nil
                coordinator.update(actionID) { $0.manualRecipient = nil; $0.businessCandidateID = nil }
                // Let the picker dismiss before opening a composer.
                contact = value; contacts = []; addresses = []; resumeAfterSelection = true; coordinator.remember(value)
                coordinator.update(actionID) { $0.contactIdentifier = value.id }
            }, cancelled: { pickingContact = false })
        }
        .sheet(isPresented: $enteringDetails, onDismiss: resumeSelectedChannel) {
            NavigationStack {
                Form {
                    TextField("Name", text: $manualName)
                    TextField("Phone number", text: $manualPhone).keyboardType(.phonePad)
                    TextField("Email", text: $manualEmail).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                    if !validManualDetails { Text("Enter a name and a valid phone number or email address.").font(.caption) }
                }.navigationTitle("Contact details")
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { enteringDetails = false } }
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Save") {
                                let recipient = TaskActionRecipient(name: manualName.trimmingCharacters(in: .whitespacesAndNewlines), phone: manualPhone.trimmingCharacters(in: .whitespacesAndNewlines), email: manualEmail.trimmingCharacters(in: .whitespacesAndNewlines))
                                coordinator.update(actionID) { $0.manualRecipient = recipient; $0.contactIdentifier = nil; $0.businessCandidateID = nil }
                                contact = .manual(recipient); contacts = []; addresses = []; resumeAfterSelection = true; error = nil; enteringDetails = false
                            }.disabled(!validManualDetails)
                        }
                    }
            }
        }
        .presentationDetents([.large]).presentationDragIndicator(.visible)
        .onAppear { coordinator.screenOpened(actionID) }
        .onDisappear {
            if isRoutedAction { coordinator.route = nil }
            coordinator.screenClosed(actionID)
        }
        .task {
            await model.refreshTasks()
            // Closed while tasks were refreshing: leave the action on its schedule.
            guard usable, !Task.isCancelled else { return }
            if action?.status != .executing && action?.status != .completed {
                coordinator.update(actionID) { $0.transition(to: .awaitingApproval) }
            }
            if let action, let envelope = try? await model.loadFollowUp(action.taskId), let preparation = envelope.preparation {
                coordinator.update(actionID) { $0.preparation = preparation }
            }
            await loadDestination()
            if startSelectedAction, let preferred, !Task.isCancelled {
                if contact != nil { resolve(preferred) } else { channel = preferred }
            }
        }
    }

    private func resumeSelectedChannel() {
        guard resumeAfterSelection else { return }
        resumeAfterSelection = false
        if let option = channel ?? (startSelectedAction ? preferred : nil) { resolve(option) }
    }
    private var availableChannels: [TaskActionChannel] {
        ActionNeededState.channels(hasPhone: !(contact?.phones.isEmpty ?? true), hasEmail: !(contact?.emails.isEmpty ?? true))
    }
    private var validManualDetails: Bool {
        TaskActionRecipient.isValid(name: manualName, phone: manualPhone, email: manualEmail)
    }
    private func loadDestination() async {
        guard let action, usable else { checking = false; return }
        checking = true; checkFailed = false; error = nil; contact = nil; businessDraft = nil; contacts = []; addresses = []
        defer { checking = false }
        // An explicit destination in the current title takes precedence over an old saved contact.
        if let recipient = DeterministicTaskActionDetector.explicitTaskRecipient(action.sourceTitle) {
            businessFlow = false; contact = .manual(recipient); businessDraft = action.preparation?.draft
            return
        }
        if let preparation = action.preparation {
            businessDraft = preparation.draft
            if TaskActionRecipient.isValid(name: preparation.company, phone: preparation.phone, email: preparation.email) {
                businessFlow = false
                contact = .manual(TaskActionRecipient(name: preparation.company, phone: preparation.phone, email: preparation.email))
                return
            }
        }
        if let recipient = action.manualRecipient { businessFlow = false; contact = .manual(recipient); return }
        // A person ("Call Asha") needs no business search: go straight to Contacts. Asking the agent first made a
        // personal task fail offline with "Couldn't check this task".
        if action.contactIdentifier == nil && (action.businessCandidateID != nil || !DeterministicTaskActionDetector.isPersonalName(action.contactName)) {
            do {
                let response = try await model.loadTaskAgent(taskID: action.taskId)
                guard !Task.isCancelled, usable else { return }
                businessRun = response.run
                businessFlow = action.businessCandidateID != nil || response.intent?.eligible == true || response.run != nil
                if businessFlow {
                    if let selected = response.run?.candidates.first(where: { $0.id == action.businessCandidateID }) {
                        contact = .business(selected); businessDraft = selected.draft
                    }
                    return
                }
            } catch { checkFailed = true; return }
        }
        businessFlow = false
        if let id = action.contactIdentifier, let cached = coordinator.resolvedContacts[id] { contact = cached; return }
        do {
            let matches = try await resolver.resolve(name: DeterministicTaskActionDetector.contactSearchName(action.contactName), identifier: action.contactIdentifier)
            guard !Task.isCancelled, usable else { return }
            if matches.count == 1 {
                contact = matches[0]; coordinator.remember(matches[0])
                coordinator.update(actionID) { $0.contactIdentifier = matches[0].id }
            } else { contacts = matches }
        } catch { self.error = lookupFailure(error) }
    }
    /// What went wrong finding the contact, so "Allow Nexdo to access Contacts" reaches someone who refused it.
    private func lookupFailure(_ error: Error) -> String {
        // Same three messages as Android (642a4ef).
        switch error as? TaskActionServiceError {
        case .contactsDenied: TaskActionServiceError.contactsDenied.localizedDescription
        case .noContact: "No contact selected. Choose a contact or enter details below."
        default: "Couldn’t look up this contact. Choose a contact or enter details below."
        }
    }

    private func title(_ channel: TaskActionChannel) -> String { switch channel { case .call: "Call"; case .message: "Message"; case .email: "Email" } }
    private func icon(_ channel: TaskActionChannel) -> String { switch channel { case .call: "phone"; case .message: "message"; case .email: "envelope" } }
    /// Every caller has a recipient already (channel buttons exist only for one, and the other callers check), so this
    /// only picks the address; the Contacts search it used to start when there was none could not be reached.
    private func resolve(_ option: TaskActionChannel) {
        guard usable, !busy else { return }
        if action?.status == .completed || action?.status == .executing {
            coordinator.update(actionID) { $0.transition(to: .awaitingApproval) }
        }
        channel = option; contacts = []; addresses = []; error = nil; receipt = nil
        if let contact { choose(contact) }
    }
    private func choose(_ value: ActionContact) {
        guard usable else { return }
        contact = value; contacts = []; error = nil; selectedAddress = nil
        if !businessFlow && value.id != "manual" && action?.manualRecipient == nil {
            coordinator.remember(value)
            coordinator.update(actionID) { $0.contactIdentifier = value.id }
        }
        guard channel != nil else { return }
        addresses = channel == .email ? value.emails : value.phones
        if addresses.isEmpty { error = (channel == .email ? TaskActionServiceError.noEmail : .noPhone).localizedDescription }
        else if addresses.count == 1 { prepare(addresses[0]) }
    }
    private func prepare(_ address: ActionContact.Address, nativeEmail: Bool = false) {
        guard usable, let channel, let action, let contact else { return }
        selectedAddress = address; addresses = []
        if channel == .call { confirmCall = true; return }
        if channel == .email && !nativeEmail {
            executeEmailTarget = ExecuteEmailTarget(taskID: action.taskId, recipient: address.value, name: contact.name)
            return
        }
        guard channel == .message ? MFMessageComposeViewController.canSendText() : emailService.canCompose else {
            error = TaskActionServiceError.unavailable.localizedDescription; return
        }
        // Approval is to open an editable composer, never to send automatically.
        guard coordinator.approveExecution(actionID) else { return }
        // If the title supplies a destination, do not reuse a draft prepared for a different address.
        let explicit = DeterministicTaskActionDetector.explicitTaskRecipient(action.sourceTitle)
        let matchingPreparation = explicit == nil || (channel == .email && action.preparation?.email.caseInsensitiveCompare(address.value) == .orderedSame)
        let purpose = matchingPreparation ? action.preparation?.purpose : nil
        let body = matchingPreparation ? (action.preparation?.draft ?? businessDraft) : nil
        composer = Composer(channel: channel, recipient: address.value, name: contact.name, context: purpose?.isEmpty == false ? purpose : action.context, body: body)
    }
    private func placeCall() {
        guard usable, let address = selectedAddress else { return }
        // Do not turn an extension, pause, or vanity number into a different number.
        guard address.value.allSatisfy({ "+0123456789 ()-.".contains($0) }) else {
            error = TaskActionServiceError.invalidPhone.localizedDescription; return
        }
        let number = address.value.filter { "+0123456789".contains($0) }
        guard !number.dropFirst().contains("+") else { error = TaskActionServiceError.invalidPhone.localizedDescription; return }
        guard number.filter(\.isNumber).count >= 3, let url = URL(string: "tel:" + number) else {
            error = TaskActionServiceError.invalidPhone.localizedDescription; return
        }
        guard coordinator.approveExecution(actionID) else { return }
        UIApplication.shared.open(url) { accepted in
            Task { @MainActor in
                if accepted { receipt = "Opened Phone. Nexdo can’t verify whether the call connected. Mark the task complete when you’re done." }
                else { coordinator.update(actionID) { $0.transition(to: .failed) }; error = "Phone couldn’t open this number." }
            }
        }
    }
    private func finishCompose(_ result: ActionComposeResult) {
        composer = nil
        switch result {
        case .submitted:
            coordinator.update(actionID) { $0.transition(to: .completed) }
            receipt = "Submitted to the messaging app. Delivery isn’t verified. You can mark the task complete when you’re done."
        case .cancelled, .saved:
            coordinator.update(actionID) { $0.transition(to: .awaitingApproval) }
            receipt = result == .saved ? "Draft saved. Nothing was sent." : "Cancelled. Nothing was sent."
        case .failed:
            coordinator.update(actionID) { $0.transition(to: .failed) }
            error = "The message couldn’t be submitted. Please try again."
        }
    }

    private func closeAction() {
        if isRoutedAction { coordinator.route = nil }
        dismiss()
    }
}


struct ExecuteEmailTarget: Identifiable {
    let id = UUID()
    let taskID: String
    let recipient: String
    let name: String
}
struct ExecuteEmailSnapshot: Decodable, Sendable {
    struct Provider: Decodable, Sendable { let provider: String; let configured: Bool }
    struct Account: Decodable, Sendable { let provider: String; let email: String; let connectionKey: String }
    let enabled: Bool
    let providers: [Provider]
    let accounts: [Account]
    let draft: ExecuteEmailDraft?
}
struct ExecuteEmailDraft: Decodable, Sendable {
    let id: String
    let revision: String
    let recipient: String
    let subject: String
    let body: String
    let status: String
}
private struct ExecuteEmailDraftResponse: Decodable, Sendable { let draft: ExecuteEmailDraft? }
private struct ExecuteEmailSendResponse: Decodable, Sendable { let draft: ExecuteEmailDraft?; let message: String }
private struct ExecuteEmailLink: Decodable, Sendable { let url: String }
private struct ExecuteEmailOK: Decodable, Sendable { let ok: Bool }
private struct ExecuteEmailGenerate: Encodable {
    let operation = "generate"
    struct Input: Encodable { let taskId: String; let recipient: String; let recipientName: String; let instructions: String }
    let input: Input
}
private struct ExecuteEmailSend: Encodable {
    let operation = "send"
    struct Input: Encodable {
        let taskId: String; let draftId: String; let revision: String; let provider: String; let connectionKey: String
        let sender: String; let recipient: String; let subject: String; let body: String
        let approved = true
    }
    let input: Input
}
@MainActor private final class ExecuteEmailOAuth: NSObject, ObservableObject, ASWebAuthenticationPresentationContextProviding {
    var session: ASWebAuthenticationSession?
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? ASPresentationAnchor()
    }
    func callback(_ url: URL) async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "nexdo") { callback, _ in
                guard let callback, callback.scheme == "nexdo", callback.host == "execute-email",
                      let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems,
                      items.first(where: { $0.name == "status" })?.value == "confirm",
                      let ticket = items.first(where: { $0.name == "ticket" })?.value else {
                    continuation.resume(throwing: APIError.server(400, "Email connection cancelled or expired.")); return
                }
                continuation.resume(returning: ticket)
            }
            self.session = session
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = true
            if !session.start() { continuation.resume(throwing: APIError.invalidResponse); self.session = nil }
        }
    }
}
private struct ExecuteEmailReview: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @StateObject private var oauth = ExecuteEmailOAuth()
    let target: ExecuteEmailTarget
    let onNative: () -> Void
    let onAccepted: () -> Void
    @State private var snapshot: ExecuteEmailSnapshot?
    @State private var draft: ExecuteEmailDraft?
    @State private var selected: String?
    @State private var instructions = ""
    @State private var subject = ""
    @State private var message = ""
    @State private var notice = ""
    @State private var busy = false
    @State private var confirming = false
    @State private var needsRefresh = false
    private var editable: Bool { !needsRefresh && (draft.map { ["READY","FAILED"].contains($0.status) } ?? true) }
    private var matches: Bool { draft?.recipient.caseInsensitiveCompare(target.recipient) == .orderedSame }
    private var sender: ExecuteEmailSnapshot.Account? { snapshot?.accounts.first { $0.provider == selected } }
    private var canSend: Bool { sender != nil && editable && matches && !subject.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && subject.count <= 160 && !message.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && message.count <= 10000 }
    private func providerName(_ provider: String) -> String { provider == "gmail" ? "Gmail" : "Outlook" }
    var body: some View {
        NavigationStack {
            Form {
                Section("Recipient") { Text(target.recipient).textSelection(.enabled) }
                if !notice.isEmpty { Text(notice).accessibilityIdentifier("executeEmail.notice") }
                if busy { ProgressView() }
                if let snapshot, snapshot.enabled {
                    Section("Send from") {
                        ForEach(snapshot.providers, id: \.provider) { provider in
                            if let account = snapshot.accounts.first(where: { $0.provider == provider.provider }) {
                                Button { selected = provider.provider } label: {
                                    HStack { Text(account.email); Spacer(); if selected == provider.provider { Image(systemName: "checkmark.circle.fill") } }
                                }
                                Button("Disconnect \(providerName(provider.provider))", role: .destructive) {
                                    run { let _: ExecuteEmailOK = try await model.executeEmailRequest(["operation":"disconnect","provider":provider.provider]); try await refresh() }
                                }
                            } else {
                                Button("Connect \(providerName(provider.provider))") { connect(provider.provider) }.disabled(!provider.configured)
                            }
                        }
                    }
                    if editable {
                        Section("AI draft") {
                            TextField("Optional writing instructions", text: $instructions, axis: .vertical)
                            Text("Generating shares task context and the selected recipient name with AI. No email is sent until you approve.").font(.footnote).foregroundStyle(.secondary)
                            Button(draft == nil ? "Generate AI draft" : "Regenerate AI draft") { generate() }.disabled(instructions.count > 2000)
                        }
                    }
                    if let draft {
                        Section("Review") {
                            Text(statusLabel(draft.status)).font(.footnote).foregroundStyle(.secondary)
                            if !matches { Text("Draft recipient differs. Generate a new draft for this recipient.").foregroundStyle(.secondary) }
                            TextField("Subject", text: $subject).disabled(!editable)
                            TextEditor(text: $message).frame(minHeight: 200).disabled(!editable)
                            Button("Approve & send") { confirming = true }.disabled(!canSend)
                                .accessibilityIdentifier("executeEmail.approve")
                        }
                    }
                } else if snapshot != nil { Text("Connected sending is not enabled on this server.").foregroundStyle(.secondary) }
                Section {
                    Button("Refresh status") { run { try await refresh() } }
                    if needsRefresh { Text("Refresh status before another review or send.") }
                    if snapshot != nil && draft == nil && !needsRefresh { Button("Use device mail app instead") { onNative() } }
                }
            }
            .disabled(busy)
            .navigationTitle("AI Email Execute").navigationBarTitleDisplayMode(.inline)
            .tint(.nexdoReadableIndigo)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() }.disabled(busy) } }
            .confirmationDialog("Approve and send email?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Send") { send() }
                Button("Cancel", role: .cancel) {}
            } message: { Text("From: \(sender?.email ?? "")\nTo: \(target.recipient)\nSubject: \(subject)") }
        }
        .interactiveDismissDisabled(busy)
        .task { run { try await refresh() } }
    }
    private func statusLabel(_ status: String) -> String {
        switch status {
        case "ACCEPTED": "Accepted by email provider. Delivery not verified."
        case "SENDING", "UNCERTAIN": "Submission unverified. Check Sent mail before any retry."
        case "FAILED": "Not submitted."
        default: "Ready for review."
        }
    }
    private func install(_ value: ExecuteEmailDraft?) { draft = value; subject = value?.subject ?? ""; message = value?.body ?? "" }
    private func refresh() async throws {
        let value = try await model.executeEmailSnapshot(target.taskID)
        snapshot = value; install(value.draft); needsRefresh = false
        if !value.accounts.contains(where: { $0.provider == selected }) { selected = value.accounts.first?.provider }
    }
    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true; notice = ""
        Task { defer { busy = false }; do { try await work() } catch { notice = error.localizedDescription } }
    }
    private func connect(_ provider: String) {
        run {
            let link: ExecuteEmailLink = try await model.executeEmailRequest(["operation":"connect","provider":provider])
            guard let url = URL(string: link.url) else { throw APIError.invalidResponse }
            defer { oauth.session = nil }
            let ticket = try await oauth.callback(url)
            let _: ExecuteEmailOK = try await model.executeEmailRequest(["operation":"confirm","ticket":ticket])
            try await refresh(); selected = provider
        }
    }
    private func generate() {
        run {
            let request = ExecuteEmailGenerate(input: .init(taskId: target.taskID, recipient: target.recipient, recipientName: target.name, instructions: instructions))
            let result: ExecuteEmailDraftResponse = try await model.executeEmailRequest(request)
            install(result.draft)
        }
    }
    private func send() {
        guard canSend, let draft, let account = sender else { return }
        let input = ExecuteEmailSend(input: .init(taskId: target.taskID, draftId: draft.id, revision: draft.revision, provider: account.provider, connectionKey: account.connectionKey, sender: account.email, recipient: draft.recipient, subject: subject, body: message))
        run {
            needsRefresh = true
            do {
                let result: ExecuteEmailSendResponse = try await model.executeEmailRequest(input)
                install(result.draft); needsRefresh = false; notice = result.message
                if result.draft?.status == "ACCEPTED" { onAccepted() }
            } catch {
                try? await refresh()
                notice = "Send result unavailable. Check the latest status and Sent mail before reviewing another attempt."
            }
        }
    }
}

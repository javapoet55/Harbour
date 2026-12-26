import AVFoundation
import SwiftUI

// Scope the registration to its owner. This nonisolated token also tears down
// safely when the last reference to a main-actor player is released off-main.
final class VolumeObservation {
    private let token: NSObjectProtocol
    @MainActor init(_ handler: @escaping @Sendable (Notification) -> Void) {
        token = NotificationCenter.default.addObserver(forName: AppVoice.volumeDidChange, object: nil,
                                                        queue: .main, using: handler)
    }
    deinit { NotificationCenter.default.removeObserver(token) }
}

@MainActor
final class VoicePlayback: NSObject, ObservableObject, AVAudioPlayerDelegate {
    @Published private(set) var isPlaying = false
    @Published private(set) var error: String?
    private var ownsAudioSession = false
    var requestEchoControl = false
    private(set) var monitoring = false

    // Transfer the live session to dictation without losing the first words.
    func interruptKeepingInput() {
        guard monitoring else { return }
        ownsAudioSession = false
        stop()
    }

    private func activateEchoControl(_ session: AVAudioSession) -> Bool {
        guard #available(iOS 18.2, *), requestEchoControl,
              session.currentRoute.outputs.first?.portType == .builtInSpeaker,
              session.isEchoCancelledInputAvailable else { return false }
        do {
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
            try session.setPrefersEchoCancelledInput(true)
            try session.setActive(true)
            if session.isEchoCancelledInputEnabled,
               session.currentRoute.inputs.first?.portType == .builtInMic,
               session.currentRoute.outputs.first?.portType == .builtInSpeaker { return true }
        } catch { /* Conventional playback remains available. */ }
        try? session.setActive(false)
        return false
    }
    private var player: AVAudioPlayer?
    private var completion: ((Bool) -> Void)?
    private var voiceVolumeObserver: VolumeObservation?

    override init() {
        super.init()
        voiceVolumeObserver = VolumeObservation { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.player?.volume = Float(AppVoice.volume)
            }
        }
    }

    func play(_ data: Data, onComplete: ((Bool) -> Void)? = nil) {
        stop()
        completion = onComplete
        do {
            let session = AVAudioSession.sharedInstance()
            monitoring = activateEchoControl(session)
            requestEchoControl = false
            if !monitoring {
                try session.setCategory(.playback, mode: .spokenAudio)
                try session.setActive(true)
            }
            ownsAudioSession = true
            let next = try AVAudioPlayer(data: data)
            next.delegate = self
            next.volume = Float(AppVoice.volume)
            guard next.prepareToPlay(), next.play() else { throw APIError.invalidResponse }
            player = next; isPlaying = true; error = nil
        }
        catch {
            // Swift's implicit catch binding is named `error`; qualify the
            // published property so the compiler does not treat this as an
            // assignment to the caught Error value.
            self.error = "Nexdo could not play the voice response."
            isPlaying = false
            releaseAudioSession()
            let callback = completion; completion = nil; callback?(false)
        }
    }
    /// Time left in the reply being played; nil when nothing is playing, including while a call has paused it.
    var remaining: TimeInterval? { player.flatMap { $0.isPlaying ? max(0, $0.duration - $0.currentTime) : nil } }
    func stop() { completion = nil; player?.delegate = nil; player?.stop(); player = nil; isPlaying = false; error = nil; releaseAudioSession() }
    private func releaseAudioSession() {
        // An idle playback object must not deactivate a live WebRTC microphone.
        monitoring = false
        guard ownsAudioSession else { return }
        ownsAudioSession = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        let identity = ObjectIdentifier(player)
        Task { @MainActor in
            guard let current = self.player, ObjectIdentifier(current) == identity else { return }
            let callback = self.completion
            self.stop()
            if !flag { self.error = "Voice playback was interrupted. You can retry the voice reply." }
            callback?(flag)
        }
    }
}

import Foundation
import SwiftUI

// A single main-actor test drives each callback, including late results after cancellation.
private final class Mic: TaskSpeechInput, @unchecked Sendable {
    var permitted = true
    var receive: (@MainActor @Sendable (TaskSpeechEvent) -> Void)?
    var starts = 0
    var ends = 0
    func authorize() async -> Bool { permitted }
    func begin(preferPhone: Bool, shortAnswer: Bool, _ receive: @escaping @MainActor @Sendable (TaskSpeechEvent) -> Void) {
        starts += 1
        self.receive = receive
    }
    func endAudio() { ends += 1 }
    func cancel() { receive = nil }
}

@main struct ShoppingVoiceChecks {
    @MainActor static func main() async throws {
        let mic = Mic()
        let voice = ShoppingVoice(input: mic)
        var charges = [Int]()
        func start(_ remaining: Int = 6000) async {
            await voice.start(microphone: { true }, allowance: { remaining }, record: { _, seconds in charges.append(seconds) })
        }
        voice.text = "rice"
        await voice.start(microphone: { false }, allowance: { fatalError() }, record: { _,_ in fatalError() })
        precondition(voice.error != nil && mic.starts == 0)
        mic.permitted = false
        await start()
        precondition(voice.error != nil && mic.starts == 0)
        mic.permitted = true
        await start(0)
        precondition(voice.error != nil && mic.starts == 0)
        await voice.start(microphone: { true }, allowance: { throw CancellationError() }, record: { _,_ in fatalError() })
        precondition(voice.error != nil && mic.starts == 0)
        await voice.start(microphone: { voice.sceneChanged(to: .background); return true },
                          allowance: { fatalError() }, record: { _,_ in fatalError() })
        precondition(!voice.connecting && mic.starts == 0)
        await start()
        let first = mic.receive!
        first(.ready(input: "phone"))
        first(.words("six", final: false))
        first(.words("six bananas", final: false))
        first(.speechEnded)
        precondition(mic.ends == 1)
        first(.words("six bananas", final: true))
        first(.words("duplicate", final: true))
        precondition(voice.text == "rice; six bananas" && mic.starts == 2)
        let next = mic.receive!
        next(.ready(input: "phone"))
        next(.words("one gallon", final: false))
        voice.finish()
        precondition(voice.finishing && mic.ends == 2)
        next(.words("one gallon of milk", final: true))
        voice.close()
        precondition(voice.text == "rice; six bananas; one gallon of milk" && charges.count == 1)
        precondition(!voice.listening && !voice.finishing)
        voice.text = "two pears"
        await start()
        mic.receive?(.ready(input: "phone"))
        let late = mic.receive!
        voice.sceneChanged(to: .background)
        late(.words("lost", final: true))
        precondition(voice.text == "two pears" && charges.count == 2 && !voice.listening)
        await start(1)
        mic.receive?(.ready(input: "phone"))
        try await Task.sleep(for: .milliseconds(1200))
        precondition(voice.finishing)
        mic.receive?(.words("eggs", final: true))
        precondition(charges.last == 1 && voice.text == "two pears; eggs" && voice.error != nil)
        print("Shopping dictation checks passed")
    }
}

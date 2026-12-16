import ExpoModulesCore
import AVFoundation

public class NexdoReaderModule: Module {
  private var active: [String: AVSpeechSynthesizer] = [:]
  public func definition() -> ModuleDefinition {
    Name("NexdoReader")
    AsyncFunction("voices") { () -> [[String: String]] in
      AVSpeechSynthesisVoice.speechVoices().sorted { $0.quality.rawValue > $1.quality.rawValue }.map {
        ["id": $0.identifier, "name": $0.name, "lang": $0.language]
      }
    }
    AsyncFunction("render") { (text: String, voice: String, promise: Promise) in
      guard let chosen = AVSpeechSynthesisVoice(identifier: voice) else {
        promise.reject("VOICE", "Install a device voice first.")
        return
      }
      let id = UUID().uuidString
      let url = FileManager.default.temporaryDirectory.appendingPathComponent("nexdo-"+id+".caf")
      let synth = AVSpeechSynthesizer()
      self.active[id] = synth
      let utterance = AVSpeechUtterance(string: text)
      utterance.voice = chosen
      var file: AVAudioFile?
      var ended = false
      synth.write(utterance) { buffer in
        guard !ended, let pcm = buffer as? AVAudioPCMBuffer else { return }
        do {
          if pcm.frameLength > 0 {
            if file == nil { file = try AVAudioFile(forWriting: url, settings: pcm.format.settings) }
            try file?.write(from: pcm)
            return
          }
          ended = true
          let ready = file != nil
          file = nil
          if ready { promise.resolve(url.absoluteString) }
          else { promise.reject("EMPTY", "Try a different voice.") }
        } catch {
          ended = true
          file = nil
          try? FileManager.default.removeItem(at: url)
          promise.reject("WRITE", "Could not render device speech.")
        }
        DispatchQueue.main.async { self.active.removeValue(forKey: id) }
      }
    }.runOnQueue(.main)
  }
}

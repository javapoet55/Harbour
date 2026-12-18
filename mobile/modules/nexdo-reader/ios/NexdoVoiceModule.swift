import ExpoModulesCore
import AVFoundation
import Speech

public class NexdoVoiceModule: Module {
  private var engine: AVAudioEngine?
  private var recognizer: SFSpeechRecognizer?
  private var task: SFSpeechRecognitionTask?
  private var pending: Promise?
  private var silence: DispatchWorkItem?
  private var generation = 0

  public func definition() -> ModuleDefinition {
    Name("NexdoVoice")
    AsyncFunction("listen") { (promise: Promise) in
      self.finish("")
      self.pending = promise
      let id = self.generation
      SFSpeechRecognizer.requestAuthorization { status in
        DispatchQueue.main.async {
          guard id == self.generation else { return }
          guard status == .authorized else {
            self.finish(nil)
            return
          }
          self.capture(id)
        }
      }
    }.runOnQueue(.main)
    AsyncFunction("stop") { self.finish("") }.runOnQueue(.main)
    OnDestroy { DispatchQueue.main.async { self.finish("") } }
  }

  private func capture(_ id: Int) {
    guard let local = SFSpeechRecognizer(locale: Locale(identifier: "en-US")),
          local.supportsOnDeviceRecognition, local.isAvailable,
          AVAudioSession.sharedInstance().recordPermission == .granted else {
      finish(nil)
      return
    }
    recognizer = local
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = true
    let audio = AVAudioEngine()
    do {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker])
      try session.setActive(true)
      let input = audio.inputNode
      let format = input.outputFormat(forBus: 0)
      guard format.sampleRate > 0, format.channelCount > 0 else {
        try? session.setActive(false)
        finish(nil)
        return
      }
      input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
        request.append(buffer)
      }
      engine = audio
      try audio.start()
      task = local.recognitionTask(with: request) { result, error in
        DispatchQueue.main.async {
          guard id == self.generation else { return }
          guard error == nil, let result else {
            self.finish(nil)
            return
          }
          self.silence?.cancel()
          if result.isFinal {
            self.finish(result.bestTranscription.formattedString)
          } else {
            let end = DispatchWorkItem {
              if id == self.generation { request.endAudio(); audio.stop() }
            }
            self.silence = end
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.4, execute: end)
          }
        }
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
        if self?.generation == id { self?.finish("") }
      }
    } catch { finish(nil) }
  }

  private func finish(_ text: String?) {
    generation += 1
    silence?.cancel()
    silence = nil
    if let engine {
      engine.stop()
      engine.inputNode.removeTap(onBus: 0)
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
    engine = nil
    task?.cancel()
    task = nil
    recognizer = nil
    if let text { pending?.resolve(text) }
    else { pending?.reject("VOICE", "Check speech permission and on-device English recognition.") }
    pending = nil
  }
}

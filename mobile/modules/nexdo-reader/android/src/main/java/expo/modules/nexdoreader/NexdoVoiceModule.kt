package expo.modules.nexdoreader

import android.content.Intent
import android.content.Context
import android.media.AudioManager
import android.media.AudioDeviceInfo
import android.os.*
import android.speech.*
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class NexdoVoiceModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var active: SpeechRecognizer? = null
  private var pending: Promise? = null
  private var previousMode: Int? = null
  private fun manager() = appContext.reactContext?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
  private fun routes(): List<AudioDeviceInfo> = if (Build.VERSION.SDK_INT >= 31) manager()?.availableCommunicationDevices.orEmpty() else emptyList()
  private fun routeName(device: AudioDeviceInfo): String = when(device.type) {
    AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET -> "Bluetooth: ${device.productName}"
    AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_USB_HEADSET -> "Headset: ${device.productName}"
    AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "Phone earpiece"
    AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "Phone speaker"
    else -> "${device.productName} (${device.id})"
  }
  private fun releaseRoute() {
    if (Build.VERSION.SDK_INT >= 31) try {
      val audio = manager() ?: return
      previousMode?.let { audio.clearCommunicationDevice(); audio.mode = it }
    } catch (_: Exception) {} finally { previousMode = null }
  }

  private fun finish(text: String?) {
    val old = active
    active = null
    old?.destroy()
    if (text == null) pending?.reject("VOICE", "Check microphone and on-device English recognition.", null)
    else pending?.resolve(text)
    pending = null
  }

  override fun definition() = ModuleDefinition {
    Name("NexdoVoice")
    AsyncFunction("stop") { main.post { finish("") }; Unit }
    AsyncFunction("inputs") { promise: Promise ->
      main.post { try { promise.resolve(routes().map { routeName(it) }.distinct()) } catch (_: Exception) { promise.resolve(emptyList<String>()) } }
      Unit
    }
    AsyncFunction("selectInput") { name: String, promise: Promise ->
      main.post {
        try {
          if (Build.VERSION.SDK_INT < 31) { promise.resolve(false); return@post }
          val audio = manager() ?: run { promise.resolve(false); return@post }
          val device = routes().firstOrNull { routeName(it) == name } ?: run { promise.resolve(false); return@post }
          if (previousMode == null) previousMode = audio.mode
          audio.mode = AudioManager.MODE_IN_COMMUNICATION
          val ok = audio.setCommunicationDevice(device)
          if (!ok) releaseRoute()
          promise.resolve(ok)
        } catch (_: Exception) { releaseRoute(); promise.resolve(false) }
      }
      Unit
    }
    AsyncFunction("releaseInput") { main.post { releaseRoute() }; Unit }
    OnDestroy { main.post { finish(""); releaseRoute() } }
    AsyncFunction("listen") { promise: Promise ->
      main.post {
        finish("")
        pending = promise
        try {
          val context = appContext.reactContext
          if (context == null || Build.VERSION.SDK_INT < 31 ||
              !SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) {
            finish(null)
            return@post
          }
          val local = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
          active = local
          local.setRecognitionListener(object : RecognitionListener {
            override fun onResults(results: Bundle?) {
              if (active === local) finish(results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull())
            }
            override fun onError(error: Int) {
              if (active === local) finish(if (error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT || error == SpeechRecognizer.ERROR_NO_MATCH) "" else null)
            }
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onPartialResults(partialResults: Bundle?) {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
          })
          local.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-US")
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
          })
          main.postDelayed({ if (active === local) finish("") }, 30000)
        } catch (_: Exception) { finish(null) }
      }
      Unit
    }
  }
}

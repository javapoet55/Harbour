package expo.modules.nexdoreader

import android.content.Intent
import android.os.*
import android.speech.*
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class NexdoVoiceModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var active: SpeechRecognizer? = null
  private var pending: Promise? = null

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
    OnDestroy { main.post { finish("") } }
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
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L)
          })
          main.postDelayed({ if (active === local) finish("") }, 30000)
        } catch (_: Exception) { finish(null) }
      }
      Unit
    }
  }
}

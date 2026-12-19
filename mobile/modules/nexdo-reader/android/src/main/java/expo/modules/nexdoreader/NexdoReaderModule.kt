package expo.modules.nexdoreader

import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.net.Uri
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

class NexdoReaderModule : Module() {
  private var engine: TextToSpeech? = null
  private val jobs = ConcurrentHashMap<String, Pair<File, Promise>>()
  private fun finish(id: String, ok: Boolean) {
    val (file, promise) = jobs.remove(id) ?: return
    if (ok && file.length() > 44) promise.resolve(Uri.fromFile(file).toString())
    else {
      file.delete()
      promise.reject("SPEECH", "Try a different downloaded voice.", null)
    }
  }
  override fun definition() = ModuleDefinition {
    Name("NexdoReader")
    AsyncFunction("voices") { promise: Promise ->
      val context = appContext.reactContext ?: throw IllegalStateException("Missing app context")
      fun list(tts: TextToSpeech) {
        promise.resolve(tts.voices.orEmpty().filter { !it.isNetworkConnectionRequired }
          .sortedByDescending { it.quality }.map {
            mapOf("id" to it.name, "name" to it.name, "lang" to it.locale.toLanguageTag())
          })
      }
      val existing = engine
      if (existing != null) list(existing)
      else {
        engine = TextToSpeech(context.applicationContext) { status ->
          val tts = engine
          if (status != TextToSpeech.SUCCESS || tts == null) {
            promise.reject("INIT", "Install an offline text-to-speech engine.", null)
          } else {
            tts.setOnUtteranceProgressListener(object: UtteranceProgressListener() {
              override fun onStart(id: String) {}
              override fun onDone(id: String) = finish(id,true)
              override fun onError(id: String) = finish(id,false)
              override fun onStop(id: String, interrupted: Boolean) = finish(id,false)
            })
            list(tts)
          }
        }
      }
    }
    AsyncFunction("render") { text: String, voice: String, promise: Promise ->
      val tts = engine ?: throw IllegalStateException("Voice engine unavailable")
      val selected = tts.voices.first { it.name == voice && !it.isNetworkConnectionRequired }
      val id = UUID.randomUUID().toString()
      val file = File.createTempFile("nexdo-", ".wav", appContext.reactContext!!.cacheDir)
      jobs[id] = Pair(file,promise)
      if (tts.setVoice(selected) != TextToSpeech.SUCCESS ||
          tts.synthesizeToFile(text,android.os.Bundle(),file,id) != TextToSpeech.SUCCESS) finish(id,false)
    }
    OnDestroy {
      engine?.stop()
      engine?.shutdown()
      engine = null
      jobs.keys.forEach { finish(it,false) }
    }
  }
}

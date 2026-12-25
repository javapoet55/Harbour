package expo.modules.nexdoreader

import android.graphics.BitmapFactory
import android.util.Base64
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.label.ImageLabeling
import com.google.mlkit.vision.label.defaults.ImageLabelerOptions
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Only locally extracted labels and text leave this native module. No network or media upload. */
class NexdoPhotoModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NexdoPhoto")
    AsyncFunction("observations") { jpeg: String, promise: Promise ->
      try {
        require(jpeg.length in 4..92000)
        val bytes = Base64.decode(jpeg, Base64.DEFAULT)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        require(bounds.outWidth in 1..1024 && bounds.outHeight in 1..1024)
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
          ?: throw IllegalArgumentException("Invalid photo")
        val image = InputImage.fromBitmap(bitmap, 0)
        val labeler = ImageLabeling.getClient(ImageLabelerOptions.Builder().setConfidenceThreshold(0.45f).build())
        val reader = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
        labeler.process(image).addOnCompleteListener { labelResult ->
          val labels = if (labelResult.isSuccessful) labelResult.result
            .sortedByDescending { it.confidence }.take(6).map { it.text } else emptyList()
          labeler.close()
          reader.process(image).addOnCompleteListener { textResult ->
            try {
              val lines = if (textResult.isSuccessful) textResult.result.textBlocks
                .flatMap { it.lines }.sortedByDescending { it.boundingBox?.height() ?: 0 }
                .map { it.text }.distinct().take(64) else emptyList()
              promise.resolve(mapOf("labels" to labels, "text" to lines))
            } finally {
              reader.close()
              bitmap.recycle()
            }
          }
        }
      } catch (_: Exception) {
        promise.reject("PHOTO", "Could not read that photo. Try a closer photo or enter details manually.", null)
      }
      Unit
    }
  }
}

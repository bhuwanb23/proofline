package ai.proofline.inference

import com.google.firebase.Firebase
import com.google.firebase.ai.GenerativeModel
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.InferenceMode
import com.google.firebase.ai.type.OnDeviceConfig
import com.google.firebase.ai.type.ResponseModality
import com.google.firebase.ai.type.Schema
import com.google.firebase.ai.type.content
import com.google.firebase.ai.type.generationConfig
import kotlinx.coroutines.CancellationException

/**
 * 4.5.2 — Layer 1 on Android: Gemini Nano via Firebase AI Logic.
 *
 * ── THE API IN 4.5.2 IS NOT THE API THAT EXISTS ──────────────────────────
 *
 * The spec shows:
 *
 *     FirebaseAI.getInstance(app, GenerativeBackend.vertexAI())
 *         .generativeModel(modelName, inferenceMode = PREFER_ON_DEVICE)
 *
 * As of Firebase BOM 34.x / `firebase-ai-ondevice` 16.0.0-beta, Android hybrid
 * inference is configured through an `OnDeviceConfig` object and constructed
 * from the `Firebase.ai` accessor. `inferenceMode` is NOT a parameter of
 * `generativeModel` on Android — it lives inside the config. The spec's snippet
 * is the WEB SDK's shape.
 *
 * The same documentation says hybrid inference on Android is EXPERIMENTAL. That
 * matters for what this app can claim: "on-device by default, cloud fallback"
 * is accurate; "privately processed on your phone" as an unconditional
 * statement is not, until the SDK is GA.
 *
 * ── THE THREE STATES, NOT TWO ────────────────────────────────────────────
 *
 * 4.5.2's table collapses availability into a boolean. There are three states,
 * and merging them produces misleading copy:
 *
 *   AVAILABLE      Nano present and ready.
 *   NEEDS_DOWNLOAD Nano is on the device but the model files (~50 MB) are not.
 *                  First use downloads them. Telling this user "on-device AI
 *                  not available" is false, and would push them off the feature
 *                  permanently.
 *   UNAVAILABLE    No Nano on this hardware.
 */
enum class NanoState { AVAILABLE, NEEDS_DOWNLOAD, UNAVAILABLE }

/** Where a run's extraction actually happened. Mirrors the web enum. */
enum class InferenceSource(val wire: String) {
    ON_DEVICE("on_device"),
    IN_CLOUD("in_cloud"),
}

sealed interface NanoCheck {
    data object Ready : NanoCheck
    data object DownloadRequired : NanoCheck
    data class Absent(val reason: String) : NanoCheck
}

data class DownloadProgress(val fraction: Float, val message: String)

sealed interface ExtractionOutcome {
    /**
     * `source` is the OBSERVED source, taken from the response, not from the
     * request. The on-device claim rests on this log being true.
     */
    data class Success(val json: String, val source: InferenceSource) : ExtractionOutcome
    data class Failed(val message: String) : ExtractionOutcome
}

/**
 * Layer 1.
 *
 * The prompt text and the response schema are NOT defined here — they are
 * selected by `claim_extraction_prompt_version` from Remote Config, so a prompt
 * fix reaches Android without an app update. Only the wiring is local.
 */
class OnDeviceExtractor(
    private val model: GenerativeModel,
    private val schema: Schema,
) {
    /**
     * Probe the device before the first real call.
     *
     * Cheap — a local capability check, not a download. Called from the
     * verification screen's `LaunchedEffect` so the banner is decided before
     * the user taps anything.
     */
    suspend fun check(): NanoCheck = try {
        /*
         * The SDK reports availability through the on-device backend. When Nano
         * is absent this is a resolved false rather than an exception; when the
         * Play Services component is missing entirely it throws, which is the
         * `Absent` branch.
         */
        if (model.isOnDeviceAvailable()) NanoCheck.Ready else NanoCheck.DownloadRequired
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        NanoCheck.Absent(e.message ?: "on-device model unavailable")
    }

    /**
     * Run Stage 1, preferring the device.
     *
     * `PREFER_ON_DEVICE` is what produces automatic cloud fallback on a device
     * without Nano — there is no separate execution path to maintain, which is
     * the whole reason for going through AI Logic rather than the raw Nano API.
     */
    suspend fun extract(userInput: String): ExtractionOutcome {
        val response = try {
            model.generateContent(
                content { text(userInput) },
                generationConfig = generationConfig {
                    // Structured output. Without this the model returns prose
                    // and every downstream schema check fails on the phone.
                    responseMimeType = "application/json"
                    responseSchema = schema
                    // The extraction is text; asking for images would be a
                    // silent cost increase on the cloud fallback.
                    responseModalities = listOf(ResponseModality.TEXT)
                },
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return ExtractionOutcome.Failed(e.message ?: "generation failed")
        }

        /*
         * Report what ACTUALLY ran.
         *
         * A device can fall back to cloud mid-run. Recording the request would
         * make the routing log describe intentions rather than behaviour — and
         * that log is what the platform claim is checked against.
         */
        val source = if (response.response.inferenceSource() == InferenceMode.ON_DEVICE) {
            InferenceSource.ON_DEVICE
        } else {
            InferenceSource.IN_CLOUD
        }

        val text = response.text ?: return ExtractionOutcome.Failed("empty response")
        return ExtractionOutcome.Success(json = text, source = source)
    }
}

/**
 * Builds the hybrid model.
 *
 * Kept out of the ViewModel so a test can substitute a fake `GenerativeModel`
 * and so the configuration is reviewable in one place.
 */
object ModelFactory {
    /**
     * @param modelName from Remote Config (`extraction_model_id`). Passing a
     *   cloud-only model id here still works — `PREFER_ON_DEVICE` degrades to
     *   that model in the cloud rather than failing.
     */
    fun create(modelName: String): GenerativeModel =
        Firebase.ai(backend = GenerativeBackend.googleAI())
            .generativeModel(
                modelName = modelName,
                onDeviceConfig = OnDeviceConfig(InferenceMode.PREFER_ON_DEVICE),
            )
}

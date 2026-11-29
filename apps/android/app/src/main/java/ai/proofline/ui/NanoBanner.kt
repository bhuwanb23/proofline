package ai.proofline.ui

import ai.proofline.inference.NanoState
import ai.proofline.inference.DownloadProgress
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

/**
 * 4.5.2 — the on-device availability banner.
 *
 * ── THE COPY MATTERS MORE THAN THE LAYOUT ────────────────────────────────
 *
 * 4.5.2 specifies the unavailable text exactly:
 *
 *   "On-device AI not available on this device. All processing will use cloud."
 *
 * Kept verbatim for the UNAVAILABLE state, because it is the sentence a user
 * needs if they picked Proofline for its privacy story and their phone cannot
 * deliver it. Softening it would be the dishonest direction.
 *
 * The other two states need different words, and using the same banner for
 * them would be wrong: a device that CAN run Nano but has not downloaded it yet
 * is not "not available", and telling its owner so would strand the feature
 * behind a message that sounds permanent.
 */
@Composable
fun NanoBanner(
    state: NanoState,
    downloadProgress: DownloadProgress? = null,
    onDownload: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    when (state) {
        NanoState.AVAILABLE -> Unit // nothing to say; silence is the correct UI

        NanoState.UNAVAILABLE -> BannerSurface(modifier) {
            Text(
                text = "On-device AI not available on this device. All processing will use cloud.",
                style = MaterialTheme.typography.bodyMedium,
            )
            /*
             * Named for a screen reader as one sentence. Without this the
             * content description is the concatenation of two Text nodes and
             * TalkBack reads "On-device AI not available on this device... All
             * processing will use cloud" as two separate announcements.
             */
            Modifier.semantics {
                contentDescription =
                    "On-device AI not available on this device. All processing will use cloud."
            }
        }

        NanoState.NEEDS_DOWNLOAD -> BannerSurface(modifier) {
            if (downloadProgress == null) {
                Text(
                    text = "On-device AI is available on this device. " +
                        "Download the model (about 50 MB) to keep your code on the phone.",
                    style = MaterialTheme.typography.bodyMedium,
                )
                TextButton(onClick = onDownload) { Text("Download model") }
            } else {
                /*
                 * A percentage rather than an indeterminate spinner: the web
                 * app shows `initializeDeviceModel(progress)` the same way, and
                 * a download over a mobile connection with no estimate is the
                 * kind of thing users cancel.
                 */
                Text(
                    text = downloadProgress.message,
                    style = MaterialTheme.typography.bodyMedium,
                )
                LinearProgressIndicator(
                    progress = { downloadProgress.fraction },
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 8.dp),
                )
            }
        }
    }
}

@Composable
private fun BannerSurface(modifier: Modifier, content: @Composable () -> Unit) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surfaceVariant,
        tonalElevation = 2.dp,
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            content()
        }
    }
}

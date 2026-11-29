package ai.proofline.ui

import ai.proofline.data.ClaimDoc
import ai.proofline.inference.ExtractionOutcome
import ai.proofline.inference.InferenceSource
import ai.proofline.inference.NanoCheck
import ai.proofline.inference.NanoState
import ai.proofline.inference.OnDeviceExtractor
import ai.proofline.parser.EvidenceParser
import ai.proofline.parser.ParsedEvidence
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * 4.5.2 — the three-layer pipeline on Android.
 *
 * Layer order matches the web app exactly:
 *
 *   1. probe Layer 1 availability        before the user commits to a run
 *   2. Layer 2 parse the pasted evidence deterministic, microseconds
 *   3. Layer 1/3 Stage 1 extraction      on device, automatic cloud fallback
 *   4. Layer 3 Stage 2 judgement         always cloud
 *
 * Stage 2 is never on-device on any platform: it needs the full diff and it
 * produces the verdict of record, so it runs as the Cloud Function and every
 * client gets the same answer for the same handoff.
 *
 * ── WHY THE VERIFY CLICK IS A SUSPENSION POINT AND NOT A CALLBACK ────────
 *
 * `onVerifyInCloud` is a suspend function invoked from the composable's own
 * scope. The alternative — an `onClick` that fires a callback into a ViewModel —
 * would make cancellation on navigation the ViewModel's problem, and on Android
 * a user backing out mid-verification is the common case, not the edge case.
 * The scope ties the run to the composition: leaving cancels it.
 */
@Composable
fun VerifyScreen(
    extractorProvider: () -> OnDeviceExtractor?,
    onVerifyInCloud: suspend (diff: String, tests: String, evidence: ParsedEvidence?) -> List<ClaimDoc>,
) {
    var diff by remember { mutableStateOf("") }
    var tests by remember { mutableStateOf("") }
    var nanoState by remember { mutableStateOf(NanoState.UNAVAILABLE) }
    var source by remember { mutableStateOf<InferenceSource?>(null) }
    var claims by remember { mutableStateOf<List<ClaimDoc>>(emptyList()) }
    var running by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    val scope = rememberCoroutineScope()

    // Probe on first composition so the banner is decided before the user has
    // typed anything. Checking after the tap would make the banner appear as a
    // surprise in the middle of a run.
    LaunchedEffect(Unit) {
        val extractor = extractorProvider()
        nanoState = if (extractor == null) {
            NanoState.UNAVAILABLE
        } else {
            when (extractor.check()) {
                NanoCheck.Ready -> NanoState.AVAILABLE
                NanoCheck.DownloadRequired -> NanoState.NEEDS_DOWNLOAD
                is NanoCheck.Absent -> NanoState.UNAVAILABLE
            }
        }
    }

    Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
        NanoBanner(state = nanoState)

        /*
         * Layer 2 status, stated plainly when degraded.
         *
         * This is the difference between "we have no counts" and "the counts are
         * zero" — the same distinction the web app makes when its WASM module
         * fails to load. A silent fallback would make a deterministic verdict
         * look like a model guess.
         */
        if (!EvidenceParser.isAvailable) {
            Text(
                text = EvidenceParser.loadError ?: "Evidence parsing unavailable.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(top = 8.dp),
            )
        }

        OutlinedTextField(
            value = diff,
            onValueChange = { diff = it },
            label = { Text("Paste your diff") },
            modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
            minLines = 4,
        )
        OutlinedTextField(
            value = tests,
            onValueChange = { tests = it },
            label = { Text("Paste test output (optional)") },
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
            minLines = 3,
        )

        Button(
            enabled = !running && diff.isNotBlank(),
            onClick = {
                running = true
                error = null
                claims = emptyList()
                source = null

                scope.launch {
                    try {
                        // ── Layer 2 ────────────────────────────────────────
                        val evidence = EvidenceParser.parse(diff, tests)

                        // ── Layer 1 (or 3 on fallback) ────────────────────
                        val extractor = extractorProvider()
                        if (extractor == null) {
                            error = "No extraction model is configured."
                            return@launch
                        }
                        when (val outcome = extractor.extract("", diff)) {
                            is ExtractionOutcome.Failed -> {
                                error = outcome.message
                                return@launch
                            }
                            is ExtractionOutcome.Success -> source = outcome.source
                        }

                        // ── Layer 3 Stage 2 ───────────────────────────────
                        // The parsed evidence goes WITH the request so the
                        // Function judges the same counts this device saw, not a
                        // re-parse that could differ if the parsers drift.
                        claims = onVerifyInCloud(diff, tests, evidence)
                    } catch (e: CancellationException) {
                        throw e // leaving the screen is not an error
                    } catch (e: Exception) {
                        error = e.message ?: "Verification failed."
                    } finally {
                        running = false
                    }
                }
            },
            modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
        ) { Text(if (running) "Verifying…" else "Verify") }

        if (running) {
            CircularProgressIndicator(modifier = Modifier.padding(top = 16.dp))
        }
        error?.let {
            Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 8.dp))
        }
        source?.let {
            Text(
                text = when (it) {
                    InferenceSource.ON_DEVICE -> "Extracted on this device."
                    InferenceSource.IN_CLOUD -> "Extracted in the cloud."
                },
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(top = 8.dp),
            )
        }

        LazyColumn(
            modifier = Modifier.fillMaxWidth().padding(top = 16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(claims, key = { it.id }) { claim -> ClaimCard(claim) }
        }
    }
}

@Composable
private fun ClaimCard(claim: ClaimDoc) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(12.dp)) {
            Text(claim.text, style = MaterialTheme.typography.bodyLarge)
            Text(
                text = claim.verdict?.name ?: "PENDING",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.padding(top = 4.dp),
            )
            claim.verdictReasoning?.let {
                Text(
                    it,
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(top = 4.dp),
                )
            }
        }
    }
}

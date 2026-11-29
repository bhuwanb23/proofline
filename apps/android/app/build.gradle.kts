plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.google.services)
}

android {
    namespace = "ai.proofline"
    compileSdk = libs.versions.compileSdk.get().toInt()

    defaultConfig {
        applicationId = "ai.proofline"
        minSdk = 26
        targetSdk = libs.versions.targetSdk.get().toInt()
        versionCode = 1
        versionName = "0.1.0"

        /*
         * Gemini Nano requires Android 14 (API 34) on supported hardware, but
         * `minSdk` is 26 and NOT 34 on purpose: AI Logic falls back to cloud on
         * older devices, so an Android 8 phone gets a working app with cloud
         * extraction rather than an install that refuses. Raising minSdk to 34
         * would exclude every user without Nano in order to avoid a banner.
         */
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    /*
     * ── THE NATIVE LIBRARIES ──────────────────────────────────────────────
     *
     * 4.5.2 layer 2. The .so files come from `packages/evidence-parser` via
     * `build-mobile.sh android`, which writes them into `jniLibs/`.
     *
     * `useLegacyPackaging = false` keeps them page-aligned and uncompressed so
     * they can be loaded directly from the APK's mmap rather than extracted to
     * the data directory on first launch. That is the Play Store requirement
     * for 16 kB page sizes on Android 15+.
     */
    packaging {
        jniLibs {
            useLegacyPackaging = false
            /*
             * Ship both ABIs. arm64-v8a covers every device with Nano; v7 is
             * for older hardware that still runs the app with cloud extraction.
             * Dropping v7 would cut the APK by ~320 kB and lock out devices
             * that can still use the product.
             */
            keepDebugSymbols += "**/*.so"
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons)

    // Firebase. The BOM pins compatible versions of all of these.
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.auth)
    implementation(libs.firebase.firestore)
    implementation(libs.firebase.analytics)
    implementation(libs.firebase.config)

    /*
     * AI Logic, plus the ON-DEVICE companion.
     *
     * `firebase-ai` alone gives cloud inference. `firebase-ai-ondevice` is what
     * makes `InferenceMode.PREFER_ON_DEVICE` mean anything on Android — without
     * it the mode is accepted and silently resolved to cloud, which would make
     * every run report `in_cloud` while looking configured for on-device.
     * It is a beta artifact, which is why the on-device claim is stated as
     * "preferred, with cloud fallback" rather than unconditional privacy.
     */
    implementation(libs.firebase.ai)
    implementation(libs.firebase.ai.ondevice)

    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.play.services)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(libs.androidx.espresso.core)
    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    debugImplementation(libs.androidx.compose.ui.tooling)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
}

import java.util.zip.ZipFile

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

if (file("google-services.json").exists()) {
    apply(plugin = "com.google.gms.google-services")
}

android {
    namespace = "space.usecora.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "space.usecora.android"
        minSdk = 26
        targetSdk = 36
        versionCode = 34
        versionName = "0.3.10"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        val storePath = System.getenv("CORA_ANDROID_KEYSTORE_PATH")
        if (!storePath.isNullOrBlank() && file(storePath).exists()) {
            create("release") {
                storeFile = file(storePath)
                storePassword = System.getenv("CORA_ANDROID_KEYSTORE_PASSWORD") ?: ""
                keyAlias = System.getenv("CORA_ANDROID_KEY_ALIAS") ?: ""
                keyPassword = System.getenv("CORA_ANDROID_KEY_PASSWORD") ?: ""
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    testOptions {
        unitTests.isReturnDefaultValues = true
    }
    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2025.01.00")
    implementation(composeBom)
    androidTestImplementation(composeBom)

    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.10.0")
    implementation("androidx.fragment:fragment-ktx:1.8.5")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.security:security-crypto:1.1.0-alpha06")

    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.squareup.okhttp3:okhttp-sse:4.12.0")
    implementation("com.google.firebase:firebase-messaging:24.1.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")

    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.6.1")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.test.uiautomator:uiautomator:2.3.0")
    debugImplementation("androidx.compose.ui:ui-tooling")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}

fun verifyReleaseArchiveDex(archive: java.io.File, label: String) {
    val forbidden = listOf(
        "cora_test_fcm_token",
        "cora_demo_locale",
        "cora_demo_tab",
        "cora_demo",
        "cora_spaces_secrets_fallback",
        "Promote Android build to Internal track",
    )
    val hits = mutableListOf<String>()
    var dexCount = 0
    ZipFile(archive).use { zf ->
        zf.entries().asSequence().filter { it.name.endsWith(".dex") }.forEach { entry ->
            dexCount += 1
            val latin1 = String(zf.getInputStream(entry).readBytes(), Charsets.ISO_8859_1)
            for (needle in forbidden) {
                if (latin1.contains(needle)) {
                    hits += "${entry.name}:$needle"
                }
            }
        }
    }
    check(dexCount > 0) { "No DEX files found inside $label (${archive.name})" }
    check(hits.isEmpty()) { "Forbidden debug/fallback strings found in $label (${archive.name}): $hits" }
    logger.lifecycle("Verified $dexCount DEX files in $label (${archive.name}): zero debug hooks or plaintext fallback")
}

tasks.matching { it.name == "assembleRelease" }.configureEach {
    doLast {
        val releaseDir = layout.buildDirectory.dir("outputs/apk/release").get().asFile
        val apk = releaseDir.listFiles()?.firstOrNull { it.extension == "apk" }
            ?: error("No release APK found in $releaseDir")
        verifyReleaseArchiveDex(apk, "release APK")
    }
}

tasks.matching { it.name == "bundleRelease" }.configureEach {
    doLast {
        val bundleDir = layout.buildDirectory.dir("outputs/bundle/release").get().asFile
        val aab = bundleDir.listFiles()?.firstOrNull { it.extension == "aab" }
            ?: error("No release AAB found in $bundleDir")
        verifyReleaseArchiveDex(aab, "release AAB")
    }
}

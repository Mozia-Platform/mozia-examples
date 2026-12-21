import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// ---- Mozia configuration ---------------------------------------------------------------
// Four PUBLIC values from the shared backend's provisioning (backend/.generated/public.env,
// or the file named by -Pmozia.publicEnv=…). The client key identifies the app and grants
// nothing on its own, so it may be compiled into the app; a secret key may not.
val publicEnvFile = rootProject.file(
    (findProperty("mozia.publicEnv") as String?) ?: "../../backend/.generated/public.env"
)
val mozia = Properties().apply {
    if (publicEnvFile.isFile) publicEnvFile.inputStream().use { load(it) }
}
fun moziaValue(name: String): String =
    (mozia.getProperty(name) ?: "").trim().ifEmpty {
        throw GradleException(
            "Missing $name in ${publicEnvFile.path}. Run the backend provisioning first (see README)."
        )
    }

val clientKey = moziaValue("MOZIA_PUBLIC_CLIENT_KEY")
if (!Regex("^mz_(client|javascript)_\\w+$").matches(clientKey)) {
    throw GradleException("MOZIA_PUBLIC_CLIENT_KEY must be a PUBLIC client key (mz_client_…), never a server key.")
}
// The emulator reaches the development machine's loopback at 10.0.2.2. MOZIA_ANDROID_SERVER_URL
// in the same file overrides the rewrite (for example for a physical device on your network).
val serverUrl = (mozia.getProperty("MOZIA_ANDROID_SERVER_URL")?.trim()?.ifEmpty { null }
    ?: moziaValue("MOZIA_PUBLIC_SERVER_URL")
        .replace("://127.0.0.1", "://10.0.2.2")
        .replace("://localhost", "://10.0.2.2"))
val appId = moziaValue("MOZIA_PUBLIC_APP_ID").toLong()
val tasksCollectionId = moziaValue("MOZIA_PUBLIC_TASKS_COLLECTION_ID").toLong()

// Optional, realtime (Beta): Core's public Reverb settings. The key, host and port are needed
// together, or none of them; a loopback host is rewritten to the emulator's 10.0.2.2. The
// Reverb app KEY is public, like a Pusher key. Left unset, realtime stays off.
fun moziaOptional(name: String): String = (mozia.getProperty(name) ?: "").trim()
val reverbKey = moziaOptional("MOZIA_PUBLIC_REVERB_KEY")
val reverbHostRaw = moziaOptional("MOZIA_PUBLIC_REVERB_HOST")
val reverbPortRaw = moziaOptional("MOZIA_PUBLIC_REVERB_PORT")
if ((reverbKey.isNotEmpty() || reverbHostRaw.isNotEmpty() || reverbPortRaw.isNotEmpty()) &&
    (reverbKey.isEmpty() || reverbHostRaw.isEmpty() || (reverbPortRaw.toIntOrNull() ?: 0) <= 0)
) {
    throw GradleException(
        "Realtime needs MOZIA_PUBLIC_REVERB_KEY, _HOST and a numeric _PORT together, or none of them."
    )
}
val reverbHost = if (reverbHostRaw == "127.0.0.1" || reverbHostRaw == "localhost") "10.0.2.2" else reverbHostRaw
val reverbPort = reverbPortRaw.toIntOrNull() ?: 0
val reverbSecure = moziaOptional("MOZIA_PUBLIC_REVERB_SECURE") == "true"

// A release build must not talk plain HTTP: its network security config forbids cleartext,
// and this check stops the build before such an APK exists.
gradle.taskGraph.whenReady {
    val buildsRelease = allTasks.any { it.project == project && it.name.contains("Release") && it.name.startsWith("assemble") }
    if (buildsRelease && !serverUrl.startsWith("https://")) {
        throw GradleException("Release builds need an https:// server URL; $serverUrl is only allowed in debug builds.")
    }
}

android {
    namespace = "io.mozia.examples.tasks"
    compileSdk = 34

    defaultConfig {
        applicationId = "io.mozia.examples.tasks"
        minSdk = 24
        targetSdk = 34
        versionCode = 1
        versionName = "1.0"

        buildConfigField("String", "MOZIA_SERVER_URL", "\"$serverUrl\"")
        buildConfigField("String", "MOZIA_CLIENT_KEY", "\"$clientKey\"")
        buildConfigField("long", "MOZIA_APP_ID", "${appId}L")
        buildConfigField("long", "MOZIA_TASKS_COLLECTION_ID", "${tasksCollectionId}L")
        // Realtime (Beta): empty key / 0 port when not provisioned.
        buildConfigField("String", "MOZIA_REVERB_KEY", "\"$reverbKey\"")
        buildConfigField("String", "MOZIA_REVERB_HOST", "\"$reverbHost\"")
        buildConfigField("int", "MOZIA_REVERB_PORT", "$reverbPort")
        buildConfigField("boolean", "MOZIA_REVERB_SECURE", "$reverbSecure")

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // Demo-user credentials for the acceptance tests come from the environment at test
        // time (see run-acceptance.sh); they are never written into the project.
        listOf("ALICE", "BOB", "CAROL").forEach { who ->
            listOf("EMAIL", "PASSWORD").forEach { field ->
                System.getenv("DEMO_${who}_$field")?.let {
                    testInstrumentationRunnerArguments["demo${who.lowercase().replaceFirstChar(Char::uppercase)}${field.lowercase().replaceFirstChar(Char::uppercase)}"] = it
                }
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    composeOptions {
        kotlinCompilerExtensionVersion = "1.5.4" // matches Kotlin 1.9.20
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
}

dependencies {
    // The published Mozia Android SDK, from Maven Central.
    implementation("io.github.mozia-platform:mozia-android:1.2.0")

    implementation(platform("androidx.compose:compose-bom:2023.10.01"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.activity:activity-compose:1.8.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.6.2")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.6.2")
    debugImplementation("androidx.compose.ui:ui-tooling")
    debugImplementation("androidx.compose.ui:ui-test-manifest")

    testImplementation("junit:junit:4.13.2")

    androidTestImplementation(platform("androidx.compose:compose-bom:2023.10.01"))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.test.ext:junit:1.1.5")
    androidTestImplementation("androidx.test:runner:1.5.2")
    androidTestImplementation("androidx.test:core-ktx:1.5.0")
    androidTestImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.7.3")
}

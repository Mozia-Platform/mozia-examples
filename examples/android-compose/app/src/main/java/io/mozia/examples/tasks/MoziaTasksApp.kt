package io.mozia.examples.tasks

import android.app.Application
import io.mozia.sdk.RealtimeConfig

/** Where the app's Mozia backend is. All values are public; see app/build.gradle.kts. */
data class MoziaEnvironment(
    val serverURL: String,
    val appKey: String,
    val appId: Long,
    val tasksCollectionId: Long,
    /** Realtime addresses collections by name; provisioning names this one `tasks`. */
    val tasksCollectionName: String = "tasks",
    /** Core's public Reverb settings, or null when realtime (Beta) is not provisioned. */
    val reverb: RealtimeConfig? = null,
)

class MoziaTasksApp : Application() {
    /** Replaceable only by instrumentation tests (to point the app at an unreachable server). */
    var environment = MoziaEnvironment(
        serverURL = BuildConfig.MOZIA_SERVER_URL,
        appKey = BuildConfig.MOZIA_CLIENT_KEY,
        appId = BuildConfig.MOZIA_APP_ID,
        tasksCollectionId = BuildConfig.MOZIA_TASKS_COLLECTION_ID,
        reverb = if (BuildConfig.MOZIA_REVERB_KEY.isNotEmpty()) {
            RealtimeConfig(
                key = BuildConfig.MOZIA_REVERB_KEY,
                host = BuildConfig.MOZIA_REVERB_HOST,
                port = BuildConfig.MOZIA_REVERB_PORT,
                useTLS = BuildConfig.MOZIA_REVERB_SECURE,
            )
        } else {
            null
        },
    )

    val sessionStore by lazy { SessionStore(this) }
}

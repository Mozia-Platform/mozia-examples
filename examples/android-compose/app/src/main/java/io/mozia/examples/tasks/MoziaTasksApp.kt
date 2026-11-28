package io.mozia.examples.tasks

import android.app.Application

/** Where the app's Mozia backend is. All four values are public; see app/build.gradle.kts. */
data class MoziaEnvironment(
    val serverURL: String,
    val appKey: String,
    val appId: Long,
    val tasksCollectionId: Long,
)

class MoziaTasksApp : Application() {
    /** Replaceable only by instrumentation tests (to point the app at an unreachable server). */
    var environment = MoziaEnvironment(
        serverURL = BuildConfig.MOZIA_SERVER_URL,
        appKey = BuildConfig.MOZIA_CLIENT_KEY,
        appId = BuildConfig.MOZIA_APP_ID,
        tasksCollectionId = BuildConfig.MOZIA_TASKS_COLLECTION_ID,
    )

    val sessionStore by lazy { SessionStore(this) }
}

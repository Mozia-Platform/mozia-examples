package io.mozia.examples.tasks

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.mozia.sdk.LiveQueryEvent
import io.mozia.sdk.LiveQueryEventType
import io.mozia.sdk.LiveQueryListener
import io.mozia.sdk.LiveQuerySubscription
import io.mozia.sdk.LoginParams
import io.mozia.sdk.Mozia
import io.mozia.sdk.MoziaConfig
import io.mozia.sdk.MoziaError
import io.mozia.sdk.QueryParams
import io.mozia.sdk.SignupParams
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class Task(val id: Long, val title: String, val done: Boolean)

enum class Phase { Restoring, RestoreFailed, SignedOut, SignedIn }

/** The All/Active/Done view filter, applied over the tasks or the search hits. */
enum class Filter { All, Active, Done }

data class UiState(
    val phase: Phase = Phase.Restoring,
    val email: String? = null,
    val tasks: List<Task> = emptyList(),
    /** Core's cursor for the next page, or null on the last one. */
    val nextCursor: String? = null,
    /** The active view filter. */
    val filter: Filter = Filter.All,
    /** Null while showing the task list; a list while showing search hits. */
    val searchResults: List<Task>? = null,
    val loadingTasks: Boolean = false,
    val busy: Boolean = false,
    val error: String? = null,
    val notice: String? = null,
    /** Realtime (Beta) status line, or null when realtime is off or idle. */
    val live: String? = null,
) {
    /** The rows a screen shows: the search hits or the task list, narrowed by the filter. */
    val displayed: List<Task>
        get() {
            val base = searchResults ?: tasks
            return when (filter) {
                Filter.Active -> base.filterNot { it.done }
                Filter.Done -> base.filter { it.done }
                Filter.All -> base
            }
        }
}

/**
 * All Mozia calls go through the published Android SDK (io.github.mozia-platform:mozia-android).
 * The signed-in client lives only here and in the encrypted [SessionStore].
 */
class TasksViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application as MoziaTasksApp
    private val env = app.environment
    private val store = app.sessionStore
    // The public Reverb settings (when provisioned) are used only by livequery; the signed-in
    // client made with withSession inherits them.
    private val anonymous = Mozia(MoziaConfig(serverURL = env.serverURL, appKey = env.appKey, realtime = env.reverb))
    private var client: Mozia? = null

    /** The realtime subscription, when there is one. */
    private var liveSub: LiveQuerySubscription? = null

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    init {
        restore()
    }

    // ---- session -----------------------------------------------------------------------

    /** Checks a stored session with `auth.me`. A revoked or expired one returns to sign-in. */
    fun restore() {
        val token = store.read()
        if (token == null) {
            _state.update { it.copy(phase = Phase.SignedOut) }
            return
        }
        _state.update { it.copy(phase = Phase.Restoring, error = null) }
        viewModelScope.launch {
            val session = anonymous.withSession(token)
            try {
                val me = session.auth.me(env.appId)
                signedIn(session, me.data.user.email)
            } catch (e: Exception) {
                if (isUnauthenticated(e)) {
                    signedOut("Your session has ended. Please log in again.")
                    _state.update { it.copy(error = describeError(e)) }
                } else {
                    // Keep the token: the server may just be unreachable right now.
                    _state.update { it.copy(phase = Phase.RestoreFailed, error = describeError(e)) }
                }
            }
        }
    }

    fun login(email: String, password: String) = operation {
        val auth = anonymous.auth.login(env.appId, LoginParams(email = email.trim(), password = password))
        store.save(auth.data.sessionToken)
        signedIn(anonymous.withSession(auth.data.sessionToken), auth.data.user.email)
    }

    fun signUp(name: String, email: String, password: String, confirmation: String) = operation {
        val auth = anonymous.auth.signup(
            env.appId,
            SignupParams(
                name = name.trim().ifEmpty { email.trim() },
                email = email.trim(),
                password = password,
                passwordConfirmation = confirmation,
            ),
        )
        store.save(auth.data.sessionToken)
        signedIn(anonymous.withSession(auth.data.sessionToken), auth.data.user.email)
    }

    /** Revokes the session on the server, then always forgets it locally. */
    fun logout() {
        val current = client ?: return
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null) }
            val revoked = try {
                current.auth.logout(env.appId); true
            } catch (_: Exception) {
                false
            }
            signedOut(if (revoked) "You are logged out." else "Logged out on this device; the server could not revoke the session.")
        }
    }

    /** Forgets a stored session that could not be checked, to sign in with another account. */
    fun forgetSession() = signedOut(null)

    private suspend fun signedIn(session: Mozia, email: String?) {
        client = session
        _state.update { UiState(phase = Phase.SignedIn, email = email) }
        loadTasks()
        startLive()
    }

    private fun signedOut(notice: String?) {
        stopLiveUpdates() // while the session can still unsubscribe
        store.clear()
        client = null
        _state.update { UiState(phase = Phase.SignedOut, notice = notice) }
    }

    // ---- tasks -------------------------------------------------------------------------

    fun refresh() = operation { loadTasks() }

    fun add(rawTitle: String) {
        val title = validTitle(rawTitle) ?: return invalid("A task needs a title.")
        operation {
            val made = signedInClient().records.create(env.appId, env.tasksCollectionId, mapOf("title" to title, "done" to false))
            val task = made.data.toTask(sent = Task(made.data.id, title, false))
            _state.update { s -> s.copy(tasks = listOf(task) + s.tasks.filterNot { it.id == task.id }) }
        }
    }

    fun setDone(task: Task, done: Boolean) = update(task, mapOf("done" to done), task.copy(done = done))

    fun rename(task: Task, rawTitle: String) {
        val title = validTitle(rawTitle) ?: return invalid("A task needs a title.")
        update(task, mapOf("title" to title), task.copy(title = title))
    }

    /** A task that is already gone (404) is removed too, with a notice. */
    fun delete(task: Task) = operation {
        val gone = try {
            signedInClient().records.delete(env.appId, env.tasksCollectionId, task.id)
            false
        } catch (e: Exception) {
            if (!isNotFound(e)) throw e
            true
        }
        _state.update { s ->
            s.copy(
                tasks = s.tasks.filterNot { it.id == task.id },
                notice = if (gone) "That task was already gone from Mozia." else s.notice,
            )
        }
    }

    /** Appends the next page, following Core's cursor (newest first). */
    fun loadMore() = operation {
        val cursor = _state.value.nextCursor ?: return@operation
        val page = signedInClient().records.query(env.appId, env.tasksCollectionId, QueryParams(limit = PAGE_SIZE, cursor = cursor))
        _state.update { s ->
            val known = s.tasks.map { it.id }.toSet()
            s.copy(
                tasks = s.tasks + page.data.map { it.toTask() }.filterNot { it.id in known },
                nextCursor = page.meta?.nextCursor,
            )
        }
    }

    fun dismissError() = _state.update { it.copy(error = null) }

    // ---- search & filter -----------------------------------------------------------------

    /** Searches the caller's readable records with Core's `GET /search` (a Beta substring
     *  match). An empty query clears the search and returns to the task list. */
    fun search(rawQuery: String) {
        val q = rawQuery.trim()
        if (q.isEmpty()) return clearSearch()
        operation {
            val page = signedInClient().records.search(
                env.appId, q, limit = PAGE_SIZE, collectionId = env.tasksCollectionId,
            )
            _state.update { s -> s.copy(searchResults = page.data.map { it.toTask() }) }
        }
    }

    fun clearSearch() {
        if (_state.value.searchResults == null) return
        _state.update { it.copy(searchResults = null) }
    }

    fun setFilter(filter: Filter) {
        if (_state.value.filter == filter) return
        _state.update { it.copy(filter = filter) }
    }

    // ---- realtime (Beta) -----------------------------------------------------------------
    // Optional: on only when provisioning wrote Core's public Reverb settings. Callbacks run on
    // a background thread; StateFlow updates are thread-safe. Delivery is best effort with no
    // replay, so after every reconnect (onReady again) the list is read from Core again. The
    // SDK reconnects a dropped socket on its own.

    private fun startLive() {
        val current = client
        if (env.reverb == null || current == null) return
        _state.update { it.copy(live = "Live updates (Beta): connecting…") }
        var readyBefore = false
        viewModelScope.launch {
            try {
                val sub = current.livequery.subscribe(
                    env.appId,
                    env.tasksCollectionName,
                    listener = object : LiveQueryListener {
                        override fun onReady() {
                            _state.update { it.copy(live = "Live updates (Beta): on") }
                            if (readyBefore) viewModelScope.launch { reloadForLive() } // missed events are not replayed
                            readyBefore = true
                        }

                        override fun onEvent(event: LiveQueryEvent) = applyLiveEvent(event)

                        override fun onError(error: MoziaError) {
                            if (client === current && isUnauthenticated(error)) {
                                viewModelScope.launch { signedOut("Your session has ended. Please log in again.") }
                                return
                            }
                            _state.update {
                                it.copy(live = "Live updates (Beta) stopped: ${describeError(error)}. Refresh to see changes.")
                            }
                        }
                    },
                )
                if (client !== current) {
                    sub.cancel() // signed out meanwhile
                    return@launch
                }
                liveSub = sub
            } catch (e: Exception) {
                _state.update { it.copy(live = "Live updates (Beta) unavailable: ${describeError(e)}") }
            }
        }
    }

    private fun stopLiveUpdates() {
        val sub = liveSub
        liveSub = null
        _state.update { it.copy(live = null) }
        sub?.cancel() // the subscription ends with the session anyway
    }

    // The same task can arrive from the app's own write and from realtime: keyed by id.
    private fun applyLiveEvent(event: LiveQueryEvent) {
        val record = event.record
        when (event.type) {
            LiveQueryEventType.CREATED, LiveQueryEventType.UPDATED -> {
                val task = Task(
                    id = record.id,
                    title = record.data?.get("title") as? String ?: "",
                    done = record.data?.get("done") as? Boolean ?: false,
                )
                _state.update { s ->
                    when {
                        s.tasks.any { it.id == task.id } -> s.copy(tasks = s.tasks.map { if (it.id == task.id) task else it })
                        event.type == LiveQueryEventType.CREATED -> s.copy(tasks = listOf(task) + s.tasks)
                        else -> s // an update to a task that is not loaded
                    }
                }
            }
            LiveQueryEventType.DELETED, LiveQueryEventType.REMOVED -> {
                _state.update { s -> s.copy(tasks = s.tasks.filterNot { it.id == record.id }) }
            }
        }
    }

    private suspend fun reloadForLive() {
        try {
            loadTasks()
        } catch (e: Exception) {
            if (client != null && isUnauthenticated(e)) signedOut("Your session has ended. Please log in again.")
            _state.update { it.copy(error = describeError(e)) }
        }
    }

    override fun onCleared() {
        liveSub?.cancel()
        liveSub = null
        super.onCleared()
    }

    private fun update(task: Task, changes: Map<String, Any?>, sent: Task) = operation {
        val saved = signedInClient().records.patch(env.appId, env.tasksCollectionId, task.id, changes).data.toTask(sent)
        _state.update { s -> s.copy(tasks = s.tasks.map { if (it.id == saved.id) saved else it }) }
    }

    private suspend fun loadTasks() {
        _state.update { it.copy(loadingTasks = true) }
        try {
            // Newest first is Core's default order; the first page already carries a cursor.
            val page = signedInClient().records.query(env.appId, env.tasksCollectionId, QueryParams(limit = PAGE_SIZE))
            _state.update { it.copy(tasks = page.data.map { r -> r.toTask() }, nextCursor = page.meta?.nextCursor) }
        } finally {
            _state.update { it.copy(loadingTasks = false) }
        }
    }

    // ---- plumbing ------------------------------------------------------------------------

    /** Runs one request while the UI is busy; errors become a message, a 401 ends the session. */
    private fun operation(block: suspend () -> Unit) {
        if (_state.value.busy) return
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null, notice = null) }
            try {
                block()
            } catch (e: Exception) {
                if (client != null && isUnauthenticated(e)) signedOut("Your session has ended. Please log in again.")
                _state.update { it.copy(error = describeError(e)) }
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    private fun invalid(message: String) = _state.update { it.copy(error = message, notice = null) }

    private fun signedInClient(): Mozia = client ?: error("not signed in")

    private companion object {
        const val PAGE_SIZE = 50
    }
}

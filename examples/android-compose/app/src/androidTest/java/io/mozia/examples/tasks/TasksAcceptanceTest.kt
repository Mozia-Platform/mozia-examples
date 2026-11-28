package io.mozia.examples.tasks

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.printToString
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.mozia.sdk.LoginParams
import io.mozia.sdk.Mozia
import io.mozia.sdk.MoziaConfig
import io.mozia.sdk.MoziaError
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

/**
 * Real-backend acceptance for the Android example: the app's own UI against the local Mozia
 * Core v1.1.0 that backend provisioning set up. Nothing is mocked. Demo-user credentials come
 * from instrumentation arguments (run-acceptance.sh); one test signs up a fresh user.
 */
@RunWith(AndroidJUnit4::class)
class TasksAcceptanceTest {
    @get:Rule val compose = createEmptyComposeRule()

    private val app = ApplicationProvider.getApplicationContext<MoziaTasksApp>()
    private val args = InstrumentationRegistry.getArguments()
    private val env = app.environment
    private val sdk = Mozia(MoziaConfig(serverURL = env.serverURL, appKey = env.appKey))
    private var scenario: ActivityScenario<MainActivity>? = null

    private fun arg(name: String): String = requireNotNull(args.getString(name)) { "missing instrumentation argument $name" }
    private fun unique() = UUID.randomUUID().toString().take(8)

    @Before fun startClean() {
        app.sessionStore.clear()
        app.environment = env
    }

    @After fun tearDown() {
        scenario?.close()
        app.sessionStore.clear()
        app.environment = env
    }

    // ---- helpers -----------------------------------------------------------------------

    private fun launch() {
        scenario?.close()
        scenario = ActivityScenario.launch(MainActivity::class.java)
    }

    private fun waitForTag(tag: String) = compose.waitUntil(TIMEOUT) {
        compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
    }

    private fun waitForGone(tag: String) {
        try {
            compose.waitUntil(TIMEOUT) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isEmpty() }
        } catch (e: Throwable) {
            val tree = compose.onRoot(useUnmergedTree = true).printToString(maxDepth = 30)
            throw AssertionError("'$tag' still shown; error on screen: '${textOf("error")}'\n$tree", e)
        }
    }

    /**
     * Taps a task's delete button once the app is idle (controls are disabled while busy), then
     * waits for what the user sees: the summary line. LazyColumn in Compose 1.5 keeps a removed
     * item's slot (deactivated, not drawn) in the test semantics tree, so the row's tag is not a
     * reliable signal; the screenshot saved here shows the screen itself.
     */
    private fun deleteTask(title: String, summaryAfter: String) {
        waitForGone("progress")
        compose.onNodeWithTag("delete-$title").performClick()
        waitForText("summary", summaryAfter)
        waitForGone("progress")
        screenshot("after-delete")
    }

    private fun textOf(tag: String): String = compose.onAllNodesWithTag(tag).fetchSemanticsNodes()
        .joinToString(" ") { node -> node.config.getOrNull(SemanticsProperties.Text)?.joinToString(" ") { it.text }.orEmpty() }

    private fun waitForText(tag: String, text: String) = compose.waitUntil(TIMEOUT) { textOf(tag).contains(text) }

    private fun screenshot(name: String) {
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot() ?: return
        val dir = app.getExternalFilesDir(null) ?: return
        java.io.File(dir, "$name.png").outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun logIn(email: String, password: String) {
        launch()
        waitForTag("tab-login")
        compose.onNodeWithTag("email").performTextInput(email)
        compose.onNodeWithTag("password").performTextInput(password)
        compose.onNodeWithTag("submit").performClick()
    }

    private fun logInAndWait(email: String, password: String) {
        logIn(email, password)
        waitForTag("new-task")
        waitForGone("progress")
    }

    private fun addTask(title: String) {
        compose.onNodeWithTag("new-task").performTextInput(title)
        compose.onNodeWithTag("add").performClick()
        waitForTag("task-$title")
        waitForGone("progress")
    }

    private fun expectMoziaError(block: suspend () -> Unit): MoziaError = runBlocking {
        try {
            block(); throw AssertionError("expected a MoziaError")
        } catch (e: MoziaError) {
            e
        }
    }

    // ---- tests -------------------------------------------------------------------------

    @Test fun newUserCreatesCompletesRenamesAndDeletesATaskThatSurvivesRestarts() {
        val email = "android-${unique()}@mozia-tasks.test"
        val password = "Mz-${unique()}-${unique()}!"
        launch()
        waitForTag("tab-signup")
        compose.onNodeWithTag("tab-signup").performClick()
        compose.onNodeWithTag("name").performTextInput("Android Tester")
        compose.onNodeWithTag("email").performTextInput(email)
        compose.onNodeWithTag("password").performTextInput(password)
        compose.onNodeWithTag("confirm").performTextInput(password)
        compose.onNodeWithTag("submit").performClick()
        waitForText("summary", "No tasks yet")
        assertEquals(email, textOf("account"))

        val title = "Android task ${unique()}"
        addTask(title)
        waitForText("summary", "0 of 1 done")

        compose.onNodeWithTag("done-$title").performClick()
        waitForText("summary", "1 of 1 done")

        launch() // a new activity and ViewModel: the session comes back from the Keystore
        waitForTag("task-$title")
        waitForText("summary", "1 of 1 done")

        val renamed = "$title renamed"
        compose.onNodeWithTag("rename-$title").performClick()
        compose.onNodeWithTag("rename-field").performTextClearance()
        compose.onNodeWithTag("rename-field").performTextInput(renamed)
        compose.onNodeWithTag("rename-save").performClick()
        waitForTag("task-$renamed")

        launch()
        waitForTag("task-$renamed")

        compose.onNodeWithTag("delete-$renamed").performClick()
        waitForText("summary", "No tasks yet")

        val token = requireNotNull(app.sessionStore.read()) { "no stored session" }
        val left = runBlocking { sdk.withSession(token).records.query(env.appId, env.tasksCollectionId) }
        assertTrue("Core still holds tasks for this user", left.data.isEmpty())
    }

    @Test fun coreKeepsAUsersTaskAwayFromOtherUsers() {
        logInAndWait(arg("demoCarolEmail"), arg("demoCarolPassword"))
        waitForTag("task-Carol's only task")
        assertTrue(compose.onAllNodesWithTag("task-Bob's first task").fetchSemanticsNodes().isEmpty())

        val title = "Carol private ${unique()}"
        addTask(title)
        val carol = sdk.withSession(app.sessionStore.read()!!)
        val mine = runBlocking { carol.records.query(env.appId, env.tasksCollectionId) }.data
            .single { it.data["title"] == title }
        assertEquals(true, mine.isOwner)

        val bobAuth = runBlocking { sdk.auth.login(env.appId, LoginParams(arg("demoBobEmail"), arg("demoBobPassword"))) }
        val bob = sdk.withSession(bobAuth.data.sessionToken)
        val seen = runBlocking { bob.records.query(env.appId, env.tasksCollectionId) }.data.map { it.id }
        assertTrue(mine.id !in seen)
        val read = expectMoziaError { bob.records.get(env.appId, env.tasksCollectionId, mine.id) }
        assertTrue("get answered ${read.status}", read.status == 403 || read.status == 404)
        val write = expectMoziaError { bob.records.patch(env.appId, env.tasksCollectionId, mine.id, mapOf("done" to true)) }
        assertTrue("patch answered ${write.status}", write.status == 403 || write.status == 404)
        runBlocking { bob.auth.logout(env.appId) }

        deleteTask(title, summaryAfter = "0 of 1 done")
        val left = runBlocking { carol.records.query(env.appId, env.tasksCollectionId) }.data.map { it.id }
        assertTrue("Core still holds the deleted task", mine.id !in left)
    }

    @Test fun refreshShowsATaskCreatedElsewhere() {
        logInAndWait(arg("demoBobEmail"), arg("demoBobPassword"))
        val title = "Made elsewhere ${unique()}"
        val other = runBlocking { sdk.auth.login(env.appId, LoginParams(arg("demoBobEmail"), arg("demoBobPassword"))) }
        val bob = sdk.withSession(other.data.sessionToken)
        runBlocking { bob.records.create(env.appId, env.tasksCollectionId, mapOf("title" to title, "done" to false)) }
        assertTrue(compose.onAllNodesWithTag("task-$title").fetchSemanticsNodes().isEmpty())

        compose.onNodeWithTag("refresh").performClick()
        waitForTag("task-$title")

        deleteTask(title, summaryAfter = "0 of 1 done")
        val left = runBlocking { bob.records.query(env.appId, env.tasksCollectionId) }.data
        assertTrue("Core still holds the deleted task", left.none { it.data["title"] == title })
        runBlocking { bob.auth.logout(env.appId) }
    }

    @Test fun wrongPasswordShowsCoresError() {
        logIn(arg("demoBobEmail"), "not-the-password")
        // Core 1.1 answers a wrong password with 422 VALIDATION_ERROR, not 401.
        waitForText("error", "VALIDATION_ERROR (422)")
        assertTrue(textOf("error").contains("credentials are incorrect"))
        waitForTag("tab-login")
        assertNull(app.sessionStore.read())
    }

    @Test fun unreachableServerShowsNetworkError() {
        app.environment = env.copy(serverURL = "http://10.0.2.2:9") // nothing listens on the discard port
        logIn("someone@mozia-tasks.test", "irrelevant")
        waitForText("error", "NETWORK_ERROR")
        waitForTag("tab-login")
    }

    @Test fun blankTitleIsRefusedBeforeAnythingIsSent() {
        logInAndWait(arg("demoAliceEmail"), arg("demoAlicePassword"))
        waitForText("summary", "of 3 done")
        compose.onNodeWithTag("new-task").performTextInput("   ")
        compose.onNodeWithTag("add").performClick()
        waitForText("error", "A task needs a title.")
        waitForText("summary", "of 3 done")
    }

    @Test fun logoutRevokesTheSessionOnTheServerAndForgetsItLocally() {
        logInAndWait(arg("demoAliceEmail"), arg("demoAlicePassword"))
        val token = app.sessionStore.read()!!
        compose.onNodeWithTag("logout").performClick()
        waitForText("notice", "You are logged out.")
        waitForTag("tab-login")
        assertNull(app.sessionStore.read())

        val after = expectMoziaError { sdk.withSession(token).auth.me(env.appId) }
        assertEquals(401, after.status)
    }

    @Test fun aSessionRevokedElsewhereReturnsToSignInOnTheNextStart() {
        logInAndWait(arg("demoCarolEmail"), arg("demoCarolPassword"))
        val token = app.sessionStore.read()!!
        runBlocking { sdk.withSession(token).auth.logout(env.appId) } // e.g. "sign out everywhere"

        launch()
        waitForTag("tab-login")
        waitForText("notice", "Your session has ended")
        assertTrue(textOf("error").contains("(401)"))
        assertNull(app.sessionStore.read())
    }

    private companion object {
        const val TIMEOUT = 30_000L
    }
}

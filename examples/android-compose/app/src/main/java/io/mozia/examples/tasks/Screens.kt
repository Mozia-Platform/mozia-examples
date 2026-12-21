package io.mozia.examples.tasks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.ExitToApp
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MoziaTasksScreen(viewModel: TasksViewModel) {
    val state by viewModel.state.collectAsState()
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Mozia Tasks") },
                actions = {
                    if (state.phase == Phase.SignedIn) {
                        IconButton(onClick = viewModel::refresh, enabled = !state.busy, modifier = Modifier.testTag("refresh")) {
                            Icon(Icons.Filled.Refresh, contentDescription = "Refresh tasks")
                        }
                        IconButton(onClick = viewModel::logout, enabled = !state.busy, modifier = Modifier.testTag("logout")) {
                            Icon(Icons.Filled.ExitToApp, contentDescription = "Log out")
                        }
                    }
                },
            )
        },
    ) { padding ->
        Column(
            Modifier
                .padding(padding)
                .fillMaxSize()
                .imePadding()
                .padding(horizontal = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Column(Modifier.widthIn(max = 560.dp).fillMaxWidth()) {
                if (state.busy || state.loadingTasks) {
                    LinearProgressIndicator(Modifier.fillMaxWidth().testTag("progress"))
                } else {
                    Spacer(Modifier.padding(top = 4.dp))
                }
                state.error?.let { Message(it, isError = true, tag = "error") }
                state.notice?.let { Message(it, isError = false, tag = "notice") }
                when (state.phase) {
                    Phase.Restoring -> Centered { CircularProgressIndicator(Modifier.testTag("restoring")) }
                    Phase.RestoreFailed -> RestoreFailed(viewModel)
                    Phase.SignedOut -> AuthForm(viewModel, state.busy)
                    Phase.SignedIn -> TasksList(viewModel, state)
                }
            }
        }
    }
}

@Composable
private fun Message(text: String, isError: Boolean, tag: String) {
    val colors = if (isError) {
        CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer)
    } else {
        CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer)
    }
    Card(colors = colors, modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
        Text(
            text,
            Modifier
                .padding(12.dp)
                .testTag(tag)
                .semantics { liveRegion = if (isError) LiveRegionMode.Assertive else LiveRegionMode.Polite },
            color = if (isError) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSecondaryContainer,
        )
    }
}

@Composable
private fun Centered(content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(top = 48.dp), horizontalAlignment = Alignment.CenterHorizontally) { content() }
}

@Composable
private fun RestoreFailed(viewModel: TasksViewModel) {
    Centered {
        Text("Could not check your saved session.")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 12.dp)) {
            Button(onClick = viewModel::restore, modifier = Modifier.testTag("retry")) { Text("Try again") }
            OutlinedButton(onClick = viewModel::forgetSession) { Text("Use another account") }
        }
    }
}

@Composable
private fun AuthForm(viewModel: TasksViewModel, busy: Boolean) {
    var signUp by rememberSaveable { mutableStateOf(false) }
    var name by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var confirmation by remember { mutableStateOf("") }

    TabRow(selectedTabIndex = if (signUp) 1 else 0, modifier = Modifier.padding(vertical = 8.dp)) {
        Tab(selected = !signUp, onClick = { signUp = false }, text = { Text("Log in") }, modifier = Modifier.testTag("tab-login"))
        Tab(selected = signUp, onClick = { signUp = true }, text = { Text("Sign up") }, modifier = Modifier.testTag("tab-signup"))
    }
    if (signUp) {
        OutlinedTextField(name, { name = it }, label = { Text("Name") }, singleLine = true,
            modifier = Modifier.fillMaxWidth().testTag("name"))
    }
    OutlinedTextField(email, { email = it }, label = { Text("Email") }, singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
        modifier = Modifier.fillMaxWidth().testTag("email"))
    OutlinedTextField(password, { password = it }, label = { Text("Password") }, singleLine = true,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
        modifier = Modifier.fillMaxWidth().testTag("password"))
    if (signUp) {
        OutlinedTextField(confirmation, { confirmation = it }, label = { Text("Confirm password") }, singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            modifier = Modifier.fillMaxWidth().testTag("confirm"))
    }
    Button(
        onClick = {
            if (signUp) viewModel.signUp(name, email, password, confirmation) else viewModel.login(email, password)
        },
        enabled = !busy,
        modifier = Modifier.fillMaxWidth().padding(top = 12.dp).testTag("submit"),
    ) { Text(if (signUp) "Sign up" else "Log in") }
}

@Composable
private fun TasksList(viewModel: TasksViewModel, state: UiState) {
    var title by rememberSaveable { mutableStateOf("") }
    var query by rememberSaveable { mutableStateOf("") }
    var renaming by remember { mutableStateOf<Task?>(null) }

    Text(state.email ?: "", style = MaterialTheme.typography.bodySmall, modifier = Modifier.testTag("account"))
    state.live?.let { live ->
        Text(live, style = MaterialTheme.typography.bodySmall, modifier = Modifier.testTag("live"))
    }
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 8.dp)) {
        OutlinedTextField(title, { title = it }, label = { Text("New task") }, singleLine = true,
            modifier = Modifier.weight(1f).testTag("new-task"))
        Button(
            onClick = { viewModel.add(title); if (validTitle(title) != null) title = "" },
            enabled = !state.busy,
            modifier = Modifier.padding(start = 8.dp).testTag("add"),
        ) { Text("Add") }
    }
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = 8.dp)) {
        OutlinedTextField(query, { query = it }, label = { Text("Search") }, singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { viewModel.search(query) }),
            modifier = Modifier.weight(1f).testTag("search"))
        Button(
            onClick = { viewModel.search(query) },
            enabled = !state.busy,
            modifier = Modifier.padding(start = 8.dp).testTag("search-submit"),
        ) { Text("Search") }
        if (state.searchResults != null) {
            TextButton(
                onClick = { query = ""; viewModel.clearSearch() },
                modifier = Modifier.testTag("search-clear"),
            ) { Text("Clear") }
        }
    }
    val filters = listOf(Filter.All, Filter.Active, Filter.Done)
    TabRow(selectedTabIndex = filters.indexOf(state.filter), modifier = Modifier.padding(bottom = 8.dp)) {
        filters.forEach { filter ->
            Tab(
                selected = state.filter == filter,
                onClick = { viewModel.setFilter(filter) },
                text = { Text(filter.name) },
                modifier = Modifier.testTag("filter-${filter.name.lowercase()}"),
            )
        }
    }
    val rows = state.displayed
    val done = state.tasks.count { it.done }
    Text(
        when {
            state.searchResults?.isEmpty() == true -> "No tasks match your search."
            state.searchResults != null ->
                "${rows.size} search result${if (rows.size == 1) "" else "s"}" +
                    if (state.filter == Filter.All) "" else " (${state.filter.name.lowercase()})"
            state.loadingTasks && state.tasks.isEmpty() -> "Loading tasks…"
            state.tasks.isEmpty() -> "No tasks yet. Add your first one above."
            else -> "$done of ${state.tasks.size}${if (state.nextCursor != null) "+" else ""} done" +
                if (state.filter == Filter.All) "" else ", showing ${state.filter.name.lowercase()}"
        },
        style = MaterialTheme.typography.bodyMedium,
        modifier = Modifier.testTag("summary"),
    )
    LazyColumn(Modifier.fillMaxWidth().testTag("task-list")) {
        items(rows, key = { it.id }) { task ->
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().testTag("task-${task.title}")) {
                Checkbox(
                    checked = task.done,
                    onCheckedChange = { viewModel.setDone(task, it) },
                    enabled = !state.busy,
                    modifier = Modifier.testTag("done-${task.title}"),
                )
                Text(
                    task.title,
                    Modifier.weight(1f),
                    textDecoration = if (task.done) TextDecoration.LineThrough else null,
                )
                IconButton(onClick = { renaming = task }, enabled = !state.busy, modifier = Modifier.testTag("rename-${task.title}")) {
                    Icon(Icons.Filled.Edit, contentDescription = "Rename ${task.title}")
                }
                IconButton(onClick = { viewModel.delete(task) }, enabled = !state.busy, modifier = Modifier.testTag("delete-${task.title}")) {
                    Icon(Icons.Filled.Delete, contentDescription = "Delete ${task.title}")
                }
            }
        }
        if (state.searchResults == null && state.nextCursor != null) {
            item(key = "load-more") {
                OutlinedButton(
                    onClick = viewModel::loadMore,
                    enabled = !state.busy,
                    modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("load-more"),
                ) { Text("Load more") }
            }
        }
    }

    renaming?.let { task ->
        var newTitle by remember(task.id) { mutableStateOf(task.title) }
        AlertDialog(
            onDismissRequest = { renaming = null },
            title = { Text("Rename task") },
            text = {
                OutlinedTextField(newTitle, { newTitle = it }, singleLine = true, label = { Text("Title") },
                    modifier = Modifier.testTag("rename-field"))
            },
            confirmButton = {
                TextButton(onClick = { viewModel.rename(task, newTitle); renaming = null },
                    modifier = Modifier.testTag("rename-save")) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { renaming = null }) { Text("Cancel") } },
        )
    }
}

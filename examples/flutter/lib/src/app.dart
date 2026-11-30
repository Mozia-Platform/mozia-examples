import 'package:flutter/material.dart';

import 'task.dart';
import 'tasks_controller.dart';

/// The Mozia Tasks app for a configured build.
class MoziaTasksApp extends StatelessWidget {
  const MoziaTasksApp({super.key, required this.controller});

  final TasksController controller;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Mozia Tasks',
      theme: ThemeData(colorSchemeSeed: Colors.indigo),
      home: TasksHome(controller: controller),
    );
  }
}

/// Shown instead of the app when the build has no usable Mozia configuration.
class ConfigurationErrorApp extends StatelessWidget {
  const ConfigurationErrorApp({super.key, required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Mozia Tasks',
      theme: ThemeData(colorSchemeSeed: Colors.indigo),
      home: Scaffold(
        appBar: AppBar(title: const Text('Mozia Tasks')),
        body: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                'This build is not configured',
                style: TextStyle(fontSize: 20, fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 12),
              Text(message, key: const Key('configuration-error')),
            ],
          ),
        ),
      ),
    );
  }
}

class TasksHome extends StatelessWidget {
  const TasksHome({super.key, required this.controller});

  final TasksController controller;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) {
        final c = controller;
        final signedIn = c.phase == Phase.signedIn;
        return Scaffold(
          appBar: AppBar(
            title: const Text('Mozia Tasks'),
            actions: [
              if (signedIn) ...[
                IconButton(
                  key: const Key('refresh'),
                  tooltip: 'Refresh tasks',
                  onPressed: c.busy ? null : c.refresh,
                  icon: const Icon(Icons.refresh),
                ),
                IconButton(
                  key: const Key('logout'),
                  tooltip: 'Log out',
                  onPressed: c.busy ? null : c.logout,
                  icon: const Icon(Icons.logout),
                ),
              ],
            ],
          ),
          body: SafeArea(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (c.busy || c.loadingTasks)
                  const LinearProgressIndicator(key: Key('busy'))
                else
                  const SizedBox(height: 4),
                if (c.error != null)
                  _Banner(
                    key: const Key('error'),
                    text: c.error!,
                    error: true,
                    onDismiss: c.dismissError,
                  ),
                if (c.notice != null) _Banner(key: const Key('notice'), text: c.notice!),
                Expanded(child: _body(c)),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _body(TasksController c) {
    switch (c.phase) {
      case Phase.restoring:
        return const Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              CircularProgressIndicator(),
              SizedBox(height: 12),
              Text('Checking your session…'),
            ],
          ),
        );
      case Phase.restoreFailed:
        return Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Text('Your session could not be checked. Mozia may be unreachable.'),
                const SizedBox(height: 12),
                FilledButton(
                  key: const Key('retry-restore'),
                  onPressed: c.restore,
                  child: const Text('Try again'),
                ),
                TextButton(
                  key: const Key('forget-session'),
                  onPressed: c.forgetSession,
                  child: const Text('Use another account'),
                ),
              ],
            ),
          ),
        );
      case Phase.signedOut:
        return SignInForm(controller: c);
      case Phase.signedIn:
        return TaskList(controller: c);
    }
  }
}

class _Banner extends StatelessWidget {
  const _Banner({super.key, required this.text, this.error = false, this.onDismiss});

  final String text;
  final bool error;
  final VoidCallback? onDismiss;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Semantics(
      liveRegion: true,
      child: Container(
        color: error ? scheme.errorContainer : scheme.secondaryContainer,
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
        child: Row(
          children: [
            Expanded(
              child: Text(
                text,
                style: TextStyle(
                  color: error ? scheme.onErrorContainer : scheme.onSecondaryContainer,
                ),
              ),
            ),
            if (onDismiss != null)
              IconButton(
                tooltip: 'Dismiss',
                onPressed: onDismiss,
                icon: const Icon(Icons.close),
              ),
          ],
        ),
      ),
    );
  }
}

class SignInForm extends StatefulWidget {
  const SignInForm({super.key, required this.controller});

  final TasksController controller;

  @override
  State<SignInForm> createState() => _SignInFormState();
}

class _SignInFormState extends State<SignInForm> {
  final _name = TextEditingController();
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _confirmation = TextEditingController();
  bool _signUp = false;

  @override
  void dispose() {
    _name.dispose();
    _email.dispose();
    _password.dispose();
    _confirmation.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final c = widget.controller;
    if (_signUp) {
      await c.signUp(_name.text, _email.text, _password.text, _confirmation.text);
    } else {
      await c.login(_email.text, _password.text);
    }
  }

  @override
  Widget build(BuildContext context) {
    final busy = widget.controller.busy;
    return ListView(
      padding: const EdgeInsets.all(24),
      children: [
        SegmentedButton<bool>(
          key: const Key('auth-mode'),
          segments: const [
            ButtonSegment(value: false, label: Text('Log in')),
            ButtonSegment(value: true, label: Text('Sign up')),
          ],
          selected: {_signUp},
          onSelectionChanged: (selection) => setState(() => _signUp = selection.first),
        ),
        const SizedBox(height: 16),
        if (_signUp)
          TextField(
            key: const Key('name'),
            controller: _name,
            decoration: const InputDecoration(labelText: 'Name'),
            textInputAction: TextInputAction.next,
          ),
        TextField(
          key: const Key('email'),
          controller: _email,
          decoration: const InputDecoration(labelText: 'Email'),
          keyboardType: TextInputType.emailAddress,
          autocorrect: false,
          textInputAction: TextInputAction.next,
        ),
        TextField(
          key: const Key('password'),
          controller: _password,
          decoration: const InputDecoration(labelText: 'Password'),
          obscureText: true,
          textInputAction: _signUp ? TextInputAction.next : TextInputAction.done,
        ),
        if (_signUp)
          TextField(
            key: const Key('confirmation'),
            controller: _confirmation,
            decoration: const InputDecoration(labelText: 'Confirm password'),
            obscureText: true,
          ),
        const SizedBox(height: 24),
        FilledButton(
          key: const Key('auth-submit'),
          onPressed: busy ? null : _submit,
          child: Text(_signUp ? 'Sign up' : 'Log in'),
        ),
      ],
    );
  }
}

class TaskList extends StatefulWidget {
  const TaskList({super.key, required this.controller});

  final TasksController controller;

  @override
  State<TaskList> createState() => _TaskListState();
}

class _TaskListState extends State<TaskList> {
  final _newTitle = TextEditingController();
  final _search = TextEditingController();

  @override
  void dispose() {
    _newTitle.dispose();
    _search.dispose();
    super.dispose();
  }

  Future<void> _add() async {
    if (await widget.controller.add(_newTitle.text)) _newTitle.clear();
  }

  Future<void> _runSearch() async {
    await widget.controller.search(_search.text);
  }

  void _clearSearch() {
    _search.clear();
    widget.controller.clearSearch();
  }

  Future<void> _rename(Task task) async {
    final title = await showDialog<String>(
      context: context,
      builder: (context) => _RenameDialog(initial: task.title),
    );
    if (title != null) await widget.controller.rename(task, title);
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final rows = c.displayedTasks;
    final searching = c.searchResults != null;
    final done = c.tasks.where((t) => t.done).length;
    final filterNote = c.filter == Filter.all ? '' : ' (${c.filter.name})';
    final summary = searching
        ? (c.searchResults!.isEmpty
            ? 'No tasks match your search.'
            : '${rows.length} search result${rows.length == 1 ? '' : 's'}$filterNote')
        : c.tasks.isEmpty
            ? (c.loadingTasks ? 'Loading tasks…' : 'No tasks yet. Add your first one above.')
            : '$done of ${c.tasks.length}${c.nextCursor != null ? '+' : ''} done'
                '${c.filter == Filter.all ? '' : ', showing ${c.filter.name}'}';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (c.email != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
            child: Text('Signed in as ${c.email}', key: const Key('account')),
          ),
        if (c.live != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
            child: Text(
              c.live!,
              key: const Key('live'),
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
        Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  key: const Key('new-task'),
                  controller: _newTitle,
                  maxLength: 200,
                  decoration: const InputDecoration(labelText: 'New task', counterText: ''),
                  textInputAction: TextInputAction.done,
                  onSubmitted: c.busy ? null : (_) => _add(),
                ),
              ),
              const SizedBox(width: 12),
              FilledButton(
                key: const Key('add-task'),
                onPressed: c.busy ? null : _add,
                child: const Text('Add'),
              ),
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  key: const Key('search'),
                  controller: _search,
                  maxLength: 200,
                  decoration: const InputDecoration(
                    labelText: 'Search',
                    counterText: '',
                  ),
                  textInputAction: TextInputAction.search,
                  autocorrect: false,
                  onSubmitted: c.busy ? null : (_) => _runSearch(),
                ),
              ),
              const SizedBox(width: 12),
              OutlinedButton(
                key: const Key('search-submit'),
                onPressed: c.busy ? null : _runSearch,
                child: const Text('Search'),
              ),
              if (searching) ...[
                const SizedBox(width: 8),
                TextButton(
                  key: const Key('search-clear'),
                  onPressed: c.busy ? null : _clearSearch,
                  child: const Text('Clear'),
                ),
              ],
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
          child: SegmentedButton<Filter>(
            key: const Key('filter'),
            segments: const [
              ButtonSegment(value: Filter.all, label: Text('All')),
              ButtonSegment(value: Filter.active, label: Text('Active')),
              ButtonSegment(value: Filter.done, label: Text('Done')),
            ],
            selected: {c.filter},
            onSelectionChanged: (selection) => c.setFilter(selection.first),
          ),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Text(summary, key: const Key('summary')),
        ),
        Expanded(
          child: ListView.builder(
            itemCount: rows.length + (!searching && c.nextCursor != null ? 1 : 0),
            itemBuilder: (context, index) {
              if (index == rows.length) {
                return Padding(
                  padding: const EdgeInsets.all(16),
                  child: OutlinedButton(
                    key: const Key('load-more'),
                    onPressed: c.busy ? null : c.loadMore,
                    child: const Text('Load more'),
                  ),
                );
              }
              final task = rows[index];
              return ListTile(
                key: ValueKey('task-${task.id}'),
                leading: Checkbox(
                  value: task.done,
                  onChanged: c.busy ? null : (value) => c.setDone(task, value ?? false),
                ),
                title: Text(
                  task.title,
                  style: task.done
                      ? const TextStyle(decoration: TextDecoration.lineThrough)
                      : null,
                ),
                trailing: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    IconButton(
                      tooltip: 'Rename ${task.title}',
                      onPressed: c.busy ? null : () => _rename(task),
                      icon: const Icon(Icons.edit),
                    ),
                    IconButton(
                      tooltip: 'Delete ${task.title}',
                      onPressed: c.busy ? null : () => c.delete(task),
                      icon: const Icon(Icons.delete),
                    ),
                  ],
                ),
              );
            },
          ),
        ),
      ],
    );
  }
}

class _RenameDialog extends StatefulWidget {
  const _RenameDialog({required this.initial});

  final String initial;

  @override
  State<_RenameDialog> createState() => _RenameDialogState();
}

class _RenameDialogState extends State<_RenameDialog> {
  late final TextEditingController _title = TextEditingController(text: widget.initial);

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Rename task'),
      content: TextField(
        key: const Key('rename-title'),
        controller: _title,
        autofocus: true,
        maxLength: 200,
        decoration: const InputDecoration(labelText: 'Title'),
        onSubmitted: (value) => Navigator.of(context).pop(value),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('rename-save'),
          onPressed: () => Navigator.of(context).pop(_title.text),
          child: const Text('Save'),
        ),
      ],
    );
  }
}

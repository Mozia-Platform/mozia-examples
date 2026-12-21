import NetInfo from '@react-native-community/netinfo';
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  useColorScheme,
} from 'react-native';

import { ConfigurationError, parseEnvironment, type MoziaEnvironment } from './config';
import type { Task } from './records';
import { keychainStore, type TokenStore } from './session';
import { TasksStore, displayedTasks, type Filter, type TasksState } from './store';

interface AppProps {
  /** The PUBLIC values from src/mozia.config.json. */
  values: Record<string, string | undefined>;
  /** Replaceable by tests, which must not touch the platform's secure storage. */
  tokenStore?: TokenStore;
}

export default function App({ values, tokenStore = keychainStore }: AppProps) {
  const env = useMemo<MoziaEnvironment | string>(() => {
    try {
      return parseEnvironment(values, { android: Platform.OS === 'android', release: !__DEV__ });
    } catch (error) {
      if (error instanceof ConfigurationError) return error.message;
      throw error;
    }
  }, [values]);
  const theme = useTheme();

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: theme.bg }]}>
      <StatusBar barStyle={theme.dark ? 'light-content' : 'dark-content'} />
      {typeof env === 'string'
        ? <ConfigurationErrorScreen message={env} theme={theme} />
        : <TasksApp env={env} tokenStore={tokenStore} theme={theme} />}
    </SafeAreaView>
  );
}

// ---- theme ---------------------------------------------------------------------------------

interface Theme {
  dark: boolean;
  bg: string;
  surface: string;
  ink: string;
  muted: string;
  line: string;
  accent: string;
  danger: string;
  errorBg: string;
  noticeBg: string;
}

function useTheme(): Theme {
  const dark = useColorScheme() === 'dark';
  return dark
    ? { dark, bg: '#0b1220', surface: '#111a2e', ink: '#e6ebf5', muted: '#9aa6bd', line: '#26324d',
      accent: '#6f9dfd', danger: '#ff8a80', errorBg: '#3a1513', noticeBg: '#0f2a1d' }
    : { dark, bg: '#f6f7fb', surface: '#ffffff', ink: '#101828', muted: '#5b6475', line: '#d9deea',
      accent: '#0157fb', danger: '#b42318', errorBg: '#fef3f2', noticeBg: '#ecfdf3' };
}

// ---- screens -------------------------------------------------------------------------------

function ConfigurationErrorScreen({ message, theme }: { message: string; theme: Theme }) {
  return (
    <View style={styles.body}>
      <Text style={[styles.title, { color: theme.ink }]}>This build is not configured</Text>
      <Text testID="configuration-error" style={{ color: theme.ink }}>{message}</Text>
    </View>
  );
}

function TasksApp({ env, tokenStore, theme }: { env: MoziaEnvironment; tokenStore: TokenStore; theme: Theme }) {
  const [store] = useState(() => new TasksStore(env, tokenStore));
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);

  useEffect(() => {
    void store.restore();
    // Offline and back: the store re-reads the list (or retries the session check).
    return NetInfo.addEventListener((net) => store.setOnline(net.isConnected !== false));
  }, [store]);

  const signedIn = state.phase === 'signedIn';
  return (
    <View style={styles.flex}>
      <View style={[styles.bar, { backgroundColor: theme.surface, borderColor: theme.line }]}>
        <Text style={[styles.title, { color: theme.ink }]} accessibilityRole="header">Mozia Tasks</Text>
        {signedIn && (
          <View style={styles.row}>
            <Action label="Refresh" onPress={store.refresh} disabled={state.busy} theme={theme} kind="secondary" testID="refresh" />
            <Action label="Log out" onPress={store.logout} disabled={state.busy} theme={theme} kind="secondary" testID="logout" />
          </View>
        )}
      </View>
      {state.busy || state.loadingTasks
        ? <ActivityIndicator testID="busy" color={theme.accent} style={styles.progress} />
        : <View style={styles.progress} />}
      {!state.online && <Banner text="You're offline. Changes can't reach Mozia until you're back." theme={theme} />}
      {state.error ? <Banner text={state.error} error theme={theme} onDismiss={store.dismissError} testID="error" /> : null}
      {state.notice ? <Banner text={state.notice} theme={theme} testID="notice" /> : null}
      {state.phase === 'restoring' && (
        <View style={styles.center}>
          <ActivityIndicator color={theme.accent} />
          <Text style={{ color: theme.muted }}>Checking your session…</Text>
        </View>
      )}
      {state.phase === 'restoreFailed' && (
        <View style={styles.center}>
          <Text style={{ color: theme.ink }}>Your session could not be checked. Mozia may be unreachable.</Text>
          <Action label="Try again" onPress={store.restore} theme={theme} testID="retry-restore" />
          <Action label="Use another account" onPress={store.forgetSession} theme={theme} kind="secondary" testID="forget-session" />
        </View>
      )}
      {state.phase === 'signedOut' && <SignInForm store={store} busy={state.busy} theme={theme} />}
      {signedIn && <TaskList store={store} state={state} theme={theme} />}
    </View>
  );
}

function SignInForm({ store, busy, theme }: { store: TasksStore; busy: boolean; theme: Theme }) {
  const [signUp, setSignUp] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');

  const submit = () => {
    if (signUp) void store.signUp(name, email, password, confirmation);
    else void store.login(email, password);
  };

  return (
    <View style={styles.body}>
      <View style={styles.row} accessibilityRole="tablist">
        <Action label="Log in" onPress={() => setSignUp(false)} theme={theme} kind={signUp ? 'secondary' : 'primary'} testID="tab-login" />
        <Action label="Sign up" onPress={() => setSignUp(true)} theme={theme} kind={signUp ? 'primary' : 'secondary'} testID="tab-signup" />
      </View>
      {signUp && <Field label="Name" value={name} onChangeText={setName} theme={theme} testID="name" />}
      <Field label="Email" value={email} onChangeText={setEmail} theme={theme} testID="email"
        keyboardType="email-address" autoCapitalize="none" autoComplete="email" />
      <Field label="Password" value={password} onChangeText={setPassword} theme={theme} testID="password" secureTextEntry />
      {signUp && (
        <Field label="Confirm password" value={confirmation} onChangeText={setConfirmation} theme={theme}
          testID="confirmation" secureTextEntry />
      )}
      <Action label={signUp ? 'Sign up' : 'Log in'} onPress={submit} disabled={busy} theme={theme} testID="auth-submit" />
    </View>
  );
}

function TaskList({ store, state, theme }: { store: TasksStore; state: TasksState; theme: Theme }) {
  const [title, setTitle] = useState('');
  const [query, setQuery] = useState('');
  const [renaming, setRenaming] = useState<Task | null>(null);
  const searching = state.searchResults !== null;
  const rows = displayedTasks(state);
  const done = state.tasks.filter((t) => t.done).length;
  const filterNote = state.filter === 'all' ? '' : ` (${state.filter})`;
  const summary = searching
    ? (state.searchResults!.length === 0 ? 'No tasks match your search.'
      : `${rows.length} search result${rows.length === 1 ? '' : 's'}${filterNote}`)
    : state.tasks.length === 0
      ? (state.loadingTasks ? 'Loading tasks…' : 'No tasks yet. Add your first one above.')
      : `${done} of ${state.tasks.length}${state.nextCursor ? '+' : ''} done${state.filter === 'all' ? '' : `, showing ${state.filter}`}`;

  const add = async () => {
    if (await store.add(title)) setTitle('');
  };
  const runSearch = () => { void store.search(query); };
  const clearSearch = () => { setQuery(''); store.clearSearch(); };

  return (
    <View style={[styles.body, styles.flex]}>
      {state.email ? <Text testID="account" style={{ color: theme.muted }}>Signed in as {state.email}</Text> : null}
      {state.live ? <Text testID="live" style={{ color: theme.muted }}>{state.live}</Text> : null}
      <View style={styles.row}>
        <View style={styles.flex}>
          <Field label="New task" value={title} onChangeText={setTitle} theme={theme} testID="new-task"
            maxLength={200} onSubmitEditing={add} returnKeyType="done" />
        </View>
        <Action label="Add" onPress={add} disabled={state.busy} theme={theme} testID="add-task" />
      </View>
      <View style={styles.row}>
        <View style={styles.flex}>
          <Field label="Search" value={query} onChangeText={setQuery} theme={theme} testID="search"
            maxLength={200} onSubmitEditing={runSearch} returnKeyType="search" autoCapitalize="none" />
        </View>
        <Action label="Search" onPress={runSearch} disabled={state.busy} theme={theme} kind="secondary" testID="search-submit" />
        {searching && (
          <Action label="Clear" onPress={clearSearch} disabled={state.busy} theme={theme} kind="secondary" testID="search-clear" />
        )}
      </View>
      <View style={styles.row} accessibilityRole="tablist">
        {(['all', 'active', 'done'] as Filter[]).map((f) => (
          <Action key={f} label={f[0].toUpperCase() + f.slice(1)} onPress={() => store.setFilter(f)}
            theme={theme} kind={state.filter === f ? 'primary' : 'secondary'} testID={`filter-${f}`} />
        ))}
      </View>
      <Text testID="summary" style={{ color: theme.muted }} accessibilityLiveRegion="polite">{summary}</Text>
      <FlatList
        style={styles.flex}
        data={rows}
        keyExtractor={(task) => String(task.id)}
        renderItem={({ item: task }) => (
          <View style={[styles.task, { borderColor: theme.line }]} testID={`task-${task.id}`}>
            <Switch
              value={task.done}
              onValueChange={(value) => void store.setDone(task, value)}
              disabled={state.busy}
              accessibilityLabel={`Done: ${task.title}`}
            />
            <Text style={[styles.flex, { color: task.done ? theme.muted : theme.ink },
              task.done && styles.doneText]}>{task.title}</Text>
            <Action label="Rename" onPress={() => setRenaming(task)} disabled={state.busy} theme={theme}
              kind="secondary" accessibilityLabel={`Rename ${task.title}`} />
            <Action label="Delete" onPress={() => void store.delete(task)} disabled={state.busy} theme={theme}
              kind="danger" accessibilityLabel={`Delete ${task.title}`} />
          </View>
        )}
        ListFooterComponent={!searching && state.nextCursor ? (
          <Action label="Load more" onPress={store.loadMore} disabled={state.busy} theme={theme}
            kind="secondary" testID="load-more" />
        ) : null}
      />
      {renaming && (
        <RenameDialog
          task={renaming}
          theme={theme}
          onCancel={() => setRenaming(null)}
          onSave={(newTitle) => {
            setRenaming(null);
            void store.rename(renaming, newTitle);
          }}
        />
      )}
    </View>
  );
}

function RenameDialog({ task, theme, onCancel, onSave }: {
  task: Task;
  theme: Theme;
  onCancel: () => void;
  onSave: (title: string) => void;
}) {
  const [title, setTitle] = useState(task.title);
  return (
    <Modal transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.scrim}>
        <View style={[styles.dialog, { backgroundColor: theme.surface }]}>
          <Text style={[styles.title, { color: theme.ink }]}>Rename task</Text>
          <Field label="Title" value={title} onChangeText={setTitle} theme={theme} testID="rename-title"
            maxLength={200} autoFocus onSubmitEditing={() => onSave(title)} />
          <View style={styles.row}>
            <Action label="Cancel" onPress={onCancel} theme={theme} kind="secondary" />
            <Action label="Save" onPress={() => onSave(title)} theme={theme} testID="rename-save" />
          </View>
        </View>
      </View>
    </Modal>
  );
}

// ---- building blocks -----------------------------------------------------------------------

function Banner({ text, error = false, theme, onDismiss, testID }: {
  text: string;
  error?: boolean;
  theme: Theme;
  onDismiss?: () => void;
  testID?: string;
}) {
  return (
    <View
      style={[styles.banner, { backgroundColor: error ? theme.errorBg : theme.noticeBg, borderColor: error ? theme.danger : theme.line }]}
      accessibilityLiveRegion={error ? 'assertive' : 'polite'}
      accessibilityRole={error ? 'alert' : undefined}>
      <Text testID={testID} style={[styles.flex, { color: error ? theme.danger : theme.ink }]}>{text}</Text>
      {onDismiss && <Action label="Dismiss" onPress={onDismiss} theme={theme} kind="secondary" />}
    </View>
  );
}

function Field({ label, theme, testID, ...input }: React.ComponentProps<typeof TextInput> & {
  label: string;
  theme: Theme;
  testID?: string;
}) {
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: theme.ink }]}>{label}</Text>
      <TextInput
        {...input}
        testID={testID}
        accessibilityLabel={label}
        placeholderTextColor={theme.muted}
        style={[styles.input, { color: theme.ink, borderColor: theme.line, backgroundColor: theme.bg }]}
      />
    </View>
  );
}

function Action({ label, onPress, disabled = false, theme, kind = 'primary', testID, accessibilityLabel }: {
  label: string;
  onPress: () => unknown;
  disabled?: boolean;
  theme: Theme;
  kind?: 'primary' | 'secondary' | 'danger';
  testID?: string;
  accessibilityLabel?: string;
}) {
  const color = kind === 'danger' ? theme.danger : theme.accent;
  return (
    <Pressable
      onPress={() => { void onPress(); }}
      disabled={disabled}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.button,
        { borderColor: color, backgroundColor: kind === 'primary' ? color : 'transparent' },
        (pressed || disabled) && styles.dimmed,
      ]}>
      <Text style={[styles.buttonText, { color: kind === 'primary' ? '#ffffff' : color }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  flex: { flex: 1 },
  bar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 18, fontWeight: '600', marginBottom: 8 },
  body: { padding: 16, gap: 12 },
  center: { padding: 24, gap: 12, alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  progress: { height: 20 },
  banner: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    marginHorizontal: 16, marginBottom: 8, padding: 10, borderRadius: 8, borderWidth: 1,
  },
  field: { gap: 4 },
  label: { fontWeight: '600' },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 16 },
  task: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth,
  },
  doneText: { textDecorationLine: 'line-through' },
  button: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8, alignItems: 'center' },
  buttonText: { fontWeight: '600' },
  dimmed: { opacity: 0.55 },
  scrim: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: 'rgba(0,0,0,0.4)' },
  dialog: { borderRadius: 12, padding: 20, gap: 12 },
});

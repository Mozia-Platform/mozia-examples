import NetInfo from '@react-native-community/netinfo';
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  useColorScheme,
} from 'react-native';

import { ConfigurationError, parseChatConfig, type ChatConfig } from './config';
import { createRelayClient } from './relay';
import { keychainStore, type TokenStore } from './session';
import { ChatStore, type ChatState, type Conversation } from './store';
import type { Message } from './timeline';

interface AppProps {
  /** The PUBLIC values from src/chat.config.json. */
  values: Record<string, string | undefined>;
  /** Replaceable by tests, which must not touch the platform's secure storage. */
  tokenStore?: TokenStore;
}

const QUALIFICATION = 'Not yet security-qualified: senders are verified by the chat relay, not by Mozia Core. Don\'t share anything private.';

export default function App({ values, tokenStore = keychainStore }: AppProps) {
  const config = useMemo<ChatConfig | string>(() => {
    try {
      return parseChatConfig(values, { android: Platform.OS === 'android', release: !__DEV__ });
    } catch (error) {
      if (error instanceof ConfigurationError) return error.message;
      throw error;
    }
  }, [values]);
  const theme = useTheme();
  return (
    <SafeAreaView style={[styles.flex, { backgroundColor: theme.bg }]}>
      <StatusBar barStyle={theme.dark ? 'light-content' : 'dark-content'} />
      <View style={[styles.bar, { backgroundColor: theme.surface, borderColor: theme.line }]}>
        <Text style={[styles.title, { color: theme.ink }]} accessibilityRole="header">Mozia Chat</Text>
      </View>
      {/* Always visible: the Secure Chat gate is closed. */}
      <Text testID="qualification" style={[styles.qualification, { backgroundColor: theme.warnBg, color: theme.warnInk }]}>{QUALIFICATION}</Text>
      {typeof config === 'string'
        ? <View style={styles.body}><Text style={[styles.title, { color: theme.ink }]}>This build is not configured</Text><Text testID="configuration-error" style={{ color: theme.ink }}>{config}</Text></View>
        : <ChatApp config={config} tokenStore={tokenStore} theme={theme} />}
    </SafeAreaView>
  );
}

// ---- theme ---------------------------------------------------------------------------------

interface Theme {
  dark: boolean; bg: string; surface: string; ink: string; muted: string; line: string;
  accent: string; danger: string; errorBg: string; noticeBg: string; warnBg: string; warnInk: string; mine: string;
}

function useTheme(): Theme {
  const dark = useColorScheme() === 'dark';
  return dark
    ? { dark, bg: '#0b1220', surface: '#111a2e', ink: '#e6ebf5', muted: '#9aa6bd', line: '#26324d', accent: '#6f9dfd',
      danger: '#ff8a80', errorBg: '#3a1513', noticeBg: '#0f2a1d', warnBg: '#3a2a0c', warnInk: '#fec84b', mine: '#1b2a4d' }
    : { dark, bg: '#f6f7fb', surface: '#ffffff', ink: '#101828', muted: '#5b6475', line: '#d9deea', accent: '#0157fb',
      danger: '#b42318', errorBg: '#fef3f2', noticeBg: '#ecfdf3', warnBg: '#fffaeb', warnInk: '#93370d', mine: '#e8f0ff' };
}

// ---- screens -------------------------------------------------------------------------------

function ChatApp({ config, tokenStore, theme }: { config: ChatConfig; tokenStore: TokenStore; theme: Theme }) {
  const [store] = useState(() => new ChatStore(config, tokenStore, createRelayClient(config.relayURL)));
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);

  useEffect(() => {
    void store.restore();
    return NetInfo.addEventListener((net) => store.setOnline(net.isConnected !== false));
  }, [store]);

  return (
    <View style={styles.flex}>
      {state.busy ? <ActivityIndicator testID="busy" color={theme.accent} style={styles.progress} /> : <View style={styles.progress} />}
      {!state.online ? <Banner text="You're offline. Messages can't be sent until you're back." theme={theme} /> : null}
      {state.error ? <Banner text={state.error} error theme={theme} onDismiss={store.dismissError} testID="error" /> : null}
      {state.notice ? <Banner text={state.notice} theme={theme} testID="notice" /> : null}
      {state.phase === 'restoring' ? <View style={styles.center}><ActivityIndicator color={theme.accent} /><Text style={{ color: theme.muted }}>Checking your session…</Text></View> : null}
      {state.phase === 'restoreFailed' ? (
        <View style={styles.center}>
          <Text style={{ color: theme.ink }}>Your session could not be checked. Mozia may be unreachable.</Text>
          <Action label="Try again" onPress={store.restore} theme={theme} testID="retry-restore" />
          <Action label="Use another account" onPress={store.forget} theme={theme} kind="secondary" />
        </View>
      ) : null}
      {state.phase === 'signedOut' ? <SignIn store={store} busy={state.busy} theme={theme} /> : null}
      {state.phase === 'signedIn' && state.openId === null ? <ConversationList store={store} state={state} theme={theme} /> : null}
      {state.phase === 'signedIn' && state.openId !== null ? <ConversationView store={store} state={state} theme={theme} /> : null}
    </View>
  );
}

function SignIn({ store, busy, theme }: { store: ChatStore; busy: boolean; theme: Theme }) {
  const [signUp, setSignUp] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const submit = () => {
    if (signUp) void store.signUp(name, email, password, confirmation);
    else void store.logIn(email, password);
  };
  return (
    <ScrollView contentContainerStyle={styles.body}>
      <View style={styles.row}>
        <Action label="Log in" onPress={() => setSignUp(false)} theme={theme} kind={signUp ? 'secondary' : 'primary'} testID="tab-login" />
        <Action label="Sign up" onPress={() => setSignUp(true)} theme={theme} kind={signUp ? 'primary' : 'secondary'} testID="tab-signup" />
      </View>
      {signUp ? <Field label="Name" value={name} onChangeText={setName} theme={theme} testID="name" /> : null}
      <Field label="Email" value={email} onChangeText={setEmail} theme={theme} testID="email" keyboardType="email-address" autoCapitalize="none" />
      <Field label="Password" value={password} onChangeText={setPassword} theme={theme} testID="password" secureTextEntry />
      {signUp ? <Field label="Confirm password" value={confirmation} onChangeText={setConfirmation} theme={theme} testID="confirmation" secureTextEntry /> : null}
      <Action label={signUp ? 'Sign up' : 'Log in'} onPress={submit} disabled={busy} theme={theme} testID="auth-submit" />
    </ScrollView>
  );
}

function ConversationList({ store, state, theme }: { store: ChatStore; state: ChatState; theme: Theme }) {
  const [creating, setCreating] = useState(false);
  return (
    <View style={[styles.body, styles.flex]}>
      <Text style={{ color: theme.muted }}>Signed in as {state.account?.name ?? state.account?.email ?? `user ${state.account?.id}`}</Text>
      {state.live ? <Text style={{ color: theme.muted }} accessibilityLiveRegion="polite">{state.live}</Text> : null}
      <View style={styles.row}>
        <Action label="New conversation" onPress={() => setCreating(true)} disabled={state.busy} theme={theme} testID="new-conversation" />
        <Action label="Refresh" onPress={store.refresh} disabled={state.busy} theme={theme} kind="secondary" />
        <Action label="Log out" onPress={store.logOut} disabled={state.busy} theme={theme} kind="secondary" testID="logout" />
      </View>
      <FlatList
        style={styles.flex}
        data={state.conversations}
        keyExtractor={(c) => String(c.id)}
        ListEmptyComponent={<Text style={{ color: theme.muted }}>No conversations yet.</Text>}
        renderItem={({ item }) => (
          <Pressable onPress={() => void store.open(item.id)} accessibilityRole="button" style={[styles.listItem, { borderColor: theme.line }]}>
            <Text style={{ color: theme.ink, fontWeight: '600' }}>{item.title || `Conversation ${item.id}`}</Text>
            <Text style={{ color: theme.muted }}>{item.memberIds.length} members</Text>
          </Pressable>
        )}
      />
      {creating ? <NewConversation store={store} busy={state.busy} theme={theme} onClose={() => setCreating(false)} /> : null}
    </View>
  );
}

function ConversationView({ store, state, theme }: { store: ChatStore; state: ChatState; theme: Theme }) {
  const [body, setBody] = useState('');
  const [managing, setManaging] = useState(false);
  const list = useRef<FlatList<Message>>(null);
  const conversation: Conversation = state.conversations.find((c) => c.id === state.openId)
    ?? { id: state.openId ?? 0, title: '', memberIds: [], creatorId: null };
  const isCreator = conversation.creatorId === state.account?.id;
  const send = () => {
    const text = body;
    setBody('');
    void store.send(text);
  };
  return (
    <View style={styles.flex}>
      <View style={[styles.bar, { borderColor: theme.line }]}>
        <Action label="Back" onPress={store.close} theme={theme} kind="secondary" />
        <Text style={[styles.flex, { color: theme.ink, fontWeight: '600', marginHorizontal: 8 }]} numberOfLines={1}>
          {conversation.title || `Conversation ${conversation.id}`}
        </Text>
        {isCreator ? <Action label="Members" onPress={() => setManaging(true)} theme={theme} kind="secondary" testID="members" /> : null}
      </View>
      <FlatList
        ref={list}
        style={styles.flex}
        contentContainerStyle={styles.body}
        data={state.messages}
        keyExtractor={(m) => String(m.id ?? m.clientMsgId)}
        onContentSizeChange={() => list.current?.scrollToEnd({ animated: false })}
        ListHeaderComponent={state.hasOlder ? <Action label="Older messages" onPress={store.older} disabled={state.busy} theme={theme} kind="secondary" /> : null}
        ListEmptyComponent={<Text style={{ color: theme.muted }}>No messages yet.</Text>}
        renderItem={({ item }) => {
          const mine = item.senderId === state.account?.id;
          return (
            <View style={[styles.bubble, { borderColor: item.state === 'failed' ? theme.danger : theme.line, backgroundColor: mine ? theme.mine : theme.surface, alignSelf: mine ? 'flex-end' : 'flex-start' }]}>
              {/* The sender comes from the relay, which verified the session; Core itself does not. */}
              <Text style={{ color: theme.muted, fontSize: 12 }}>
                {item.senderName ?? `User ${item.senderId}`} · verified by the relay{item.state === 'sending' ? ' · sending…' : ''}
              </Text>
              <Text style={{ color: theme.ink }}>{item.body}</Text>
              {item.state === 'failed' ? (
                <View style={styles.row}>
                  <Text style={[styles.flex, { color: theme.danger }]}>{item.error}</Text>
                  <Action label="Retry" onPress={() => store.retry(item)} theme={theme} kind="secondary" />
                </View>
              ) : null}
            </View>
          );
        }}
      />
      <View style={[styles.composer, { borderColor: theme.line, backgroundColor: theme.surface }]}>
        <TextInput
          value={body}
          onChangeText={setBody}
          maxLength={4000}
          multiline
          accessibilityLabel="Message"
          testID="composer"
          placeholderTextColor={theme.muted}
          style={[styles.input, styles.flex, { color: theme.ink, borderColor: theme.line, backgroundColor: theme.bg }]}
        />
        <Action label="Send" onPress={send} disabled={!body.trim()} theme={theme} testID="send" />
      </View>
      {managing ? <Members store={store} conversation={conversation} busy={state.busy} theme={theme} onClose={() => setManaging(false)} /> : null}
    </View>
  );
}

function MemberPicker({ store, selected, onChange, exclude, theme }: {
  store: ChatStore; selected: number[]; onChange: (ids: number[]) => void; exclude: number[]; theme: Theme;
}) {
  const [people, setPeople] = useState<{ id: number; name: string | null }[] | null>(null);
  useEffect(() => { void store.directory().then(setPeople); }, [store]);
  if (people === null) return <ActivityIndicator color={theme.accent} />;
  const shown = people.filter((p) => !exclude.includes(p.id));
  if (shown.length === 0) return <Text style={{ color: theme.muted }}>Nobody else is in the chat directory yet.</Text>;
  return (
    <View>
      {shown.map((p) => (
        <View key={p.id} style={styles.row}>
          <Switch
            value={selected.includes(p.id)}
            onValueChange={(on) => onChange(on ? [...selected, p.id] : selected.filter((x) => x !== p.id))}
            accessibilityLabel={`Add ${p.name ?? `user ${p.id}`}`}
          />
          <Text style={{ color: theme.ink }}>{p.name ?? `User ${p.id}`}</Text>
        </View>
      ))}
    </View>
  );
}

function NewConversation({ store, busy, theme, onClose }: { store: ChatStore; busy: boolean; theme: Theme; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [members, setMembers] = useState<number[]>([]);
  const start = async () => {
    if (await store.createConversation(title, members)) onClose();
  };
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.scrim}>
        <ScrollView contentContainerStyle={[styles.dialog, { backgroundColor: theme.surface }]}>
          <Text style={[styles.title, { color: theme.ink }]}>New conversation</Text>
          <Field label="Title" value={title} onChangeText={setTitle} theme={theme} maxLength={200} testID="conversation-title" />
          <MemberPicker store={store} selected={members} onChange={setMembers} exclude={[]} theme={theme} />
          <View style={styles.row}>
            <Action label="Cancel" onPress={onClose} theme={theme} kind="secondary" />
            <Action label="Start" onPress={start} disabled={busy || !title.trim()} theme={theme} testID="start-conversation" />
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

function Members({ store, conversation, busy, theme, onClose }: {
  store: ChatStore; conversation: Conversation; busy: boolean; theme: Theme; onClose: () => void;
}) {
  const [add, setAdd] = useState<number[]>([]);
  const others = conversation.memberIds.filter((id) => id !== conversation.creatorId);
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.scrim}>
        <ScrollView contentContainerStyle={[styles.dialog, { backgroundColor: theme.surface }]}>
          <Text style={[styles.title, { color: theme.ink }]}>Members</Text>
          <Text style={{ color: theme.muted }}>Removing someone stops their sending at once, then removes their access to every message.</Text>
          {others.map((id) => (
            <Action key={id} label={`Remove user ${id}`} onPress={() => store.changeMembers([], [id])} disabled={busy} theme={theme} kind="danger" />
          ))}
          <MemberPicker store={store} selected={add} onChange={setAdd} exclude={conversation.memberIds} theme={theme} />
          <View style={styles.row}>
            <Action label="Close" onPress={onClose} theme={theme} kind="secondary" />
            <Action label="Add selected" onPress={async () => { await store.changeMembers(add, []); setAdd([]); }} disabled={busy || add.length === 0} theme={theme} />
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

// ---- building blocks -----------------------------------------------------------------------

function Banner({ text, error = false, theme, onDismiss, testID }: { text: string; error?: boolean; theme: Theme; onDismiss?: () => void; testID?: string }) {
  return (
    <View
      style={[styles.banner, { backgroundColor: error ? theme.errorBg : theme.noticeBg, borderColor: error ? theme.danger : theme.line }]}
      accessibilityLiveRegion={error ? 'assertive' : 'polite'}
      accessibilityRole={error ? 'alert' : undefined}>
      <Text testID={testID} style={[styles.flex, { color: error ? theme.danger : theme.ink }]}>{text}</Text>
      {onDismiss ? <Action label="Dismiss" onPress={onDismiss} theme={theme} kind="secondary" /> : null}
    </View>
  );
}

function Field({ label, theme, testID, ...input }: React.ComponentProps<typeof TextInput> & { label: string; theme: Theme; testID?: string }) {
  return (
    <View style={styles.field}>
      <Text style={{ color: theme.ink, fontWeight: '600' }}>{label}</Text>
      <TextInput {...input} testID={testID} accessibilityLabel={label} placeholderTextColor={theme.muted}
        style={[styles.input, { color: theme.ink, borderColor: theme.line, backgroundColor: theme.bg }]} />
    </View>
  );
}

function Action({ label, onPress, disabled = false, theme, kind = 'primary', testID }: {
  label: string; onPress: () => unknown; disabled?: boolean; theme: Theme; kind?: 'primary' | 'secondary' | 'danger'; testID?: string;
}) {
  const color = kind === 'danger' ? theme.danger : theme.accent;
  return (
    <Pressable
      onPress={() => { void onPress(); }}
      disabled={disabled}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [styles.button, { borderColor: color, backgroundColor: kind === 'primary' ? color : 'transparent' }, (pressed || disabled) && styles.dimmed]}>
      <Text style={{ color: kind === 'primary' ? '#ffffff' : color, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 18, fontWeight: '600', marginBottom: 6 },
  qualification: { paddingHorizontal: 16, paddingVertical: 8, fontSize: 13 },
  body: { padding: 16, gap: 10 },
  center: { padding: 24, gap: 12, alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  progress: { height: 20 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginBottom: 8, padding: 10, borderRadius: 8, borderWidth: 1 },
  field: { gap: 4 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 16 },
  listItem: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  bubble: { maxWidth: '80%', padding: 10, borderRadius: 10, borderWidth: 1, gap: 2 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 10, borderTopWidth: StyleSheet.hairlineWidth },
  button: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8, alignItems: 'center' },
  dimmed: { opacity: 0.55 },
  scrim: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: 'rgba(0,0,0,0.4)' },
  dialog: { borderRadius: 12, padding: 20, gap: 12 },
});

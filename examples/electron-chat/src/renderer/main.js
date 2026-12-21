// Mozia Chat renderer: React through React.createElement (no JSX, so no build plugin). It has no
// network access of its own (CSP connect-src 'none') and sees no session token: everything goes
// through window.chat, the preload's narrow API, and every answer is plain data:
//   { ok: true, data } or { ok: false, error: { code, status, message, retryAfter? } }.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

const h = React.createElement;
const chat = window.chat;

function describe(error) {
  if (!error) return '';
  const status = error.status ? ` (${error.status})` : '';
  const wait = error.retryAfter ? ` Try again in ${error.retryAfter} s.` : '';
  return `${error.code ?? 'ERROR'}${status}: ${error.message}${wait}`;
}

function App() {
  const [status, setStatus] = useState(null);
  useEffect(() => { chat.status().then((r) => setStatus(r.ok ? r.data : { configured: false, error: describe(r.error) })); }, []);
  if (!status) return null;
  return h('div', { className: 'app' },
    h('div', { className: 'bar' }, h('h1', null, 'Mozia Chat')),
    // Always visible: the Secure Chat gate is closed.
    h('p', { className: 'qualification', role: 'note' }, status.banner ?? 'Not yet security-qualified.'),
    status.configured
      ? h(Chat)
      : h('div', { className: 'card' }, h('h2', null, 'This build is not configured'), h('p', null, status.error)));
}

function Chat() {
  const [phase, setPhase] = useState('restoring');
  const [account, setAccount] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [conversations, setConversations] = useState([]);
  const [openId, setOpenId] = useState(null);
  const [timeline, setTimeline] = useState({ messages: [], hasOlder: false });
  const [connection, setConnection] = useState(null);
  const openRef = useRef(null);
  openRef.current = openId;

  const signedOut = useCallback((message) => {
    setPhase('signedOut');
    setAccount(null);
    setConversations([]);
    setOpenId(null);
    setTimeline({ messages: [], hasOlder: false });
    setConnection(null);
    setNotice(message ?? '');
  }, []);

  useEffect(() => chat.onEvent((event) => {
    if (event.type === 'conversations') setConversations(event.conversations);
    if (event.type === 'messages' && event.conversationId === openRef.current) setTimeline(event);
    if (event.type === 'connection') setConnection(event);
    if (event.type === 'conversation-closed' && event.conversationId === openRef.current) {
      setOpenId(null);
      setNotice(event.message);
    }
    if (event.type === 'session-ended') signedOut(event.message);
  }), [signedOut]);

  // Runs one call with the controls disabled; errors become a message.
  const run = useCallback(async (call) => {
    setBusy(true);
    setError('');
    try {
      const r = await call();
      if (!r.ok) { setError(describe(r.error)); return null; }
      return r.data;
    } finally {
      setBusy(false);
    }
  }, []);

  const restore = useCallback(async () => {
    setPhase('restoring');
    const r = await chat.auth.restore();
    if (!r.ok) { setError(describe(r.error)); setPhase('signedOut'); return; }
    if (r.data.signedIn) { setAccount(r.data.account); setPhase('signedIn'); return; }
    if (r.data.restoreFailed) { setError(describe(r.data.error)); setPhase('restoreFailed'); return; }
    signedOut(r.data.notice);
  }, [signedOut]);
  useEffect(() => { restore(); }, [restore]);

  const onSignedIn = (data) => {
    if (!data) return;
    setAccount(data);
    setPhase('signedIn');
    setNotice(data.persistent ? '' : 'This computer cannot store the session securely, so you will sign in again next time.');
  };

  const open = async (id) => {
    setOpenId(id);
    setTimeline({ messages: [], hasOlder: false });
    const data = await run(() => chat.messages.open(id));
    if (data) setTimeline(data);
  };

  const logOut = async () => {
    const data = await run(() => chat.auth.logOut());
    signedOut(data?.revoked === false ? 'Logged out on this computer; the server could not revoke the session.' : 'You are logged out.');
  };

  return h(React.Fragment, null,
    error ? h('p', { className: 'message-line error', role: 'alert' }, error) : null,
    notice ? h('p', { className: 'message-line', role: 'status' }, notice) : null,
    phase === 'restoring' ? h('div', { className: 'card' }, 'Checking your session…') : null,
    phase === 'restoreFailed' ? h('div', { className: 'card' },
      h('p', null, 'Your session could not be checked. Mozia may be unreachable.'),
      h('div', { className: 'row' },
        h('button', { onClick: restore }, 'Try again'),
        h('button', { className: 'secondary', onClick: async () => { await chat.auth.forget(); signedOut(); } }, 'Use another account'))) : null,
    phase === 'signedOut' ? h(SignIn, { busy, run, onSignedIn }) : null,
    phase === 'signedIn' ? h('div', { className: 'layout' },
      h(Sidebar, { account, conversations, openId, busy, run, onOpen: open, onLogOut: logOut, connection }),
      openId
        ? h(Conversation, {
          key: openId, account, busy, run, timeline,
          conversation: conversations.find((c) => c.id === openId) ?? { id: openId, title: '', memberIds: [], creatorId: null },
        })
        : h('div', { className: 'pane' }, h('p', { className: 'muted', style: { padding: 16 } }, 'Pick a conversation, or start one.'))) : null);
}

function SignIn({ busy, run, onSignedIn }) {
  const [signUp, setSignUp] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '', passwordConfirmation: '' });
  const field = (name, label, type = 'text', autoComplete) => h('label', null, label,
    h('input', { type, value: form[name], autoComplete, onChange: (e) => setForm({ ...form, [name]: e.target.value }) }));
  const submit = async (e) => {
    e.preventDefault();
    const data = await run(() => (signUp ? chat.auth.signUp(form) : chat.auth.logIn({ email: form.email, password: form.password })));
    onSignedIn(data);
  };
  return h('form', { className: 'card', onSubmit: submit },
    h('h2', null, signUp ? 'Create an account' : 'Sign in'),
    h('div', { className: 'row', role: 'tablist' },
      h('button', { type: 'button', className: signUp ? 'secondary' : '', onClick: () => setSignUp(false) }, 'Log in'),
      h('button', { type: 'button', className: signUp ? '' : 'secondary', onClick: () => setSignUp(true) }, 'Sign up')),
    signUp ? field('name', 'Name', 'text', 'name') : null,
    field('email', 'Email', 'email', 'email'),
    field('password', 'Password', 'password', signUp ? 'new-password' : 'current-password'),
    signUp ? field('passwordConfirmation', 'Confirm password', 'password', 'new-password') : null,
    h('button', { type: 'submit', disabled: busy }, signUp ? 'Sign up' : 'Log in'));
}

function Sidebar({ account, conversations, openId, busy, run, onOpen, onLogOut, connection }) {
  const [creating, setCreating] = useState(false);
  return h('aside', { className: 'sidebar' },
    h('div', { className: 'section' },
      h('div', { className: 'muted' }, `Signed in as ${account?.name ?? account?.email ?? `user ${account?.id}`}`),
      h('div', { className: 'row' },
        h('button', { onClick: () => setCreating(!creating), disabled: busy }, creating ? 'Cancel' : 'New conversation'),
        h('button', { className: 'secondary', onClick: () => run(() => chat.conversations.list()), disabled: busy }, 'Refresh'),
        h('button', { className: 'secondary', onClick: onLogOut, disabled: busy }, 'Log out')),
      connection ? h('div', { className: 'muted', role: 'status' },
        connection.state === 'live' ? 'Live updates (Beta): on' : `Live updates (Beta): ${connection.detail ?? connection.state}`) : null),
    creating ? h(NewConversation, { busy, run, onCreated: (c) => { setCreating(false); onOpen(c.id); } }) : null,
    h('ul', null, conversations.length === 0
      ? h('li', { className: 'muted', style: { padding: 14 } }, 'No conversations yet.')
      : conversations.map((c) => h('li', { key: c.id },
        h('button', { 'aria-current': c.id === openId ? 'true' : 'false', onClick: () => onOpen(c.id) }, c.title || `Conversation ${c.id}`)))));
}

function MemberPicker({ busy, run, selected, onChange, exclude = [] }) {
  const [people, setPeople] = useState(null);
  useEffect(() => { run(() => chat.directory()).then((d) => setPeople(d ?? [])); }, [run]);
  if (people === null) return h('p', { className: 'muted' }, 'Loading the directory…');
  const shown = people.filter((p) => !exclude.includes(p.id));
  if (shown.length === 0) return h('p', { className: 'muted' }, 'Nobody else is in the chat directory yet.');
  return h('div', { className: 'checks' }, shown.map((p) => h('label', { key: p.id },
    h('input', {
      type: 'checkbox', disabled: busy, checked: selected.includes(p.id),
      onChange: (e) => onChange(e.target.checked ? [...selected, p.id] : selected.filter((x) => x !== p.id)),
    }), ` ${p.name ?? `User ${p.id}`}`)));
}

function NewConversation({ busy, run, onCreated }) {
  const [title, setTitle] = useState('');
  const [members, setMembers] = useState([]);
  const create = async (e) => {
    e.preventDefault();
    const c = await run(() => chat.conversations.create(title, members));
    if (c) onCreated(c);
  };
  return h('form', { className: 'section', onSubmit: create },
    h('label', null, 'Title', h('input', { value: title, maxLength: 200, onChange: (e) => setTitle(e.target.value) })),
    h(MemberPicker, { busy, run, selected: members, onChange: setMembers }),
    h('button', { type: 'submit', disabled: busy || !title.trim() }, 'Start'));
}

function Conversation({ conversation, account, busy, run, timeline }) {
  const [body, setBody] = useState('');
  const [managing, setManaging] = useState(false);
  const end = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [timeline.messages.length]);
  const isCreator = conversation.creatorId === account?.id;

  const send = async (e) => {
    e.preventDefault();
    const text = body.trim();
    if (!text) return;
    setBody('');
    // The message shows at once; a failed send stays with "Retry".
    await chat.messages.send(conversation.id, text);
  };

  return h('section', { className: 'pane' },
    h('header', null,
      h('div', null, h('strong', null, conversation.title || `Conversation ${conversation.id}`),
        h('div', { className: 'muted' }, `${conversation.memberIds.length} members (as requested by the creator)`)),
      h('div', { className: 'row' },
        timeline.hasOlder ? h('button', { className: 'secondary', disabled: busy, onClick: () => run(() => chat.messages.older(conversation.id)) }, 'Older messages') : null,
        isCreator ? h('button', { className: 'secondary', onClick: () => setManaging(!managing) }, managing ? 'Done' : 'Members') : null)),
    managing ? h(Members, { conversation, busy, run }) : null,
    h('div', { className: 'timeline', 'aria-live': 'polite' },
      timeline.messages.length === 0 ? h('p', { className: 'muted' }, 'No messages yet.') : null,
      timeline.messages.map((m) => h('div', {
        key: m.id ?? m.clientMsgId,
        className: `bubble${m.senderId === account?.id ? ' mine' : ''}${m.state === 'failed' ? ' failed' : ''}`,
      },
      // The sender is the author Core assigned on the server (access_policy), not a client field.
      h('div', { className: 'who' }, `${m.senderName ?? `User ${m.senderId}`} · verified by Mozia Core${m.state === 'sending' ? ' · sending…' : ''}`),
      h('div', null, m.body),
      m.state === 'failed' ? h('div', { className: 'row' },
        h('span', { className: 'muted' }, describe(m.error)),
        h('button', { className: 'secondary', onClick: () => chat.messages.retry(conversation.id, m.clientMsgId) }, 'Retry')) : null)),
      h('div', { ref: end })),
    h('form', { className: 'composer', onSubmit: send },
      h('textarea', {
        rows: 2, value: body, maxLength: 4000, 'aria-label': 'Message',
        onChange: (e) => setBody(e.target.value),
        onKeyDown: (e) => { if (e.key === 'Enter' && !e.shiftKey) send(e); },
      }),
      h('button', { type: 'submit', disabled: !body.trim() }, 'Send')));
}

function Members({ conversation, busy, run }) {
  const [add, setAdd] = useState([]);
  const [result, setResult] = useState('');
  const others = conversation.memberIds.filter((id) => id !== conversation.creatorId);
  const change = async (adds, removes) => {
    const r = await run(() => chat.conversations.changeMembers(conversation.id, adds, removes));
    if (r) setResult(r.rewrite === 'complete' ? 'Done: access updated for every message.' : 'Access is being updated; earlier messages may stay readable to removed members for a short while.');
    setAdd([]);
  };
  return h('div', { className: 'section' },
    h('div', { className: 'muted' }, 'Removing someone stops their sending at once and then removes their access to every message.'),
    others.length ? h('div', { className: 'row' }, others.map((id) => h('button', {
      key: id, className: 'secondary', disabled: busy, onClick: () => change([], [id]),
    }, `Remove user ${id}`))) : null,
    h(MemberPicker, { busy, run, selected: add, onChange: setAdd, exclude: conversation.memberIds }),
    h('button', { disabled: busy || add.length === 0, onClick: () => change(add, []) }, 'Add selected'),
    result ? h('p', { className: 'muted', role: 'status' }, result) : null);
}

createRoot(document.getElementById('root')).render(h(App));

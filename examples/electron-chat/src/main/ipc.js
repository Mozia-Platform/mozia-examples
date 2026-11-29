// The narrow IPC surface between the renderer and the main process. Each channel checks that
// the call comes from the app's own window and checks its arguments, then answers plain data:
//   { ok: true, data }   or   { ok: false, error: { code, status, message, retryAfter? } }
// Nothing else crosses: no session token, no SDK object, no error with headers.
import { describe } from './chat-service.js';

export class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InputError';
    this.code = 'INVALID_INPUT';
    this.status = 0;
  }
}

const object = (a) => {
  if (a === null || typeof a !== 'object' || Array.isArray(a)) throw new InputError('Expected an object.');
  return a;
};
const text = (v, name, max, { allowEmpty = false } = {}) => {
  if (typeof v !== 'string') throw new InputError(`${name} must be text.`);
  const t = v.trim();
  if ((!allowEmpty && !t) || t.length > max) throw new InputError(`${name} must be ${allowEmpty ? 'at most' : `1–`}${max} characters.`);
  return t;
};
const id = (v, name = 'id') => {
  if (!Number.isSafeInteger(v) || v <= 0) throw new InputError(`${name} must be a positive integer.`);
  return v;
};
const ids = (v, name) => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 50) throw new InputError(`${name} must be a list of at most 50 user ids.`);
  return [...new Set(v.map((x) => id(x, name)))];
};

/** The handlers, by channel. Exported for the unit tests. */
export function handlers(service) {
  return {
    'auth:restore': () => service.restore(),
    'auth:forget': () => service.forget(),
    'auth:signUp': (a) => {
      const o = object(a);
      const password = typeof o.password === 'string' ? o.password : '';
      if (!password || password.length > 200) throw new InputError('Enter a password.');
      return service.signUp({
        name: text(o.name ?? '', 'name', 100, { allowEmpty: true }),
        email: text(o.email, 'email', 200),
        password,
        passwordConfirmation: typeof o.passwordConfirmation === 'string' ? o.passwordConfirmation : '',
      });
    },
    'auth:logIn': (a) => {
      const o = object(a);
      if (typeof o.password !== 'string' || !o.password) throw new InputError('Enter a password.');
      return service.logIn({ email: text(o.email, 'email', 200), password: o.password });
    },
    'auth:logOut': () => service.logOut(),
    'conversations:list': () => service.listConversations(),
    'conversations:create': (a) => {
      const o = object(a);
      return service.createConversation({ title: text(o.title, 'title', 200), memberIds: ids(o.memberIds, 'memberIds') });
    },
    'conversations:members': (a) => {
      const o = object(a);
      return service.changeMembers({ conversationId: id(o.conversationId, 'conversationId'), add: ids(o.add, 'add'), remove: ids(o.remove, 'remove') });
    },
    'directory:list': () => service.directory(),
    'messages:open': (a) => service.openConversation(id(a, 'conversationId')),
    'messages:older': (a) => service.loadOlder(id(a, 'conversationId')),
    'messages:send': (a) => {
      const o = object(a);
      return service.send({ conversationId: id(o.conversationId, 'conversationId'), body: text(o.body, 'message', 4000) });
    },
    'messages:retry': (a) => {
      const o = object(a);
      if (typeof o.clientMsgId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(o.clientMsgId)) throw new InputError('clientMsgId is invalid.');
      return service.retry({ conversationId: id(o.conversationId, 'conversationId'), clientMsgId: o.clientMsgId });
    },
  };
}

/**
 * Registers every channel (only `extra` when there is no service: an unconfigured build).
 * `isTrustedSender(event)` decides whether a call is the app's own.
 */
export function registerIpc({ ipcMain, service, isTrustedSender, extra = {} }) {
  const channels = service ? { ...handlers(service), ...extra } : extra;
  for (const [channel, fn] of Object.entries(channels)) {
    ipcMain.handle(channel, async (event, arg) => {
      if (!isTrustedSender(event)) return { ok: false, error: { code: 'FORBIDDEN', status: 0, message: 'This window may not use the chat API.' } };
      try {
        return { ok: true, data: await fn(arg) };
      } catch (error) {
        return { ok: false, error: describe(error) };
      }
    });
  }
}

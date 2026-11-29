// The ONLY bridge between the sandboxed renderer and the main process: a fixed set of
// functions on window.chat. ipcRenderer itself is never exposed. CommonJS, because sandboxed
// preload scripts cannot be ES modules.
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, arg) => ipcRenderer.invoke(channel, arg);

contextBridge.exposeInMainWorld('chat', {
  status: () => invoke('app:status'),
  auth: {
    restore: () => invoke('auth:restore'),
    forget: () => invoke('auth:forget'),
    signUp: (credentials) => invoke('auth:signUp', credentials),
    logIn: (credentials) => invoke('auth:logIn', credentials),
    logOut: () => invoke('auth:logOut'),
  },
  conversations: {
    list: () => invoke('conversations:list'),
    create: (title, memberIds) => invoke('conversations:create', { title, memberIds }),
    changeMembers: (conversationId, add, remove) => invoke('conversations:members', { conversationId, add, remove }),
  },
  directory: () => invoke('directory:list'),
  messages: {
    open: (conversationId) => invoke('messages:open', conversationId),
    older: (conversationId) => invoke('messages:older', conversationId),
    send: (conversationId, body) => invoke('messages:send', { conversationId, body }),
    retry: (conversationId, clientMsgId) => invoke('messages:retry', { conversationId, clientMsgId }),
  },
  onEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('chat:event', listener);
    return () => ipcRenderer.removeListener('chat:event', listener);
  },
});

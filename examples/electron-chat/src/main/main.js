// Mozia Chat, Electron main process. On Core >= 1.7.0 chat security is enforced by Core's
// parent-derived access_policy (ADR 0001): Core assigns the message author and derives each
// message's read access from its conversation. There is no trusted relay.
//
// Security posture (checked by `npm run lint`, scripts/check-security.mjs):
//   - every renderer is sandboxed, with context isolation and no Node integration;
//   - the renderer never talks to the network: its CSP has connect-src 'none', and Mozia Core
//     is reached only from here, through ipc.js;
//   - navigation, new windows, webviews and permission requests are all refused;
//   - the session token stays in this process and in safeStorage (session-store.js).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { app, BrowserWindow, ipcMain, safeStorage, session } from 'electron';

import { ChatService } from './chat-service.js';
import { ConfigurationError, parseConfig } from './config.js';
import { registerIpc } from './ipc.js';
import { createSessionStore } from './session-store.js';

const here = dirname(fileURLToPath(import.meta.url));
const rendererIndex = join(here, '..', '..', 'build', 'renderer', 'index.html');
const rendererURL = pathToFileURL(rendererIndex).href;
const BANNER = 'Example app on a local, disposable Mozia Core. Chat security is enforced by Core 1.7.0; still, don\'t put anything genuinely private in a demo.';

app.enableSandbox();

let mainWindow = null;
let configError = null;
let config = null;
try {
  config = parseConfig(JSON.parse(readFileSync(join(here, 'chat.config.json'), 'utf8')));
} catch (error) {
  configError = error instanceof ConfigurationError ? error.message
    : 'src/main/chat.config.json is missing or unreadable. Provision the chat app, then run `npm run config` (see README).';
}

// Refuse everything a chat window never needs, for every web contents the app ever creates.
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});

function isTrustedSender(event) {
  return Boolean(mainWindow)
    && event.sender === mainWindow.webContents
    && event.senderFrame === mainWindow.webContents.mainFrame
    && event.senderFrame.url === rendererURL;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 720,
    title: 'Mozia Chat',
    webPreferences: {
      preload: join(here, '..', 'preload', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      spellcheck: false,
    },
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadFile(rendererIndex);
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  const status = { 'app:status': () => ({ configured: !configError, error: configError, banner: BANNER }) };
  if (config) {
    const service = new ChatService({
      config,
      sessions: createSessionStore({ safeStorage, directory: app.getPath('userData') }),
      emit: (payload) => mainWindow?.webContents.send('chat:event', payload),
    });
    registerIpc({ ipcMain, service, isTrustedSender, extra: status });
  } else {
    registerIpc({ ipcMain, service: null, isTrustedSender, extra: status });
  }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

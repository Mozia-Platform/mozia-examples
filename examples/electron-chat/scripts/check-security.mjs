// `npm run lint`: static checks of the Electron security posture this example promises
// (README, "Security"). It fails when any of them is weakened, so a review can't miss it.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const failures = [];
const must = (ok, message) => { if (!ok) failures.push(message); };

function files(dir) {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const p = join(dir, name);
    return statSync(join(root, p)).isDirectory() ? files(p) : [p];
  });
}

const main = read('src/main/main.js');
must(/contextIsolation:\s*true/.test(main), 'main.js: contextIsolation must be true');
must(/nodeIntegration:\s*false/.test(main), 'main.js: nodeIntegration must be false');
must(/sandbox:\s*true/.test(main), 'main.js: sandbox must be true');
must(/app\.enableSandbox\(\)/.test(main), 'main.js: app.enableSandbox() must be called');
must(/webviewTag:\s*false/.test(main), 'main.js: webviewTag must be false');
must(/setWindowOpenHandler\(\(\)\s*=>\s*\(\{\s*action:\s*'deny'\s*\}\)\)/.test(main), 'main.js: new windows must be denied');
must(/'will-navigate'/.test(main), 'main.js: navigation must be blocked');
must(/setPermissionRequestHandler/.test(main), 'main.js: permission requests must be refused');
must(/isTrustedSender/.test(main), 'main.js: IPC senders must be checked');

for (const f of files('src')) {
  const text = read(f);
  must(!/nodeIntegration:\s*true|contextIsolation:\s*false|sandbox:\s*false|enableRemoteModule|webSecurity:\s*false|allowRunningInsecureContent/.test(text), `${f}: weakens the sandbox`);
  must(!/mz_(rest|master|webhook|file)_/.test(text), `${f}: contains a server key prefix`);
}

for (const f of files('src/renderer')) {
  const text = read(f);
  must(!/from\s+['"](@mozia\/js|electron|node:[a-z]+)['"]|require\(/.test(text), `${relative(root, join(root, f))}: the renderer may not import Mozia, Electron or Node`);
  must(!/\bfetch\(|XMLHttpRequest|WebSocket/.test(text), `${f}: the renderer may not reach the network`);
}

const html = read('src/renderer/index.html');
must(/Content-Security-Policy/.test(html) && /connect-src 'none'/.test(html) && /default-src 'none'/.test(html), 'index.html: CSP must set default-src and connect-src to none');
must(!/unsafe-inline|unsafe-eval/.test(html), 'index.html: CSP may not allow unsafe-inline or unsafe-eval');

const preload = read('src/preload/preload.cjs');
must(/contextBridge\.exposeInMainWorld\('chat'/.test(preload), 'preload: must expose only window.chat');
const exposed = preload.split("exposeInMainWorld('chat'")[1] ?? '';
must(!/ipcRenderer\s*[,:})]/.test(exposed), 'preload: ipcRenderer itself may not be exposed, only functions that call it');

if (failures.length) {
  console.error(`check-security: ${failures.length} problem(s)\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('check-security: the Electron security posture holds');

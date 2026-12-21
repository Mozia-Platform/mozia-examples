// Mozia Chat relay: the only writer of chat conversations and messages.
// NOT YET SECURITY-QUALIFIED: the Secure Chat gate is closed (docs/CHAT_PLAN.md).
//
//   cd backend && npm run -s provision:chat-app && npm run relay
//
// Reads backend/.generated/relay.env (mode 0600; the relay key lives there and nowhere else)
// and listens on 127.0.0.1 only, unless CHAT_RELAY_HOST says otherwise. See README.md.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadEnvFile, relayConfig } from './lib/config.mjs';
import { createCore } from './lib/core.mjs';
import { createRelayServer } from './lib/http.mjs';
import { createLimiter } from './lib/limits.mjs';
import { ChatRelay } from './lib/relay.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const log = (line) => console.log(`chat-relay: ${line}`);

let config;
try {
  config = relayConfig({ ...loadEnvFile(join(here, '..', '.generated', 'relay.env')), ...process.env });
} catch (error) {
  console.error(`chat-relay: ${error.message}`);
  process.exit(1);
}

const core = createCore(config);
const relay = new ChatRelay(core, { limiter: createLimiter({ perMinute: config.perMinute }), log });
try {
  await relay.start();
} catch (error) {
  console.error(`chat-relay: could not load its state from Mozia Core (${error.code ?? error.message})`);
  process.exit(1);
}

const server = createRelayServer({ relay, core, log });
server.listen(config.port, config.host, () => {
  log(`listening on http://${config.host}:${config.port} for app ${config.appId} (NOT YET SECURITY-QUALIFIED)`);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}

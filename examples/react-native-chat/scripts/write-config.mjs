// Writes src/chat.config.json (git-ignored) for the app bundle from the chat provisioning's
// PUBLIC values: backend/.generated/chat-public.env, or the file given as the first argument.
//
//   npm run config [-- path/to/chat-public.env]
//
// Only public values are copied, and a key that isn't a PUBLIC client key is refused. The relay
// key never leaves backend/.generated/relay.env.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(process.argv[2] ?? join(here, '..', '..', '..', 'backend', '.generated', 'chat-public.env'));
const target = join(here, '..', 'src', 'chat.config.json');
const KEYS = [
  'MOZIA_PUBLIC_SERVER_URL', 'MOZIA_PUBLIC_APP_ID', 'MOZIA_PUBLIC_CLIENT_KEY',
  'MOZIA_PUBLIC_CONVERSATIONS_COLLECTION_ID', 'MOZIA_PUBLIC_MESSAGES_COLLECTION_ID', 'MOZIA_PUBLIC_CHAT_RELAY_URL',
  'MOZIA_PUBLIC_REVERB_KEY', 'MOZIA_PUBLIC_REVERB_HOST', 'MOZIA_PUBLIC_REVERB_PORT', 'MOZIA_PUBLIC_REVERB_SECURE',
  'MOZIA_ANDROID_SERVER_URL', 'MOZIA_ANDROID_CHAT_RELAY_URL',
];

if (!existsSync(source)) {
  console.error(`write-config: ${source} does not exist. Run \`npm run provision:chat-app\` in backend/ first.`);
  process.exit(1);
}
const values = {};
for (const line of readFileSync(source, 'utf8').split('\n')) {
  const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
  if (m && KEYS.includes(m[1])) values[m[1]] = m[2];
}
if (values.MOZIA_PUBLIC_CLIENT_KEY && !/^mz_(client|javascript)_\w+$/.test(values.MOZIA_PUBLIC_CLIENT_KEY)) {
  console.error('write-config: MOZIA_PUBLIC_CLIENT_KEY must be a PUBLIC client key (mz_client_…), never a server key.');
  process.exit(1);
}
writeFileSync(target, `${JSON.stringify(values, null, 2)}\n`);
console.log(`write-config: wrote src/chat.config.json (${Object.keys(values).join(', ')})`);

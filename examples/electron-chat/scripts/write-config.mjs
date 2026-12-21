// Writes src/main/chat.config.json (git-ignored) from the chat provisioning's PUBLIC values:
// backend/.generated/chat-public.env, or the file given as the first argument.
//
//   npm run config [-- path/to/chat-public.env]
//
// The file is read by the MAIN process only. It holds public values only; a key that isn't a
// public client key is refused. On Core 1.7.0 there is no relay and no server key at all.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(process.argv[2] ?? join(here, '..', '..', '..', 'backend', '.generated', 'chat-public.env'));
const target = join(here, '..', 'src', 'main', 'chat.config.json');
const KEYS = {
  MOZIA_PUBLIC_SERVER_URL: 'serverURL',
  MOZIA_PUBLIC_APP_ID: 'appId',
  MOZIA_PUBLIC_CLIENT_KEY: 'appKey',
  MOZIA_PUBLIC_CONVERSATIONS_COLLECTION_ID: 'conversationsCollectionId',
  MOZIA_PUBLIC_MESSAGES_COLLECTION_ID: 'messagesCollectionId',
  MOZIA_PUBLIC_DIRECTORY_COLLECTION_ID: 'directoryCollectionId',
  MOZIA_PUBLIC_REVERB_KEY: 'reverbKey',
  MOZIA_PUBLIC_REVERB_HOST: 'reverbHost',
  MOZIA_PUBLIC_REVERB_PORT: 'reverbPort',
  MOZIA_PUBLIC_REVERB_SECURE: 'reverbSecure',
};

if (!existsSync(source)) {
  console.error(`write-config: ${source} does not exist. Run \`npm run provision:chat-app\` in backend/ first.`);
  process.exit(1);
}
const values = {};
for (const line of readFileSync(source, 'utf8').split('\n')) {
  const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
  if (m && KEYS[m[1]]) values[KEYS[m[1]]] = m[2];
}
if (values.appKey && !/^mz_(client|javascript)_\w+$/.test(values.appKey)) {
  console.error('write-config: MOZIA_PUBLIC_CLIENT_KEY must be a PUBLIC client key (mz_client_…), never a server key.');
  process.exit(1);
}
writeFileSync(target, `${JSON.stringify(values, null, 2)}\n`);
console.log(`write-config: wrote src/main/chat.config.json (${Object.keys(values).join(', ')})`);

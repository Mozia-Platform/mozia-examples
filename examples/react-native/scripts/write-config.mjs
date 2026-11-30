// Writes src/mozia.config.json (git-ignored) for the app bundle from the backend provisioning's
// PUBLIC values: backend/.generated/public.env, or the file given as the first argument.
//
//   npm run config [-- path/to/public.env]
//
// Only the public values the app uses are copied, and a key that isn't a PUBLIC client key is
// refused: everything in an app bundle can be read by anyone who has the app.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(process.argv[2] ?? join(here, '..', '..', '..', 'backend', '.generated', 'public.env'));
const target = join(here, '..', 'src', 'mozia.config.json');
const KEYS = [
  'MOZIA_PUBLIC_SERVER_URL',
  'MOZIA_PUBLIC_APP_ID',
  'MOZIA_PUBLIC_CLIENT_KEY',
  'MOZIA_PUBLIC_TASKS_COLLECTION_ID',
  'MOZIA_ANDROID_SERVER_URL',
  // Optional, realtime (Beta): Core's public Reverb settings. The Reverb app KEY is public.
  'MOZIA_PUBLIC_REVERB_KEY',
  'MOZIA_PUBLIC_REVERB_HOST',
  'MOZIA_PUBLIC_REVERB_PORT',
  'MOZIA_PUBLIC_REVERB_SECURE',
];

if (!existsSync(source)) {
  console.error(`write-config: ${source} does not exist. Run the backend provisioning first (see README).`);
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
console.log(`write-config: wrote src/mozia.config.json (${Object.keys(values).join(', ')})`);

import { defineConfig, loadEnv } from 'vite';

// Only MOZIA_PUBLIC_* variables reach the browser bundle. The build refuses to start without
// them, and refuses a secret key: anything shipped to a browser can be read by anyone.
const REQUIRED = [
  'MOZIA_PUBLIC_SERVER_URL',
  'MOZIA_PUBLIC_APP_ID',
  'MOZIA_PUBLIC_CLIENT_KEY',
  'MOZIA_PUBLIC_TASKS_COLLECTION_ID',
];

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'MOZIA_PUBLIC_');
  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length) {
    throw new Error(`Missing ${missing.join(', ')}. Run the backend provisioning (see README) to create .env.local.`);
  }
  // Realtime (Beta) is optional, but all-or-nothing.
  if (env.MOZIA_PUBLIC_REVERB_KEY && !(env.MOZIA_PUBLIC_REVERB_HOST && env.MOZIA_PUBLIC_REVERB_PORT)) {
    throw new Error('MOZIA_PUBLIC_REVERB_KEY needs MOZIA_PUBLIC_REVERB_HOST and MOZIA_PUBLIC_REVERB_PORT too.');
  }
  if (!/^mz_(client|javascript)_/.test(env.MOZIA_PUBLIC_CLIENT_KEY)) {
    throw new Error('MOZIA_PUBLIC_CLIENT_KEY must be a PUBLIC client key (mz_client_… or mz_javascript_…), never a server key.');
  }
  return {
    envPrefix: 'MOZIA_PUBLIC_',
    server: { host: '127.0.0.1', port: 5173, strictPort: true },
    preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  };
});

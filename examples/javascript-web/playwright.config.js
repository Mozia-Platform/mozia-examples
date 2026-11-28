import { defineConfig, devices } from '@playwright/test';

// Acceptance tests: a production build of the app (vite build + preview) against the REAL local
// Mozia Core that backend provisioning set up. Nothing is mocked; one test cuts the network on
// purpose to check the error state.
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:4173', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    // A phone-sized layout runs the core journeys only, which keeps the suite under Core's
    // per-IP sign-up (5/min per app) and login (15/min) rate limits.
    { name: 'mobile', use: { ...devices['Pixel 7'] }, grep: /@mobile/ },
  ],
  webServer: {
    command: 'npm run build && npm run preview',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    timeout: 120_000,
  },
});

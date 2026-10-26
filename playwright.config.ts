import { defineConfig, devices } from '@playwright/test';
import { validateTestDatabaseUrl } from './src/server/db/test-db-guard';

const e2eDbUrl =
  process.env.DATABASE_URL ||
  'postgresql://ledgermind:ledgermind@localhost:5432/commercium_disposable_playwright_e2e';

// Fail-closed validation for Playwright test environment
const validatedE2eDb = validateTestDatabaseUrl(e2eDbUrl);

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60000,
  expect: {
    timeout: 15000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3005',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    headless: true,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'npx next start -p 3005',
    url: 'http://localhost:3005/api/health/live',
    reuseExistingServer: !process.env.CI,
    timeout: 30000,
    env: {
      PORT: '3005',
      NODE_ENV: 'production',
      PLAYWRIGHT: 'true',
      DATABASE_URL: validatedE2eDb.connectionUrl,
      TEST_DATABASE_URL: validatedE2eDb.connectionUrl,
      SESSION_SECRET: 'test_session_secret_e2e_32byteslength123',
      MFA_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      S3_ENDPOINT: 'http://localhost:9000',
      S3_ACCESS_KEY_ID: 'minioadmin',
      S3_SECRET_ACCESS_KEY: 'minioadminpassword',
      S3_QUARANTINE_BUCKET: 'commercium-quarantine',
      S3_ACCEPTED_BUCKET: 'commercium-accepted',
    },
  },
});

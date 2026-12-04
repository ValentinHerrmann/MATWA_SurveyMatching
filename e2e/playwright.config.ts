import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

/**
 * Runs the production build (server/dist + web/build) against a throw-away data directory.
 * Build first: `pnpm build`. Set E2E_BASE_URL to test an already running instance (e.g. docker compose).
 */
const PORT = 3399;
const external = process.env.E2E_BASE_URL;
const baseURL = external ?? `http://localhost:${PORT}`;
const dataDir = mkdtempSync(join(tmpdir(), 'matwa-e2e-'));

export default defineConfig({
  testDir: './tests',
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? 'github' : 'list',
  use: { baseURL, locale: 'en-US', timezoneId: 'Europe/Berlin', trace: 'off' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, grepInvert: /@mobile/ },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, grep: /@mobile/ },
  ],
  webServer: external
    ? undefined
    : {
        command: 'node dist/index.js',
        cwd: resolve(import.meta.dirname, '../server'),
        url: `${baseURL}/api/health`,
        reuseExistingServer: false,
        timeout: 30_000,
        env: {
          PORT: String(PORT),
          HOST: '127.0.0.1',
          DATA_DIR: dataDir,
          STATIC_DIR: resolve(import.meta.dirname, '../web/build'),
          PUBLIC_ORIGIN: baseURL,
          CREATION_KEY: 'e2e-creation-key-123',
          COOKIE_SECURE: 'false',
          DAILY_BACKUP: 'false',
          LOG_LEVEL: 'warn',
        },
      },
});

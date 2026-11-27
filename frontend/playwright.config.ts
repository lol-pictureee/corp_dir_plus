import { defineConfig, devices } from '@playwright/test';
import { readFileSync } from 'node:fs';

const dotenv = readFileSync(new URL('../.env', import.meta.url), 'utf8');

export default defineConfig({
  testDir: './tests',
  workers: 1,
  timeout: 45_000,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: process.env.TEST_ORIGIN ?? dotenv.match(/^APP_ORIGIN=(.*)$/m)?.[1].trim() ?? 'http://localhost:8080',
    ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
    trace: 'off',
  },
});

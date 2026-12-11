import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  testDir: '../e2e',
  testMatch: 'client-employees-real-stack.spec.ts',
  globalSetup: './playwright.client-employees.setup.ts',
  outputDir: fileURLToPath(new URL('../../../artifacts/verification/client-employees-v1', import.meta.url)),
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 12_000 },
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
    baseURL: `http://127.0.0.1:${process.env.ACF_C2_WEB_PORT || 5193}`,
    screenshot: 'only-on-failure',
  },
});

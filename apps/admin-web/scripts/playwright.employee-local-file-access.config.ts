import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  testDir: '../e2e',
  testMatch: 'employee-local-file-access-real-stack.spec.ts',
  globalSetup: './playwright.employee-local-file-access.setup.ts',
  outputDir: fileURLToPath(new URL('../../../artifacts/verification/employee-local-file-access-v1', import.meta.url)),
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 12_000 },
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
    baseURL: `http://127.0.0.1:${process.env.ACF_C3_WEB_PORT || 5195}`,
    screenshot: 'only-on-failure',
  },
});

import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

/**
 * L3 深链冷启动竞态真栈专用配置：只拾取 e2e/r24-clone-deeplink-race.spec.ts。
 * 放在 e2e 目录，不修改 apps/admin-web/playwright.*.config.ts 等根级配置。
 *
 * 真栈由 spec beforeAll 的 startR10Stack 启动（真 admin-api dist + 一次性 PG 库 +
 * docker Redis + vite preview 生产包 + 真 Chromium）；端口 3261/5317 可用
 * ACF_R24_API_PORT / ACF_R24_WEB_PORT 覆盖，证据目录由 ACF_R24_RUN_DIR 指定。
 *
 * 手工执行（cwd=apps/admin-web）：
 *   npx playwright test --config=e2e/playwright.r24-clone-deeplink-race.config.ts
 */
const here = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  testDir: here,
  outputDir: process.env.ACF_R24_PW_OUTPUT ?? '/tmp/acf-r24-clone-deeplink-race/test-results',
  testMatch: /r24-clone-deeplink-race\.spec\.ts$/,
  timeout: 240_000,
  expect: { timeout: 20_000 },
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
    headless: true,
    screenshot: 'only-on-failure',
    video: 'off',
    launchOptions: { args: ['--no-sandbox', '--disable-setuid-sandbox'] },
  },
  projects: [
    {
      name: 'r24-real-chromium',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || undefined,
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
});

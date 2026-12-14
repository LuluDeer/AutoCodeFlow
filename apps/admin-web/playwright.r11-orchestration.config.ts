import { defineConfig, devices } from '@playwright/test';

/**
 * R11 真浏览器验收专用配置（根级；不改动 apps/admin-web/scripts/ 下既有配置）。
 *
 * 真栈由 spec 的 beforeAll 调用 e2e/r10-stack.helper.ts 的 startR10Stack 启动：
 * 独立真 PostgreSQL 库 + docker Redis + 真 admin-api dist + vite preview 生产包
 * + Playwright 自带 Chromium。连接参数/口令由 helper 生成，不写入仓库。
 *
 * 手工执行：
 *   cd apps/admin-web
 *   npx playwright test --config=playwright.r11-orchestration.config.ts
 * 反假绿（必须 RED）：
 *   ACF_R11_FALSE_GREEN=tautology npx playwright test --config=playwright.r11-orchestration.config.ts
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: /e2e\/r11-orchestration-real-stack\.spec\.ts$/,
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
      name: 'r11-real-chromium',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || undefined,
      },
    },
  ],
});

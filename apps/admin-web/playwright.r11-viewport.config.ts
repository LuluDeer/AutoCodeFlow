import { defineConfig, devices } from '@playwright/test';

/**
 * W12 · P1.5 四档视口真浏览器验收专用配置（根级，避免改动既有配置）。
 *
 * 真栈由 spec 的 beforeAll 调用 e2e/r10-stack.helper.ts（第十批真栈 helper）启动：
 * 真 admin-api dist + 独立 PostgreSQL 库 + docker Redis + vite preview 生产包
 * + Playwright 自带 Chromium。连接参数/口令由 helper 生成，不写入仓库。
 *
 * 手工执行（默认端口 3161 / 5217）：
 *   cd apps/admin-web && npx playwright test --config=playwright.r11-viewport.config.ts
 * 反假绿转红：
 *   ACF_R11_FALSE_GREEN=tautology npx playwright test --config=playwright.r11-viewport.config.ts
 */
export default defineConfig({
  testDir: './e2e',
  outputDir: process.env.ACF_R11_PW_OUTPUT ?? '/tmp/acf-browser-r11-viewport/test-results',
  testMatch: /e2e\/r11-viewport-cockpit\.spec\.ts$/,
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

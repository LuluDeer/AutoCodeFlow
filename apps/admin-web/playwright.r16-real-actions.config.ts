import { defineConfig, devices } from '@playwright/test';

/**
 * R16 · run 级动作条 + 成本报表页 真浏览器验收专用配置（根级；不改 apps/admin-web/scripts/ 下的既有配置）。
 *
 * 真栈由各 spec 的 beforeAll 调 e2e/r16-stack.helper.ts 的 startR16Stack 启动：
 * 独立随机真 PostgreSQL 库 + docker Redis + 真 admin-api dist + 当前 src 的 vite
 * 生产构建 + vite preview + Playwright 自带 Chromium。端口用 OS 临时端口。
 * 连接参数/口令由 helper 生成，不写入仓库。
 *
 * 手工执行：
 *   cd apps/admin-web && npx playwright test --config=playwright.r16-real-actions.config.ts
 * 反假绿（必须 RED，exit 1）：
 *   ACF_R16_FALSE_GREEN=tautology npx playwright test --config=playwright.r16-real-actions.config.ts
 *
 * 单跑某一路径：
 *   npx playwright test --config=playwright.r16-real-actions.config.ts r16-cost-report
 */
export default defineConfig({
  testDir: './e2e',
  outputDir: process.env.ACF_R16_PW_OUTPUT ?? '/tmp/acf-browser-r16-actions/test-results',
  testMatch: /e2e\/r16-(orchestration-run-actions|cost-report)\.spec\.ts$/,
  timeout: 480_000,
  expect: { timeout: 25_000 },
  retries: 0,
  workers: 1,
  fullyParallel: false,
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
      name: 'r16-real-chromium',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || undefined,
      },
    },
  ],
});

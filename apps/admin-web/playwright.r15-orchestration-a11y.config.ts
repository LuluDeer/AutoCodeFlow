import { defineConfig, devices } from '@playwright/test';

/**
 * R15 编排页 a11y 真浏览器验收专用配置（根级；不改动 apps/admin-web/scripts/ 下既有配置）。
 *
 * 真栈由 spec 的 beforeAll 调用 e2e/r16-stack.helper.ts 的 startR16Stack 启动：
 * 独立真 PostgreSQL 库 + docker Redis + 真 admin-api dist + 当前 src 的 vite preview
 * 生产构建 + Playwright 自带 Chromium。端口用 OS 临时端口（动态），不占固定 3143/5199。
 * ACF_R16_API_DIST_DIR 指向含 dist/main.js 的 API 目录；不设 REDIS_HOST/REDIS_PORT 时自建一次性 Redis。
 * 连接参数/口令由 helper 生成，不写入仓库。
 *
 * 手工执行：
 *   cd apps/admin-web && npx playwright test --config=playwright.r15-orchestration-a11y.config.ts
 * 反假绿（必须 RED，exit 1）：
 *   ACF_R15_FALSE_GREEN=tautology npx playwright test --config=playwright.r15-orchestration-a11y.config.ts
 */
export default defineConfig({
  testDir: './e2e',
  outputDir: process.env.ACF_R15_A11Y_PW_OUTPUT ?? '/tmp/acf-browser-r15-orch-a11y/test-results',
  testMatch: /e2e\/r15-orchestration-a11y(-dark)?\.spec\.ts$/,
  timeout: 480_000,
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
      name: 'r15-real-chromium',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || undefined,
      },
    },
  ],
});

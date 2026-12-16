import { defineConfig, devices } from '@playwright/test';

/**
 * 第十三批 · P1.5「其它管理页」四档视口真浏览器验收专用配置。
 *
 * 真栈由 spec 的 beforeAll 调用 e2e/r10-stack.helper.ts 启动（每次运行随机库名），
 * 端口在 spec 内用 node:net 现场挑空闲端口（也可用 ACF_R12_API_PORT / ACF_R12_WEB_PORT
 * 显式指定），避免与并行 agent 冲突。testDir 固定 e2e，本配置不改任何既有配置。
 *
 * 手工执行：
 *   cd apps/admin-web && npx playwright test --config=playwright.r12-viewport-pages.config.ts
 * 反假绿转红（必须 exit 1）：
 *   ACF_R12_FALSE_GREEN=scroll npx playwright test --config=playwright.r12-viewport-pages.config.ts
 *   ACF_R12_FALSE_GREEN=cards  npx playwright test --config=playwright.r12-viewport-pages.config.ts
 */
export default defineConfig({
  testDir: './e2e',
  outputDir: process.env.ACF_R12_PW_OUTPUT ?? '/tmp/acf-browser-r13-viewport-pages/test-results',
  testMatch: /e2e\/r12-viewport-pages\.spec\.ts$/,
  timeout: 300_000,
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
      name: 'r12-viewport-pages',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || undefined,
      },
    },
  ],
});

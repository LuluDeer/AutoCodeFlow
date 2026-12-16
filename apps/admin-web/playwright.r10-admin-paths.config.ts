import { defineConfig, devices } from '@playwright/test';

/**
 * W11 真浏览器验收专用配置（根级，避免改动 scripts/ 下既有配置）。
 *
 * 真栈由 spec 的 beforeAll 调用 e2e/r10-stack.helper.ts（与既有 helper 同语义，
 * 仅预建 vite outDir 规避本机 precompress 插件竞态）启动：
 * 真 admin-api dist + 新建独立 PostgreSQL 库 + docker Redis + vite preview 生产包
 * + Playwright 自带 Chromium。连接参数/口令由 helper 生成，不写入仓库。
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: /e2e\/r10-admin-paths-real-stack\.spec\.ts$/,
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
      name: 'r10-real-chromium',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || undefined,
      },
    },
  ],
});

import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// 员工工位 v2 真栈浏览器旅程（切片 F）：真浏览器 + 真 admin-api dist + 真 PG/Redis，
// 与 ux-stub 的离线夹具套件互斥。口径照 scripts/playwright.ux-real.config.ts：
// config 位于 scripts/ 子目录，webServer 相对路径必须用绝对路径锚定，避免 cwd
// 解析到 apps/admin-web/admin-api（不存在）。
const apiDir = fileURLToPath(new URL('../../admin-api', import.meta.url));
const port = 5173;
const apiPort = 3105;
const baseURL = `http://127.0.0.1:${port}`;
const dbName = process.env.ACF_E2E_DB_NAME || 'autoflow';

export default defineConfig({
  testDir: '../e2e',
  testMatch: /e2e\/employee-desk-real-stack\.spec\.ts$/,
  timeout: 120_000,
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL,
    headless: true,
    screenshot: 'only-on-failure',
    video: 'off',
    launchOptions: { args: ['--no-sandbox', '--disable-setuid-sandbox'] },
  },
  projects: [
    {
      name: 'browser-real-chromium-desktop',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'browser-real-chromium-narrow',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
        viewport: { width: 390, height: 844 },
      },
    },
  ],
  webServer: [
    {
      command: `cd "${apiDir}" && node dist/main`,
      env: {
        PORT: String(apiPort),
        DB_HOST: '127.0.0.1',
        DB_DATABASE: dbName,
        CORS_ORIGINS: `http://localhost,http://localhost:${port},http://127.0.0.1:${port}`,
        LOG_LEVEL: 'warn',
      },
      url: `http://127.0.0.1:${apiPort}/api/health/live`,
      reuseExistingServer: true,
      timeout: 120_000,
    },
    {
      command: `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
      env: {
        VITE_API_URL_INTERNAL: '/api',
        VITE_API_URL_EXTERNAL: '',
        VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
        VITE_API_PROXY_ORIGIN_REWRITE: `http://localhost:${port}`,
      },
      url: baseURL,
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
});

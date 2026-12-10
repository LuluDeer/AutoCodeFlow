import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// 员工配额治理 v2 · 真栈浏览器 L4（切片 D）。
// 口径照 scripts/playwright.employee-desk-real.config.ts：
//   · config 在 scripts/ 子目录，apiDir 必须用 import.meta.url 绝对锚定；
//   · 真 admin-api dist + 真 PG/Redis（连接参数由 admin-api/.env 提供，不在 webServer.env 覆盖）
//     + 真 Chromium；AI_PROVIDER 维持现状不动。
// 独立端口：API 3109 / web 5176（既有 desk-real 用 3105/5173，互不冲突）。
// 反假绿：D4 必须经 UI 点击改配额；直调 API 会让 D4 的 UI 回读断言转红。
const apiDir = fileURLToPath(new URL('../../admin-api', import.meta.url));
const port = 5176;
const apiPort = 3109;
const baseURL = `http://127.0.0.1:${port}`;
const dbName = process.env.ACF_E2E_DB_NAME || 'autoflow';

export default defineConfig({
  testDir: '../e2e',
  testMatch: /e2e\/employee-quota-real-stack\.spec\.ts$/,
  timeout: 180_000,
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
      name: 'quota-real-chromium-desktop',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'quota-real-chromium-narrow',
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

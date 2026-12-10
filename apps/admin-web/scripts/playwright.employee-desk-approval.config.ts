import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// 员工工位 v3 切片 A · 真栈浏览器旅程：真 Chromium + 真 admin-api dist + 真 PG/Redis，
// 不依赖真实大模型（mock-llm-server.mjs 在 spec 内进程起一个真 HTTP OpenAI 兼容端点）。
// 口径照 scripts/playwright.employee-desk-real.config.ts：config 位于 scripts/ 子目录，
// webServer 相对路径必须用绝对路径锚定，避免 cwd 解析到 apps/admin-web/admin-api。
const apiDir = fileURLToPath(new URL('../../admin-api', import.meta.url));
const port = 5173;
const apiPort = 3105;
const baseURL = `http://127.0.0.1:${port}`;
const dbName = process.env.ACF_E2E_DB_NAME || 'autoflow';

export default defineConfig({
  testDir: '../e2e',
  testMatch: /e2e\/employee-desk-approval-real-stack\.spec\.ts$/,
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
        DB_USERNAME: process.env.DB_USERNAME || 'autoflow',
        DB_PASSWORD: process.env.DB_PASSWORD || 'c841104f4a22adfd6cedfdc0283e163a',
        REDIS_HOST: process.env.REDIS_HOST || '127.0.0.1',
        REDIS_PASSWORD: process.env.REDIS_PASSWORD || '2fbf8be334ebd70ec3d248da965abad3',
        CORS_ORIGINS: `http://localhost,http://localhost:${port},http://127.0.0.1:${port}`,
        LOG_LEVEL: 'warn',
        // 私网 mock 端点必须显式解锁；loopback 仍恒拒（ADR-029/ADR-032）。
        AI_ALLOW_PRIVATE_NETWORK: 'true',
        NOTIF_ALLOW_PRIVATE_NETWORK: 'true',
        EVENT_WEBHOOK_ALLOW_PRIVATE_NETWORK: 'true',
        // 真栈轮询密集，抬高 e2e 限流桶（harness 环境变量，不改产品默认值）。
        THROTTLE_LIMIT: process.env.THROTTLE_LIMIT || '600',
        THROTTLE_TTL: process.env.THROTTLE_TTL || '60000',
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

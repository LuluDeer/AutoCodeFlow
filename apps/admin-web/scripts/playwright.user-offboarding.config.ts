import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// 员工离职治理 v1 · 真栈浏览器 L4（切片 D，契约
// docs/plan/user-offboarding-v1.md §2.4）。
//
// 装配口径照 scripts/playwright.employee-memory-center.config.ts：
//   · config 位于 scripts/，apiDir 必须用 import.meta.url 绝对锚定；
//   · 真 admin-api dist（必须先 `cd apps/admin-api && npm run build`，dist 需含
//     POST /api/users/:id/offboard 与 user.offboard 审计写点）+ 真 PG/Redis
//     （连接参数由 admin-api/.env 提供，不在 webServer.env 覆盖）+ 真 Chromium；
//   · 不启动 LLM/执行器（本程只到离职端点与用户管理 UI）。
// 独立端口：API 3114 / web 5181（既有 memory-center 3113/5180、grant-lifecycle
// 3112/5179、grant-batch 3111/5178 等互不冲突；--strictPort 会硬失败而非静默换端口）。
// ADMIN 口令由进程 env ACF_ADMIN_PASSWORD 注入（本机 dev 库 seed 与 .env 历史不一致），
// 不在 spec/config 里写死真实口令；临时 ADMIN 用户由 run 脚本在库外一次性创建/删除
// （artifacts/verification/user-offboarding-v1/browser/temp-admin.mjs）。
// 反假绿：D3 的弹窗确认临时改成 API 直提交后「弹窗关闭 / 行状态已禁用 / toast 计数」
// 断言必须转红；cp 逐字还原 + sha256 一致后复跑必须全绿。
const apiDir = fileURLToPath(new URL('../../admin-api', import.meta.url));
const port = 5181;
const apiPort = 3114;
const baseURL = `http://127.0.0.1:${port}`;
const dbName = process.env.ACF_E2E_DB_NAME || 'autoflow';

export default defineConfig({
  testDir: '../e2e',
  testMatch: /e2e\/user-offboarding-real-stack\.spec\.ts$/,
  timeout: 300_000,
  retries: 0,
  workers: 1,
  reporter: 'list',
  // 失败产物也落在本切片写域内（artifacts/verification/.../browser），不污染仓库根 test-results。
  outputDir: fileURLToPath(
    new URL(
      '../../../artifacts/verification/user-offboarding-v1/browser/playwright-output',
      import.meta.url,
    ),
  ),
  use: {
    baseURL,
    headless: true,
    screenshot: 'only-on-failure',
    video: 'off',
    launchOptions: { args: ['--no-sandbox', '--disable-setuid-sandbox'] },
  },
  projects: [
    {
      name: 'user-offboarding-real-chromium-desktop',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'user-offboarding-real-chromium-narrow',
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

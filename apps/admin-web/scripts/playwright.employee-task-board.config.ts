import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// 工作事实看板 v1 · 真栈浏览器 L4（切片 D，契约
// docs/plan/employee-task-board-v1.md §2.4）。
//
// 装配口径照 scripts/playwright.employee-memory-center.config.ts：
//   · config 位于 scripts/，apiDir 必须用 import.meta.url 绝对锚定；
//   · 真 admin-api dist（必须先 `cd apps/admin-api && npm run build`，dist 需含
//     GET/PUT /api/employee-desk/:employeeId/task-board 与迁移 226）+ 真 PG/Redis
//     （连接参数由 admin-api/.env 提供，不在 webServer.env 覆盖）+ 真 Chromium；
//   · 不启动 LLM/执行器（本程只到员工记忆抽屉的「工作事实」Tab）。
// 独立端口：API 3123 / web 5190（既有 memory-promotion 3122/5189、
// grant-cancel 3121/5188 等互不冲突；--strictPort 会硬失败而非静默换端口）。
// ADMIN 口令由进程 env ACF_ADMIN_PASSWORD 注入（本机 dev 库 seed 与 .env 历史不一致），
// 不在 spec/config 里写死真实口令；临时 ADMIN 用户由 run 脚本在库外一次性创建/删除
// （artifacts/verification/employee-task-board-v1/browser/temp-admin.mjs）。
// 反假绿：编辑保存改为不带 expectedVersion 的覆盖后，UI 冲突断言必须转红；
// cp 逐字还原 + sha256 一致后复跑双视口必须全绿。
const apiDir = fileURLToPath(new URL('../../admin-api', import.meta.url));
const port = 5190;
const apiPort = 3123;
const baseURL = `http://127.0.0.1:${port}`;
const dbName = process.env.ACF_E2E_DB_NAME || 'autoflow';

export default defineConfig({
  testDir: '../e2e',
  testMatch: /e2e\/employee-task-board-real-stack\.spec\.ts$/,
  timeout: 300_000,
  retries: 0,
  workers: 1,
  reporter: 'list',
  // 失败产物也落在本切片写域内（artifacts/verification/.../browser），不污染仓库根 test-results。
  outputDir: fileURLToPath(
    new URL(
      '../../../artifacts/verification/employee-task-board-v1/browser/playwright-output',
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
      name: 'task-board-real-chromium-desktop',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'task-board-real-chromium-narrow',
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

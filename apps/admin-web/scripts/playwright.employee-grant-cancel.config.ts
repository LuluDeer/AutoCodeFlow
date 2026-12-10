import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// 员工授权申请撤销 v1 · 真栈浏览器 L4（R354 切片 D，契约
// docs/plan/employee-grant-cancel-v1.md §2.4 / §3 / §4）。
//
// 装配口径照 scripts/playwright.employee-favorites.config.ts：
//   · config 位于 scripts/，apiDir 必须用 import.meta.url 绝对锚定；
//   · 真 admin-api dist（必须先 `cd apps/admin-api && npm run build`，dist 需含
//     POST /api/employee-desk/access-requests/:requestId/cancel、迁移 224 cancelled、
//     GET /api/employee-desk/access-requests 的 cancelled 状态与 ADMIN pending 队列）
//     + 真 PG/Redis（连接参数由 admin-api/.env 提供，不在 webServer.env 覆盖）
//     + 真 Chromium；
//   · 不启动 LLM/执行器（本程只到工作台发现员工/我的申请撤回与员工列表审批抽屉）。
// 独立端口：API 3121 / web 5188（R353 及更早套件占用 3113–3120/5180–5187，
// 互不冲突；--strictPort 硬失败而非静默换端口）。
// ADMIN 口令由进程 env ACF_ADMIN_PASSWORD 注入（本机 dev 库 seed 与 .env 历史不一致），
// 不在 spec/config 里写死真实口令；临时 ADMIN 用户由 run 脚本在库外一次性创建/删除
// （artifacts/verification/employee-grant-cancel-v1/browser/temp-admin.mjs）。
// 反假绿：把「我的申请」撤回按钮动作临时替换为「只改本地 DOM 隐藏、不调 API」
// （见 spec `UI-CANCEL` 标记块），要求「刷新后我的申请仍应为已撤回」断言转红；
// 内存原始字节逐字还原 + sha256 一致后复跑双视口必须 2 passed。
const apiDir = fileURLToPath(new URL('../../admin-api', import.meta.url));
const port = 5188;
const apiPort = 3121;
const baseURL = `http://127.0.0.1:${port}`;
const dbName = process.env.ACF_E2E_DB_NAME || 'autoflow';

export default defineConfig({
  testDir: '../e2e',
  testMatch: /e2e\/employee-grant-cancel-real-stack\.spec\.ts$/,
  timeout: 420_000,
  retries: 0,
  workers: 1,
  reporter: 'list',
  // 失败产物也落在本切片写域内（artifacts/verification/.../browser），不污染仓库根 test-results。
  outputDir: fileURLToPath(
    new URL(
      '../../../artifacts/verification/employee-grant-cancel-v1/browser/playwright-output',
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
      name: 'employee-grant-cancel-real-chromium-desktop',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'employee-grant-cancel-real-chromium-narrow',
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
        // 本套件双视口串行跑一遍要发数十次 API（建档/发版/申请/撤回/重申请/回读），
        // 默认 THROTTLE_LIMIT=60/min 会让第二个视口撞 429（限流不是本程验收对象）。
        THROTTLE_LIMIT: '600',
        THROTTLE_AUTH_LIMIT: '100',
        THROTTLE_OPS_LIMIT: '100',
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

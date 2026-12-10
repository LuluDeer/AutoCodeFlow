import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// 员工授权体验 v2 · 批量审批真栈浏览器 L4（R350 切片 E，契约
// docs/plan/employee-grant-experience-v2.md §2.5 / §3）。
//
// 装配口径照 scripts/playwright.employee-grant-request.config.ts：
//   · config 位于 scripts/，apiDir 必须用 import.meta.url 绝对锚定；
//   · 真 admin-api dist（必须先 `cd apps/admin-api && npm run build`，dist 需含
//     GET /api/employee-desk/directory?q=、POST /api/employee-grant-requests/batch-approve
//     与 batch-reject）+ 真 PG/Redis（连接参数由 admin-api/.env 提供，不在
//     webServer.env 覆盖）+ 真 Chromium；
//   · 不启动 LLM/执行器（本程只到工作台发现/申请与员工列表批量审批 UI）。
// 独立端口：API 3117 / web 5184（既有 memory-center 3113/5180、offboarding 3114/5181、
// grant-request 3115/5182、user-import 3116/5183 互不冲突；--strictPort 硬失败而非
// 静默换端口）。
// ADMIN 口令由进程 env ACF_ADMIN_PASSWORD 注入（本机 dev 库 seed 与 .env 历史不一致），
// 不在 spec/config 里写死真实口令；临时 ADMIN 用户由 run 脚本在库外一次性创建/删除
// （artifacts/verification/employee-grant-request-batch-v1/browser/temp-admin.mjs）。
// 反假绿：E2 的「抽屉内勾选 2 条 + 批量批准」临时改成单条 approve API 直提交后，
// 「toast 成功 2 / pending 行消失」断言必须转红；cp 逐字还原 + sha256 一致后复跑
// 双视口必须全绿。
//
// 注意：R343 的批量授权套件占用 employee-grant-batch-real-stack.spec.ts /
// playwright.employee-grant-batch.config.ts，本文件是 R350 批量审批的独立套件，
// 不覆盖前者。
const apiDir = fileURLToPath(new URL('../../admin-api', import.meta.url));
const port = 5184;
const apiPort = 3117;
const baseURL = `http://127.0.0.1:${port}`;
const dbName = process.env.ACF_E2E_DB_NAME || 'autoflow';

export default defineConfig({
  testDir: '../e2e',
  testMatch: /e2e\/employee-grant-request-batch-real-stack\.spec\.ts$/,
  timeout: 420_000,
  retries: 0,
  workers: 1,
  reporter: 'list',
  // 失败产物也落在本切片写域内（artifacts/verification/.../browser），不污染仓库根 test-results。
  outputDir: fileURLToPath(
    new URL(
      '../../../artifacts/verification/employee-grant-request-batch-v1/browser/playwright-output',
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
      name: 'employee-grant-request-batch-real-chromium-desktop',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'employee-grant-request-batch-real-chromium-narrow',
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
        // 本套件双视口串行跑一遍要发 ~100+ 次 API（4 员工 × 建档/发版 + 申请/审批 +
        // 真 PG 回读），默认 THROTTLE_LIMIT=60/min 会让第二个视口撞 429（限流不是本程
        // 验收对象，R347 单视口用量未触发）。这里只放宽 e2e 进程的限流额度，不改产品代码。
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

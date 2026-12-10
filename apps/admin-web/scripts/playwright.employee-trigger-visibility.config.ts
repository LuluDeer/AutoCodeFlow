import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// 员工定时运行可见性 v1 · 真栈浏览器 L4（R351 切片 D，契约
// docs/plan/employee-trigger-visibility-v1.md §2.4 / §3 / §4）。
//
// 装配口径照 scripts/playwright.employee-grant-request-batch.config.ts：
//   · config 位于 scripts/，apiDir 必须用 import.meta.url 绝对锚定；
//   · 真 admin-api dist（必须先 `cd apps/admin-api && npm run build`，dist 需含
//     GET /api/employees/:id/triggers 与 GET /api/employees/:id/runs）+ 真 PG/Redis
//     （连接参数由 admin-api/.env 提供，不在 webServer.env 覆盖）+ 真 Chromium；
//   · 不启动 LLM/执行器（本程只证明员工详情页「定时运行」面板可读；run 会话按
//     契约 §5 允许 seed）。
// 独立端口：API 3118 / web 5185（既有 memory-center 3113/5180、offboarding
// 3114/5181、grant-request 3115/5182、user-import 3116/5183、grant-request-batch
// 3117/5184 互不冲突；--strictPort 硬失败而非静默换端口）。
// ADMIN 口令由进程 env ACF_ADMIN_PASSWORD 注入（本机 dev 库 seed 与 .env 历史
// 不一致），不在 spec/config 里写死真实口令；临时 ADMIN 用户由 run 脚本在库外
// 一次性创建/删除
// （artifacts/verification/employee-trigger-visibility-v1/browser/temp-admin.mjs）。
// 反假绿：把后端 dist 的 trigger 读面伪造为空 / runs 查询去掉员工过滤后，
// 「2 条定时计划可见」「最近运行只属于该员工」断言必须转红；逐字还原 + sha256
// 一致后复跑双视口必须全绿。
const apiDir = fileURLToPath(new URL('../../admin-api', import.meta.url));
const port = 5185;
const apiPort = 3118;
const baseURL = `http://127.0.0.1:${port}`;
const dbName = process.env.ACF_E2E_DB_NAME || 'autoflow';

export default defineConfig({
  testDir: '../e2e',
  testMatch: /e2e\/employee-trigger-visibility-real-stack\.spec\.ts$/,
  timeout: 300_000,
  retries: 0,
  workers: 1,
  reporter: 'list',
  // 失败产物也落在本切片写域内（artifacts/verification/.../browser），不污染仓库根 test-results。
  outputDir: fileURLToPath(
    new URL(
      '../../../artifacts/verification/employee-trigger-visibility-v1/browser/playwright-output',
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
      name: 'employee-trigger-visibility-real-chromium-desktop',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'employee-trigger-visibility-real-chromium-narrow',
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
        // 双视口串行会发多次 API（员工/版本/发布 + 真 PG 回读），默认
        // THROTTLE_LIMIT=60/min 会让第二个视口撞 429（限流不是本程验收对象）。
        // 这里只放宽 e2e 进程的限流额度，不改产品代码。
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

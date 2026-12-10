import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// 员工定时运行控制 v1 · 真栈浏览器 L4（R352 切片 D，契约
// docs/plan/employee-trigger-control-v1.md §2.4 / §3 / §4）。
//
// 装配口径照 scripts/playwright.employee-trigger-visibility.config.ts（R351 切片 D）：
//   · config 位于 scripts/，apiDir 必须用 import.meta.url 绝对锚定；
//   · 真 admin-api dist（必须先 `cd apps/admin-api && npm run build`，dist 需含
//     POST /api/employees/:id/triggers/:triggerId/disable|enable|run-now）
//     + 真 PG/Redis（连接参数由 admin-api/.env 提供，不在 webServer.env 覆盖）
//     + 真 Chromium；不启动 LLM/执行器（run-now 只建 employee_run 会话并入队，
//     本程不证明 worker/LLM 执行）。
// 独立端口：API 3119 / web 5186（与既有各切片 3118/5185 等互不冲突；
// --strictPort 硬失败而非静默换端口）。
// ADMIN 口令由进程 env ACF_ADMIN_PASSWORD 注入（本机 dev 库 seed 与 .env 历史
// 不一致），不在 spec/config 里写死真实口令；临时 ADMIN 用户由 run 脚本在库外
// 一次性创建/删除（artifacts/verification/employee-trigger-control-v1/browser/temp-admin.mjs）。
// 反假绿：把「停用」按钮改为直连 API 但不调用 load() 刷新（浏览器响应层模块替换，
// 磁盘 src 零改动）→ 「已停用」状态断言必须转红；去掉反证替换后双视口 2 passed。
const apiDir = fileURLToPath(new URL('../../admin-api', import.meta.url));
const port = 5186;
const apiPort = 3119;
const baseURL = `http://127.0.0.1:${port}`;
const dbName = process.env.ACF_E2E_DB_NAME || 'autoflow';

export default defineConfig({
  testDir: '../e2e',
  testMatch: /e2e\/employee-trigger-control-real-stack\.spec\.ts$/,
  timeout: 300_000,
  retries: 0,
  workers: 1,
  reporter: 'list',
  // 失败产物也落在本切片写域内（artifacts/verification/.../browser），不污染仓库根 test-results。
  outputDir: fileURLToPath(
    new URL(
      '../../../artifacts/verification/employee-trigger-control-v1/browser/playwright-output',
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
      name: 'employee-trigger-control-real-chromium-desktop',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || 'chrome',
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'employee-trigger-control-real-chromium-narrow',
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
        // 双视口串行会发多次 API（员工/版本/发布 + 停用/启用/立即运行 + 真 PG 回读），
        // 默认 THROTTLE_LIMIT=60/min 会让第二个视口撞 429（限流不是本程验收对象）。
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

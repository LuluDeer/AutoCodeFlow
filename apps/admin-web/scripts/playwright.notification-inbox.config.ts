import { defineConfig, devices } from "@playwright/test";
import { fileURLToPath } from "node:url";

// 站内通知中心 v1 · 真栈浏览器 L4（切片 D，契约 docs/plan/notification-inbox-v1.md §2.4）。
//
// 装配口径照 scripts/playwright.employee-grant-request.config.ts：
//   · config 位于 scripts/，apiDir 用 import.meta.url 绝对锚定；
//   · 真 admin-api dist（先 `cd apps/admin-api && npm run build`，dist 需含迁移 227
//     的 user_notification 与收件箱 API + 原审批端点）+ 真 PG/Redis（连接参数由
//     admin-api/.env 提供，不在 webServer.env 覆盖）+ 真 Chromium；
//   · 不启动 LLM/执行器（本程只证明 UI 申请→UI 批准→铃铛→已读）。
// 独立端口：API 3124 / web 5191（与既有 3115/5182、3114/5181 等互不冲突；
// --strictPort 会硬失败而非静默换端口）。临时 ADMIN / 业务用户口令由进程 env
// ACF_NOTIFY_* 注入，库外一次性创建/删除（browser/temp-users.mjs），不写进仓库。
const apiDir = fileURLToPath(new URL("../../admin-api", import.meta.url));
const port = 5191;
const apiPort = 3124;
const baseURL = `http://127.0.0.1:${port}`;
const dbName = process.env.ACF_E2E_DB_NAME || "autoflow";

export default defineConfig({
  testDir: "../e2e",
  testMatch: /e2e\/notification-inbox-real-stack\.spec\.ts$/,
  timeout: 300_000,
  retries: 0,
  workers: 1,
  reporter: "list",
  // 失败产物也落在本切片写域内（artifacts/verification/.../browser），不污染仓库根。
  outputDir: fileURLToPath(
    new URL(
      "../../../artifacts/verification/notification-inbox-v1/browser/playwright-output",
      import.meta.url,
    ),
  ),
  use: {
    baseURL,
    headless: true,
    screenshot: "only-on-failure",
    video: "off",
    launchOptions: { args: ["--no-sandbox", "--disable-setuid-sandbox"] },
  },
  projects: [
    {
      name: "notification-inbox-real-chromium-desktop",
      use: {
        ...devices["Desktop Chrome"],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || "chrome",
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: "notification-inbox-real-chromium-narrow",
      use: {
        ...devices["Desktop Chrome"],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || "chrome",
        viewport: { width: 390, height: 844 },
      },
    },
  ],
  webServer: [
    {
      command: `cd "${apiDir}" && node dist/main`,
      env: {
        PORT: String(apiPort),
        DB_HOST: "127.0.0.1",
        DB_DATABASE: dbName,
        CORS_ORIGINS: `http://localhost,http://localhost:${port},http://127.0.0.1:${port}`,
        LOG_LEVEL: "warn",
      },
      url: `http://127.0.0.1:${apiPort}/api/health/live`,
      reuseExistingServer: true,
      timeout: 120_000,
    },
    {
      command: `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
      env: {
        VITE_API_URL_INTERNAL: "/api",
        VITE_API_URL_EXTERNAL: "",
        VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
        VITE_API_PROXY_ORIGIN_REWRITE: `http://localhost:${port}`,
      },
      url: baseURL,
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
});

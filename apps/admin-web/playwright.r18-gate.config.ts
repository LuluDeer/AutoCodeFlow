import { defineConfig, devices } from '@playwright/test';

/**
 * R18 · 闸门节点人工操作面（human_approval / wait_event）L4 真浏览器验收专用配置。
 *
 * 真栈由 spec 的 beforeAll 调 e2e/r16-stack.helper.ts 的 startR16Stack 启动：
 * 独立随机真 PostgreSQL 库 + docker Redis + 真 admin-api dist + 当前 src 的 vite
 * 生产构建 + vite preview + Playwright 自带 Chromium。端口用 OS 临时端口。
 *
 * **dist 必须是工作树构建的**：闸门端点（orchestration-node-gates）与
 * NodeGateActions 在本批是未提交改动，HEAD 快照 dist 不含这两条路由，spec 的
 * beforeAll 会以「闸门夹具前置不成立」明确失败并提示。手工执行：
 *
 *   rm -rf /tmp/acf-r18-gate-api && mkdir -p /tmp/acf-r18-gate-api/apps/admin-api
 *   rsync -a --exclude node_modules --exclude dist --exclude coverage \
 *     apps/admin-api/ /tmp/acf-r18-gate-api/apps/admin-api/
 *   ln -s "$PWD/apps/admin-api/node_modules" /tmp/acf-r18-gate-api/apps/admin-api/node_modules
 *   (cd /tmp/acf-r18-gate-api/apps/admin-api && npx nest build -p tsconfig.build.json)
 *   cd apps/admin-web
 *   ACF_R16_API_DIST_DIR=/tmp/acf-r18-gate-api/apps/admin-api \
 *     npx playwright test --config=playwright.r18-gate.config.ts
 * 反假绿（必须 RED，exit 非零）：
 *   ACF_R18_FALSE_GREEN=tautology ACF_R16_API_DIST_DIR=/tmp/acf-r18-gate-api/apps/admin-api \
 *     npx playwright test --config=playwright.r18-gate.config.ts
 */
export default defineConfig({
  testDir: './e2e',
  outputDir: process.env.ACF_R18_GATE_PW_OUTPUT ?? '/tmp/acf-browser-r18-gate/test-results',
  testMatch: /e2e\/r18-orchestration-gate\.spec\.ts$/,
  timeout: 480_000,
  expect: { timeout: 25_000 },
  retries: 0,
  workers: 1,
  fullyParallel: false,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
    headless: true,
    screenshot: 'only-on-failure',
    video: 'off',
    launchOptions: { args: ['--no-sandbox', '--disable-setuid-sandbox'] },
  },
  projects: [
    {
      name: 'r18-gate-real-chromium',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || undefined,
      },
    },
  ],
});

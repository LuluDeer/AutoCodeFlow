// C1（R361）真栈验收专用 Playwright 配置。
//
// 为什么不进默认 e2e/playwright.config.js：那份 testMatch='**/*.spec.js' 是零
// 外部依赖的离线冒烟（CI 每个 PR 都跑）；本配置要真 admin-api dist + 真
// PG/Redis + 真 Electron，只在开发机/专项流水线手动触发：
//   npx playwright test --config=e2e/playwright.personal-node.config.js
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: '**/personal-node-real-stack.e2e.js',
  // 首次启动要跑完 autoflow_r361_e2e 的全量迁移 + Electron 冷启动。
  timeout: 300000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: {
    trace: 'off',
    screenshot: 'only-on-failure',
  },
});

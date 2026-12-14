// w14-desktop：真 Electron 员工会话往返专配置。
//
// 为什么不走 e2e/playwright.config.js：该配置的 testMatch='**/*.spec.js'
// 是零外部依赖的离线冒烟；本 spec 需要本地假 admin-api HTTP stub + 真
// Electron 进程，只在开发机/专项流水线手动触发：
//   cd apps/executor-desktop
//   npx playwright test --config=e2e/playwright.employee-session.config.js
//
// 也可用 ACF_W14_EVIDENCE_DIR 覆盖证据目录（默认 /tmp/acf-desktop-r13）。
const { defineConfig } = require('@playwright/test');

// spec 内用 test.skip 守卫：只有由本配置加载时才真跑（防止默认冒烟配置误收）。
process.env.ACF_W14_EMPLOYEE_SESSION_E2E = '1';

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: '**/employee-session-real.spec.js',
  timeout: 180000,
  retries: 0,
  workers: 1,
  reporter: [
    ['list'],
    ['json', { outputFile: require('path').join(process.env.ACF_W14_EVIDENCE_DIR || '/tmp/acf-desktop-r13', 'playwright-report.json') }],
  ],
  use: {
    trace: 'off',
    screenshot: 'only-on-failure',
  },
});

// QA-12：executor-desktop Electron 冒烟专用 Playwright 配置。
// 独立于根级 e2e config（那是 admin-web 浏览器链路）；本配置只跑 local
// _electron 冒烟，无网络依赖。CI windows job 与本地同入口：
//   npx playwright test --config=e2e/playwright.config.js
const { defineConfig } = require('@playwright/test');
const IS_WIN = process.platform === 'win32';

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: '**/*.spec.js',
  timeout: 60000,
  // CI 全新 runner 冷启动慢（Electron 首启 + IPC 往返），失败重跑 1 次吸收
  // 时序 flake；本地 0 保持快速反馈。R37：2 次重试 × 30s×3 在 20min 的
  // desktop-e2e-smoke job 上会把一批 DOM 漂移放大成全 job 超时取消，
  // 收敛为 1 次（不删用例、不放宽断言），与 ci.yml 20min 预算匹配。
  // Windows 的 Electron 进程泄漏由 electron-win-cleanup.js 根治（close 5s 兜底
  // + taskkill /F /T + 120s 单例上限），偶发时序 flake 仍由 1 次重试吸收；
  // 再加 15min globalTimeout 兜底，保证极端连锁异常也不会把 20min job 拖到取消。
  retries: process.env.CI ? 1 : 0,
  ...(IS_WIN && process.env.CI ? { globalTimeout: 15 * 60 * 1000 } : {}),
  workers: 1, // 单实例锁 + 托盘应用：串行最稳
  reporter: [['list']],
  use: {
    trace: 'off',
    screenshot: 'only-on-failure',
  },
});

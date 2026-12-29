// 无后端浏览器套件（R18 · task-72）：真构建产物 + 真 Chromium + `page.route`
// 传输层夹具（或纯静态渲染冒烟），**不拉 admin-api / PG / Redis**。
//
// 放在仓库根 `scripts/` 而不是 apps/admin-web：本文件属于平台/CI 写域，spec 本身
// 不改；Playwright 从 `apps/admin-web` 的 node_modules 执行，本配置用绝对 `testDir`
// 与 `webServer.command` 锚定 app 目录，因此与调用 cwd 无关。
//
// 与 `apps/admin-web/scripts/playwright.ux-stub.config.ts` 的分工：
//   · ux-stub 只圈 `e2e/ux-*.spec.ts`，由 `admin-web-e2e-authoritative` 的
//     browser-stub 矩阵承担；
//   · 本配置只圈「存量里其实不需要后端、但 R17 前没有 CI 归属」的 e2e spec，
//     由轻量 `admin-web-browser-e2e` job 一次跑完（一个 build + 一个 preview，
//     避免每个 spec 各起一套 server）。
//
// 只收「本地真跑为绿」的 spec：`activation-stats` / `onboarding-guide` 虽然也是离线
// stub，但断言已被页面改版打穿（cx-stat 替换 .ant-statistic、DashboardQuickLinks
// 替换 OnboardingGuideCard），本轮无权改测试逻辑，留在 manual 登记表并注明待重写。
const path = require('node:path');

const webDir = path.resolve(__dirname, '../apps/admin-web');
const port = 5177;
const baseURL = `http://127.0.0.1:${port}`;
const outDir = 'node_modules/.cache/stub-suite-dist';

module.exports = {
  testDir: path.join(webDir, 'e2e'),
  testMatch: /e2e\/(?:application-versions|b2-efficiency|b3-timeline-trend|b4-motion-skeleton|boss-cockpit|dark-parity|deploy-locator-deeplink|navigation|pages|publish-approval-chain|ux-r16-browser-findings|workbench-preview|workbench-ephemeral-new-session|activation-stats|onboarding-guide|ux-r19-browser-findings)\.spec\.ts$/,
  testIgnore: ['**/legacy/**'],
  timeout: 120_000,
  expect: { timeout: 15_000 },
  // 2 个 worker：52 例 dark-parity 是纯截图/样式取证，串行会让 job 无谓变长；
  // 上限 2 是给 2 vCPU 的 GitHub runner 留余量，避免 4 个 Chromium 抢内存。
  workers: 2,
  reporter: 'list',
  use: {
    baseURL,
    headless: true,
    timezoneId: 'Asia/Shanghai',
    screenshot: 'only-on-failure',
    video: 'off',
    launchOptions: { args: ['--no-sandbox', '--disable-setuid-sandbox'] },
  },
  webServer: {
    command: `cd "${webDir}" && npm run build -- --outDir ${outDir} && npm run preview -- --outDir ${outDir} --host 127.0.0.1 --port ${port} --strictPort`,
    // 所有 spec 的 route 夹具按 pathname 后缀/前缀分派，`/api` 既保证同源，
    // 也不会把 `/src/api/*` 源码请求误当成 API（build 产物无源码请求）。
    env: { VITE_API_URL_INTERNAL: '/api', VITE_API_URL_EXTERNAL: '' },
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
};

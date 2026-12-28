// 中台连接状态 e2e（第 4 级真机 + 真 IPC + 真 HTTP stub）：
// 复用 offline-journey 的真 Electron 骨架。通过真 IPC 把 adminApiUrl 指向本地
// 返回 401 的 stub（URL 里带 token/路径/查询），真 UI 点「重新连接」触发
// localAgent:probeConnection → 真 fetch /api/health → 401 → auth_invalid。
// 断言：面板显示「鉴权失败」、baseUrl 脱敏（只 protocol+host，无 token/完整 URL）、
// 再点重连后状态按 stub 切换而更新。
//
// 契约来源（CodeGraph 核实）：
//  - ConnectionPanel.tsx:115  data-testid="connection-state"
//  - ConnectionPanel.tsx:130  data-testid="connection-reconnect"
//  - connection.ts:360-377  probe fetch /api/health，401→auth_invalid(unauthorized)
//  - connection.ts:102-110  maskBaseUrl 只回 ${protocol}//${host}，丢 userinfo/query
//  - texts-connect.ts:8,11  connection.state.auth_invalid=鉴权失败 / reason.unauthorized=401 鉴权失败
require('./electron-win-cleanup').installWinCleanupHooks();
const { test, expect, _electron: electron } = require('@playwright/test');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { ensureWorkbench } = require('./ia-navigation');

const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');
const ELECTRON_BIN = require('electron');
const SECRET_TOKEN = 'super-secret-token-9f8e7d';

function startAdminStub() {
  const state = { healthStatus: 401, hits: [] };
  const server = http.createServer((req, res) => {
    state.hits.push(req.url);
    res.writeHead(state.healthStatus, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'unauthorized' }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port }));
  });
}

test.describe('中台连接状态真机链路', () => {
  test.setTimeout(180_000);

  test('401 → auth_invalid + baseUrl 脱敏 + 重连后状态更新', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-conn-userdata-'));
    const stub = await startAdminStub();
    let app;
    try {
      app = await electron.launch({
        executablePath: ELECTRON_BIN,
        args: ['--no-sandbox', '--lang=zh-CN', APP_ENTRY],
        env: {
          ...process.env,
          LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8',
          ELECTRON_USER_DATA_DIR: userData,
          ACF_FORCE_WIZARD: '1',
        },
      });
      const wizard = await app.firstWindow();
      await wizard.waitForLoadState('domcontentloaded');
      await expect(wizard.getByText('欢迎使用').first()).toBeVisible({ timeout: 30_000 });
      const cfg = await wizard.evaluate(() => window.electronAPI.getConfig());
      const statusReady = app.waitForEvent('window', { timeout: 30_000 });
      await wizard.evaluate((c) => {
        void window.electronAPI.saveAndCloseWizard({ ...c, autoStart: false, autoStartExecutor: false });
      }, cfg);
      const win = await statusReady;
      await win.waitForLoadState('domcontentloaded');
      await expect(win.locator('.app')).toHaveCount(1, { timeout: 15_000 });

      // ① 真 IPC 写 adminApiUrl：
      //   先验证「带 token 查询串的 URL」被语义闸拒绝（P2-2：adminApiUrl 不允许
      //   query/hash/userinfo，防 token 被写进配置再随请求带出）；
      //   再用合法 URL 保存，验证面板脱敏只留 protocol+host。
      const curCfg = await win.evaluate(() => window.electronAPI.getConfig());
      const rejected = await win.evaluate(({ c, url }) => window.electronAPI.saveConfig({
        ...c, adminApiUrl: url,
      }), { c: curCfg, url: `http://127.0.0.1:${stub.port}/api/admin?token=${SECRET_TOKEN}` });
      expect(rejected.ok).toBe(false);
      const adminUrl = `http://127.0.0.1:${stub.port}/api/admin`;
      const saved = await win.evaluate(({ c, url, token }) => window.electronAPI.saveConfig({
        ...c, adminApiUrl: url, executorToken: token,
      }), { c: curCfg, url: adminUrl, token: SECRET_TOKEN });
      expect(saved.ok).toBe(true);

      // ② 切到工作台（R33 IA 默认即工作台），打开连接与设备弹层（ConnectionPanel 在弹层内渲染）
      await ensureWorkbench(win);
      await win.locator('[data-testid="wb-connection-status"]').click();
      const conn = win.locator('.localwb-connection');
      await expect(conn).toBeVisible({ timeout: 10_000 });
      const stateEl = conn.locator('[data-testid="connection-state"]');

      // ③ 点重连 → 真 probe → 401 → auth_invalid
      await conn.locator('[data-testid="connection-reconnect"]').click();
      await expect(stateEl).toContainText('鉴权失败', { timeout: 15_000 });
      await expect(conn).toHaveAttribute('data-state', 'auth_invalid');
      await expect(conn.locator('[data-testid="connection-reason"]')).toContainText('401');
      expect(stub.state.hits.length).toBeGreaterThan(0);
      expect(stub.state.hits.some((u) => u.includes('/api/health'))).toBe(true);

      // ④ baseUrl 脱敏：面板/状态里无 token、无完整 URL、无查询串
      const status = await win.evaluate(() => window.electronAPI.getConnectionStatus());
      const masked = status.data?.baseUrlMasked ?? status.baseUrlMasked ?? '';
      expect(masked).not.toContain(SECRET_TOKEN);
      expect(masked).not.toContain('?');
      expect(masked).not.toContain('/api');
      expect(masked).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      const panelText = await conn.textContent();
      expect(panelText).not.toContain(SECRET_TOKEN);

      // ⑤ stub 切到 200 → 再点重连 → 状态更新为 connected
      stub.state.healthStatus = 200;
      await conn.locator('[data-testid="connection-reconnect"]').click();
      await expect(stateEl).toContainText('连接正常', { timeout: 15_000 });
      await expect(conn).toHaveAttribute('data-state', 'connected');
    } finally {
      if (app) await app.close();
      stub.server.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });
});

// B-BRIDGE retryable 的**第 4 级（真机）**验收。
//
// 背景：Round 9 只验到「纯函数 + 源码锚点」（AGENTS §4.4 第 2 级）——
// `controlNoticeKey` 被单测直接调用过、`ConnectionPanel` 里的接线只被正则锚点
// 断言过，但**没有任何一次真实的点击**跑过 `handleControl` 这条异步链。
//
// 本用例补齐第 4 级：真 Electron + 真 IPC + 真 HTTP stub 执行器。
//   ① 本地起一个**可控 stub**（不是真 executor-node）：/health/live 200 让主进程
//      「attach」成运行中；/api/app-start 回 **503 + retryable:true**（执行器正在
//      停机的语义）；/api/app-status 回空表。
//   ② 真机走完向导 → 真 IPC 把 executorPort 指向 stub → 真 IPC 启动执行器
//      （走 ExecutorProcess 的端口探测 + 健康探测 attach 分支，不 spawn 子进程）。
//   ③ 真 UI：工作台 tab → 点连接状态 pill 打开 popover → 点「启动」。
//   ④ 断言提示条是「执行器正在停机，请稍后重试」，**不是**「操作失败：…」。
//
// 反证（必须能红）：把 connection-api.ts 的 controlNoticeKey 改成恒返回
// `connection.localApps.controlFailed`，本用例的 ④ 立刻红。
//
// 契约来源（CodeGraph 核实）：
//  · ConnectionPanel.tsx:296 handleControl；:540 data-testid=connection-local-apps-notice
//  · ConnectionPanel.tsx:588 data-testid=`local-app-start-${appId}-${index}`
//  · WorkbenchHeader.tsx:54 data-testid=wb-connection-status（popover 开合）
//  · connection-api.ts:367 controlNoticeKey
//  · main/local-app-control.ts:29 RETRYABLE_STOPPING_STATUS = 503 / retryableOf
//  · main/executor-process.ts:219 端口被健康实例占用 ⇒ attach 不 spawn
require('./electron-win-cleanup').installWinCleanupHooks();
const { test, expect, _electron: electron } = require('@playwright/test');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');

const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');
const ELECTRON_BIN = require('electron');

/** 停机拒绝的 error 文案（executor-node 503 支同源语义）。 */
const STOPPING_ERROR = '执行器正在停机，应用未启动，请稍后重试';
/** UI 侧必须显示的「稍后重试」词条（texts-connect.ts:71 / :148）。 */
const RETRY_LATER_ZH = '执行器正在停机，请稍后重试';
const FAILED_ZH = '操作失败';

/**
 * 可控的本地执行器 stub。
 *
 * 只实现本用例真正会打到的 4 个端点；**其余一律 404**——这样任何「UI 走了
 * 别的路径」的偏差都会以 404 暴露，而不是被一个万能 200 掩盖。
 */
function startExecutorStub() {
  const state = { appStartHits: 0, paths: [], appStartStatus: 503, retryable: true };
  const server = http.createServer((req, res) => {
    state.paths.push(req.url);
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/health/live') {
      // 主进程的 attach 判据：<400 即视为健康（port-probe.ts:34）。
      send(200, { ok: true });
      return;
    }
    if (req.url === '/api/app-status') {
      send(200, {});
      return;
    }
    if (req.url === '/api/app-start') {
      state.appStartHits += 1;
      send(state.appStartStatus, {
        ok: false,
        error: STOPPING_ERROR,
        ...(state.retryable ? { retryable: true } : {}),
      });
      return;
    }
    if (req.url === '/api/app-stop') {
      send(200, { ok: true });
      return;
    }
    if (req.url === '/api/shutdown') {
      send(200, { ok: true });
      return;
    }
    // /health/admin-status 等：404 ⇒ 主进程按「旧 bundle」降级，不影响本用例。
    send(404, { error: 'not_found' });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port }));
  });
}

/** 造一个「已部署一个 release」的 workDir（apps:list 的权威来源）。 */
function seedWorkDir() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-retryable-workdir-'));
  const appRoot = path.join(workDir, 'apps', 'demo-app');
  const releaseDir = path.join(appRoot, 'releases', '1.0.0-3f2a1b4c-9d8e-4f7a-b6c5-d4e3f2a1b0c9');
  fs.mkdirSync(releaseDir, { recursive: true });
  fs.writeFileSync(path.join(appRoot, 'app.json'), JSON.stringify({ appName: 'Demo App' }));
  fs.writeFileSync(path.join(releaseDir, 'app.log'), 'booted\n');
  return { workDir, appId: 'demo-app' };
}

test.describe('本机程序启停 retryable 真机链路', () => {
  test.setTimeout(180_000);

  test('503 + retryable:true → UI 显示「稍后重试」而不是「操作失败」', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-retryable-userdata-'));
    const fixture = seedWorkDir();
    const stub = await startExecutorStub();
    let app;
    try {
      app = await electron.launch({
        executablePath: ELECTRON_BIN,
        args: ['--lang=zh-CN', APP_ENTRY],
        env: {
          ...process.env,
          // 本机环境可能带 ELECTRON_RUN_AS_NODE=1（会让 Electron 退化成一个
          // 纯 node 进程，Playwright 报 "Process failed to launch"）。显式清掉。
          ELECTRON_RUN_AS_NODE: undefined,
          LANG: 'zh_CN.UTF-8',
          LC_ALL: 'zh_CN.UTF-8',
          ELECTRON_USER_DATA_DIR: userData,
          ACF_FORCE_WIZARD: '1',
        },
      });

      // ① 真向导：把 executorPort 指向 stub、workDir 指向 fixture，不自动启动。
      const wizard = await app.firstWindow();
      await wizard.waitForLoadState('domcontentloaded');
      await expect(wizard.getByText('欢迎使用').first()).toBeVisible({ timeout: 30_000 });
      const cfg = await wizard.evaluate(() => window.electronAPI.getConfig());
      // 必须先挂 waitForEvent 再触发保存：save-and-close-wizard 会同步关掉向导窗
      // 并打开状态窗，晚一步订阅就再也等不到 'window' 事件。
      const statusReady = app.waitForEvent('window', { timeout: 30_000 });
      // 向导窗在此调用里被销毁 ⇒ evaluate 的 promise 必然 reject（既有 spec 全部
      // 用 void 派发规避）。配置落盘结果由随后的状态窗断言兜住。
      await wizard.evaluate(
        ({ c, port, workDir }) => window.electronAPI.saveAndCloseWizard({
          ...c,
          executorPort: port,
          workDir,
          autoStart: false,
          autoStartExecutor: false,
        }),
        { c: cfg, port: stub.port, workDir: fixture.workDir },
      ).catch(() => undefined);

      const win = await statusReady;
      await win.waitForLoadState('domcontentloaded');
      await expect(win.locator('.app')).toHaveCount(1, { timeout: 15_000 });

      // ② 真 IPC 启动执行器：端口上已有健康的 stub ⇒ attach（不 spawn 子进程）。
      const started = await win.evaluate(() => window.electronAPI.startExecutor());
      expect(started.ok).toBe(true);
      const status = await win.evaluate(() => window.electronAPI.getStatus());
      expect(status.running).toBe(true);
      expect(stub.state.paths.some((p) => p === '/health/live')).toBe(true);

      // ③ 真 UI：当前 IA 模式默认即工作台（无 #workbench-tab），
      //    直接复用已挂载的 #workbench-panel；必要时用模式切换进入。
      const panel = win.locator('#workbench-panel');
      if (!(await panel.isVisible().catch(() => false))) {
        await win.locator('[data-testid="mode-switch-workbench"]').click();
      }
      await expect(panel).toBeVisible({ timeout: 10_000 });
      await win.locator('[data-testid="wb-connection-status"]').click();
      const conn = win.locator('.localwb-connection');
      await expect(conn).toBeVisible({ timeout: 10_000 });

      // 本机程序分区：apps:list 命中 fixture 的那一行；启停按钮可用（executor 已 attach）。
      const startBtn = conn.locator('[data-testid="local-app-start-demo-app-0"]');
      await expect(startBtn).toBeEnabled({ timeout: 15_000 });
      const notice = conn.locator('[data-testid="connection-local-apps-notice"]');

      // ④ 真点击「启动」→ 真 IPC → 真 HTTP 503+retryable → UI 文案
      await startBtn.click();
      await expect(notice).toContainText(RETRY_LATER_ZH, { timeout: 15_000 });
      await expect(notice).not.toContainText(FAILED_ZH);
      expect(stub.state.appStartHits).toBeGreaterThan(0);

      // ⑤ 反证基线：同一 UI 上把 stub 切成 500（不带 retryable）⇒ 同一按钮同一断言位置
      //    必须显示「操作失败」。这条钉住「不是 UI 恒显示稍后重试」。
      stub.state.appStartStatus = 500;
      stub.state.retryable = false;
      await startBtn.click();
      await expect(notice).toContainText(FAILED_ZH, { timeout: 15_000 });
      await expect(notice).not.toContainText(RETRY_LATER_ZH);
    } finally {
      if (app) await app.close();
      stub.server.close();
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(fixture.workDir, { recursive: true, force: true });
    }
  });
});

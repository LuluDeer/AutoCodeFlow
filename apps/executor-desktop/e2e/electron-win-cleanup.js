// Windows 专属 Electron 进程回收（desktop-e2e-smoke 20min 预算保护）。
//
// 根因：托盘 Electron 应用的 app.close() 在 Windows 上可能只关窗、不退出主进程，
// 残留 electron.exe 继续占住 userData 的 SingletonLock 与 IPC 端口；后续
// electron.launch 的 firstWindow() 一直等不到，吃满 test timeout(180s) × retries
// + worker teardown timeout(60s)，把 20min job 拖到取消。
//
// 本 helper 仅在 win32 生效（ACF_WIN_CLEANUP_FORCE=1 仅供本机验证钩子链路）；
// POSIX 下 require 是无副作用空操作，行为与历史完全一致。
const { spawnSync } = require('child_process');
const { test, _electron } = require('@playwright/test');

const ACTIVE = process.platform === 'win32' || process.env.ACF_WIN_CLEANUP_FORCE === '1';
const CLOSE_TIMEOUT_MS = 5_000;
const TASKKILL_TIMEOUT_MS = 10_000;
const MAX_TEST_TIMEOUT_MS = 120_000;

function taskkill(args) {
  if (process.platform !== 'win32') return;
  try {
    // /F 强制、/T 连同子进程树；stdio:'ignore' 不影响 Playwright Node driver。
    spawnSync('taskkill', args, {
      stdio: 'ignore',
      windowsHide: true,
      timeout: TASKKILL_TIMEOUT_MS,
    });
  } catch {
    /* 目标进程可能已退出；清理失败不得覆盖用例结论 */
  }
}

function killAllElectron() {
  taskkill(['/IM', 'electron.exe', '/F', '/T']);
}

function killByPid(pid) {
  if (Number.isInteger(pid) && pid > 0) taskkill(['/PID', String(pid), '/F', '/T']);
}

/** 给 _electron.launch 返回的 app.close 加超时兜底，避免 finally 无限等待。 */
function patchElectronLaunch() {
  if (_electron.__acfWinCleanupWrapped) return;
  _electron.__acfWinCleanupWrapped = true;
  const originalLaunch = _electron.launch.bind(_electron);
  _electron.launch = (...args) => originalLaunch(...args).then((app) => {
    const originalClose = app.close.bind(app);
    app.close = async () => {
      let timer;
      try {
        const closed = await Promise.race([
          Promise.resolve().then(originalClose).then(() => true, () => true),
          new Promise((resolve) => { timer = setTimeout(() => resolve(false), CLOSE_TIMEOUT_MS); }),
        ]);
        if (!closed) {
          try { killByPid(app.process?.()?.pid); } catch { /* 已退出 */ }
          killAllElectron();
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    return app;
  });
}

/**
 * 在每个 spec 文件顶层调用，把钩子绑定到该文件的 root suite。
 * 不能在 helper 模块顶层直接注册：@playwright/test 的 test 对象是 worker 级单例，
 * 顶层注册只会落到第一个加载的 spec 文件上（实测 3 例只触发 2 例）。
 */
function installWinCleanupHooks() {
  if (!ACTIVE) return;
  test.beforeEach(async ({}, testInfo) => {
    // 清掉上一例/上一 worker 遗留的 electron.exe，防止 SingletonLock 占锁导致首窗永等。
    killAllElectron();
    // 内部 deadline 最长 90s，120s 足够覆盖正常用例，同时把单次挂起上界压到 2min。
    if (testInfo.timeout > MAX_TEST_TIMEOUT_MS) testInfo.setTimeout(MAX_TEST_TIMEOUT_MS);
  });
  test.afterEach(async () => {
    // 无论用例通过、失败还是超时，都强制回收残留 Electron 进程树。
    killAllElectron();
  });
  patchElectronLaunch();
}

module.exports = {
  ACTIVE,
  CLOSE_TIMEOUT_MS,
  MAX_TEST_TIMEOUT_MS,
  killAllElectron,
  installWinCleanupHooks,
};

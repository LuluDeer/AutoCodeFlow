/**
 * R393 客户端收尾切片 TR-05 / TR-08 / TR-09 的定向自检（node:assert，无框架）。
 * Run via: npm run test:main
 *
 * 为什么单独一个文件：updater.selftest.ts / main-index.selftest.ts 都已在
 * source-size-baseline 棘轮里（只减不增），本轮新增断言不能再把它们撑大。
 *
 * 覆盖：
 *   TR-05  update-not-available → updater:not-available 广播（带当前版本）；
 *          updater:check → { ok:true, upToDate:true, version } / available / error
 *          三种结构化终态；托盘检查四态都有原生 dialog 反馈；
 *          渲染层 upToDate 文案端子（texts.ts 双语，i18n.ts 零增量）。
 *   TR-08  notifier.getLastFailure 的接线锚点（行为面在 notifier-rules.selftest.ts）。
 *   TR-09  heartbeat → ExecutorProcess.applyHeartbeatStatus → notifyStatus →
 *          executor:status-change 的同源接线，且 8s 轮询兜底原样保留。
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

interface FakeUpdaterHarness {
  updater: typeof import('./updater');
  sent: Array<{ channel: string; payload: any }>;
  dialogs: Array<{ title?: string; message?: string; type?: string }>;
  registered: () => string[];
  emit: (event: string, ...args: any[]) => void;
  setPackaged: (value: boolean) => void;
}

/**
 * 直接加载真实 updater.ts（与 updater.selftest 同款 Module._load 注入）：
 * 只替换 electron / electron-log / electron-updater 三个运行时依赖，事件总线
 * 用内存 Map 模拟 electron-updater 的真实顺序。
 */
function loadUpdaterWithFakes(): FakeUpdaterHarness {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const ModuleAny = require('node:module') as any;
  const sent: Array<{ channel: string; payload: any }> = [];
  const dialogs: Array<{ title?: string; message?: string; type?: string }> = [];
  const handlers = new Map<string, (...args: any[]) => void>();
  const appStub = {
    getVersion: () => '1.9.4',
    getPath: () => os.tmpdir(),
    getLocale: () => 'en',
    getAppPath: () => os.tmpdir(),
    isPackaged: true,
  };
  const fakeUpdater: any = {
    autoDownload: true,
    autoInstallOnAppQuit: false,
    logger: null,
    setFeedURL() {
      /* noop */
    },
    on(event: string, cb: (...args: any[]) => void) {
      handlers.set(event, cb);
      return fakeUpdater;
    },
    emit(event: string, ...args: any[]) {
      handlers.get(event)?.(...args);
    },
    async checkForUpdates() {
      return null;
    },
  };
  class FakeCancellationToken {
    cancelled = false;
    onCancel(_cb: () => void): void {
      /* noop */
    }
    cancel(): void {
      this.cancelled = true;
    }
  }
  const stubs: Record<string, unknown> = {
    electron: {
      app: appStub,
      dialog: {
        showMessageBox: async (options: { title?: string; message?: string; type?: string }) => {
          dialogs.push(options);
          return { response: 0 };
        },
      },
      BrowserWindow: {
        getAllWindows: () => [
          {
            isDestroyed: () => false,
            webContents: {
              send: (channel: string, payload: any) => sent.push({ channel, payload }),
            },
          },
        ],
      },
    },
    'electron-log': {
      transports: { file: {}, console: {} },
      info() {
        /* noop */
      },
      warn() {
        /* noop */
      },
      error() {
        /* noop */
      },
      debug() {
        /* noop */
      },
      verbose() {
        /* noop */
      },
      silly() {
        /* noop */
      },
    },
    'electron-updater': { autoUpdater: fakeUpdater, CancellationToken: FakeCancellationToken },
  };
  const originalLoad = ModuleAny._load;
  ModuleAny._load = function (request: string, ...rest: any[]) {
    if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
    return originalLoad.call(this, request, ...rest);
  };
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const updater = require('./updater') as typeof import('./updater');
    return {
      updater,
      sent,
      dialogs,
      registered: () => Array.from(handlers.keys()),
      emit: (event: string, ...args: any[]) => fakeUpdater.emit(event, ...args),
      setPackaged: (value: boolean) => {
        appStub.isPackaged = value;
      },
    };
  } finally {
    ModuleAny._load = originalLoad;
  }
}

function tr05UpdaterSelftest(): Promise<void> {
  // CI runner 是 deb/tar 形态的 Linux（没有 APPIMAGE）：updater 的安装形态闸门
  // （A-3：Linux 非 AppImage 不自更新）会让 packaged 态检查直接返回
  // UPDATER_UNSUPPORTED_INSTALL，而本用例钉的是「打包 + 可自更新」的终态契约。
  // 只在测试窗口内伪装成 AppImage，结束后原样还原，不改变生产判据。
  const previousAppImage = process.env.APPIMAGE;
  const previousSigned = process.env.ACF_APP_SIGNED;
  process.env.APPIMAGE = path.join(os.tmpdir(), 'acf-tr05.AppImage');
  // 本机/CI 跑在 darwin 时：EXEC-03 闸门要求签名通道命中，未签名包会被降级。
  // 同一先例：测试窗口内由环境标记声明「打包为已签名」，结束后原样还原。
  process.env.ACF_APP_SIGNED = 'signed';
  return runTr05Checks().finally(() => {
    if (previousAppImage === undefined) delete process.env.APPIMAGE;
    else process.env.APPIMAGE = previousAppImage;
    if (previousSigned === undefined) delete process.env.ACF_APP_SIGNED;
    else process.env.ACF_APP_SIGNED = previousSigned;
  });
}

function runTr05Checks(): Promise<void> {
  const harness = loadUpdaterWithFakes();
  harness.updater.initUpdater();
  assert.ok(harness.registered().includes('update-not-available'), 'TR-05: 必须注册 update-not-available 处理器');

  // ① 无更新必须广播 updater:not-available，载荷是本机当前版本。
  const notAvailable = () => harness.sent.filter((m) => m.channel === 'updater:not-available');
  const before = notAvailable().length;
  harness.emit('update-not-available', { version: '9.9.9' });
  const events = notAvailable();
  assert.equal(events.length, before + 1, 'TR-05: update-not-available 必须广播（旧实现只 log）');
  assert.deepStrictEqual(
    events[events.length - 1].payload,
    { version: '1.9.4' },
    'TR-05: 广播载荷必须带当前 app 版本（不是远端 manifest 的脏值）',
  );

  // ② updater:check 的结构化终态：无更新 / 有更新 / 失败。
  const pendingUpToDate = harness.updater.checkForUpdatesUserInitiated();
  harness.emit('update-not-available', { version: '1.9.4' });
  return pendingUpToDate.then(async (upToDate) => {
    assert.deepStrictEqual(
      upToDate,
      { ok: true, upToDate: true, version: '1.9.4' },
      'TR-05: 打包态无更新必须回 { ok:true, upToDate:true, version }',
    );

    const pendingAvailable = harness.updater.checkForUpdatesUserInitiated();
    harness.emit('update-available', { version: '9.9.9', releaseNotes: '' });
    assert.deepStrictEqual(
      await pendingAvailable,
      { ok: true, upToDate: false, version: '9.9.9' },
      'TR-05: 有更新时结构化返回告知 upToDate:false + 远端版本',
    );

    const pendingError = harness.updater.checkForUpdatesUserInitiated();
    harness.emit('error', new Error('TR-05 check offline'));
    assert.deepStrictEqual(
      await pendingError,
      { ok: false, error: 'TR-05 check offline' },
      'TR-05: 检查失败必须回 { ok:false, error }（状态窗未开也有可见反馈）',
    );

    // ③ 托盘入口：无更新 / dev 不支持都必须有原生 dialog 反馈。
    const beforeDialogs = harness.dialogs.length;
    const trayCheck = harness.updater.checkForUpdatesFromTray();
    harness.emit('update-not-available', { version: '1.9.4' });
    await trayCheck;
    assert.equal(harness.dialogs.length, beforeDialogs + 1, 'TR-05: 托盘检查无更新必须弹原生对话框');
    assert.match(
      String(harness.dialogs[beforeDialogs].message ?? ''),
      /up to date \(v1\.9\.4\)/i,
      'TR-05: 托盘对话框正文必须说明已是最新版本',
    );

    harness.setPackaged(false);
    await harness.updater.checkForUpdatesFromTray();
    assert.equal(harness.dialogs.length, beforeDialogs + 2, 'TR-05: 托盘 dev 检查也必须可见反馈');
    assert.match(
      String(harness.dialogs[beforeDialogs + 1].message ?? ''),
      /development mode/i,
      'TR-05: dev 托盘检查必须提示开发模式不支持',
    );
  });
}

function tr05RendererSelftest(): void {
  const root = path.join(__dirname, '..', 'src', 'renderer');
  const ioResult = fs.readFileSync(path.join(root, 'pages', 'config', 'io-result.ts'), 'utf-8');
  assert.ok(
    ioResult.includes('upToDate?: boolean') &&
      ioResult.includes('r?.upToDate === true') &&
      ioResult.includes('texts.upToDate('),
    'TR-05: io-result.planUpdateCheckText 必须识别 upToDate 终态并调用 upToDate 文案',
  );
  // TR-05 的文案装配点已随早期拆分从 ConfigPage.tsx 迁到 settings/use-config-io-state.ts。
  const ioState = fs.readFileSync(path.join(root, 'pages', 'settings', 'use-config-io-state.ts'), 'utf-8');
  assert.ok(
    /upToDate:\s*\(version:\s*string\)\s*=>\s*ltForLocale\(locale,\s*'cfgx\.checkUpToDate',\s*version\)/.test(ioState),
    'TR-05: settings/use-config-io-state 必须把 upToDate 文案接到 texts.ts 的 cfgx.checkUpToDate（i18n.ts 零增量）',
  );
  const configState = fs.readFileSync(path.join(root, 'pages', 'settings', 'use-config-state.ts'), 'utf-8');
  assert.ok(
    configState.includes('useConfigIoState('),
    'TR-05: 设置页状态必须装配 useConfigIoState（文案装配点可达）',
  );
  const i18n = fs.readFileSync(path.join(root, 'i18n.ts'), 'utf-8');
  assert.ok(
    !i18n.includes("'cfgx.checkUpToDate'"),
    'TR-05: cfgx.checkUpToDate 必须只存在于 texts.ts（i18n.ts 零增量）',
  );
  const texts = fs.readFileSync(path.join(root, 'local-agent', 'texts.ts'), 'utf-8');
  assert.equal(
    texts.split("'cfgx.checkUpToDate':").length - 1,
    2,
    'TR-05: texts.ts 的 zh/en 两表都必须有 cfgx.checkUpToDate（成对）',
  );
  // 新版 UpdateBanner 只承载可操作的自更新态（available/downloading/downloaded/error），
  // idle 与 up-to-date 必须回到 idle 不渲染；检查完成仍只在设置页文案里呈现。
  const updateBannerSrc = fs.readFileSync(
    path.join(root, 'components', 'UpdateBanner.tsx'),
    'utf-8',
  );
  assert.ok(
    updateBannerSrc.includes("if (snap.phase === 'idle') return null;"),
    'TR-05: UpdateBanner 在 idle 态不得渲染（不得用横幅冒充检查完成）',
  );
  assert.ok(
    updateBannerSrc.includes('res.upToDate === true') &&
      updateBannerSrc.includes('{ ...INITIAL_SNAPSHOT }'),
    'TR-05: 检查结果为 up-to-date 时必须复位 idle，不得显示完成横幅',
  );
  const preload = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload', 'index.ts'), 'utf-8');
  assert.ok(
    preload.includes('onUpdateNotAvailable') && preload.includes("'updater:not-available'"),
    'TR-05: preload 必须暴露 onUpdateNotAvailable（主进程广播的渲染层消费面）',
  );
}

function tr08WiringSelftest(): void {
  const root = path.join(__dirname, '..', 'src');
  const notifier = fs.readFileSync(path.join(root, 'main', 'notifier.ts'), 'utf-8');
  assert.ok(
    notifier.includes('getLastFailure(): NotifyFailure | null') &&
      notifier.includes("recordFailure('not-supported')") &&
      notifier.includes("recordFailure('show-failed')") &&
      notifier.includes('this.lastFailure = null'),
    'TR-08: Notifier 必须记录 not-supported/show-failed，并在成功发送后清除',
  );
  const ipc = fs.readFileSync(path.join(root, 'main', 'ipc-handlers.ts'), 'utf-8');
  assert.ok(
    ipc.includes("ipcMain.handle('notifier:get-last-failure'") &&
      ipc.includes('notifier.getLastFailure()'),
    'TR-08: ipc-handlers 必须注册 notifier:get-last-failure 并回 getLastFailure()',
  );
  const preload = fs.readFileSync(path.join(root, 'preload', 'index.ts'), 'utf-8');
  assert.ok(
    preload.includes('getNotifierFailure') && preload.includes("'notifier:get-last-failure'"),
    'TR-08: preload 必须暴露 getNotifierFailure() 桥',
  );
  // TR-08 降级提示已随早期拆分从 config/AboutSection.tsx 迁到 settings/GeneralSection.tsx。
  const general = fs.readFileSync(path.join(root, 'renderer', 'pages', 'settings', 'GeneralSection.tsx'), 'utf-8');
  assert.ok(
    general.includes('getNotifierFailure') &&
      general.includes('let cancelled = false') &&
      /ltForLocale\(\s*locale,/.test(general) &&
      general.includes("'cfgx.notifyUnavailable'") &&
      general.includes("'cfgx.notifyUnavailableUnsupported'") &&
      general.includes("'cfgx.notifyUnavailableShowFailed'") &&
      /data-testid="cfg-notify-unavailable"/.test(general) &&
      /role="alert"/.test(general) &&
      /form\.notifyEnabled\s*!==\s*false/.test(general),
    'TR-08: 设置页「系统通知」下方必须渲染降级提示（走 texts.ts 键）',
  );
  const texts = fs.readFileSync(path.join(root, 'renderer', 'local-agent', 'texts.ts'), 'utf-8');
  for (const key of ['cfgx.notifyUnavailable', 'cfgx.notifyUnavailableUnsupported', 'cfgx.notifyUnavailableShowFailed']) {
    assert.equal(texts.split(`'${key}':`).length - 1, 2, `TR-08: texts.ts 的 zh/en 两表都必须有 ${key}`);
  }
}

function tr09WiringSelftest(): void {
  const root = path.join(__dirname, '..', 'src', 'main');
  const indexSrc = fs.readFileSync(path.join(root, 'index.ts'), 'utf-8');
  const hbCallbackStart = indexSrc.indexOf('heartbeat.setCallback(');
  assert.ok(hbCallbackStart >= 0, 'TR-09: index.ts 找不到 heartbeat.setCallback 接线');
  const hbCallback = indexSrc.slice(hbCallbackStart, indexSrc.indexOf('\n  });', hbCallbackStart));
  assert.ok(
    hbCallback.includes('executorProcess.applyHeartbeatStatus(status)'),
    'TR-09: heartbeat 回调必须调用 executorProcess.applyHeartbeatStatus(status)',
  );
  assert.ok(
    !hbCallback.includes('notifier.onExecutorStatus(status)') && !hbCallback.includes('trayManager.setStatus(status)'),
    'TR-09: heartbeat 回调不得直接调 tray/notifier（避免与 executorProcess 回调重复通知）',
  );
  const epSrc = fs.readFileSync(path.join(root, 'executor-process.ts'), 'utf-8');
  assert.ok(
    /applyHeartbeatStatus\(status: 'online' \| 'offline'\): void \{[\s\S]{0,400}?this\.notifyStatus\(status\)/.test(epSrc),
    'TR-09: ExecutorProcess 必须提供 applyHeartbeatStatus 并复用 notifyStatus（同源）',
  );
  assert.ok(
    /private notifyStatus\([\s\S]{0,500}?webContents\.send\('executor:status-change', status\)/.test(epSrc),
    'TR-09: notifyStatus 必须广播 executor:status-change（状态页 hero 实时收敛）',
  );
  assert.ok(
    epSrc.includes('this.healthPollTimer = setInterval(check, 8000)'),
    'TR-09: 执行器自身 8s 健康轮询兜底不得被改动',
  );
  const heartbeat = fs.readFileSync(path.join(root, 'heartbeat.ts'), 'utf-8');
  assert.ok(
    heartbeat.includes('if (status !== this.lastStatus)') && heartbeat.includes('this.onStatus?.(status)'),
    'TR-09: HeartbeatMonitor.emit 必须保留状态转移去重（无重复通知）',
  );
}

async function main(): Promise<void> {
  await tr05UpdaterSelftest();
  tr05RendererSelftest();
  tr08WiringSelftest();
  tr09WiringSelftest();
  console.log(
    'tr-05-09 selftest: all assertions passed (TR-05 not-available broadcast + structured updater:check + tray dialog + renderer copy; TR-08 failure wiring; TR-09 heartbeat status unification)',
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

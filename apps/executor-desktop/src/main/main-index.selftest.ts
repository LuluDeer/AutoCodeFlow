/**
 * 桌面执行器审计修复（B-1/B-2/B-6/B-7/B-12/B-14）的**接线结构守卫**。
 *
 * index.ts / executor-process.ts 顶层 import electron——裸 node 加载即崩，
 * 无法直接行为断言（同 updater.selftest 的处境）。这里的守卫哲学与既有
 * selftest 一致：把"修复必须存在的接线锚点"钉死，任何锚点被静默拆除即红。
 * 行为面由 crash-guard / port-probe / release-retention / update-marker 的
 * 纯模块 selftest 与 notifier-rules 的迟滞用例覆盖。
 * Run via: npm run test:main
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  normalizeHistoryNotificationLink,
  advanceHeartbeatHysteresis,
  initialHeartbeatHysteresisState,
  OFFLINE_CONSECUTIVE_FAILURES,
} from './notifier-rules';
import { trayStopGate } from './tray-stop-gate';
// FR-09：主进程判据纯函数，selftest 真执行行为面（不是只读源码文本）。
import { hasCompletedSetup, setupEntryMode } from './setup-judgment';
// C2（Wave 30）：员工通知点击的会话定位载荷（纯模块，行为面真执行）。
import { employeeFocusTabPayload, normalizeEmployeeFocusSessionId } from './employee-focus-target';

function read(rel: string): string {
  return fs.readFileSync(path.join(__dirname, '..', 'src', 'main', rel), 'utf-8');
}

/** P1-TRAY-STOP：托盘 stop 纯闸门的行为面 + 三处接线锚点。 */
function trayStopSelftest(): void {
  assert.strictEqual(trayStopGate('online'), 'confirm');
  assert.strictEqual(trayStopGate('pending'), 'confirm');
  assert.strictEqual(trayStopGate('offline'), 'stop');
  assert.strictEqual(trayStopGate('stopped'), 'stop');
  assert.strictEqual(trayStopGate('online', { inFlight: true }), 'ignore');
  assert.strictEqual(trayStopGate('online', { confirmed: false }), 'cancel');
  assert.strictEqual(trayStopGate('online', { confirmed: true }), 'stop');
  assert.ok(read('tray.ts').includes('trayStopGate(this.currentStatus'));
  assert.ok(read('index.ts').includes('trayManager.confirmStop'));
  assert.ok(read('ui-texts.ts').includes("'dialog.trayStop.accept'"));
}
trayStopSelftest();

/**
 * T1：任务终态通知点击 → 历史页具体执行的注入链。
 * 行为面由 normalizeHistoryNotificationLink 真执行断言（白名单剥未知字段），
 * 接线面钉住 index → notifier → window-manager → preload 四段锚点。
 */
function notificationHistoryLinkSelftest(): void {
  const link = normalizeHistoryNotificationLink({
    executionId: 'exec-1',
    taskId: 'task-9',
    taskName: '日报同步',
    status: 'failed',
    token: 'SECRET',
    errorMessage: '/private/path',
    filePath: '/etc/passwd',
  });
  assert.deepStrictEqual(link, {
    tab: 'history',
    historyExecutionId: 'exec-1',
    historyTaskQuery: '日报同步',
    historyStatusFilter: 'failed',
  }, 'T1 载荷只保留白名单字段：taskId 回落为检索串，敏感字段一律剥掉');
  assert.deepStrictEqual(
    normalizeHistoryNotificationLink({ executionId: 'exec-2', taskId: 'task-2', status: 'success' }),
    { tab: 'history', historyExecutionId: 'exec-2', historyTaskQuery: 'task-2', historyStatusFilter: 'success' },
    'T1 无任务名时 taskId 回落为检索串',
  );
  assert.deepStrictEqual(
    normalizeHistoryNotificationLink({ executionId: 'e', status: 'bogus' }),
    { tab: 'history', historyExecutionId: 'e' },
    'T1 非法状态被剥，深链仍可用',
  );
  assert.strictEqual(normalizeHistoryNotificationLink({ token: 'SECRET' }), null, 'T1 无任何安全字段时不生成深链');
  assert.strictEqual(normalizeHistoryNotificationLink(null), null, 'T1 空载荷不生成深链');
  assert.deepStrictEqual(
    normalizeHistoryNotificationLink(link),
    link,
    'T1 归一必须幂等（window-manager 会二次归一同一载荷）',
  );

  const index = read('index.ts');
  const notifier = read('notifier.ts');
  const wm = read('window-manager.ts');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload', 'index.ts'), 'utf-8');
  assert.ok(
    index.includes('notifier.onOpenHistoryCallback = (payload) => windowManager.openHistory(payload)'),
    'T1: index.ts 必须把通知点击载荷透传给窗口管理器',
  );
  assert.ok(notifier.includes('existing.deepLink = deepLink'), 'T1: 合并桶必须随最新事件更新深链');
  assert.ok(notifier.includes('this.onOpenHistory(payload ?? undefined)'), 'T1: 点击回调必须带白名单载荷');
  assert.ok(notifier.includes('normalizeHistoryNotificationLink({'), 'T1: 事件字段必须过主进程白名单');
  assert.ok(wm.includes('normalizeHistoryNotificationLink(deepLink)'), 'T1: 窗口管理器必须再归一一次载荷');
  assert.ok(wm.includes("win.webContents.send('switch-tab', payload)"), 'T1: 深链走既有 switch-tab 通道');
  assert.ok(preload.includes('cb(normalizeSwitchTabPayload(raw))'), 'T1: preload 必须二次白名单透传载荷');
}
notificationHistoryLinkSelftest();

/**
 * C2（Wave 30）：员工待办通知点击 → 主窗员工 Tab 并定位到该会话。
 *
 * 三层证据：
 *  1) 纯模块行为面：合法 id 逐字进载荷（只去首尾空白），缺失/坏形状 fail-closed 退回
 *     字符串 'employee'（只切 Tab，绝不猜会话）；
 *  2) notifier 侧：回调整形 + 合并桶保留最新 sessionId（行为面在 notifier-rules
 *     selftest 里驱动真 Notifier 断言，这里只钉接线锚点）；
 *  3) index.ts / window-manager.ts 的注入与载荷来源（本切片唯一注入点）。
 */
function employeeFocusSelftest(): void {
  const uuid = '9f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b';
  // ── 1) 合法 id：逐字到达（大小写不改、不截断，只去首尾空白） ──────────
  assert.deepStrictEqual(
    employeeFocusTabPayload(uuid),
    { tab: 'employee', employeeSessionId: uuid },
    'C2: 有 sessionId 时必须产出 {tab:employee, employeeSessionId} 载荷',
  );
  assert.deepStrictEqual(
    employeeFocusTabPayload('  ' + uuid + '  '),
    { tab: 'employee', employeeSessionId: uuid },
    'C2: 只去首尾空白——定位参数必须与通知里的 id 逐字节一致',
  );
  assert.strictEqual(normalizeEmployeeFocusSessionId(uuid), uuid, 'C2: 归一后的 id 原样返回');
  // ── 2) 缺失 / 坏形状：退回旧形态，不发送定位 ──────────────────────
  const bad: unknown[] = [undefined, null, '', '   ', 0, 123, true, {}, [], 'x'.repeat(200)];
  for (const value of bad) {
    assert.strictEqual(employeeFocusTabPayload(value), 'employee', 'C2: 坏形状必须退回字符串 employee（只切 Tab）: ' + String(value));
    assert.strictEqual(normalizeEmployeeFocusSessionId(value), null);
  }
  // ── 3) 接线锚点 ───────────────────────────────────────────────
  const notifier = read('notifier.ts');
  assert.ok(
    notifier.includes('onOpenEmployeeCallback: ((payload?: { sessionId: string }) => void) | null'),
    'C2: 员工回调签名必须收可选 payload',
  );
  assert.ok(notifier.includes('if (latest) callback({ sessionId: latest });'), 'C2: 有 sessionId 时带参调用');
  assert.ok(notifier.includes('else callback();'), 'C2: 无 sessionId 时零实参调用（无参老回调兼容）');
  assert.ok(notifier.includes('employeeSessionId'), 'C2: 合并桶必须保留员工 sessionId（点击落到最新一条）');
  const index = read('index.ts');
  assert.ok(index.includes('windowManager.openEmployeeTab(sessionId || undefined)'), 'C2: index.ts 注入必须把 sessionId 转发给 openEmployeeTab');
  assert.ok(
    !index.includes('notifier.onOpenEmployeeCallback = () => windowManager.openEmployeeTab()'),
    'C2: 旧的无参注入不得残留（会丢掉通知里的 sessionId）',
  );
  const wm = read('window-manager.ts');
  assert.ok(wm.includes('openEmployeeTab(sessionId?: string): void'), 'C2: openEmployeeTab 必须接可选 sessionId');
  assert.ok(wm.includes('employeeFocusTabPayload(sessionId)'), 'C2: window-manager 必须复用同一份载荷归一（不另写一份判断）');
  assert.ok(wm.includes("typeof payload === 'string' ? null : payload"), 'C2: 新窗深链暂存不得带占位 id');
}
employeeFocusSelftest();

function main(): void {
  const indexSrc = read('index.ts');
  // 去注释版：结构性顺序断言统一用它——否则解释缺陷的中文注释会自我触发。
  const indexCode = indexSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const execSrc = read('executor-process.ts');
  const ipcSrc = read('ipc-handlers.ts');
  const preloadSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'preload', 'index.ts'),
    'utf-8',
  );

  // ── B-7：单实例锁必须先于 ConfigStore 构造 ─────────────────────────
  {
    const lockIdx = indexCode.indexOf('app.requestSingleInstanceLock()');
    const storeIdx = indexCode.indexOf('new ConfigStore()');
    assert.ok(lockIdx >= 0, 'B-7: index.ts 必须请求单实例锁');
    assert.ok(storeIdx >= 0, 'B-7: index.ts 必须构造 ConfigStore');
    assert.ok(lockIdx < storeIdx, 'B-7: 单实例锁必须先于 ConfigStore 构造——否则第二实例会先跑 token 加密迁移等写盘副作用、与第一实例竞争同一配置文件，然后才默默退出');
    // userData 覆盖（e2e 隔离）也必须在锁之前（锁文件按 userData 路径落）
    const setPathIdx = indexCode.indexOf("app.setPath('userData'");
    assert.ok(setPathIdx >= 0 && setPathIdx < lockIdx, 'B-7: userData 覆盖必须先于抢锁');
  }

  // ── B-1①：全局崩溃兜底接线 ────────────────────────────────────────
  {
    assert.ok(indexCode.includes("process.on('uncaughtException'") && indexCode.includes("process.on('unhandledRejection'"), 'B-1①: index.ts 必须注册 uncaughtException / unhandledRejection 兜底');
    const guardIdx = indexCode.indexOf('crashGuard.handle(');
    const storeIdx = indexCode.indexOf('new ConfigStore()');
    assert.ok(guardIdx >= 0 && guardIdx < storeIdx, 'B-1①: 崩溃兜底必须先于业务初始化注册（覆盖 ConfigStore 构造期的崩溃窗口）');
    assert.ok(indexCode.includes('createCrashGuard(') && indexCode.includes('isQuitting: () => isQuitting'), 'B-1①: 兜底必须接 createCrashGuard 且感知既有退出流程（isQuitting）');
  }

  // ── B-2：powerMonitor resume 重置迟滞锚点 ─────────────────────────
  {
    assert.ok(
      indexSrc.includes("powerMonitor.on('resume'"),
      'B-2: index.ts 必须挂 powerMonitor resume（全仓此前无任何唤醒处理）',
    );
    const resumeBlock = indexSrc.slice(indexSrc.indexOf("powerMonitor.on('resume'"));
    assert.ok(
      resumeBlock.includes('heartbeat.resetForResume()'),
      'B-2: resume 必须重置 HeartbeatMonitor 双通道迟滞',
    );
    assert.ok(
      resumeBlock.includes('executorProcess.resetHysteresisForResume()'),
      'B-2: resume 必须同时重置 ExecutorProcess 的 admin/liveness 迟滞',
    );
    // heartbeat.ts 的 resetForResume 必须双通道都重置为「未判定」态并补探
    const hb = read('heartbeat.ts');
    const resetIdx = hb.indexOf('resetForResume()');
    assert.ok(resetIdx >= 0, 'B-2: heartbeat.ts 必须提供 resetForResume()');
    const resetBlock = hb.slice(resetIdx, hb.indexOf('}', hb.indexOf('initialHeartbeatHysteresisState()', resetIdx)));
    assert.ok(
      (resetBlock.match(/initialHeartbeatHysteresisState\(\)/g) ?? []).length >= 2,
      'B-2: resetForResume 必须把 local/admin 两个通道都重置（漏一个通道 = 唤醒误报复活）',
    );
    assert.ok(
      resetBlock.includes('this.check()'),
      'B-2: resetForResume 必须立即补探一轮，尽快重建真实锚点',
    );

    // 行为锚（复用纯函数模拟"休眠唤醒"场景）：
    // 旧锚点跨休眠 → 唤醒首轮失败即判死（旧缺陷）；重置后 → 只计数不判死。
    const T0 = 1_700_000_000_000;
    const afterSuccess = advanceHeartbeatHysteresis(initialHeartbeatHysteresisState(), 'ok', T0).state;
    const sleptLong = T0 + 8 * 60 * 60 * 1000; // 休眠 8 小时
    const staleAnchor = advanceHeartbeatHysteresis(afterSuccess, 'failed', sleptLong);
    assert.strictEqual(
      staleAnchor.offline,
      true,
      'B-2 反证：陈旧 lastSuccessAt 下唤醒首轮失败即判死（这正是要修的误报）',
    );
    const resetAnchor = advanceHeartbeatHysteresis(initialHeartbeatHysteresisState(), 'failed', sleptLong);
    assert.strictEqual(
      resetAnchor.offline,
      false,
      'B-2 修复：重置为未判定态后，唤醒首轮失败只计数不判死',
    );
    assert.strictEqual(
      resetAnchor.state.consecutiveFailures,
      1,
      'B-2 修复：失败计数仍要推进（连续 3 次仍会判死，真实掉线不被掩盖）',
    );
    assert.strictEqual(OFFLINE_CONSECUTIVE_FAILURES, 3, 'B-2: 迟滞阈值常量不得被改动');
  }

  // ── B-6：死 IPC 通道 executor:log-structured 必须删除 ──────────────
  {
    // 去注释后判——executor-process 的 B-6 说明注释里会引用该通道名。
    const execCode = execSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const preloadCode = preloadSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.ok(
      !execCode.includes('executor:log-structured') && !preloadCode.includes('log-structured'),
      'B-6: executor-process.ts 不得再广播 executor:log-structured' +
        '（preload 从未暴露、渲染层零消费，纯耗 CPU/带宽；渲染层日志级别已由' +
        ' normalizeLogLine 从文本行解析——存在等价数据源）',
    );
    assert.ok(
      !preloadCode.includes('onLogStructured'),
      'B-6: preload 不得暴露 log-structured 通道（与主进程删除同步）',
    );
    // 文本通道必须仍在（渲染层唯一实时日志源）
    assert.ok(
      execCode.includes("send('executor:log-line'") && preloadCode.includes("'executor:log-line'"),
      'B-6: executor:log-line 文本通道必须保留（删除的是死的结构化通道）',
    );
  }

  // ── B-12：/health/live 回退必须走迟滞 ─────────────────────────────
  {
    const pollIdx = execSrc.indexOf('private startHealthPoll(');
    assert.ok(pollIdx >= 0, 'B-12: startHealthPoll 必须存在');
    const pollBlock = execSrc.slice(pollIdx, execSrc.indexOf('\n  private stopHealthPoll', pollIdx));
    assert.ok(
      pollBlock.includes("advanceHeartbeatHysteresis(this.livenessHysteresis, 'failed'"),
      'B-12: catch 分支必须推进 liveness 迟滞（不得一次探针失败立刻 offline）',
    );
    assert.ok(
      pollBlock.includes('ev.offline') && pollBlock.includes("advanceHeartbeatHysteresis(this.livenessHysteresis, 'ok'"),
      'B-12: liveness 通道必须成败双向推进（成功清零，失败累计）',
    );
    assert.ok(
      pollBlock.includes('ev.offline &&') &&
        pollBlock.indexOf('ev.offline &&') < pollBlock.indexOf("notifyStatus('offline'", pollBlock.indexOf('catch')),
      'B-12: catch 分支的 offline 翻转必须被 ev.offline 守卫（不得绕过迟滞）',
    );
    assert.ok(
      execSrc.includes('resetHysteresisForResume()') &&
        /resetHysteresisForResume\(\)[\s\S]{0,400}?initialHeartbeatHysteresisState\(\)[\s\S]{0,400}?initialHeartbeatHysteresisState\(\)/.test(
          execSrc.replace(/\/\*[\s\S]*?\*\//g, ''),
        ),
      'B-2: ExecutorProcess.resetHysteresisForResume 必须重置 admin+liveness 两份迟滞',
    );
  }

  // ── E2E-ENTRY：开发态执行器入口必须按 __dirname 解析 ────────────────
  // 2026-10 真机 E2E 抓到：Playwright 直接以 `electron dist/main/index.js`
  // 启动时，app.getAppPath() 是 dist/main 而不是包根，拼出的
  // resources/executor-node/index.js 不存在 → 子进程 MODULE_NOT_FOUND →
  // 向导只报 8 秒健康检查超时。这里把「按 __dirname 回退」钉死。
  {
    const entryIdx = execSrc.indexOf('private getEntryPath(');
    assert.ok(entryIdx >= 0, 'E2E-ENTRY: ExecutorProcess.getEntryPath 必须存在');
    const entryBlock = execSrc.slice(entryIdx, execSrc.indexOf('async start(', entryIdx));
    assert.ok(
      entryBlock.includes("path.resolve(__dirname, '..', '..', 'resources', 'executor-node', 'index.js')"),
      'E2E-ENTRY: 开发态入口必须以 __dirname 为基准解析（app.getAppPath() 在直接传入口文件时是 dist/main）',
    );
    assert.ok(
      entryBlock.includes('const fromDist') && entryBlock.includes('fs.existsSync(fromDist)'),
      'E2E-ENTRY: 必须先用 __dirname 路径并用 existsSync 守卫，再回退 app.getAppPath()',
    );
  }

  // ── CFG-SAVE：渲染层已确认的重启不得再弹原生确认 ─────────────────
  // 2026-10 真机 E2E 抓到：ConfigPage 的 ConfirmBar 点「确认保存并重启」后，
  // 主进程 finalizeConfigSave 又弹 dialog.showMessageBox，同一个问题问两遍，
  // 且原生框阻塞保存、自动化无法继续。
  {
    const saveIdx = ipcSrc.indexOf("ipcMain.handle('config:save'");
    assert.ok(saveIdx >= 0, 'CFG-SAVE: config:save handler 必须存在');
    const saveBlock = ipcSrc.slice(saveIdx, ipcSrc.indexOf("ipcMain.handle('config:save-and-close-wizard'", saveIdx));
    const saveImpl = ipcSrc.slice(ipcSrc.indexOf('async function handleConfigSave('));
    assert.ok(
      saveBlock.includes('handleConfigSave(') && saveImpl.includes('finalizeConfigSave(configBefore, { restartConfirmed: true })'),
      'CFG-SAVE: config:save 必须把渲染层确认传下去（否则重复弹原生重启确认框）',
    );
    const importIdx = ipcSrc.indexOf("ipcMain.handle('config:import'");
    const importBlock = ipcSrc.slice(importIdx, ipcSrc.indexOf("ipcMain.handle('config:test-connection'", importIdx));
    assert.ok(
      importBlock.includes('finalizeConfigSave(configBefore);') && !importBlock.includes('restartConfirmed'),
      'CFG-SAVE: config:import 无渲染层确认面，必须保留原生重启征询',
    );
    assert.ok(
      ipcSrc.includes("from './config-restart'") &&
        !ipcSrc.includes('const EXECUTOR_RESTART_REQUIRED_FIELDS'),
      'CFG-SAVE: 重启必需字段清单必须来自 config-restart.ts（不得在 ipc-handlers 再抄一份）',
    );
  }

  // ── B-14 / FR-09：托盘「打开配置」共用判据，未配置仍开向导 ──────────
  {
    // 行为面：真执行判据（不是源码文本猜）。
    assert.strictEqual(hasCompletedSetup({ configured: false, adminApiUrl: '' }), false,
      'B-14: 全新 userData（configured=false 且地址空）不算已走完连接流程');
    assert.strictEqual(hasCompletedSetup({ configured: false, adminApiUrl: 'https://admin.example.com' }), true,
      'B-14: 配置页已保存地址（configured 仍 false）算已走完——FR-09 修复核心');
    assert.strictEqual(hasCompletedSetup({ configured: true, adminApiUrl: '' }), true,
      'B-14: 向导完成置位 configured=true 仍算已走完');
    assert.strictEqual(hasCompletedSetup(null), false, 'B-14: 空配置 fail-closed');
    assert.strictEqual(
      setupEntryMode({ configured: false, adminApiUrl: '' }, false), 'wizard',
      'B-14: 未配置时托盘配置入口仍开向导',
    );
    assert.strictEqual(
      setupEntryMode({ configured: false, adminApiUrl: 'https://admin.example.com' }, false), 'configured',
      'B-14: 已配置（configured 仍 false）时开配置页，不再重复弹向导',
    );
    assert.strictEqual(
      setupEntryMode({ configured: false, adminApiUrl: 'https://admin.example.com' }, true), 'wizard',
      'B-14: ACF_FORCE_WIZARD=1 优先走向导（E2E 既有路径）',
    );

    // 接线面：托盘块必须调用共享判据，且不再读 raw configured 单判据。
    const cfgIdx = indexCode.indexOf('trayManager.onOpenConfig');
    assert.ok(cfgIdx >= 0, 'B-14: index.ts 必须注入托盘配置入口');
    const cfgBlock = indexCode.slice(cfgIdx, indexCode.indexOf('trayManager.onOpenHistory'));
    assert.ok(
      cfgBlock.includes('setupEntryMode(configStore.getAll()') &&
        cfgBlock.includes('windowManager.openWizard()') &&
        cfgBlock.includes('windowManager.openConfig()'),
      'B-14: 托盘配置入口必须共用 setupEntryMode（wizard→向导 / configured→配置页）',
    );
    assert.ok(
      !cfgBlock.includes("configStore.get('configured')"),
      'B-14: 托盘配置入口不得再用 raw configured 单判据（FR-09 根因）',
    );
  }

  // ── P3-3：second-instance 与托盘共用同一判据 ────────────────────────
  {
    const idx = indexCode.indexOf("app.on('second-instance'");
    assert.ok(idx >= 0, 'P3-3: index.ts 必须处理 second-instance');
    // 注释被 indexCode 剥掉，边界取下一条真实语句 window-all-closed。
    const block = indexCode.slice(idx, indexCode.indexOf("app.on('window-all-closed'"));
    assert.ok(
      block.includes('setupEntryMode(configStore.getAll()'),
      'P3-3: second-instance 必须共用 setupEntryMode（与托盘 onOpenConfig 同一判据）',
    );
    assert.ok(
      block.includes('windowManager.openWizard()'),
      'P3-3: 未配置时第二实例唤起仍开向导',
    );
    assert.ok(
      block.includes('windowManager.focusOrOpenStatus()'),
      'P3-3: 已配置时保持既有语义（聚焦/打开状态窗）',
    );
    assert.ok(
      !block.includes("configStore.get('configured')"),
      'P3-3: second-instance 不得再直接读 raw configured',
    );
    // 行为面：与 B-14 同一判据，未配置→向导、已连接（configured 仍 false）→状态窗。
    assert.strictEqual(
      setupEntryMode({ configured: false, adminApiUrl: '' }, false), 'wizard',
      'P3-3: 判据共用——未配置仍是向导',
    );
    assert.strictEqual(
      setupEntryMode({ configured: false, adminApiUrl: 'https://admin.example.com' }, false), 'configured',
      'P3-3: 判据共用——配置页已保存地址（configured 仍 false）走已配置分支',
    );
    assert.strictEqual(
      setupEntryMode({ configured: false, adminApiUrl: 'https://admin.example.com' }, true), 'wizard',
      'P3-3: forceWizard 优先于已连接判据',
    );
  }

  // ── B-1：托盘/自启路径不得漏 rejection 给全局兜底 ──────────────────
  {
    const trayBlock = indexSrc.slice(indexSrc.indexOf('trayManager.onStart'), indexSrc.indexOf('trayManager.onStop'));
    assert.ok(
      /try\s*\{[\s\S]*?executorProcess\.start\(configStore\.getAll\(\)\)[\s\S]*?\}\s*catch/.test(trayBlock),
      'B-1: 托盘启动路径必须接住 start() 的新抛错（否则端口被占时 rejection 进全局兜底会退出整个应用）',
    );
    const autoIdx = indexSrc.indexOf('cfg.autoStartExecutor');
    const autoBlock = indexSrc.slice(autoIdx, indexSrc.indexOf('// P7b：Agent 托管', autoIdx));
    assert.ok(
      /try\s*\{[\s\S]*?executorProcess\.start\(cfg\)[\s\S]*?\}\s*catch/.test(autoBlock),
      'B-1: 开机自启路径必须接住 start() 的新抛错',
    );
  }

  // ── V4 审计（P2/P3）：更新通知 / 托盘菜单拓展 / 启停互斥接线锚点 ──
  // 与本文件既有守卫同哲学：index.ts/tray.ts/updater.ts 顶层拉 electron，
  // 行为面不可在裸 node 直接驱动，这里钉死"修复必须存在的接线锚点"。
  {
    // V4-P2：updater available → 系统通知（广播只达已开窗口，状态窗关闭时
    // 用户永远看不到「有新版本」——必须补 notifier.notifyUpdate 注入链）。
    // F-27（2026-10-25 审计）跟进：notifyUpdate 文案迁入 ui-texts 双语表，
    // 锚点从硬编码「发现新版本」改为「notifyUpdate 复用 notify + uiText 取键」。
    const notifierSrc = read('notifier.ts');
    const updaterSrc = read('updater.ts');
    assert.ok(
      notifierSrc.includes('notifyUpdate(') && notifierSrc.includes('this.notify('),
      'V4-P2: notifier 必须提供 notifyUpdate()（复用 notify()，点击路由 status）',
    );
    assert.ok(
      updaterSrc.includes('setUpdateAvailableNotifier') &&
        updaterSrc.includes('updateAvailableNotifier(remote, previouslyDownloaded)'),
      'V4-P2: updater 的 update-available 分支必须调用注入的更新通知回调',
    );
    assert.ok(
      indexCode.includes('setUpdateAvailableNotifier('),
      'V4-P2: index.ts 必须把 notifier.notifyUpdate 注入 updater',
    );

    // ── UIUX F-27（2026-10-25 审计）：系统通知与主进程原生对话框双语化 ──
    // 审计实证：notifier 与 ipc-handlers 的原生对话框硬编码中文，英文界面
    // 混排中文；托盘已有 getUiLanguage 注入先例但未接入通知器。钉住三处：
    // 文案表覆盖消费面、notifier 走 uiText + 暴露注入口、index.ts 完成接线。
    const uiTextsSrc = read('ui-texts.ts');
    assert.ok(
      uiTextsSrc.includes("'notify.executorOffline.title'") &&
        uiTextsSrc.includes("'notify.task.durationSuffix'") &&
        uiTextsSrc.includes("'dialog.confirm.cancel'") &&
        uiTextsSrc.includes("'dialog.restart.defer'"),
      'F-27: ui-texts 双语文案表必须覆盖通知与对话框消费面（键位对齐由 ui-texts.selftest 钉住）',
    );
    assert.ok(
      notifierSrc.includes("uiText(locale, 'notify.updateAvailable.title'") &&
        notifierSrc.includes('getUiLanguage'),
      'F-27: notifier 通知文案必须走 ui-texts 双语表，并暴露 getUiLanguage 注入口',
    );
    assert.ok(
      indexCode.includes('notifier.getUiLanguage = () => savedUiLanguage()'),
      'F-27: index.ts 必须把 uiLanguage 读取回调注入 notifier（同托盘先例）',
    );
    const ipcNoComments = ipcSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.ok(
      ipcNoComments.includes("uiText(currentUiLocale(), 'dialog.exportConfig.title')") &&
        ipcNoComments.includes('function currentUiLocale()') &&
        ipcNoComments.includes('resolveUiLanguage'),
      'F-27: ipc-handlers 原生对话框标题/按钮必须经 currentUiLocale() + uiText 取双语（不得回退硬编码中文）',
    );
    assert.ok(
      !ipcNoComments.includes("buttons: ['取消', '继续']") &&
        !ipcNoComments.includes("buttons: ['重启执行器', '暂不重启']"),
      'F-27: 原生对话框按钮不得残留硬编码中文',
    );

    // V4-P2：托盘「检查更新 / 打开日志文件夹」——回调注入面 + index.ts 接线
    // （检查走 checkForUpdatesUserInitiated；日志目录与 history:open-log-folder
    // 共用 ipc-handlers.openTaskLogFolder 同一实现）。
    const traySrc = read('tray.ts');
    const trayCode = traySrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.ok(
      trayCode.includes('t.checkUpdate') && trayCode.includes('t.openLogFolder'),
      'V4-P2: 托盘菜单必须包含 检查更新 / 打开日志文件夹 两个新项',
    );
    assert.ok(
      trayCode.includes('onCheckForUpdate') && trayCode.includes('onOpenLogFolder'),
      'V4-P2: TrayManager 必须提供新菜单项的回调注入面（onCheckForUpdate/onOpenLogFolder）',
    );
    assert.ok(
      indexCode.includes('trayManager.onCheckForUpdate') &&
        indexCode.includes('trayManager.onOpenLogFolder') &&
        (indexCode.includes('checkForUpdatesUserInitiated') || indexCode.includes('checkForUpdatesFromTray')) &&
        indexCode.includes('openTaskLogFolder'),
      'V4-P2: index.ts 必须接线托盘 检查更新（用户主动检查）/ 打开日志文件夹（openTaskLogFolder）',
    );

    // V4-P3：托盘启停项在飞互斥（快速双击不得重复触发 start/stop）——
    // 点击必须经 runStartStop 入口，不得直连 onStart/onStop。
    const methodBody = (code: string, marker: string): string => {
      const start = code.indexOf(marker);
      assert.ok(start >= 0, `V4-P3: tray.ts 找不到 ${marker}`);
      const rest = code.slice(start);
      const nextPrivate = rest.indexOf('\n  private ', 10);
      return nextPrivate === -1 ? rest : rest.slice(0, nextPrivate);
    };
    assert.ok(
      trayCode.includes('runStartStop(') && trayCode.includes('startStopInFlight'),
      'V4-P3: 托盘启停点击入口必须有在飞互斥标志（startStopInFlight）',
    );
    assert.ok(
      trayCode.includes("click: () => this.runStartStop('start')") &&
        trayCode.includes("click: () => this.runStartStop('stop')") &&
        !trayCode.includes('click: () => this.onStart?.()') &&
        !trayCode.includes('click: () => this.onStop?.()'),
      'V4-P3: 启停菜单项必须经 runStartStop 入口（不得直连回调）',
    );
    const mutexBody = methodBody(trayCode, 'private runStartStop(');
    assert.ok(
      mutexBody.includes('if (this.startStopInFlight) return;') &&
        mutexBody.includes('this.startStopInFlight = true') &&
        mutexBody.includes('this.startStopInFlight = false'),
      'V4-P3: runStartStop 必须先查在飞标志、发起前置位、同步/异步路径都必然复位',
    );

    // V4-P3：heartbeat 在飞失败守卫（行为面用例在 heartbeat.selftest 第 7 节，
    // 这里钉实现锚点：recordSuccess/recordFailure 入口必须判 stop 标记）。
    const hbCode = read('heartbeat.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    for (const fn of ['private recordSuccess(', 'private recordFailure(']) {
      const body = methodBody(hbCode, fn);
      assert.ok(
        /if\s*\(this\.timer\s*===\s*null\)\s*return;/.test(body),
        `V4-P3: heartbeat ${fn.replace('private ', '').replace('(', '')} 入口必须丢弃 stop() 后到达的在飞探针回调（timer===null 守卫）`,
      );
    }

    // ── UIUX F-23（2026-10-25 审计）：向导保存路径对 autoStart 必须**对称**──
    // 审计实证：config:save-and-close-wizard 只在 autoStart===true 时 enable，
    // true→false 分支不调 disable——OS 自启项残留，托盘勾选态（读 config）
    // 与设置页开关（读 OS 真值）呈现相反状态。钉住两个方向的 await 调用
    // （用 await 前缀做锚点，避免被 log.warn 里的同名字符串误满足）。
    const wizardSaveIdx = ipcSrc.indexOf("ipcMain.handle('config:save-and-close-wizard'");
    assert.ok(wizardSaveIdx >= 0, 'F-23: 找不到 config:save-and-close-wizard handler');
    const wizardSaveBody = ipcSrc.slice(
      wizardSaveIdx,
      Math.max(ipcSrc.indexOf('ipcMain.handle(', wizardSaveIdx + 10), ipcSrc.length),
    );
    assert.ok(
      wizardSaveBody.includes('await setAutoLaunchEnabled(true)') &&
        wizardSaveBody.includes('await setAutoLaunchEnabled(false)'),
      'F-23: 向导保存路径必须对 autoStart 对称——false 分支也必须 await setAutoLaunchEnabled(false)（否则托盘与设置页状态矛盾、OS 自启项残留）',
    );

    // ── UIUX F-25（2026-10-25 审计）：向导保存与 config:save 重启判据同源 ──
    // 审计实证：向导保存只调 executorProcess.start()（对运行中进程是 no-op，
    // executor-process.ts start() 直接 return），与 config:save 的重启收口
    // 不同源——重跑向导改端口/token 后新配置落盘却不生效（启动判定探的还是
    // 旧进程/旧端口，按提示「手动启动」仍是 no-op）。钉住：向导 handler 必须
    // 捕获 configBefore diff 基线并复用共享重启收口；旧式「只 start() 不判据
    // 不征询」立即红。
    assert.ok(
      wizardSaveBody.includes('const configBefore = configStore.getAll()') &&
        wizardSaveBody.includes('reloadExecutorAfterConfigSave(configBefore)'),
      'F-25: 向导保存必须与 config:save 同源复用重启收口（configBefore diff + reloadExecutorAfterConfigSave）',
    );
    const reloadFnIdx = ipcSrc.indexOf('async function reloadExecutorAfterConfigSave');
    assert.ok(reloadFnIdx >= 0, 'F-25: reloadExecutorAfterConfigSave 共享收口必须存在');
    const reloadFnBody = ipcSrc.slice(
      reloadFnIdx,
      ipcSrc.indexOf('async function finalizeConfigSave', reloadFnIdx),
    );
    assert.ok(
      reloadFnBody.includes('restartRequiredFieldsChanged') &&
        reloadFnBody.includes('confirmExecutorRestart') &&
        reloadFnBody.includes('await executorProcess.stop()') &&
        reloadFnBody.includes('await executorProcess.start(configStore.getAll())'),
      'F-25: 共享重启收口必须保留「需重启字段变更 → 征询 → stop+start+心跳重启」全链',
    );

    // ── UIUX F-28（2026-10-25 审计）：向导窗口随工作区钳制 + 可 resize ──
    // window-manager.ts 顶层 import electron，裸 node 加载即崩（同 index.ts
    // 处置）——按本文件惯例钉源码锚点。审计实证：660×780 固定尺寸在
    // ≤768p 矮屏下底部「完成/上一步」被任务栏裁切且 resizable:false。
    const wmCode = read('window-manager.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const wmSlice = (startMarker: string, endMarker: string): string => {
      const s = wmCode.indexOf(startMarker);
      assert.ok(s >= 0, `F-28/F-29: window-manager.ts 找不到 ${startMarker}`);
      const e = wmCode.indexOf(endMarker, s + startMarker.length);
      return e > s ? wmCode.slice(s, e) : wmCode.slice(s);
    };
    const openWizardBody = wmSlice('openWizard(): void', 'focusOrOpenStatus(): void');
    assert.ok(
      openWizardBody.includes('Math.min(660, workArea.width)') &&
        openWizardBody.includes('Math.min(780, workArea.height)') &&
        openWizardBody.includes('workArea'),
      'F-28: 向导窗口尺寸必须随 workArea 钳制（对齐 openStatus 的做法，矮屏不裁底部按钮）',
    );
    assert.ok(
      /resizable:\s*true/.test(openWizardBody),
      'F-28: 向导窗口必须可 resize（此前 false，矮屏既不能缩也不能拖）',
    );

    // ── UIUX F-29（2026-10-25 审计）：向导在开时不得唤回主窗 ─────────────
    // focusOrOpenStatus 的守卫顺序必须「先向导后主窗」：向导在开时改为聚焦
    // 向导——否则托盘「查看状态」把主窗 show 回来，向导与设置页并发编辑后，
    // 向导完成以挂载时的旧快照整包覆盖。
    const focusBody = wmSlice('focusOrOpenStatus(): void', 'openStatus(): void');
    const wizardGuardIdx = focusBody.indexOf('this.wizardWindow && !this.wizardWindow.isDestroyed()');
    const statusShowIdx = focusBody.indexOf('this.statusWindow.show()');
    assert.ok(
      wizardGuardIdx >= 0 && statusShowIdx > wizardGuardIdx,
      'F-29: focusOrOpenStatus 必须在 show 主窗之前判「向导在开」并聚焦向导（双窗并发编辑会被向导旧快照整包覆盖）',
    );
    // F-29 收尾让路（e2e n10 用例1 实证回归）：完成路径 closeWizard()（异步
    // close）→ focusOrOpenStatus() 必须仍能开出状态窗——wizardClosing 标志
    // 是这条让路通道的锚点，缺失则向导「完成」后桌面无窗（守卫吞掉状态窗）。
    const closeWizardBody = wmSlice('closeWizard(): void', '\n}');
    assert.ok(
      focusBody.includes('!this.wizardClosing') && closeWizardBody.includes('this.wizardClosing = true'),
      'F-29: closeWizard 必须置 wizardClosing、focusOrOpenStatus 必须对 closing 向导让路（否则完成路径开不出状态窗）',
    );
  }

  // ── D-02：session 权限闸门（默认 deny + 检查闸同步 false）────────────
  // 缺陷：此前 main 只有窗口级四道守卫（导航/重定向/弹窗/webview），session
  // 上零权限处理器——渲染层被注入即可申请摄像头/麦克风/通知/文件系统写入，
  // 主进程零审计零拒绝。window-manager.ts 顶层 import electron，裸 node 加载
  // 即崩，只能钉源码结构；判据取"默认分支必须由空允许清单决定"。
  {
    const wmSrc = read('window-manager.ts');
    const wmCode = wmSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.ok(
      wmCode.includes('setPermissionRequestHandler(') && wmCode.includes('setPermissionCheckHandler('),
      'D-02: window-manager 必须在 defaultSession 上同时注册权限请求与权限检查两个 handler' +
        '（只装请求闸时 navigator.permissions.query 仍可能回 granted）',
    );
    // 请求闸：判定必须经 decidePermission，且回调用它——不得出现 callback(true)。
    const reqIdx = wmCode.indexOf('setPermissionRequestHandler(');
    const reqBlock = wmCode.slice(reqIdx, wmCode.indexOf('setPermissionCheckHandler(', reqIdx));
    assert.ok(
      reqBlock.includes('const allowed = decidePermission(permission)') &&
        reqBlock.includes('callback(allowed)'),
      'D-02: 权限请求必须由 decidePermission(permission) 决定并 callback(allowed)',
    );
    assert.ok(
      !/callback\(\s*true\s*\)/.test(reqBlock),
      'D-02: 权限请求处理器不得出现无条件 callback(true)（默认必须 deny）',
    );
    // 检查闸：同步返回同一判据。
    const checkIdx = wmCode.indexOf('setPermissionCheckHandler(');
    const checkBlock = wmCode.slice(checkIdx, checkIdx + 300);
    assert.ok(
      /setPermissionCheckHandler\([\s\S]{0,200}?decidePermission\(permission\)/.test(checkBlock),
      'D-02: setPermissionCheckHandler 必须同步返回 decidePermission(permission)（默认 false）',
    );
    // 允许清单必须是**空**集合：渲染层对 notifications/media/geolocation 等
    // Web API 零消费（通知走主进程 notifier），任何放行都是无依据的扩面。
    const allowStart = wmSrc.indexOf('new Set<string>([');
    assert.ok(allowStart >= 0, 'D-02: ALLOWED_PERMISSIONS 必须显式声明为空 Set');
    const allowBody = wmSrc.slice(allowStart + 'new Set<string>(['.length, wmSrc.indexOf(']);', allowStart));
    assert.strictEqual(
      allowBody.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').trim(),
      '',
      'D-02: 允许清单必须为空——渲染层不使用任何 Web 权限（新增项必须在此注明调用点）',
    );
    // 拒绝日志：permission + 仅 origin（不得整串 URL 落盘，query 可能带票据）。
    assert.ok(
      reqBlock.includes('Blocked permission request') &&
        reqBlock.includes('describeRequestingOrigin(') &&
        !reqBlock.includes('requestingUrl}'),
      'D-02: 每次拒绝必须 log.warn 记录 permission + requestingOrigin（origin 之外的 URL 部分不得落盘）',
    );
    // 注册时机：两条窗口创建路径都必须装（构造函数太早——index.ts 在模块顶层
    // new WindowManager()，此时 app 尚未 ready，session.defaultSession 会抛）。
    for (const [fn, next] of [
      ['openWizard(): void {', 'focusOrOpenStatus(): void {'],
      ['openStatus(): void {', 'openConfig(): void {'],
    ]) {
      const start = wmCode.indexOf(fn);
      assert.ok(start >= 0, `D-02: window-manager 找不到 ${fn}`);
      const end = wmCode.indexOf(next, start);
      const body = wmCode.slice(start, end > start ? end : undefined);
      assert.ok(
        body.includes('installSessionPermissionPolicy()'),
        `D-02: ${fn} 必须先装 session 权限闸门（app ready 后、窗口创建前）`,
      );
    }
    assert.ok(
      !/constructor\s*\([^)]*\)\s*\{[\s\S]{0,200}?installSessionPermissionPolicy\(\)/.test(wmCode),
      'D-02: 不得在 WindowManager 构造器里装权限闸门（模块顶层构造早于 app ready，defaultSession 不可用）',
    );
  }

  // ── W58 P0-1：local-agent 运行时清理必须受 QuitGuard 保护，禁止绕过 before-quit ──
  {
    const ipcSrc = read('local-agent/ipc.ts');
    const ipcCode = ipcSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.ok(
      !/app\.(?:once|on)\s*\(\s*['"]before-quit['"]/.test(ipcCode),
      'W58 P0-1: local-agent/ipc.ts 不得注册独立 app.once/on("before-quit")，否则会在 QuitGuard 拒绝退出时误杀终端/作业/文件监听',
    );
    assert.ok(
      /export\s+function\s+disposeLocalAgentRuntime\s*\(\s*\)/.test(ipcCode) &&
        ipcCode.includes('workspaceFileWatcher?.stop()') &&
        ipcCode.includes('disposeAllTerminals()') &&
        ipcCode.includes('getDefaultLocalJobRegistry().disposeAll()'),
      'W58 P0-1: local-agent/ipc.ts 必须导出幂等 disposeLocalAgentRuntime() 清理 watcher/terminals/jobs',
    );

    const indexCode = read('index.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.ok(
      indexCode.includes('disposeLocalAgentRuntime'),
      'W58 P0-1: main/index.ts 必须引入并调用 disposeLocalAgentRuntime()',
    );
    const willQuitStart = indexCode.indexOf("app.on('will-quit'");
    const beforeQuitStart = indexCode.indexOf("app.on('before-quit'");
    assert.ok(willQuitStart >= 0 && beforeQuitStart > willQuitStart, 'W58 P0-1: 必须保留 will-quit 与 before-quit 处理器');
    const willQuitBlock = indexCode.slice(willQuitStart, beforeQuitStart);
    assert.ok(
      willQuitBlock.includes('disposeLocalAgentRuntime()'),
      'W58 P0-1: main/index.ts will-quit 必须兜底调用 disposeLocalAgentRuntime()',
    );
    const beforeQuitBlock = indexCode.slice(beforeQuitStart, indexCode.indexOf('parseCliDispatch(', beforeQuitStart));
    const guardCheckIdx = beforeQuitBlock.indexOf('if (!guardResult.allowed) return;');
    const disposeIdx = beforeQuitBlock.indexOf('disposeLocalAgentRuntime()');
    assert.ok(
      guardCheckIdx >= 0 && disposeIdx > guardCheckIdx,
      'W58 P0-1: main/index.ts 只能在 quitGuard.handleBeforeQuit 放行后调用 disposeLocalAgentRuntime()',
    );
  }

  console.log('main-index selftest: all assertions passed (B-1 wiring, B-2 resume+hysteresis behavior, B-6 dead channel, B-7 lock order, B-12 liveness hysteresis, B-14 tray wizard, start-path rejections, V4 update-notify/tray-extension/start-stop-mutex/heartbeat-stop-guard anchors, F-23 autostart symmetry, F-28 wizard window clamp, F-29 focus wizard guard, F-25 wizard-save restart convergence, F-31 tray-agent-poll gating, W58 P0-1 quit-guard runtime dispose)');
}

main();

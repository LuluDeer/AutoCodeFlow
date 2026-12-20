/**
 * DSK-04 self-check for notifier-rules.ts（node:assert，无测试框架，
 * 对齐 path-domain/updater selftest 形态）。
 * notifier-rules.ts 是纯 Node 模块（仅依赖 path-domain.ts），可在裸 Node
 * 下直接 import 断言。Run via: npm run test:main
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import * as notifierRulesModule from './notifier-rules';
import * as uiLanguageModule from './ui-language';
import * as uiTextsModule from './ui-texts';
import {
  TASK_NAME_MAX_LEN,
  META_KNOWN_LIMIT,
  decideScan,
  pruneSeenByLiveFiles,
  sanitizeNotifyText,
  shouldNotifyExecutorStatus,
  shouldNotifyTaskTransition,
  summarizeExecMeta,
  advanceHeartbeatHysteresis,
  initialHeartbeatHysteresisState,
  OFFLINE_CONSECUTIVE_FAILURES,
  OFFLINE_SILENCE_MS,
  inQuietHours,
  parseHhmmMinutes,
  shouldReuseCoalesce,
  notifyCoalesceKey,
  NOTIFY_COALESCE_WINDOW_MS,
} from './notifier-rules';

/**
 * R5：Notifier 真实行为面替身。notifier.ts 顶层 import electron，裸 Node 不能
 * 直接 import；这里用 typescript.transpileModule + require shim（同
 * token-crypto.selftest 的 config-store 做法）加载**真实** notifier.ts，
 * 只把 electron.Notification/logger 换成记录替身，从而真执行 notify() 的
 * 开关 / 静默 / 合并 / 点击路由分支，而不是复刻一份逻辑。
 */
class FakeNotification {
  static isSupportedFlag = true;
  /** TR-08：模拟通知服务异常/权限拒绝时 show() 抛错。 */
  static throwOnShow = false;
  static instances: FakeNotification[] = [];
  title: string;
  body: string;
  silent: boolean;
  shown = 0;
  private handlers = new Map<string, () => void>();

  constructor(options: { title: string; body: string; silent?: boolean }) {
    this.title = options.title;
    this.body = options.body;
    this.silent = options.silent === true;
    FakeNotification.instances.push(this);
  }

  static isSupported(): boolean {
    return FakeNotification.isSupportedFlag;
  }

  static reset(): void {
    FakeNotification.instances = [];
    FakeNotification.isSupportedFlag = true;
    FakeNotification.throwOnShow = false;
  }

  on(event: string, cb: () => void): this {
    this.handlers.set(event, cb);
    return this;
  }

  show(): void {
    if (FakeNotification.throwOnShow) throw new Error('audit: notification service unavailable');
    this.shown += 1;
  }

  click(): void {
    this.handlers.get('click')?.();
  }
}

function loadNotifierModule(): {
  Notifier: new () => {
    getUiLanguage: ((() => string | undefined) | null);
    onOpenStatusCallback: (() => void) | null;
    onOpenWorkbenchCallback: (() => void) | null;
    notifyLocalSessionAttention: (payload: unknown) => void;
    getLastFailure: () => { reason: string; time: number } | null;
    setEnabled: (enabled: boolean) => void;
    setQuietHours: (cfg: { enabled: boolean; start: string; end: string }) => void;
    coalesced: Map<string, unknown>;
  };
  shouldEmitLocalSessionAttention: (previous: string | undefined, next: string) => boolean;
  localSessionAttentionTitle: (raw: unknown) => string | null;
  localSessionFailureReason: (raw: unknown) => string | null;
} {
  const sourcePath = path.join(__dirname, '..', 'src', 'main', 'notifier.ts');
  const js = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: 'notifier.ts',
  }).outputText;
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  const fakeLogger = {
    info: () => undefined,
    debug: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec: string) => {
    if (spec === 'electron') return { Notification: FakeNotification, app: { getLocale: () => 'en' } };
    if (spec === 'fs') return fs;
    if (spec === 'path') return path;
    if (spec === './logger') return fakeLogger;
    if (spec === './notifier-rules') return notifierRulesModule;
    if (spec === './ui-language') return uiLanguageModule;
    if (spec === './ui-texts') return uiTextsModule;
    throw new Error(`notifier selftest: unmocked dependency ${spec}`);
  });
  return mod.exports as ReturnType<typeof loadNotifierModule>;
}

function localSessionAttentionSelftest(): void {
  const notifierModule = loadNotifierModule();

  // ── 去重判据：只在进入 waiting_approval / failed 的那一次事件为真 ──
  const emit = notifierModule.shouldEmitLocalSessionAttention;
  assert.equal(emit(undefined, 'waiting_approval'), true, '首次进入待审批要提醒');
  assert.equal(emit('running', 'waiting_approval'), true, 'running → waiting_approval 要提醒');
  assert.equal(emit('queued', 'waiting_approval'), true, 'queued → waiting_approval 要提醒');
  assert.equal(emit('waiting_approval', 'waiting_approval'), false, '同状态重复事件不得重复提醒');
  assert.equal(emit('waiting_approval', 'running'), false, '离开待审批不提醒');
  assert.equal(emit('failed', 'waiting_approval'), true, '失败后重新进入审批要提醒（fail-safe）');
  assert.equal(emit('waiting_approval', 'failed'), true, 'waiting_approval → failed 要提醒（状态变了）');
  assert.equal(emit('failed', 'failed'), false, 'failed 同状态重复事件不得重复提醒');
  assert.equal(emit('failed', 'running'), false, 'failed → running（重试）不提醒');
  assert.equal(emit('running', 'failed'), true, 'running → failed 要提醒');

  // ── 标题安全：绝对路径一律丢弃，回退通用文案 ──
  const safeTitle = notifierModule.localSessionAttentionTitle;
  assert.equal(safeTitle('修复登录'), '修复登录', '普通标题原样保留');
  assert.equal(safeTitle('  修复   登录  '), '修复 登录', '空白折叠');
  assert.equal(safeTitle('看看 /Users/me/secret 的日志'), null, 'POSIX 绝对路径必须丢弃');
  assert.equal(safeTitle('C:\\Users\\me\\secret\\a.txt'), null, 'Windows 绝对路径必须丢弃');
  assert.equal(safeTitle('\\\\server\\share\\x'), null, 'UNC 路径必须丢弃');
  assert.equal(safeTitle(''), null, '空标题回退通用文案');

  // ── 真实 Notifier.notifyLocalSessionAttention：文案 / target / coalesceKey / 点击 ──
  FakeNotification.reset();
  const notifier = new notifierModule.Notifier();
  notifier.getUiLanguage = () => 'zh';
  let statusClicks = 0;
  let workbenchClicks = 0;
  notifier.onOpenStatusCallback = () => { statusClicks += 1; };
  notifier.onOpenWorkbenchCallback = () => { workbenchClicks += 1; };

  notifier.notifyLocalSessionAttention({
    sessionId: 's-approval-1',
    status: 'waiting_approval',
    title: '修复登录页',
    goal: '帮我修复登录页在 /Users/me/app 下的问题',
  });
  assert.equal(FakeNotification.instances.length, 1, '待审批事件必须弹一条通知');
  const first = FakeNotification.instances[0];
  assert.equal(first.title, '本地会话待审批', '标题走 uiText zh 文案');
  assert.ok(first.body.includes('修复登录页'), '正文带会话标题');
  assert.ok(!first.body.includes('/Users/'), '正文不得出现绝对路径');
  assert.ok(first.shown === 1, '通知必须 show()');
  assert.ok(notifier.coalesced.has('local-approval:s-approval-1'), 'coalesceKey 必须是 local-approval:<sessionId>');
  first.click();
  assert.equal(workbenchClicks, 1, '点击必须路由到工作台回调');
  assert.equal(statusClicks, 0, '点击不得回落状态窗');

  // 同会话重复事件（合并窗口内）：复用同一条 notification，不新增实例。
  notifier.notifyLocalSessionAttention({
    sessionId: 's-approval-1',
    status: 'waiting_approval',
    title: '修复登录页',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, 1, '同会话重复通知必须复用（coalesce）');
  assert.equal(first.shown, 2, '复用路径必须再次 show');

  // 静默时段：不弹新通知（已有条目保持不动）。
  notifier.setQuietHours({ enabled: true, start: '00:00', end: '23:59' });
  notifier.notifyLocalSessionAttention({
    sessionId: 's-approval-2',
    status: 'waiting_approval',
    title: '静默会话',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, 1, '静默时段内不得弹通知');
  notifier.setQuietHours({ enabled: false, start: '00:00', end: '23:59' });

  // 总开关关闭：不弹。
  notifier.setEnabled(false);
  notifier.notifyLocalSessionAttention({
    sessionId: 's-approval-3',
    status: 'waiting_approval',
    title: '关闭会话',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, 1, 'notifyEnabled=false 时不得弹通知');
  notifier.setEnabled(true);

  // 系统通知不支持：静默跳过（不抛错）。
  FakeNotification.isSupportedFlag = false;
  notifier.notifyLocalSessionAttention({
    sessionId: 's-approval-4',
    status: 'waiting_approval',
    title: '不支持会话',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, 1, 'Notification.isSupported()=false 时不得弹通知');

  // 恢复系统通知支持，供后续英文界面用例使用（failed 通知用例见独立函数）。
  FakeNotification.isSupportedFlag = true;

  // 英文界面文案。
  notifier.getUiLanguage = () => 'en';
  notifier.notifyLocalSessionAttention({
    sessionId: 's-approval-6',
    status: 'waiting_approval',
    title: 'Fix login',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, 2, '英文界面也要弹通知');
  assert.equal(FakeNotification.instances[1].title, 'Local session awaiting approval', '英文标题走 uiText en 文案');

  // ── 接线锚点：ipc 事件桥 / index 注入 / window-manager / preload 白名单 ──
  const root = path.join(__dirname, '..', 'src');
  const ipc = fs.readFileSync(path.join(root, 'main', 'local-agent', 'ipc.ts'), 'utf8');
  const index = fs.readFileSync(path.join(root, 'main', 'index.ts'), 'utf8');
  const wm = fs.readFileSync(path.join(root, 'main', 'window-manager.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'preload', 'index.ts'), 'utf8');
  assert.ok(ipc.includes('setLocalSessionAttentionHandler'), 'ipc 必须暴露可注入回调');
  assert.ok(ipc.includes('shouldEmitLocalSessionAttention(previousStatus, nextStatus)'),
    'ipc 事件桥必须用纯函数做状态转移去重');
  assert.ok(index.includes('notifier.onOpenWorkbenchCallback = () => windowManager.openWorkbenchTab()'),
    'index 必须把工作台点击路由接到 windowManager');
  assert.ok(index.includes('setLocalSessionAttentionHandler((e) => notifier.notifyLocalSessionAttention(e))'),
    'index 必须注入 notifier 通知器');
  assert.ok(wm.includes('openWorkbenchTab(): void'), 'window-manager 必须提供 openWorkbenchTab');
  assert.ok(preload.includes("'status', 'workbench', 'history', 'apps', 'console', 'config'"),
    'preload switch-tab 白名单必须与渲染层 TAB_WHITELIST 对齐（workbench/console）');
}

/**
 * R6：失败通知真实行为面替身（加载方式同 localSessionAttentionSelftest）。
 * 覆盖：进入 failed 的去重真值、文案 / coalesceKey / 点击路由、静默时段、
 * 标题含路径回退、失败原因含路径/凭据时整段丢弃。
 */
function localSessionFailedSelftest(): void {
  const notifierModule = loadNotifierModule();

  // ── 去重判据真值表：进入 failed 才为真，同状态/离开不报 ──
  const emit = notifierModule.shouldEmitLocalSessionAttention;
  assert.equal(emit(undefined, 'failed'), true, '首次进入 failed 要提醒');
  assert.equal(emit('running', 'failed'), true, 'running → failed 要提醒');
  assert.equal(emit('waiting_approval', 'failed'), true, 'waiting_approval → failed 要提醒（状态变了）');
  assert.equal(emit('failed', 'failed'), false, 'failed 同状态重复事件不得重复提醒');
  assert.equal(emit('failed', 'running'), false, 'failed → running（重试）不提醒');
  assert.equal(emit('succeeded', 'failed'), true, 'succeeded → failed 要提醒');

  // ── 失败原因清洗：路径/凭据整段丢弃，超长截断 ≤80 ──
  const reasonOf = notifierModule.localSessionFailureReason;
  assert.equal(reasonOf('模型连接超时（第 3 次重试）'), '模型连接超时（第 3 次重试）', '普通原因保留');
  assert.equal(reasonOf('读取 /Users/me/secret/config.json 失败'), null, '原因含 POSIX 路径整段丢弃');
  assert.equal(reasonOf('读取"/Users/me/secret/config.json"失败'), null, '原因含引号粘连路径整段丢弃');
  assert.equal(reasonOf('C:\\Users\\me\\secret\\a.txt 不存在'), null, '原因含 Windows 路径整段丢弃');
  assert.equal(reasonOf('apiKey=sk-abcdefgh12345678'), null, '原因含凭据整段丢弃');
  const longReason = reasonOf('x'.repeat(200));
  assert.ok(longReason !== null && longReason.length <= 80 && longReason.endsWith('…'), '原因截断 ≤80 字');

  // ── 真实 Notifier：failed 弹一次、文案 / coalesceKey / 点击路由 ──
  FakeNotification.reset();
  const notifier = new notifierModule.Notifier();
  notifier.getUiLanguage = () => 'zh';
  let statusClicks = 0;
  let workbenchClicks = 0;
  notifier.onOpenStatusCallback = () => { statusClicks += 1; };
  notifier.onOpenWorkbenchCallback = () => { workbenchClicks += 1; };

  notifier.notifyLocalSessionAttention({
    sessionId: 's-failed-1',
    status: 'failed',
    title: '修复登录页',
    goal: '...',
    error: '模型连接超时（第 3 次重试）',
  });
  assert.equal(FakeNotification.instances.length, 1, 'failed 事件必须弹一条通知');
  const failed = FakeNotification.instances[0];
  assert.equal(failed.title, '任务失败', '失败通知标题走 uiText zh 文案');
  assert.ok(failed.body.includes('修复登录页'), '失败正文带清洗后的会话标题');
  assert.ok(failed.body.includes('模型连接超时'), '失败正文带失败原因摘要');
  assert.ok(failed.shown === 1, '失败通知必须 show()');
  assert.ok(notifier.coalesced.has('local-failed:s-failed-1'), 'coalesceKey 必须是 local-failed:<sessionId>');
  failed.click();
  assert.equal(workbenchClicks, 1, '点击失败通知必须路由到工作台回调');
  assert.equal(statusClicks, 0, '点击失败通知不得回落状态窗');

  // 同会话重复 failed：合并窗口内复用同一条通知，不新增实例（不重复刷屏）。
  notifier.notifyLocalSessionAttention({
    sessionId: 's-failed-1',
    status: 'failed',
    title: '修复登录页',
    goal: '...',
    error: '模型连接超时（第 3 次重试）',
  });
  assert.equal(FakeNotification.instances.length, 1, '同会话重复失败通知必须复用（coalesce）');
  assert.equal(failed.shown, 2, '复用路径必须再次 show');

  // 原因含绝对路径 → 整段丢弃，只保留标题文案。
  notifier.notifyLocalSessionAttention({
    sessionId: 's-failed-2',
    status: 'failed',
    title: '修复登录页',
    goal: '...',
    error: '读取 /Users/me/secret/config.json 失败',
  });
  assert.equal(FakeNotification.instances.length, 2, '新会话失败必须弹通知');
  const pathReason = FakeNotification.instances[1];
  assert.ok(!pathReason.body.includes('/Users/'), '失败正文不得出现绝对路径');
  assert.ok(pathReason.body.includes('修复登录页'), '原因被丢弃后仍保留标题');

  // 标题含绝对路径 → 回退通用文案（复用 localSessionAttentionTitle）。
  notifier.notifyLocalSessionAttention({
    sessionId: 's-failed-3',
    status: 'failed',
    title: '看看 /Users/me/secret 的日志',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, 3, '标题不安全也不得丢通知');
  assert.equal(
    FakeNotification.instances[2].body,
    '有本地会话执行失败，点击回到工作台查看',
    '标题含绝对路径时回退通用文案',
  );

  // 静默时段：failed 也不弹。
  notifier.setQuietHours({ enabled: true, start: '00:00', end: '23:59' });
  notifier.notifyLocalSessionAttention({
    sessionId: 's-failed-4',
    status: 'failed',
    title: '静默失败会话',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, 3, '静默时段内 failed 不得弹通知');
  notifier.setQuietHours({ enabled: false, start: '00:00', end: '23:59' });

  // 英文界面失败文案。
  notifier.getUiLanguage = () => 'en';
  notifier.notifyLocalSessionAttention({
    sessionId: 's-failed-5',
    status: 'failed',
    title: 'Fix login',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, 4, '英文界面失败也要弹通知');
  assert.equal(FakeNotification.instances[3].title, 'Task failed', '英文失败标题走 uiText en 文案');
  assert.ok(FakeNotification.instances[3].body.includes('Fix login'), '英文失败正文带会话标题');
}

/**
 * TR-08：系统通知不可用的降级状态。
 *  · `Notification.isSupported()===false` → getLastFailure() 返回 not-supported；
 *  · show() 抛错 → 返回 show-failed 且不崩；
 *  · 后续成功发送 → 清除（设置页不显示陈旧提示）；
 *  · 重复失败不新增通知实例（不重复弹）。
 */
function notifierFailureSelftest(): void {
  const notifierModule = loadNotifierModule();

  // 支持通知且尚未失败：无降级状态。
  FakeNotification.reset();
  const supported = new notifierModule.Notifier();
  assert.equal(supported.getLastFailure(), null, 'Notification 可用时不得报降级');

  // isSupported=false：即使还没调用 notify，getLastFailure 也主动探测并记录。
  FakeNotification.isSupportedFlag = false;
  const unsupported = supported.getLastFailure();
  assert.ok(unsupported !== null, 'isSupported=false 必须记录降级状态');
  assert.equal(unsupported!.reason, 'not-supported', '原因码必须是 not-supported');
  assert.ok(
    typeof unsupported!.time === 'number' && Number.isFinite(unsupported!.time) && unsupported!.time > 0,
    '失败记录必须带可用的 time',
  );

  // 不重复弹：不支持时 notify 只记录，不构造/展示任何通知实例。
  const before = FakeNotification.instances.length;
  supported.notifyLocalSessionAttention({
    sessionId: 's-tr08-unsupported',
    status: 'waiting_approval',
    title: '通知不可用会话',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, before, 'isSupported=false 时不得构造通知（不重复弹）');
  assert.equal(supported.getLastFailure()!.reason, 'not-supported', 'notify 路径同样记录原因');

  // show() 抛错：捕获后记录 show-failed，进程不崩。
  FakeNotification.reset();
  const failing = new notifierModule.Notifier();
  FakeNotification.throwOnShow = true;
  assert.doesNotThrow(() => {
    failing.notifyLocalSessionAttention({
      sessionId: 's-tr08-throw',
      status: 'waiting_approval',
      title: '通知服务异常会话',
      goal: '...',
    });
  }, 'show() 抛错必须被 notifier 捕获（不得让主进程崩溃）');
  const failed = failing.getLastFailure();
  assert.ok(failed !== null, 'show() 抛错必须记录降级状态');
  assert.equal(failed!.reason, 'show-failed', '原因码必须是 show-failed');

  // 下一次成功发送必须清除降级状态（权限恢复后设置页不再误报）。
  FakeNotification.throwOnShow = false;
  failing.notifyLocalSessionAttention({
    sessionId: 's-tr08-recovered',
    status: 'waiting_approval',
    title: '通知恢复会话',
    goal: '...',
  });
  assert.equal(failing.getLastFailure(), null, '成功发送后必须清除降级状态');

  // 接线锚点：主进程只读取数 + preload 桥 + 设置页提示（缺一段则用户看不到）。
  const root = path.join(__dirname, '..', 'src');
  const ipc = fs.readFileSync(path.join(root, 'main', 'ipc-handlers.ts'), 'utf8');
  assert.ok(
    ipc.includes("ipcMain.handle('notifier:get-last-failure'") &&
      ipc.includes('notifier.getLastFailure()'),
    'TR-08: ipc-handlers 必须注册 notifier:get-last-failure 并回 getLastFailure()',
  );
  const preload = fs.readFileSync(path.join(root, 'preload', 'index.ts'), 'utf8');
  assert.ok(
    preload.includes('getNotifierFailure') && preload.includes("'notifier:get-last-failure'"),
    'TR-08: preload 必须暴露 getNotifierFailure() 桥',
  );
  // TR-08 降级提示已随早期拆分从 config/AboutSection.tsx 迁到 settings/GeneralSection.tsx。
  const general = fs.readFileSync(
    path.join(root, 'renderer', 'pages', 'settings', 'GeneralSection.tsx'),
    'utf8',
  );
  assert.ok(
    general.includes('getNotifierFailure') &&
      general.includes('let cancelled = false') &&
      general.includes('cancelled = true') &&
      /ltForLocale\(\s*locale,/.test(general) &&
      general.includes("'cfgx.notifyUnavailable'") &&
      general.includes("'cfgx.notifyUnavailableUnsupported'") &&
      general.includes("'cfgx.notifyUnavailableShowFailed'") &&
      /data-testid="cfg-notify-unavailable"/.test(general) &&
      /role="alert"/.test(general) &&
      /form\.notifyEnabled\s*!==\s*false/.test(general),
    'TR-08: 设置页「系统通知」下方必须渲染降级提示（DOM/testid/role + texts.ts 键）',
  );
  const texts = fs.readFileSync(path.join(root, 'renderer', 'local-agent', 'texts.ts'), 'utf8');
  for (const key of ['cfgx.notifyUnavailable', 'cfgx.notifyUnavailableUnsupported', 'cfgx.notifyUnavailableShowFailed']) {
    assert.equal(texts.split(`'${key}':`).length - 1, 2, `TR-08: texts.ts 的 zh/en 两表都必须有 ${key}`);
  }
}

function main(): void {
  localSessionAttentionSelftest();
  localSessionFailedSelftest();
  notifierFailureSelftest();
  // ── sanitizeNotifyText ────────────────────────────────────
  assert.equal(sanitizeNotifyText('my-task', 40), 'my-task', 'plain name passthrough');
  assert.equal(sanitizeNotifyText('  spaced   out  ', 40), 'spaced out', 'whitespace collapse');
  // 控制字符/换行剥除（通知必须单行；\n/\t 折叠为单空格而非直接吞掉）
  assert.equal(sanitizeNotifyText('line1\nline2', 40), 'line1 line2', 'newline collapses to space');
  assert.equal(sanitizeNotifyText('a\tb', 40), 'a b', 'tab collapses to space');
  assert.equal(sanitizeNotifyText('bad\u0000\u0007ctl', 40), 'badctl', 'control chars stripped');
  assert.equal(sanitizeNotifyText('zero\u200Bwidth', 40), 'zerowidth', 'zero-width stripped');
  // 截断限长
  const long = 'x'.repeat(100);
  const cut = sanitizeNotifyText(long, TASK_NAME_MAX_LEN);
  assert.ok(cut !== null && cut.length <= TASK_NAME_MAX_LEN, 'truncate within limit');
  assert.ok(cut !== null && cut.endsWith('…'), 'truncate appends ellipsis');
  // 非法输入
  assert.equal(sanitizeNotifyText(undefined, 40), null, 'undefined → null');
  assert.equal(sanitizeNotifyText(42, 40), null, 'number → null');
  assert.equal(sanitizeNotifyText('   \n\t ', 40), null, 'whitespace-only → null');

  // ── summarizeExecMeta ─────────────────────────────────────
  // 终态 success：提取事件，taskName 清洗后返回
  const ok = summarizeExecMeta({
    executionId: 'exec-abc_123', taskName: 'nightly  build', status: 'success',
  });
  assert.ok(ok, 'terminal success parsed');
  assert.equal(ok!.executionId, 'exec-abc_123');
  assert.equal(ok!.taskName, 'nightly build');
  assert.equal(ok!.status, 'success');

  // 终态 failed
  const fail = summarizeExecMeta({ executionId: 'e1', taskName: 't', status: 'failed' });
  assert.ok(fail && fail.status === 'failed', 'terminal failed parsed');

  // running → null（开始不通知）
  assert.equal(
    summarizeExecMeta({ executionId: 'e1', taskName: 't', status: 'running' }),
    null,
    'running → null',
  );
  // 缺 status / 缺 executionId → null
  assert.equal(summarizeExecMeta({ taskName: 't', status: 'success' }), null, 'missing id');
  assert.equal(summarizeExecMeta({ status: 'success' }), null, 'missing both fields');
  // executionId 带穿越/非法字符 → null（白名单字符集，与 path-domain 同规）
  assert.equal(
    summarizeExecMeta({ executionId: '../evil', taskName: 't', status: 'success' }),
    null,
    'traversal executionId rejected',
  );
  assert.equal(
    summarizeExecMeta({ executionId: 'has space', taskName: 't', status: 'success' }),
    null,
    'non-whitelist charset rejected',
  );
  // taskName 缺失 → 回落 executionId（终态通知不丢）
  const fallback = summarizeExecMeta({ executionId: 'exec-9', status: 'failed' });
  assert.ok(fallback && fallback.taskName === 'exec-9', 'taskName falls back to executionId');
  // taskName 恶意/超长 → 清洗
  const dirty = summarizeExecMeta({
    executionId: 'e2', taskName: 'evil\ntoken-leak', status: 'failed',
  });
  assert.ok(dirty && dirty.taskName === 'evil token-leak', 'malicious taskName sanitized (whitespace folded, newline stripped)');
  // 非对象输入
  assert.equal(summarizeExecMeta(null), null, 'null → null');
  assert.equal(summarizeExecMeta('string'), null, 'string → null');
  assert.equal(summarizeExecMeta([1, 2]), null, 'array → null');
  assert.equal(summarizeExecMeta(undefined), null, 'undefined → null');

  // ── shouldNotifyTaskTransition（终态去重）─────────────────
  assert.equal(shouldNotifyTaskTransition(undefined, 'success'), true, 'first-seen success notifies');
  assert.equal(shouldNotifyTaskTransition(undefined, 'failed'), true, 'first-seen failed notifies');
  assert.equal(shouldNotifyTaskTransition('running', 'success'), true, 'running→success notifies');
  assert.equal(shouldNotifyTaskTransition('running', 'failed'), true, 'running→failed notifies');
  assert.equal(shouldNotifyTaskTransition('success', 'success'), false, 'success dedup');
  assert.equal(shouldNotifyTaskTransition('failed', 'failed'), false, 'failed dedup');
  assert.equal(shouldNotifyTaskTransition('success', 'failed'), true, 'flip notifies (fail-safe)');

  // ── shouldNotifyExecutorStatus（离线通知转移表）────────────
  // 全状态 × 全前状态穷举：只有 online/pending → offline 报
  const statuses = ['online', 'pending', 'stopped', 'offline'] as const;
  for (const prev of [undefined, ...statuses] as const) {
    for (const next of statuses) {
      const expected =
        next === 'offline' && prev !== undefined && prev !== 'offline' && prev !== 'stopped';
      const got = shouldNotifyExecutorStatus(prev as any, next);
      assert.equal(
        got, expected,
        `transition ${String(prev)}→${next} expected ${expected}`,
      );
    }
  }
  assert.equal(shouldNotifyExecutorStatus('online', 'offline'), true, 'online→offline notifies');
  assert.equal(shouldNotifyExecutorStatus('pending', 'offline'), true, 'pending→offline (start fail) notifies');
  assert.equal(shouldNotifyExecutorStatus('stopped', 'offline'), false, 'stopped→offline silent');
  assert.equal(shouldNotifyExecutorStatus(undefined, 'offline'), false, 'cold-start offline silent');
  assert.equal(shouldNotifyExecutorStatus('online', 'online'), false, 'no repeat');
  assert.equal(shouldNotifyExecutorStatus('offline', 'online'), false, 'recovery not notified');

  // ── advanceHeartbeatHysteresis（NETOPT-G P1-5：离线误报迟滞）────────
  // 生产实证：旧实现单次失败即判离线并弹窗，一天 86 次里 72 次是误报
  // （中台真实判死阈值 90s）。此处穷举关键路径。
  {
    const T0 = 1_000_000;
    // 1) 单次失败**不**判离线（吸收跨境链路瞬时抖动）
    let s = initialHeartbeatHysteresisState();
    let r = advanceHeartbeatHysteresis(s, 'failed', T0);
    assert.equal(r.offline, false, 'single transient failure must NOT go offline');
    // 2) 连续失败达阈值才判离线
    s = r.state;
    r = advanceHeartbeatHysteresis(s, 'failed', T0 + 30_000);
    assert.equal(r.offline, false, 'second failure still below threshold');
    r = advanceHeartbeatHysteresis(r.state, 'failed', T0 + 60_000);
    assert.equal(r.offline, true, `${OFFLINE_CONSECUTIVE_FAILURES} consecutive failures → offline`);
  }
  {
    const T0 = 1_000_000;
    // 3) 失败后成功：计数清零、立刻判在线（恢复不做迟滞）
    let r = advanceHeartbeatHysteresis(initialHeartbeatHysteresisState(), 'failed', T0);
    r = advanceHeartbeatHysteresis(r.state, 'failed', T0 + 30_000);
    const rec = advanceHeartbeatHysteresis(r.state, 'ok', T0 + 40_000);
    assert.equal(rec.offline, false, 'recovery is never offline');
    assert.equal(rec.state.consecutiveFailures, 0, 'success resets the failure counter');
    assert.equal(rec.state.lastSuccessAt, T0 + 40_000, 'success records last-success time');
  }
  {
    const T0 = 1_000_000;
    // 4) 距上次成功超过 90s（与中台 heartbeatInterval×3 同源）→ 判离线，
    //    即使连续失败次数还没到阈值（覆盖"一次失败后长时间无结果"）
    let s = initialHeartbeatHysteresisState();
    s = advanceHeartbeatHysteresis(s, 'ok', T0).state;
    const r = advanceHeartbeatHysteresis(s, 'failed', T0 + OFFLINE_SILENCE_MS + 1);
    assert.equal(r.offline, true, 'silence beyond 90s → offline');
  }
  {
    const T0 = 1_000_000;
    // 5) 从未成功过（lastSuccessAt=null）+ 零星失败：不得仅凭 silence 判离线
    //    ——否则启动早期会被误判（与既有'unknown 不降级'语义一致）
    const s = initialHeartbeatHysteresisState();
    let r = advanceHeartbeatHysteresis(s, 'failed', T0);
    r = advanceHeartbeatHysteresis(r.state, 'failed', T0 + 10 * OFFLINE_SILENCE_MS);
    assert.equal(r.offline, false, 'no prior success → silence rule does not apply');
    // 6) 'unknown'（端点 404/启动早期）既不判离线也不推进失败计数
    const u = advanceHeartbeatHysteresis(r.state, 'unknown', T0 + 999_999);
    assert.equal(u.offline, false, 'unknown never triggers offline');
    assert.equal(
      u.state.consecutiveFailures,
      r.state.consecutiveFailures,
      'unknown does not advance the failure counter',
    );
  }

  // ── decideScan（NETOPT-G P1-1：水位线决策纯函数，P2-F3 通知风暴回归锁）──
  const fin = (id: string, status: 'success' | 'failed') =>
    ({ file: `${id}.json`, raw: { executionId: id, taskName: 't', status } });
  // 1) silentFirstScan：只推进水位线、零通知（重启/切 workDir 后首扫静默追平）
  {
    const d = decideScan([fin('a1', 'success'), fin('a2', 'failed')], new Map(), new Map(), true);
    assert.equal(d.toNotify.length, 0, 'silent first scan emits nothing');
    assert.equal(d.newSeen.get('a1'), 'success', 'silent first scan still records seen');
    assert.equal(d.newSeen.get('a2'), 'failed', 'silent first scan records failed too');
    assert.ok(d.newKnown.has('a1.json'), 'silent first scan records known');
  }
  // 2) normal：首见 success/failed 产出通知
  {
    const d = decideScan([fin('b1', 'success'), fin('b2', 'failed')], new Map(), new Map(), false);
    assert.equal(d.toNotify.length, 2, 'first-seen terminal emits both');
    assert.equal(d.toNotify[0].event.executionId, 'b1');
    assert.equal(d.toNotify[1].event.status, 'failed');
  }
  // 3) 同 id 同状态二次见不产出（去重；文件已定稿只记 known）
  {
    const seen = new Map([['c1', 'success']]);
    const d = decideScan([fin('c1', 'success')], seen, new Map(), false);
    assert.equal(d.toNotify.length, 0, 'same-status repeat deduped');
    assert.ok(d.newKnown.has('c1.json'), 'dedup still records known');
  }
  // 4) known 被裁后重读同 id 不产出（seen 仍拦截——裁剪只损效率不损正确）
  {
    const known = new Map([['c1.json', 1]]);
    const seen = new Map([['c1', 'success']]);
    const d = decideScan([fin('c1', 'success')], seen, known, false);
    assert.equal(d.toNotify.length, 0, 're-read after known trim still deduped by seen');
  }
  // 5) known 超限只裁 known、**绝不裁 seen**（P2-F3 语义锁——若有人把两表
  //    同节奏裁剪加回，这里立即红）
  {
    const items = Array.from({ length: 60 }, (_, i) => fin(`k${String(i).padStart(3, '0')}`, 'success'));
    const seen = new Map<string, string>();
    const known = new Map<string, number>();
    for (const it of items) { seen.set(it.raw.executionId as string, 'success'); known.set(it.file, 1); }
    // 注入超过 META_KNOWN_LIMIT 的老 known 条目，触发裁剪
    for (let i = 0; i < META_KNOWN_LIMIT; i++) known.set(`old-${i}.json`, 1);
    const d = decideScan(items, seen, known, false);
    assert.ok(d.newKnown.size <= 500, 'known trimmed to retain window');
    assert.equal(d.newSeen.size, 60, 'seen NEVER trimmed with known (P2-F3)');
    assert.equal(d.toNotify.length, 0, 'pre-seen items emit nothing');
  }
  // 6) pruneSeenByLiveFiles：按本轮磁盘存在性删死条目（history:clear/TTL 后）
  {
    const seen = new Map([
      ['live-1', 'success'],
      ['dead-1', 'failed'],
      ['running-1', 'success'], // 不在磁盘也不在 seen 语义外的假想——懒清只看文件
    ]);
    const live = new Set(['live-1.json', 'other-running.json']);
    const pruned = pruneSeenByLiveFiles(seen, live);
    assert.equal(pruned.has('live-1'), true, 'live file keeps seen entry');
    assert.equal(pruned.has('dead-1'), false, 'deleted meta prunes seen entry');
    assert.equal(pruned.size, 1, 'only live entries retained');
  }

  // ── 静默时段（HH:MM，跨夜 / 白天区间 / fail-open）─────────────
  {
    const at = (h: number, m: number) => new Date(2026, 10, 24, h, m, 0);
    assert.equal(parseHhmmMinutes('08:30'), 510, '08:30 → 510');
    assert.equal(parseHhmmMinutes('22:00'), 1320, '22:00 → 1320');
    assert.equal(parseHhmmMinutes(' 07:05 '), 425, '空白裁剪后解析');
    for (const bad of ['25:00', '12:60', 'abc', '', 42, null, undefined, {}]) {
      assert.equal(parseHhmmMinutes(bad), null, `非法时刻 ${String(bad)} → null`);
    }
    // 白天区间 [08:00, 18:00)
    assert.equal(inQuietHours(at(12, 0), '08:00', '18:00'), true, '白天区间内静默');
    assert.equal(inQuietHours(at(7, 59), '08:00', '18:00'), false, '区间开始前不报静默');
    assert.equal(inQuietHours(at(18, 0), '08:00', '18:00'), false, '区间右端点半开不静默');
    // 跨夜区间 22:00 → 次日 08:00
    assert.equal(inQuietHours(at(23, 30), '22:00', '08:00'), true, '跨夜前段静默');
    assert.equal(inQuietHours(at(3, 0), '22:00', '08:00'), true, '跨夜后段静默');
    assert.equal(inQuietHours(at(12, 0), '22:00', '08:00'), false, '跨夜区间白天不静默');
    assert.equal(inQuietHours(at(8, 0), '22:00', '08:00'), false, '跨夜右端点不静默');
    // 坏配置 fail-open：不静默吞通知
    assert.equal(inQuietHours(at(3, 0), '25:99', '08:00'), false, '非法起点 fail-open');
    assert.equal(inQuietHours(at(3, 0), 'abc', null), false, '非法终点 fail-open');
    assert.equal(inQuietHours(at(12, 0), '08:00', '08:00'), false, '起止相等为空区间');
  }

  // ── 同类通知合并窗口 ──────────────────────────────────────
  {
    assert.equal(shouldReuseCoalesce(0, 4_000, NOTIFY_COALESCE_WINDOW_MS), true, '窗口内复用');
    assert.equal(shouldReuseCoalesce(0, NOTIFY_COALESCE_WINDOW_MS + 1, NOTIFY_COALESCE_WINDOW_MS), false, '超窗不复用');
    assert.equal(shouldReuseCoalesce(1_000, 500, NOTIFY_COALESCE_WINDOW_MS), false, '负间隔不复用');
    assert.equal(shouldReuseCoalesce(0, 5_000), true, '默认窗口 5s 边界包含');
    assert.equal(notifyCoalesceKey({ taskId: 't1', executionId: 'e1', status: 'success' }), 'success:t1', 'taskId 优先');
    assert.equal(notifyCoalesceKey({ executionId: 'e9', status: 'failed' }), 'failed:e9', '回落 executionId');
    assert.equal(notifyCoalesceKey({ status: 'running' }), 'running:', '双缺省退化为终态键');
    assert.equal(notifyCoalesceKey({ taskId: '  t2  ', status: 'success' }), 'success:t2', 'id 去空白');
  }

  console.log('notifier-rules selftest: all assertions passed');
}

main();

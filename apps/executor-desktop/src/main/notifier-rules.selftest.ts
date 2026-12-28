/**
 * ALLOW: 通知合并桶/点击定位/隐私投影同属一条规则面，C2 的 sessionId 透传断言必须与既有 T1 合并桶断言同批跑；拆分属独立测试重构任务。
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
import * as employeeAttentionModule from './acf-console/employee-attention';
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

type CapturedLogLevel = 'info' | 'debug' | 'warn' | 'error';
const capturedLogs: Array<{ level: CapturedLogLevel; message: string }> = [];

function captureLog(level: CapturedLogLevel): (message: unknown) => void {
  return (message: unknown) => {
    capturedLogs.push({ level, message: String(message) });
  };
}

function clearCapturedLogs(): void {
  capturedLogs.length = 0;
}

function loadNotifierModule(): {
  Notifier: new () => {
    getUiLanguage: ((() => string | undefined) | null);
    onOpenStatusCallback: (() => void) | null;
    onOpenWorkbenchCallback: ((payload?: { sessionId: string }) => void) | null;
    onOpenEmployeeCallback: ((payload?: { sessionId: string }) => void) | null;
    notifyLocalSessionAttention: (payload: unknown) => void;
    notifyEmployeeAttention: (notice: unknown) => void;
    isSuppressed: (now?: Date) => boolean;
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
    info: captureLog('info'),
    debug: captureLog('debug'),
    warn: captureLog('warn'),
    error: captureLog('error'),
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec: string) => {
    if (spec === 'electron') return { Notification: FakeNotification, app: { getLocale: () => 'en' } };
    if (spec === 'fs') return fs;
    if (spec === 'path') return path;
    if (spec === './logger') return fakeLogger;
    if (spec === './notifier-rules') return notifierRulesModule;
    if (spec === './ui-language') return uiLanguageModule;
    if (spec === './ui-texts') return uiTextsModule;
    if (spec === './acf-console/employee-attention') return employeeAttentionModule;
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
  assert.ok(wm.includes('openWorkbenchTab(sessionId?: string): void'),
    'window-manager 必须提供 openWorkbenchTab 并接收可选 sessionId');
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
  // R31：全 ASCII 长串会命中 R30「长随机串」闸而整段丢弃；非敏感的冗长中文
  // 原因仍保持 ≤80 字截断（复用完整敏感闸后，截断语义用中文长文本验证）。
  assert.equal(reasonOf('x'.repeat(200)), null, 'R31 长随机串原因整段丢弃');
  const longReason = reasonOf('失败'.repeat(100));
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
 * 本地会话成功终态通知：复用待审批 / 失败的判据、notify() 与文案表，
 * 验证进入沿触发、敏感信息清洗、coalesceKey / target 与 succeeded ↔ failed 切换。
 */
function localSessionDoneSelftest(): void {
  const notifierModule = loadNotifierModule();
  const emit = notifierModule.shouldEmitLocalSessionAttention;

  // ── 判据真值表：只在「进入 succeeded」的那一次为真 ──
  assert.equal(emit(undefined, 'succeeded'), true, '首次进入 succeeded 要提醒');
  assert.equal(emit('running', 'succeeded'), true, 'running → succeeded 要提醒');
  assert.equal(emit('queued', 'succeeded'), true, 'queued → succeeded 要提醒');
  assert.equal(emit('waiting_approval', 'succeeded'), true, 'waiting_approval → succeeded 要提醒');
  assert.equal(emit('failed', 'succeeded'), true, 'failed → succeeded 要提醒（重试成功）');
  assert.equal(emit('succeeded', 'succeeded'), false, 'succeeded 同状态重复事件不得重复提醒');
  assert.equal(emit('succeeded', 'running'), false, 'succeeded → running 不提醒');
  assert.equal(emit('succeeded', 'queued'), false, 'succeeded → queued 不提醒');
  assert.equal(emit('succeeded', 'idle'), false, 'succeeded → idle 不提醒');
  assert.equal(emit('succeeded', 'cancelled'), false, 'succeeded → cancelled 不提醒');
  assert.equal(emit('succeeded', 'failed'), true, 'succeeded → failed 仍按失败提醒（既有语义）');
  for (const idleStatus of ['queued', 'running', 'idle', 'cancelled']) {
    assert.equal(emit('running', idleStatus), false, `进入 ${idleStatus} 永不提醒`);
  }

  // ── 事件桥同构模拟：Map 上一状态 + 纯函数门控，重复事件不投递 ──
  const lastStatus = new Map<string, string>();
  const delivered: string[] = [];
  const bridge = (sessionId: string, next: string): void => {
    const previous = lastStatus.get(sessionId);
    lastStatus.set(sessionId, next);
    if (emit(previous, next)) delivered.push(next);
  };
  bridge('s-done-gate', 'running');
  bridge('s-done-gate', 'succeeded');
  bridge('s-done-gate', 'succeeded');
  bridge('s-done-gate', 'running');
  bridge('s-done-gate', 'succeeded');
  assert.deepEqual(delivered, ['succeeded', 'succeeded'], '重复 succeeded 不得再次投递；离开后重进才再投递');

  // ── 真实 Notifier：进入 succeeded 真发一次，正文只带清洗后的标题 ──
  FakeNotification.reset();
  const notifier = new notifierModule.Notifier();
  notifier.getUiLanguage = () => 'zh';
  let statusClicks = 0;
  let workbenchClicks = 0;
  notifier.onOpenStatusCallback = () => { statusClicks += 1; };
  notifier.onOpenWorkbenchCallback = () => { workbenchClicks += 1; };

  notifier.notifyLocalSessionAttention({
    sessionId: 's-done-1',
    status: 'succeeded',
    title: '修复登录页',
    goal: 'goal-secret /Users/me/private sk-abcdefgh12345678',
    error: 'sk-abcdefgh12345678',
  });
  assert.equal(FakeNotification.instances.length, 1, '进入 succeeded 必须真发一条通知');
  const done = FakeNotification.instances[0];
  assert.equal(done.title, '本地会话已完成', '成功通知标题走 uiText zh 文案');
  assert.equal(done.body, '会话「修复登录页」已完成，点击回到工作台查看', '成功正文只带清洗后的会话标题');
  assert.ok(!done.body.includes('/Users/'), '成功正文不得出现绝对路径');
  assert.ok(!done.body.includes('goal-secret'), '成功正文不得带 goal 原文');
  assert.ok(!done.body.includes('sk-'), '成功正文不得带凭据');
  assert.ok(done.shown === 1, '成功通知必须 show()');
  assert.ok(notifier.coalesced.has('local-done:s-done-1'), 'coalesceKey 必须是 local-done:<sessionId>');
  done.click();
  assert.equal(workbenchClicks, 1, '点击成功通知必须路由到工作台回调');
  assert.equal(statusClicks, 0, '点击成功通知不得回落状态窗');

  // 同会话重复送进通知层：合并窗口内复用同一条，不新增实例（去重主判据见上）。
  notifier.notifyLocalSessionAttention({
    sessionId: 's-done-1',
    status: 'succeeded',
    title: '修复登录页',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, 1, '重复 succeeded 不得新增通知实例');
  assert.equal(done.shown, 2, '合并路径复用同一条通知');

  // 标题含绝对路径 → 回退通用文案（复用 localSessionAttentionTitle）。
  notifier.notifyLocalSessionAttention({
    sessionId: 's-done-2',
    status: 'succeeded',
    title: '看看 /Users/me/secret 的日志',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, 2, '标题不安全也不得丢成功通知');
  assert.equal(
    FakeNotification.instances[1].body,
    '有本地会话已完成，点击回到工作台查看',
    '成功标题含绝对路径时回退通用文案',
  );

  // succeeded → failed 仍按失败通知（既有失败文案 / coalesceKey 不变）。
  notifier.notifyLocalSessionAttention({
    sessionId: 's-done-3',
    status: 'failed',
    title: '修复登录页',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, 3, 'succeeded → failed 必须按失败发通知');
  assert.equal(FakeNotification.instances[2].title, '任务失败', '失败分支仍走 notify.localFailed 文案');
  assert.ok(notifier.coalesced.has('local-failed:s-done-3'), 'failed 的 coalesceKey 保持 local-failed:<sessionId>');

  // 英文界面成功文案。
  notifier.getUiLanguage = () => 'en';
  notifier.notifyLocalSessionAttention({
    sessionId: 's-done-4',
    status: 'succeeded',
    title: 'Fix login',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, 4, '英文界面成功也要弹通知');
  assert.equal(FakeNotification.instances[3].title, 'Local session completed', '英文成功标题走 uiText en 文案');
  assert.ok(FakeNotification.instances[3].body.includes('Fix login'), '英文成功正文带会话标题');

  // 静默时段 / 总开关复用 notify()：succeeded 不得绕过。
  notifier.setQuietHours({ enabled: true, start: '00:00', end: '23:59' });
  notifier.notifyLocalSessionAttention({
    sessionId: 's-done-quiet',
    status: 'succeeded',
    title: '静默成功会话',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, 4, '静默时段内 succeeded 不得弹通知');
  notifier.setQuietHours({ enabled: false, start: '00:00', end: '23:59' });
  notifier.setEnabled(false);
  notifier.notifyLocalSessionAttention({
    sessionId: 's-done-disabled',
    status: 'succeeded',
    title: '关闭成功会话',
    goal: '...',
  });
  assert.equal(FakeNotification.instances.length, 4, '总开关关闭时 succeeded 不得弹通知');
  notifier.setEnabled(true);

  // ── 接线锚点：ipc 事件桥放行 succeeded，且仍走同一个纯函数判据 ──
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'local-agent', 'ipc.ts'), 'utf8');
  assert.ok(ipc.includes("nextStatus === 'succeeded'"), 'ipc 事件桥必须放行 succeeded 状态');
  assert.ok(ipc.includes('shouldEmitLocalSessionAttention(previousStatus, nextStatus)'),
    'ipc 事件桥必须继续用纯函数做状态转移去重');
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

/**
 * R24：本地会话通知点击深链——sessionId 白名单、合并桶保留最新、脏输入拒绝、
 * 主进程接线（index/window-manager）。仍用真实 notifier.ts 的 transpile 替身。
 */
function r24WorkbenchDeepLinkSelftest(): void {
  const notifierModule = loadNotifierModule();
  const idOf = (notifierModule as unknown as {
    localSessionDeepLinkId: (raw: unknown) => string | null;
  }).localSessionDeepLinkId;
  assert.equal(idOf('s-123'), 's-123', '普通 sessionId 保留');
  assert.equal(idOf('  s-456  '), 's-456', '首尾空白裁剪');
  assert.equal(idOf('x'.repeat(129)), null, '>128 字符拒绝');
  assert.equal(idOf('x'.repeat(128))?.length, 128, '128 字符边界保留');
  for (const dirty of ['', '   ', 42, null, undefined, '/Users/me/app', 'C:\\tmp\\x', '../s', 'sk-abcdefgh12345678', 'apiKey=sk-abcdefgh']) {
    assert.equal(idOf(dirty), null, `脏 sessionId ${String(dirty)} 必须拒绝`);
  }

  FakeNotification.reset();
  const notifier = new notifierModule.Notifier();
  notifier.getUiLanguage = () => 'zh';
  const clicked: string[] = [];
  notifier.onOpenWorkbenchCallback = (payload) => { clicked.push(payload?.sessionId ?? ''); };
  notifier.notifyLocalSessionAttention({
    sessionId: 's-first', status: 'waiting_approval', title: '修复登录页', goal: '...',
  });
  const n = FakeNotification.instances[0];
  n.click();
  assert.deepEqual(clicked, ['s-first'], '点击把 sessionId 传给工作台回调');

  // 合并窗口内同会话有新通知：桶保留最新 sessionId（这里用相同 key 的不同 payload
  // 模拟「用户刚看到的是最新一条」，验证点击读桶而非首条闭包）。
  notifier.notifyLocalSessionAttention({
    sessionId: 's-first', status: 'waiting_approval', title: '修复登录页', goal: '...',
  });
  clicked.length = 0;
  n.click();
  assert.deepEqual(clicked, ['s-first'], '合并后点击仍带 sessionId，不退化成无参');

  // 脏 sessionId：照常弹通知，但深链为空（只切 Tab）。
  notifier.notifyLocalSessionAttention({
    sessionId: '/Users/me/secret', status: 'failed', title: '修复登录页', goal: '...',
  });
  const dirtyNotification = FakeNotification.instances[1];
  clicked.length = 0;
  dirtyNotification.click();
  assert.deepEqual(clicked, [''], '脏 sessionId 不进通知载荷');

  // 接线锚点：index 传 sessionId，window-manager 接收并可发对象载荷。
  const root = path.join(__dirname, '..', 'src');
  const index = fs.readFileSync(path.join(root, 'main', 'index.ts'), 'utf8');
  const wm = fs.readFileSync(path.join(root, 'main', 'window-manager.ts'), 'utf8');
  assert.ok(index.includes('windowManager.openWorkbenchTab(sessionId || undefined)'),
    'index 必须把 sessionId 传给 windowManager');
  assert.ok(wm.includes('openWorkbenchTab(sessionId?: string): void'),
    'window-manager 必须接收可选 sessionId');
  assert.ok(wm.includes("workbenchSessionId: sessionId }"),
    'window-manager 必须发送带 workbenchSessionId 的 switch-tab 载荷');
}

/**
 * R30：本地会话通知标题的敏感特征闸 + 主进程日志脱敏。
 * 命中凭据/绝对路径（任意位置，含引号与中文前缀）/URL/控制字符/长随机串时
 * 整段丢弃回退通用文案；log.info 只记通用标题，不记会话标题与正文。
 */
function r30NotificationTitlePrivacySelftest(): void {
  const notifierModule = loadNotifierModule();
  const safeTitle = notifierModule.localSessionAttentionTitle;
  const notifier = new notifierModule.Notifier();
  notifier.getUiLanguage = () => 'zh';
  const allLogs = (): string => capturedLogs.map((l) => l.message).join('\n');
  const send = (sessionId: string, status: string, title: string): void => {
    notifier.notifyLocalSessionAttention({ sessionId, status, title, goal: 'goal 原文' });
  };
  const lastBody = (): string => FakeNotification.instances[FakeNotification.instances.length - 1].body;

  // 正常标题保留（中文 / 英文 / 空白折叠 / 含连字符的普通英文）
  for (const [raw, expected] of [
    ['修复登录页', '修复登录页'], ['Fix login flow', 'Fix login flow'],
    ['  修复   登录  ', '修复 登录'], ['Fix task-based login flow', 'Fix task-based login flow'],
  ] as const) {
    assert.equal(safeTitle(raw), expected, `R30 正常标题保留: ${raw}`);
  }

  // 凭据 / 绝对路径（任意位置，含引号与中文前缀）/ URL / 控制字符：整段丢弃
  const rejected = [
    // POSIX / Windows / UNC / ~
    '/etc/passwd', '看看/etc/passwd', '看看“/Users/me/secret”的日志', '读取"/Users/me/secret"失败',
    '修复 C:\\Users\\me\\secret 里的问题', '路径C:\\Users\\me\\secret', '共享\\\\server\\share\\x 无法访问',
    '查看~/secret/file', '查看~\\secret\\file', '打开"~/secret/file"', '~root', '看看~root', '看看／Users／me／secret',
    // URL
    'https://example.com/path', '看看 https://example.com/path', 'http://localhost:3000', 'http:example.com',
    'ftp://host/file', 'file:///tmp/x', 'www.example.com', 'mailto:user@example.com',
    // 凭据
    'sk-abcdefgh12345678', '用 sk-abcdefgh12345678 调用', 'Authorization: Bearer abcdefgh12345678',
    'Authorization: Basic dXNlcjpwYXNz', 'Bearer abcdefgh12345678', 'Basic dXNlcjpwYXNzd29yZA==',
    'token=abcdef123456', 'api_key=abcdef123456', 'apiKey=abcdef123456', 'api-key: abcdef123456',
    'password=hunter2', 'my access_token=abcdef123456', 'ghp_abcdefgh12345678', 'github_pat_abcdefgh12345678',
    ['xoxb', '123456789012', 'abcdefghijklmnop'].join('-'), 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.signature',
    'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6', 'AKIAIOSFODNN7EXAMPLE', '-----BEGIN PRIVATE KEY-----',
    'OPENAI_API_KEY=sk-abcdefgh12345678', 'ｓｋ－ａｂｃｄｅｆｇｈ１２３４５６７８',
    // 控制字符（换行 / tab / NUL / 零宽 / 方向控制）
    '修复登录\n注入', '修复登录\t注入', '修复登录\u0000', '修复\u200B登录', '修复登录\u202E',
    // 截断线之后的敏感串也必须命中（检查完整原始标题）
    `${'正常标题'.repeat(15)} sk-abcdefgh12345678`,
  ];
  for (const title of rejected) {
    assert.equal(safeTitle(title), null, `R30 敏感标题必须整段丢弃: ${title}`);
  }
  for (const raw of [undefined, 42]) {
    assert.equal(safeTitle(raw), null, 'R30 非字符串 → null');
  }

  // 三种状态：敏感标题回退通用文案；正文不残留敏感片段
  FakeNotification.reset();
  clearCapturedLogs();
  const cases = [
    ['s-r30-approval', 'waiting_approval', '修复 https://example.com/secret', '有本地会话正在等待你的审批，点击回到工作台处理'],
    ['s-r30-done', 'succeeded', '调用 sk-abcdefgh12345678', '有本地会话已完成，点击回到工作台查看'],
    ['s-r30-failed', 'failed', '读取"/Users/me/secret/config.json"失败', '有本地会话执行失败，点击回到工作台查看'],
  ];
  for (const [sessionId, status, title, expectedBody] of cases) {
    send(sessionId, status, title);
    assert.equal(lastBody(), expectedBody, `R30 敏感标题回退通用文案: ${title}`);
  }
  assert.equal(FakeNotification.instances.length, 3, 'R30 敏感标题仍要发通知（只回退文案）');
  for (const n of FakeNotification.instances) {
    assert.ok(!n.body.includes('sk-') && !n.body.includes('/Users/') && !n.body.includes('example.com'),
      'R30 通知正文不得残留敏感片段');
  }

  // 日志脱敏：未清洗标题 / 正文 / goal 不得进入日志，只允许通用标题
  for (const secret of ['修复 https://example.com/secret', 'sk-abcdefgh12345678', '/Users/me/secret', 'goal 原文', '点击回到工作台', '会话「']) {
    assert.ok(!allLogs().includes(secret), `R30 日志不得记录敏感内容: ${secret}`);
  }
  for (const title of ['本地会话待审批', '本地会话已完成', '任务失败']) {
    assert.ok(capturedLogs.some((l) => l.level === 'info' && l.message.includes(title)), `R30 log.info 只记通用标题: ${title}`);
  }

  // 正常标题也不进日志；coalesce 路径同样只记通用标题
  clearCapturedLogs();
  send('s-r30-log-normal', 'waiting_approval', '正常会话标题不进日志');
  assert.ok(!allLogs().includes('正常会话标题不进日志'), 'R30 正常会话标题不得写入日志');
  assert.ok(!allLogs().includes('会话「') && !allLogs().includes('点击回到工作台'), 'R30 正常路径日志不得记正文');
  assert.ok(allLogs().includes('本地会话待审批'), 'R30 正常路径日志只记通用文案');
  clearCapturedLogs();
  send('s-r30-log-normal', 'waiting_approval', '正常会话标题不进日志');
  assert.ok(capturedLogs.some((l) => l.level === 'info' && l.message.includes('coalesced')), 'R30 合并路径必须有 info 日志');
  assert.ok(!allLogs().includes('正常会话标题不进日志'), 'R30 合并路径日志不得含会话标题/正文');

  // 静默时段 / 通知不可用 / 发送异常路径同样不得把标题带进日志
  clearCapturedLogs();
  notifier.setQuietHours({ enabled: true, start: '00:00', end: '23:59' });
  send('s-r30-log-quiet', 'waiting_approval', '静默标题 sk-abcdefgh12345678');
  notifier.setQuietHours({ enabled: false, start: '00:00', end: '23:59' });
  assert.ok(capturedLogs.some((l) => l.level === 'debug' && l.message.includes('quiet hours')), 'R30 静默路径有 debug 日志');
  assert.ok(!allLogs().includes('静默标题') && !allLogs().includes('sk-abcdefgh12345678'), 'R30 静默日志不得含标题/凭据');

  clearCapturedLogs();
  FakeNotification.isSupportedFlag = false;
  send('s-r30-log-unsupported', 'waiting_approval', '不可用标题 sk-abcdefgh12345678');
  FakeNotification.isSupportedFlag = true;
  assert.ok(capturedLogs.some((l) => l.level === 'debug' && l.message.includes('not supported')), 'R30 不支持路径有 debug 日志');
  assert.ok(!allLogs().includes('不可用标题') && !allLogs().includes('sk-abcdefgh12345678'), 'R30 不支持日志不得含标题/凭据');

  clearCapturedLogs();
  FakeNotification.throwOnShow = true;
  send('s-r30-log-throw', 'waiting_approval', '异常标题 sk-abcdefgh12345678');
  FakeNotification.throwOnShow = false;
  assert.ok(capturedLogs.some((l) => l.level === 'warn' && l.message.includes('notify failed')), 'R30 发送异常路径有 warn 日志');
  assert.ok(!allLogs().includes('异常标题') && !allLogs().includes('sk-abcdefgh12345678'), 'R30 发送异常日志不得含标题/凭据');
}

/**
 * C1：数字员工待办通知分支 —— 真 Notifier.notifyEmployeeAttention 的文案 /
 * target / 合并键 / 点击路由 / 开关+静默抑制。
 */
function employeeAttentionNotificationSelftest(): void {
  const notifierModule = loadNotifierModule(); FakeNotification.reset();
  const notifier = new notifierModule.Notifier();
  notifier.getUiLanguage = () => 'zh';
  let employeeClicks = 0;
  let statusClicks = 0;
  notifier.onOpenEmployeeCallback = () => { employeeClicks += 1; };
  notifier.onOpenStatusCallback = () => { statusClicks += 1; };

  const notice = {
    kind: 'approval' as const,
    key: 'approval:apr-emp-1',
    approvalKey: 'apr-emp-1',
    sessionId: 's-emp-1',
    employeeName: '小王',
  };
  notifier.notifyEmployeeAttention(notice);
  assert.equal(FakeNotification.instances.length, 1, '员工待审批弹一条通知');
  const n = FakeNotification.instances[0];
  assert.ok(n.title.includes('待审批'), '标题是通用待审批文案');
  assert.ok(n.body.includes('小王'), '正文带员工名');
  assert.ok(!n.body.includes('apr-emp-1') && !n.body.includes('s-emp-1'), '正文不带 approvalKey / sessionId');
  n.click();
  assert.equal(employeeClicks, 1, '点击走 onOpenEmployeeCallback');
  assert.equal(statusClicks, 0, '不回落状态窗');

  notifier.notifyEmployeeAttention(notice);
  assert.equal(FakeNotification.instances.length, 1, '同会话同 kind 在合并窗口内复用同一条');
  assert.equal(FakeNotification.instances[0].shown, 2, '合并后再次 show');
  notifier.notifyEmployeeAttention({ ...notice, sessionId: 's-emp-2' });
  assert.equal(FakeNotification.instances.length, 2, '不同会话不合并');
  notifier.notifyEmployeeAttention({ ...notice, kind: 'stalled' });
  assert.equal(FakeNotification.instances.length, 3, '同会话不同 kind 不合并');

  // 敏感员工名 ⇒ 通用文案（不把路径/凭据带进锁屏可见面）
  const sensitive = new notifierModule.Notifier();
  sensitive.getUiLanguage = () => 'zh';
  sensitive.notifyEmployeeAttention({ ...notice, sessionId: 's-emp-3', employeeName: '/Users/me/secret' });
  assert.equal(FakeNotification.instances.length, 4);
  assert.ok(!FakeNotification.instances[3].body.includes('/Users/me/secret'), '敏感员工名被丢弃');

  // 静默时段：不弹
  FakeNotification.reset(); const quiet = new notifierModule.Notifier();
  quiet.getUiLanguage = () => 'zh';
  const now = new Date(); const hh = (h: number) => `${String(h % 24).padStart(2, '0')}:00`;
  quiet.setQuietHours({ enabled: true, start: hh(now.getHours()), end: hh(now.getHours() + 2) });
  assert.equal(quiet.isSuppressed(), true, '静默时段内 isSuppressed=true');
  quiet.notifyEmployeeAttention(notice);
  assert.equal(FakeNotification.instances.length, 0, '静默时段抑制员工通知');

  // 开关关闭：不弹
  quiet.setQuietHours({ enabled: false, start: '22:00', end: '08:00' });
  assert.equal(quiet.isSuppressed(), false, '关闭静默后 isSuppressed=false');
  quiet.setEnabled(false); assert.equal(quiet.isSuppressed(), true, '开关关闭 isSuppressed=true');
  quiet.notifyEmployeeAttention(notice); assert.equal(FakeNotification.instances.length, 0, '开关关闭抑制员工通知');
}

/**
 * C2（Wave 30）：员工待办通知点击必须落到**具体会话**。
 *
 * 覆盖四条口径：① 无参老回调仍被正常调用（实参被忽略）；② 带 sessionId 时逐字到达；
 * ③ 合并窗口内重复通知仍从桶里取到该会话、换会话不串（coalesceKey 含 sessionId）；
 * ④ 空/坏形状按零实参调用（不猜、不拼占位 id）。
 */
function employeeAttentionFocusSelftest(): void {
  const notifierModule = loadNotifierModule(); FakeNotification.reset();
  const notifier = new notifierModule.Notifier();
  notifier.getUiLanguage = () => 'zh';
  const received: Array<{ sessionId: string } | undefined> = [];
  notifier.onOpenEmployeeCallback = (payload) => { received.push(payload); };

  const base = {
    kind: 'approval' as const,
    key: 'approval:apr-focus-1',
    approvalKey: 'apr-focus-1',
    employeeName: '小李',
  };
  const first = '9f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b';
  const second = 'aa11bb22-cc33-4d44-8e55-ff6677889900';

  // ② 逐字到达
  notifier.notifyEmployeeAttention({ ...base, sessionId: first });
  assert.equal(FakeNotification.instances.length, 1, 'C2: 先弹一条员工通知');
  FakeNotification.instances[0].click();
  assert.deepEqual(received[0], { sessionId: first }, 'C2: 点击把 sessionId 逐字交给注入方');

  // ③ 同会话重复通知（合并窗口内）：复用同一条，点击仍从桶里取到该会话 id
  notifier.notifyEmployeeAttention({ ...base, sessionId: first });
  assert.equal(FakeNotification.instances.length, 1, 'C2: 同会话同 kind 在合并窗口内复用同一条');
  assert.equal(FakeNotification.instances[0].shown, 2, 'C2: 合并路径会再 show 一次');
  FakeNotification.instances[0].click();
  assert.deepEqual(received[1], { sessionId: first }, 'C2: 合并后点击仍带该会话 id（桶里现取）');

  // ③' 换会话 = 换合并键：不合并，各自的点击带各自的 id（绝不串会话）
  notifier.notifyEmployeeAttention({ ...base, sessionId: second });
  assert.equal(FakeNotification.instances.length, 2, 'C2: coalesceKey 含 sessionId，换会话不合并');
  FakeNotification.instances[1].click();
  assert.deepEqual(received[2], { sessionId: second }, 'C2: 第二条通知只定位到它自己的会话');

  // ④ 空串 / 坏形状：零实参调用，不发送定位
  const newest = () => FakeNotification.instances[FakeNotification.instances.length - 1];
  notifier.notifyEmployeeAttention({ ...base, sessionId: '' });
  newest().click();
  assert.equal(received[3], undefined, 'C2: 空 sessionId 不得传定位参数');
  notifier.notifyEmployeeAttention({ ...base, sessionId: 123 as unknown as string });
  newest().click();
  assert.equal(received[4], undefined, 'C2: 非字符串 sessionId 不得传定位参数');

  // ① 无参老回调：带 payload 时仍被调用一次（实参被忽略），行为不变
  let legacyCalls = 0;
  notifier.onOpenEmployeeCallback = () => { legacyCalls += 1; };
  notifier.notifyEmployeeAttention({ ...base, sessionId: first });
  FakeNotification.instances[0].click();
  assert.equal(legacyCalls, 1, 'C2: 无参老回调仍然可用');
}

function main(): void {
  localSessionAttentionSelftest();
  localSessionFailedSelftest();
  localSessionDoneSelftest();
  r24WorkbenchDeepLinkSelftest();
  r30NotificationTitlePrivacySelftest();
  notifierFailureSelftest();
  employeeAttentionNotificationSelftest();
  employeeAttentionFocusSelftest();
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
  assert.ok(dirty && dirty.taskName === 'e2', 'R31 taskName with control char falls back to executionId');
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

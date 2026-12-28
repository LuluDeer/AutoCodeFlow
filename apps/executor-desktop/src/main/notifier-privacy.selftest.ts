/**
 * R31：通知敏感闸的隐私回归自检（任务终态 taskName 正文 + 失败通知 reason）。
 * 从 notifier-rules.selftest.ts 抽出，保持单文件 ≤900 非注释行（size-cap）。
 * 用 typescript.transpileModule + require shim 加载真实 notifier.ts，
 * 仅替身 electron.Notification / logger。Run via: npm run test:main
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import ts from 'typescript';
import * as notifierRulesModule from './notifier-rules';
import * as uiLanguageModule from './ui-language';
import * as uiTextsModule from './ui-texts';
import * as employeeAttentionModule from './acf-console/employee-attention';
import { summarizeExecMeta } from './notifier-rules';

class FakeNotification {
  static isSupportedFlag = true;
  static instances: FakeNotification[] = [];
  title: string;
  body: string;
  silent: boolean;
  shown = 0;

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
  }

  on(_event: string, _cb: () => void): this {
    return this;
  }

  show(): void {
    this.shown += 1;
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
    notifyLocalSessionAttention: (payload: unknown) => void;
    startMetaPolling: (metaDir: string | null) => void;
    stopMetaPolling: () => void;
  };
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

/**
 * R31：任务终态通知 taskName 与失败通知 reason 复用 R30 同一敏感闸。
 * taskName 命中路径 / URL / token / Bearer / AKIA / 私钥 / 全角绕过 / 截断线
 * 之后敏感串 → 回落 executionId（安全值）；正常短标题原样保留。
 * failure reason 命中同一闸即整段丢弃（调用方回落通用文案）；≤80 字截断不变。
 */
async function r31TaskNameFailurePrivacySelftest(): Promise<void> {
  const notifierModule = loadNotifierModule();

  // ── taskName 纯函数面：敏感 → executionId；正常短标题不变 ──
  const rejectedTaskNames = [
    '读取 /Users/me/secret/config.json 失败',
    '查看 https://example.com/secret 的日志',
    'token=abcdef123456',
    'api_key=abcdef123456',
    'Authorization: Bearer abcdefgh12345678',
    'AKIAIOSFODNN7EXAMPLE',
    '-----BEGIN PRIVATE KEY-----',
    'ｓｋ－ａｂｃｄｅｆｇｈ１２３４５６７８',
    `${'正常标题'.repeat(12)} sk-abcdefgh12345678`,
  ];
  for (const taskName of rejectedTaskNames) {
    const event = summarizeExecMeta({ executionId: 'exec-r31-safe', taskName, status: 'failed' });
    assert.ok(event, `R31 敏感 taskName 仍产出事件: ${taskName}`);
    assert.equal(event!.taskName, 'exec-r31-safe', `R31 敏感 taskName 回落 executionId: ${taskName}`);
  }
  for (const [raw, expected] of [
    ['nightly build', 'nightly build'],
    ['修复登录页', '修复登录页'],
    ['  修复   登录  ', '修复 登录'],
  ] as const) {
    const event = summarizeExecMeta({ executionId: 'exec-r31-normal', taskName: raw, status: 'success' });
    assert.equal(event!.taskName, expected, `R31 正常 taskName 不变: ${raw}`);
  }

  // ── 真实 Notifier.scanMetaDir：读 meta → 通知正文只含安全值 ──
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-notifier-r31-'));
  try {
    FakeNotification.reset();
    clearCapturedLogs();
    const notifier = new notifierModule.Notifier();
    notifier.getUiLanguage = () => 'zh';
    notifier.startMetaPolling(tmpDir);
    const internal = notifier as unknown as {
      firstScanDone: boolean;
      scanMetaDir: () => Promise<void>;
    };
    internal.firstScanDone = true; // 跳过首扫静默，直接验证真实通知正文

    fs.writeFileSync(
      path.join(tmpDir, 'exec-r31-path.json'),
      JSON.stringify({
        executionId: 'exec-r31-path',
        taskName: '读取 /Users/me/secret/config.json 失败',
        status: 'failed',
      }),
    );
    await internal.scanMetaDir();
    assert.equal(FakeNotification.instances.length, 1, 'R31 敏感 taskName 仍要发终态通知');
    const pathNotice = FakeNotification.instances[0];
    assert.ok(pathNotice.body.startsWith('exec-r31-path'), 'R31 敏感 taskName 正文回落 executionId');
    assert.ok(
      !pathNotice.body.includes('/Users/') && !pathNotice.body.includes('config.json'),
      'R31 终态正文不得残留路径',
    );
    assert.ok(!capturedLogs.some((l) => l.message.includes('/Users/')), 'R31 日志不得含敏感 taskName');

    fs.writeFileSync(
      path.join(tmpDir, 'exec-r31-ok.json'),
      JSON.stringify({ executionId: 'exec-r31-ok', taskName: 'nightly build', status: 'success' }),
    );
    await internal.scanMetaDir();
    assert.equal(FakeNotification.instances.length, 2, 'R31 正常 taskName 仍发终态通知');
    assert.equal(FakeNotification.instances[1].body, 'nightly build', 'R31 正常短标题正文不变');
    notifier.stopMetaPolling();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // ── failure reason 复用同一敏感闸（含 NFKC）──
  const reasonOf = notifierModule.localSessionFailureReason;
  for (const reason of [
    'Bearer abcdefgh12345678',
    'Authorization: Bearer opaque-token',
    'AKIAIOSFODNN7EXAMPLE',
    '-----BEGIN PRIVATE KEY-----',
    '读取 /Users/me/secret/config.json 失败',
    '查看 https://example.com/secret 失败',
    'token=abcdef123456',
    'Ｂｅａｒｅｒ abcdefgh12345678',
    'x'.repeat(200),
  ]) {
    assert.equal(reasonOf(reason), null, `R31 敏感失败原因必须整段丢弃: ${reason}`);
  }
  assert.equal(reasonOf('模型连接超时（第 3 次重试）'), '模型连接超时（第 3 次重试）', 'R31 普通原因保留');
  const longReason = reasonOf('失败'.repeat(100));
  assert.ok(
    longReason !== null && longReason.length <= 80 && longReason.endsWith('…'),
    'R31 非敏感长原因仍截断 ≤80 字',
  );

  // ── 会话标题走同一道闸：敏感标题回退通用文案；通知 title 恒为静态文案 ──
  FakeNotification.reset();
  const titleNotifier = new notifierModule.Notifier();
  titleNotifier.getUiLanguage = () => 'zh';
  const sensitiveTitles = [
    '/Users/me/secret/plan.md',
    'https://example.com/private?api_key=abcdef123456',
    'Authorization: Bearer abcdefgh12345678',
  ];
  const statuses = ['waiting_approval', 'succeeded', 'failed'] as const;
  statuses.forEach((status, index) => {
    titleNotifier.notifyLocalSessionAttention({
      sessionId: `s-title-${status}`,
      status,
      title: sensitiveTitles[index],
      goal: '...',
    });
  });
  assert.equal(FakeNotification.instances.length, 3, 'R31 敏感标题仍要发通知');
  for (const [index, notice] of FakeNotification.instances.entries()) {
    assert.equal(notice.title, uiTextsModule.uiText('zh', `notify.${[
      'localApproval', 'localDone', 'localFailed',
    ][index]}.title`), 'R31 通知 title 必须是静态文案');
    for (const leak of ['/Users/', 'example.com', 'abcdef123456', 'Bearer']) {
      assert.equal(notice.title.includes(leak), false, `R31 title 不得含敏感标题 ${leak}`);
      assert.equal(notice.body.includes(leak), false, `R31 body 不得含敏感标题 ${leak}`);
    }
  }
  assert.equal(
    FakeNotification.instances[0].body,
    uiTextsModule.uiText('zh', 'notify.localApproval.bodyGeneric'),
    'R31 敏感标题待审批通知回退通用文案',
  );
  assert.equal(
    FakeNotification.instances[1].body,
    uiTextsModule.uiText('zh', 'notify.localDone.bodyGeneric'),
    'R31 敏感标题完成通知回退通用文案',
  );

  // ── 真实 Notifier：失败通知正文命中敏感原因 → 回落安全通用文案 ──
  FakeNotification.reset();
  const notifier = new notifierModule.Notifier();
  notifier.getUiLanguage = () => 'zh';
  notifier.notifyLocalSessionAttention({
    sessionId: 's-r31-failed',
    status: 'failed',
    title: '修复登录页',
    goal: '...',
    error: 'Authorization: Bearer abcdefgh12345678',
  });
  assert.equal(FakeNotification.instances.length, 1, 'R31 敏感原因仍要发失败通知');
  const failed = FakeNotification.instances[0];
  assert.equal(
    failed.body,
    '会话「修复登录页」执行失败，点击回到工作台查看',
    'R31 敏感原因回落 title-only 安全文案',
  );
  assert.ok(
    !failed.body.includes('Bearer') && !failed.body.includes('abcdefgh12345678'),
    'R31 失败正文不得残留凭据',
  );

  notifier.notifyLocalSessionAttention({
    sessionId: 's-r31-failed-2',
    status: 'failed',
    title: '修复登录页',
    goal: '...',
    error: '-----BEGIN PRIVATE KEY-----',
  });
  assert.ok(!FakeNotification.instances[1].body.includes('PRIVATE KEY'), 'R31 私钥头不得进失败正文');
}


async function main(): Promise<void> {
  await r31TaskNameFailurePrivacySelftest();
  console.log('notifier-privacy selftest: all assertions passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

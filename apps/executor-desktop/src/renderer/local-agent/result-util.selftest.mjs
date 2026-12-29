/**
 * 结果可用性自检：不跑 vite/tsc/e2e。
 * 用 typescript.transpileModule 真执行本次新增纯函数/桥封装/IPC 纯函数，
 * 断言复制文本、Markdown 报告结构与脱敏、改动筛选集合、越界路径 fail-closed。
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readFileSync } from 'node:fs';

const here = resolveDir(import.meta.dirname);
function resolveDir(p) { return path.resolve(p); }
const read = (rel) => readFileSync(path.resolve(here, rel), 'utf8');
const ts = (await import('typescript')).default;

let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };

function loadTs(rel, deps = {}) {
  const file = path.resolve(here, rel);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`result-util selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let locale = 'zh';
const i18nStub = { resolveRendererLocale: () => locale, getRendererLocale: () => locale };
const followTexts = loadTs('followup-texts.ts', { '../i18n': i18nStub });
const textsResult = loadTs('texts-result.ts', { '../i18n': i18nStub });
const vm = loadTs('view-model.ts', {
  './types': { RELAY_MODEL_ID: '__relay__' },
  './context-budget': loadTs('context-budget.ts', {}),
  './followup-texts': followTexts,
});
const api = loadTs('api.ts', {
  '../ipc-error': { ipcErrorMessage: (e) => (e instanceof Error ? e.message : String(e ?? '')) },
  './types': { RELAY_MODEL_ID: '__relay__' },
  './view-model': vm,
  './workspace-dir-api': {},
});

try {
  // ① 文案 zh/en 成对
  {
    const src = read('texts-result.ts');
    const keys = (name) => {
      const block = src.match(new RegExp(`const ${name}: Record<ResultTextKey, string> = \\{([\\s\\S]*?)\\n\\};`));
      ok(!!block, `${name} 文案表存在`);
      return [...block[1].matchAll(/'([^']+)'\s*:/g)].map((m) => m[1]).sort();
    };
    eq(keys('ZH'), keys('EN'), 'ZH/EN 键集逐项一致');
    eq(textsResult.tResult('result.copy.button'), '复制结论', 'zh 文案');
    locale = 'en';
    eq(textsResult.tResult('result.files.changed'), 'Changed this run', 'en 文案');
    locale = 'zh';
  }

  // ② 一键复制正文：summary + detail + 产物清单 + 错误码
  const conclusion = {
    seq: 9,
    kind: 'assistant',
    summary: '已完成：生成离线报告',
    timestamp: '2026-01-02T03:04:05.000Z',
    detail: '错误：E_CODE_REDACTED；已创建/修改 2 个文件：src/a.ts、docs/b.md；试跑 1 轮通过，验收通过。',
  };
  const copied = vm.conclusionCopyText(conclusion);
  ok(/结论：已完成：生成离线报告/.test(copied), '复制文本含 summary');
  ok(/详情：/.test(copied) && /验收通过/.test(copied), '复制文本含 detail');
  ok(/src\/a\.ts/.test(copied) && /docs\/b\.md/.test(copied), '复制文本含产物清单');
  ok(/错误码\/原因：E_CODE_REDACTED/.test(copied), '复制文本含错误码（若有）');
  eq(vm.conclusionCopyText({ ...conclusion, detail: '已创建/修改 1 个文件：src/a.ts；验收通过。' }).includes('错误码'), false,
    '成功结论不伪造错误码');

  // ③ Markdown 报告：结构完整 + 脱敏 + usage/cost + diff + 审批
  const session = {
    id: 's1', title: '报告夹具', goal: '做一份离线报告', workspaceRoot: '/tmp/secret-workspace',
    status: 'failed', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
    model: 'local-model', error: 'E_FALLBACK',
    steps: [
      { seq: 1, kind: 'user', summary: '用户目标', timestamp: '2026-01-01T00:00:01.000Z' },
      {
        seq: 2, kind: 'tool', summary: '写入文件', timestamp: '2026-01-01T00:00:02.000Z',
        toolName: 'local.edit',
        usage: { promptTokens: 10, completionTokens: 3, totalTokens: 13, costUsd: 0.01 },
        toolPart: { tool: 'local.edit', status: 'ok', change: { path: 'src/a.ts', before: 'OLD', after: 'NEW' } },
        detail: 'token=sk-abcdefghijklmnop; apiKey=sk-abcdefghijklmnop; 路径 /home/me/secret/x.ts',
      },
      conclusion,
    ],
    approvals: [{ key: 'ap-1', title: '执行试跑', detail: '用户批准', createdAt: '2026-01-01T00:00:03.000Z', status: 'granted' }],
  };
  const report = vm.buildMarkdownReport(session, '2026-01-03T00:00:00.000Z');
  for (const section of ['# 本地 Agent 会话报告', '## 基本信息', '## 结论', '## 步骤时间线', '## 审批', '## 改动 diff', '## 产物清单', '## 错误码 / 原因']) {
    ok(report.includes(section), `报告含章节 ${section}`);
  }
  ok(report.includes('做一份离线报告') && report.includes('local-model'), '报告含目标/模型');
  ok(report.includes('2026-01-01T00:00:00.000Z') && report.includes('2026-01-02T00:00:00.000Z'), '报告含创建/更新时间');
  ok(report.includes('10/3/13') && report.includes('$0.01'), '报告含 usage 与 cost');
  ok(report.includes('ap-1') && report.includes('用户批准'), '报告含审批');
  ok(report.includes('src/a.ts') && report.includes('OLD') && report.includes('NEW'), '报告含改动 diff');
  ok(report.includes('docs/b.md'), '报告含产物清单');
  ok(report.includes('E_CODE_REDACTED'), '报告含错误码');
  ok(!report.includes('sk-abcdefghijklmnop') && !report.includes('/tmp/secret-workspace') && !report.includes('/home/me/secret'),
    '报告不含 apiKey/token/绝对路径（只保留目录名）');
  ok(report.includes('[redacted]') && report.includes('[path]'), '脱敏标记诚实可见');

  // ②-2 R30 i18n：followup-texts zh/en 成对 + view-model 复制/导出/排队提示跟随 locale
  {
    const zh = followTexts.FOLLOWUP_TEXTS_ZH;
    const en = followTexts.FOLLOWUP_TEXTS_EN;
    eq(Object.keys(en).sort(), Object.keys(zh).sort(), 'followup-texts zh/en 键集成对');
    for (const key of Object.keys(zh)) {
      ok(typeof zh[key] === 'string' && zh[key].length > 0, `zh ${key} 非空`);
      ok(typeof en[key] === 'string' && en[key].length > 0, `en ${key} 非空`);
    }
    eq(followTexts.tFollowForLocale('zh', 'followup.resume.position', 3), '待恢复（第 3 位）', 'zh 占位符插值');
    eq(followTexts.tFollowForLocale('en', 'followup.resume.position', 3), 'Waiting to resume (position 3)', 'en 占位符插值');
    ok(!followTexts.tFollowForLocale('en', 'followup.resume.position', 3).includes('{0}'), 'en 插值不留占位符');
  }
  {
    locale = 'en';
    const copiedEn = vm.conclusionCopyText(conclusion);
    ok(copiedEn.includes('Conclusion: 已完成：生成离线报告'), 'en 复制文本含英文结论标签');
    ok(copiedEn.includes('Details: ') && copiedEn.includes('验收通过'), 'en 复制文本含英文详情标签');
    ok(copiedEn.includes('Artifacts: ') && copiedEn.includes('- src/a.ts'), 'en 复制文本含英文产物标签');
    ok(copiedEn.includes('Error code / cause: E_CODE_REDACTED'), 'en 复制文本含英文错误标签');
    ok(!/结论：|详情：|产物清单：|错误码\/原因：/.test(copiedEn), 'en 复制文本不残留中文标签');
    const reportEn = vm.buildMarkdownReport(session, '2026-01-03T00:00:00.000Z');
    for (const section of ['# Local Agent Session Report', '## Basic information', '## Conclusion', '## Step timeline', '## Approvals', '## Changes (diff)', '## Artifacts', '## Error code / cause']) {
      ok(reportEn.includes(section), `en 报告含章节 ${section}`);
    }
    ok(reportEn.includes('- Goal: 做一份离线报告') && reportEn.includes('- Model: local-model'), 'en 报告含英文目标/模型标签');
    ok(reportEn.includes('| # | Time | Type | Summary | Tokens (P/C/T) · Cost |'), 'en 报告表头');
    ok(!/## 基本信息|## 结论|## 步骤时间线|## 审批|## 产物清单|## 错误码 \/ 原因|本地 Agent 会话报告/.test(reportEn), 'en 报告不残留中文标题');
    ok(reportEn.includes('[redacted]') && reportEn.includes('[path]'), 'en 报告仍脱敏');
    eq(vm.resumeQueueHint({ status: 'queued', resumeQueuePosition: 2, resumeQueueTotal: 5 }).text,
      'Waiting to resume (position 2)', 'en 排队提示');
    eq(vm.resumeQueueHint({ status: 'queued' }).text, 'Waiting to resume', 'en 无位置排队提示');
    eq(vm.failureCardOf({ status: 'failed', error: '', steps: [] }).hint, 'Unknown error', 'en 失败兜底');
    locale = 'zh';
    eq(vm.resumeQueueHint({ status: 'queued', resumeQueuePosition: 2, resumeQueueTotal: 5 }).text,
      '待恢复（第 2 位）', 'zh 排队提示逐字不变');
    eq(vm.resumeQueueHint({ status: 'queued' }).text, '待恢复', 'zh 无位置排队提示逐字不变');
    eq(vm.resumeQueueHint({ status: 'idle' }), null, '非 queued 不出排队提示');
    eq(vm.failureCardOf({ status: 'failed', error: '', steps: [] }).hint, '未知错误', 'zh 失败兜底逐字不变');
  }

  // ④ 改动集：change.path + 结构化 writtenFiles + 结论 detail（preload 未投影 writtenFiles 时的兼容口径）
  const steps = [
    { seq: 1, kind: 'tool', summary: 'edit', timestamp: 't', toolPart: { tool: 'local.edit', status: 'ok', change: { path: 'src/a.ts', before: 'A', after: 'B' } } },
    { seq: 2, kind: 'tool', summary: 'dup', timestamp: 't', toolPart: { tool: 'local.edit', status: 'ok', change: { path: 'src/a.ts', before: 'A', after: 'C' } }, writtenFiles: ['docs/structured.md'] },
    { seq: 3, kind: 'user', summary: 'no change', timestamp: 't' },
    { seq: 4, kind: 'file', summary: 'unsafe', timestamp: 't', writtenFiles: ['/etc/passwd', '../escape.ts', '[path]'] },
  ];
  eq(vm.changedPathsOf(steps), ['src/a.ts', 'docs/structured.md'], '改动集正确去重且拒绝不安全路径');
  eq(vm.changedPathsOf([...steps, conclusion]), ['src/a.ts', 'docs/structured.md', 'docs/b.md'],
    '结论 detail 的产物清单进入改动集（去重、拒绝绝对路径）');
  eq(vm.changedPathsOf([...steps, { ...conclusion, writtenFiles: ['docs/structured.md', 'docs/b.md'] }]),
    ['src/a.ts', 'docs/structured.md', 'docs/b.md'], '结论 step 结构化 writtenFiles 与 detail 同口径');
  eq(vm.conclusionFileList(conclusion.detail), ['src/a.ts', 'docs/b.md'], '结论文案产物抽取正确');

  // ⑤ 桥封装：复制/打开目录/导出
  {
    delete globalThis.window;
    delete globalThis.electronAPI;
    eq(api.hasClipboardBridge(), false, '无 window 时复制桥不可用');
    eq((await api.copyConclusionText(copied)).ok, false, '复制桥缺失不发 IPC');
    eq(api.hasRevealBridge(), false, '无 window 时打开目录桥不可用');
    eq((await api.revealWorkspacePath({ sessionId: 's1', relPath: 'src/a.ts' })).ok, false, '打开目录桥缺失不发 IPC');
    const clipboardCalls = [];
    const revealCalls = [];
    globalThis.electronAPI = {
      writeClipboardText: async (text) => { clipboardCalls.push(text); return { ok: true }; },
      revealWorkspacePath: async (input) => { revealCalls.push(input); return { ok: true, data: { ok: true } }; },
    };
    globalThis.window = { electronAPI: globalThis.electronAPI };
    eq(api.hasClipboardBridge(), true, '复制桥存在时可用');
    eq((await api.copyConclusionText(copied)).ok, true, '复制成功归一');
    eq(clipboardCalls[0], copied, '复制正文原样过桥（仅受 1MiB 上限）');
    eq((await api.revealWorkspacePath({ sessionId: 's1', relPath: 'src/a.ts' })).ok, true, '打开目录成功归一');
    eq(revealCalls[0], { sessionId: 's1', relPath: 'src/a.ts' }, '只传 sessionId+相对路径');
    globalThis.electronAPI.revealWorkspacePath = async () => ({ ok: true, data: { ok: false, error: 'outside_workspace' } });
    eq((await api.revealWorkspacePath({ sessionId: 's1', relPath: '../x' })).error, 'outside_workspace', '越界错误码上屏');
    delete globalThis.window;
    delete globalThis.electronAPI;
  }
  {
    const downloads = [];
    // 保存真全局再替换：Node 26 的 undici/fetch 依赖原生 Blob，后续 selftest 还要用。
    const savedBlob = globalThis.Blob;
    const savedUrl = globalThis.URL;
    globalThis.Blob = class { constructor(parts, opts) { this.parts = parts; this.opts = opts; } };
    globalThis.URL = { createObjectURL: () => 'blob:fixture', revokeObjectURL: () => {} };
    globalThis.document = {
      createElement: () => ({ setAttribute() {}, click() {}, remove() {}, style: {} }),
      body: { appendChild: (a) => downloads.push(a) },
    };
    const result = api.exportMarkdown(session, report, new Date('2026-01-03T00:00:00.000Z'));
    eq(result.ok, true, 'Blob 下载成功');
    ok(result.filename.endsWith('.md') && result.filename.includes('2026-01-03'), '报告文件名正确');
    eq(downloads.length, 1, '只下载一次');
    eq(downloads[0].download, result.filename, '下载名与返回名一致');
    delete globalThis.document;
    if (savedBlob === undefined) delete globalThis.Blob; else globalThis.Blob = savedBlob;
    if (savedUrl === undefined) delete globalThis.URL; else globalThis.URL = savedUrl;
  }

  // ⑥ 主进程 containment + R33 信任闸：合法路径通过；绝对/穿越/符号链接/越界拒绝；
  //    未登记 root / 伪造 session 被拒；reveal 只走 showItemInFolder（不再 openPath）。
  {
    const handlers = {};
    const shown = [];
    const opened = [];
    const electronStub = {
      __esModule: true,
      app: { once: () => {}, getPath: () => '/tmp', on: () => {} },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; }, on: () => {}, once: () => {}, removeListener: () => {}, removeAllListeners: () => {} },
      BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
      shell: {
        openPath: async (p) => { opened.push(p); return ''; },
        showItemInFolder: (p) => { shown.push(p); },
      },
    };
    // R33：ipc.ts 现直接依赖真实的 workspace-open-external / workspace-root-policy；
    // 这些是纯 Node 模块，用 loadTs 真加载（不用假桩把信任闸/containment 测成假的）。
    const pathDomain = loadTs('../../main/path-domain.ts', { fs, path });
    const pathSafety = loadTs('../../main/path-safety.ts', { fs, path });
    const policy = loadTs('../../main/local-agent/workspace-root-policy.ts', {
      'node:fs': fs, 'node:os': os, 'node:path': path,
    });
    const workspaceOpenExternal = loadTs('../../main/local-agent/workspace-open-external.ts', {
      'node:fs': fs,
      'node:path': path,
      '../path-domain': pathDomain,
      '../path-safety': pathSafety,
      './workspace-root-policy': policy,
    });
    const ipc = loadTs('../../main/local-agent/ipc.ts', {
      'node:fs': fs,
      'node:path': path,
      electron: electronStub,
      '../logger': { __esModule: true, default: { warn() {} } },
      './service': { localAgentService: { getSession: async () => ({ workspaceRoot: globalThis.__revealRoot ?? 'PLACEHOLDER' }), subscribe() {} } },
      './revert': {
        revertFileFromIpc: async () => ({ ok: false, error: 'invalid_input' }),
        rewindToCheckpointFromIpc: async () => ({ ok: false, failed: [] }),
      },
      './connection': { connectionService: () => ({}) },
      './workspace': { listWorkspaceFiles: () => [], listWorkspaceDir: () => ({}), readWorkspaceFile: () => ({}), readWorkspaceGitDiff: () => ({}), readWorkspaceGitStatus: () => ({}), withGitWriteEnabled: (fn) => fn?.() },
      './git-write': { GitWriteError: class GitWriteError extends Error {}, gitWriteFromIpc: async () => ({ ok: false, error: 'stub' }) },
      // R33：可信 root 来源走真实 policy 模块；recent 列表由本桩提供（仅本用例的测试 root）。
      '../config-store': {
        ConfigStore: class {
          static configFilePath() { return '/tmp/config.json'; }
          getRecentWorkspaces() { return globalThis.__trustedRevealRoots ?? []; }
        },
      },
      './settings-resources': { createSettingsResourcesService: () => ({}), decodeWorkspaceTarget: () => null, isSettingsResourceKind: () => false },
      './skill-guidance': { setSkillGuidanceProvider: () => {} },
      './terminal-pty': {
        activeTerminalCount: () => 0,
        createTerminalSession: () => ({}),
        disposeAllTerminals: () => {},
        getTerminalBlocks: () => [],
        getLastFailedTerminalBlock: () => null,
        killTerminal: () => {},
        onTerminalData: () => {},
        resizeTerminal: () => {},
        writeTerminal: () => {},
      },
      './job-registry': {
        LocalJobRegistryError: class LocalJobRegistryError extends Error {
          constructor(code, message) { super(message); this.code = code; }
        },
        getDefaultLocalJobRegistry: () => ({
          onJobChanged: () => () => {},
          disposeAll: () => ({ stoppedCount: 0 }),
          listJobs: () => [],
          getJobStatus: () => null,
          startJob: () => ({}),
          readJobOutput: () => ({}),
          stopJob: () => ({}),
        }),
      },
      './local-browser-bridge': {
        createLocalBrowserBridge: () => ({
          validateUrl: () => ({ ok: false, errorCode: 'invalid_url', reason: 'stub' }),
          getAllowlist: () => [],
          setAllowlist: () => [],
          captureSnapshot: async () => ({ ok: false, errorCode: 'fetch_failed', error: 'stub' }),
          getLatestSnapshot: () => null,
        }),
        formatBrowserErrorsForAgentPrompt: () => '',
      },
      './local-hooks-engine': {
        LOCAL_HOOK_EVENTS: ['PreToolUse', 'PostToolUse', 'OnSessionStop'],
        inspectWorkspaceHooksAndMcp: () => ({
          hooks: { workspaceRoot: '', configPath: '.acf/hooks.json', status: 'missing', version: 1, sizeBytes: 0, rules: [], issues: [], loadedAt: '' },
          mcp: { workspaceRoot: '', sourcePath: null, status: 'missing', sizeBytes: 0, servers: [], issues: [], inspectedAt: '' },
        }),
        dryRunWorkspaceHooks: () => ({
          event: 'PreToolUse',
          toolName: '',
          decision: 'allow',
          matchedRules: [],
          notices: [],
          redactionCount: 0,
          appliedRedactionRuleIds: [],
        }),
      },
      './local-plan-exit': {
        LocalPlanScopeError: class LocalPlanScopeError extends Error {
          constructor(code, message) { super(message); this.code = code; }
        },
      },
      './terminal-session-id': { parseTerminalSessionId: () => null },
      './workspace-file-watcher': { WORKSPACE_FILE_CHANGE_CHANNEL: 'workspace-file-change', WorkspaceFileWatcher: class { close() {} } },
      './types': { SESSION_PERMISSION_MODES: [] },
      './workspace-root-policy': policy,
      './workspace-open-external': workspaceOpenExternal,
      './provider': { probeLocalProviders: async () => ({ candidates: [], failures: [] }) },
      // R31：ipc.ts 新增的 r31-ipc 注册面；本用例只驱动 revealWorkspacePath，按 no-op 桩注入。
      './r31-ipc': { registerR31IpcHandlers: () => {} },
      // Wave 42 DESK-2 / DESK-4：lead 收口在 ipc.ts 接入的 Git checkpoint 与混合模型 IPC 注册面。
      // 本用例只驱动 revealWorkspacePath，按 no-op 桩注入即可。
      './git-checkpoint-ipc': { registerGitCheckpointIpc: () => {} },
      './hybrid-models-ipc': { registerHybridModelsIpc: () => {} },
      // R5：ipc.ts 的待审批通知判定（纯函数，反向依赖 notifier 单例由 index.ts 注入）。
      // 本用例只驱动 revealWorkspacePath，不经过通知路径，按纯函数桩注入即可。
      '../notifier': { shouldEmitLocalSessionAttention: () => false },
    });
    // 主进程注册面强制要求传入 sender 闸产物（GuardedIpcMain）；本用例只驱动
    // handler 的路径 containment，故传入 electron 桩的 ipcMain 记录 handler。
    ipc.registerLocalAgentIpcHandlers(electronStub.ipcMain);
    const root = mkdtempSync(path.join(tmpdir(), 'result-util-'));
    try {
      mkdirSync(path.join(root, 'src'));
      writeFileSync(path.join(root, 'src', 'a.txt'), 'fixture');
      writeFileSync(path.join(root, 'outside.txt'), 'outside');
      writeFileSync(path.join(tmpdir(), 'result-util-outside.txt'), 'outside');
      // Windows 非开发者模式/无管理员权限时 symlink 创建抛 EPERM——环境限制而非
      // 实现缺陷：跳过符号链接逃逸子例并显式声明（Linux CI 仍真测该子例）。
      let symlinkCase = true;
      try {
        symlinkSync(path.join(tmpdir(), 'result-util-outside.txt'), path.join(root, 'src', 'link.txt'));
      } catch (err) {
        if (err.code !== 'EPERM' && err.code !== 'EACCES' && err.code !== 'ENOSYS') throw err;
        symlinkCase = false;
        console.log('result-util selftest: 跳过 symlink 逃逸子例（本机无创建符号链接权限；Linux CI 仍真测）');
      }
      const legal = ipc.resolveRevealTarget(root, 'src/a.txt');
      eq(legal.ok, true, '工作区内相对路径通过');
      eq(legal.dir, path.join(root, 'src'), '打开目标为所在目录');
      for (const bad of ['/etc/passwd', '../outside.txt', 'src/../../x', ...(symlinkCase ? ['src/link.txt'] : []), 'C:\\Windows\\win.ini', 'src/.hidden']) {
        const rejected = ipc.resolveRevealTarget(root, bad);
        eq(rejected.ok, false, `拒绝越界/不安全路径 ${bad}`);
        ok(typeof rejected.error === 'string' && rejected.error.length > 0, `拒绝原因可见 ${bad}`);
      }
      mkdirSync(path.join(root, 'Bundle.app', 'Contents'), { recursive: true });
      writeFileSync(path.join(root, 'Bundle.app', 'Contents', 'Info.plist'), 'bundle');
      // 全链路：真实 handler → 真实信任闸 → shell.showItemInFolder → 信封
      globalThis.__revealRoot = root;
      globalThis.__trustedRevealRoots = [root];
      const handler = handlers['localAgent:revealWorkspacePath'];
      ok(typeof handler === 'function', 'revealWorkspacePath 通道已注册');
      const reply = await handler({}, { sessionId: 's1', relPath: 'src/a.txt' });
      eq(reply.ok, true, 'handler 信封成功');
      eq(reply.data, { ok: true }, 'handler 只回 ok，不回绝对路径');
      eq(shown, [path.join(root, 'src', 'a.txt')], 'showItemInFolder 收到目标文件本身');
      eq(opened, [], 'reveal 不再把目录交给 shell.openPath');
      // R33：未登记 root 的会话被拒（旧实现直接信 session.workspaceRoot）。
      globalThis.__revealRoot = path.join(root, '..', 'UNREGISTERED');
      const forged = await handler({}, { sessionId: 's1', relPath: 'src/a.txt' });
      eq(forged.data, { ok: false, error: 'invalid_session' }, '未登记 root 的伪造会话必须被拒');
      eq(shown.length, 1, '被拒时不得调用 showItemInFolder');
      globalThis.__revealRoot = root;
      // R33：Bundle.app 内目标 → 只定位 Contents 目录，不把 .app 包交给 openPath。
      const bundleReply = await handler({}, { sessionId: 's1', relPath: 'Bundle.app/Contents' });
      eq(bundleReply.data, { ok: true }, 'Bundle.app 内目标 reveal 成功');
      eq(shown[shown.length - 1], path.join(root, 'Bundle.app', 'Contents'), '只定位 Contents，不给 .app 包');
      eq(opened, [], '任何 reveal 都不得调用 shell.openPath');
      const restoreShow = electronStub.shell.showItemInFolder;
      electronStub.shell.showItemInFolder = () => { throw new Error('no such app'); };
      const failed = await handler({}, { sessionId: 's1', relPath: 'src/a.txt' });
      eq(failed.data, { ok: false, error: 'open_failed' }, '打开失败回稳定错误码');
      electronStub.shell.showItemInFolder = restoreShow;
      const escaped = await handler({}, { sessionId: 's1', relPath: '../outside.txt' });
      eq(escaped.data.error, 'invalid_relative_path', 'handler 层再次拒绝越界');
    } finally {
      rmSync(root, { recursive: true, force: true });
      delete globalThis.__revealRoot;
      delete globalThis.__trustedRevealRoots;
    }
  }

  // ⑦ UI 接线由真机 e2e 断言（复制/导出/筛选/打开目录），不再读源码字符串。
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  if (process.exitCode !== 1) console.log(`result-util selftest: ${checks} checks passed`);
}

/**
 * 工作台信息架构收敛自检：node 直接运行，逐文件内存转译 + React SSR 替身渲染。
 * 不跑全量编译，也不碰真实 IPC：所有桥以局部替身注入，只断言渲染出来的
 * data-testid / 副作用文案与入口数量。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const rendererRoot = resolve(here, '..');
const ts = (await import('typescript')).default;

const textsDiagStub = { tDiag: (key) => key };
const React = (await import('react')).default ?? (await import('react'));
const { renderToStaticMarkup } = await import('react-dom/server');

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`wb-ia selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

// 中文文案口径 + 桥替身：只提供 has*Bridge 判据需要的函数，不产生真实副作用。
Object.defineProperty(globalThis, 'navigator', {
  value: { language: 'zh-CN' }, configurable: true,
});
globalThis.window = {
  electronAPI: {
    rewindToCheckpoint: async () => ({ ok: true, scope: 'workspace', restored: 1, failed: [] }),
    revertFile: async () => ({ ok: true }),
  },
  dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
};

const textStub = (key, ...args) =>
  key.replace(/\{(\d+)\}/g, (_m, i) => String(args[Number(i)] ?? ''));
const i18nStub = { createCfgTexts: () => textStub, resolveRendererLocale: () => 'zh' };
const ctxStub = { ctxCost: () => '$0', ctxNumber: (n) => String(n ?? 0), tCtx: textStub };
const iconStub = Object.assign(() => null, { default: () => null, __esModule: true });
const apiStub = {
  hasForkBridge: () => true,
  forkSession: async () => ({}),
  filterSessionsByQuery: (sessions) => sessions,
  hasClipboardBridge: () => false,
  copyConclusionText: async () => ({ ok: false }),
};
const reactStub = { ...React, default: React };

const vm = loadTsModule(resolve(here, 'view-model.ts'), {
  './types': { RELAY_MODEL_ID: 'relay' },
});
const rewindBridge = loadTsModule(resolve(here, 'rewind-bridge.ts'));
const resultApiStub = { exportMarkdown: async () => ({ ok: true }), hasRevealBridge: () => false, revealWorkspacePath: async () => ({ ok: false }), hasClipboardBridge: () => false, copyConclusionText: async () => ({ ok: false }) };
const resultTextsStub = { tResult: (key) => key };
const textsRevert = loadTsModule(resolve(here, 'texts-revert.ts'), { '../i18n': i18nStub });
const shared = loadTsModule(resolve(here, 'components/shared.tsx'), {
  react: reactStub,
  '../../i18n': i18nStub,
  '../view-model': vm,
  '../texts': { lt: textStub },
  '../texts-context': ctxStub,
  '../texts-revert': textsRevert,
  '../rewind-bridge': rewindBridge,
  '../api': resultApiStub,
  '../texts-result': resultTextsStub,
});
const timeline = loadTsModule(resolve(here, 'components/SessionTimeline.tsx'), {
  react: reactStub,
  '../../components/Icon': iconStub,
  '../api': apiStub,
  '../../ipc-error': { ipcErrorMessage: (e) => String(e) },
  '../view-model': vm,
  './shared': shared,
  '../rewind-bridge': rewindBridge,
  '../texts': { lt: textStub },
  '../texts-diag': textsDiagStub,
  '../texts-session': { tSession: textStub },
});
const inspector = loadTsModule(resolve(here, 'components/SessionInspector.tsx'), {
  react: reactStub,
  '../view-model': vm,
  './shared': shared,
  '../texts': { lt: textStub },
  '../texts-context': ctxStub,
  '../texts-revert': textsRevert,
  '../api': resultApiStub,
  '../texts-result': resultTextsStub,
  './useWorkspaceFileContext': {
    useInjectedContextSnapshot: () => ({ files: [], totalChars: 0, lastSent: null }),
  },
});
const rail = loadTsModule(resolve(here, 'components/SessionRail.tsx'), {
  react: reactStub,
  '../../components/Icon': iconStub,
  '../api': apiStub,
  '../view-model': vm,
  '../types': { RELAY_MODEL_ID: 'relay' },
  './shared': shared,
  '../texts': { lt: textStub },
  '../texts-workspace': { tWs: (key) => key },
  '../texts-session': { tSession: textStub },
  '../texts-revert': textsRevert,
});

const step = {
  seq: 2,
  stepId: 'step-2',
  kind: 'assistant',
  summary: 'edited file',
  timestamp: '2026-11-29T10:00:00.000Z',
  toolPart: {
    tool: 'edit', status: 'ok', input: '', output: '',
    change: { path: 'src/a.ts', before: 'const a = 1;', after: 'const a = 2;' },
  },
};
const session = {
  id: 's-1', title: 'demo', goal: 'demo', workspaceRoot: '/tmp/demo',
  status: 'failed', error: '执行器重启导致中断',
  createdAt: '2026-11-29T09:00:00.000Z',
  updatedAt: '2026-11-29T10:00:00.000Z',
  model: 'local/demo', steps: [step],
  approvals: [{ key: 'a-1', title: 'approval', detail: '', createdAt: '2026-11-29T09:30:00.000Z', status: 'pending' }],
};
const noop = () => {};
const timelineProps = {
  activeSession: session,
  sessionsCount: 1,
  modelsCount: 1,
  guide: { providerDone: true, workspaceDone: true, execDone: true, goalDone: true },
  guideGoal: '',
  onGuideGoalChange: noop, onGuideAction: noop, onGuideCreate: noop,
  steps: [step], approvals: session.approvals,
  detailError: null, message: '', busy: false, actingKey: null,
  expanded: true, canSend: false, canCancel: false, selectedPaths: [],
  onToggleExpanded: noop, onRetryDetail: noop, onDecide: noop, onMessageChange: noop,
  onRemoveFile: noop, onSend: noop, onCancel: noop, onOpenConfig: noop, onRelaunch: noop,
};
const inspectorProps = {
  activeSession: session, approvals: session.approvals, selectedProvider: null,
  relayReady: true, onOpenConfig: noop, workspaceFiles: [], selectedPaths: [],
  filesError: null, filesLoading: false, filePreview: null, previewError: null,
  onToggleFile: noop, onPreviewFile: noop, onRefreshFiles: noop,
};
const railProps = {
  bridgeOk: true, sessions: [], firstRun: true, query: '', showDeleted: false,
  onQueryChange: noop, onToggleShowDeleted: noop, onRename: noop, onRestore: noop,
  onExport: noop, onExportAll: noop, selectedId: null, models: [],
  goal: '', workspace: '', model: '', busy: false,
  listError: null, providerError: null, confirmDeleteId: null,
  relayReady: false, relayHint: null, execOff: false,
  onEnableExec: noop, onGoalChange: noop, onModelChange: noop, onCreate: noop,
  onPick: noop, onOpenConfig: noop, onBootstrap: noop, onSelect: noop,
  onAskDelete: noop, onCancelDelete: noop, onRemove: noop,
};

const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
const times = (html, needle) => html.split(needle).length - 1;

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

test('① 首屏无会话：Rail 高级控件隐藏，Timeline 只有引导卡', () => {
  const first = render(rail.default, railProps);
  assert.ok(first.includes('data-testid="wb-rail"'), '缺 rail 锚点');
  assert.ok(!first.includes('data-testid="rail-session-tools"'), '首屏不该出现会话工具条');
  assert.ok(!first.includes('localwb-session-search'), '首屏不该出现搜索框');
  assert.ok(!first.includes('session.exportAll'), '首屏不该出现导出全部');
  assert.ok(!first.includes('session.showDeleted'), '首屏不该出现显示已删除');
  const later = render(rail.default, { ...railProps, firstRun: false, sessions: [session] });
  assert.ok(later.includes('data-testid="rail-session-tools"'), '有会话后应恢复工具条');

  const guide = render(timeline.default, { ...timelineProps, activeSession: null, sessionsCount: 0 });
  assert.ok(guide.includes('data-testid="first-run-guide"'), '缺引导卡');
  for (const id of ['timeline-approvals', 'recovery-notice', 'timeline-relaunch', 'step-action-menu-root']) {
    assert.ok(!guide.includes(`data-testid="${id}"`), `首屏不该渲染 ${id}`);
  }
  assert.ok(!guide.includes('rewind-'), '首屏不该渲染任何 checkpoint/回退控件');
});

test('② 审批 / recovery / relaunch 各仅一份，Inspector 退为只读镜像', () => {
  const tHtml = render(timeline.default, timelineProps);
  const iHtml = render(inspector.default, inspectorProps);
  for (const id of ['timeline-approvals', 'recovery-notice', 'timeline-relaunch']) {
    assert.equal(times(tHtml, `data-testid="${id}"`), 1, `${id} 应恰好一份`);
    assert.equal(times(tHtml + iHtml, `data-testid="${id}"`), 1, `${id} 跨栏应唯一`);
    assert.ok(!iHtml.includes(`data-testid="${id}"`), `Inspector 不该出现 ${id}`);
  }
  assert.ok(iHtml.includes('data-testid="inspector-approval-count"'), '缺审批计数镜像');
  assert.ok(iHtml.includes('data-testid="inspector-revert-summary"'), '缺只读改动清单');
  assert.ok(!iHtml.includes('localwb-revert-button'), 'Inspector 不该有可执行撤销按钮');
});

test('③ 三选项写明副作用，每个 step 只有一个行内入口', () => {
  const html = render(timeline.default, timelineProps);
  assert.equal(times(html, 'data-testid="step-action-menu"'), 1, '每步一个 ⋯ 入口');
  for (const id of ['step-action-fork', 'step-action-rewind', 'step-action-revert']) {
    assert.equal(times(html, `data-testid="${id}"`), 1, `${id} 应恰好一份`);
  }
  assert.ok(html.includes(textsRevert.tRevert('ia.action.fork.detail')), '缺「复制历史不改当前文件」说明');
  assert.ok(html.includes(textsRevert.tRevert('ia.action.rewind.detail')), '缺「选范围会改文件+对话」说明');
  assert.ok(html.includes(textsRevert.tRevert('ia.action.revert.detail')), '缺「仅单文件」说明');
  assert.equal(times(html, 'localwb-revert-button'), 1, '撤销按钮只能出现在菜单内');
});

test('④ 旧三按钮不再并排：无 fork-from-step / rewind-from-step / checkpoint 列表', () => {
  const html = render(timeline.default, timelineProps);
  assert.ok(!html.includes('data-testid="fork-from-step"'), '旧「从这里重试」独立按钮应移除');
  assert.ok(!html.includes('data-testid="rewind-from-step"'), '旧「回退到此处」独立按钮应移除');
  assert.ok(!html.includes('localwb-rewind-checkpoints'), '顶部 checkpoint 列表应删除');
  assert.ok(!html.includes('localwb-step-fork'), '旧行内 fork 按钮应移除');
  const iHtml = render(inspector.default, inspectorProps);
  assert.ok(iHtml.includes(textsRevert.tRevert('ia.revert.summary.readonly')), '只读清单缺跳转提示');
});

console.log(`wb-ia selftest ok (${passed} cases)`);

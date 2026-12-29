/**
 * checkpoint 回退界面的替身/SSR 自检：不跑 vite/tsc/e2e。
 *
 * 用 typescript.transpileModule 把本切片的 TS/TSX 转成 CJS，注入最小 React 替身
 * （createElement + useState 槽位调度），真执行 picker / 列表 / 反馈组件与桥归一函数，
 * 断言：picker 渲染、scope 三态、失败原因上屏、桥缺失时按钮禁用。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
const read = (rel) => readFileSync(resolve(here, rel), 'utf8');

const textsDiagStub = { tDiag: (key) => key };
const ts = (await import('typescript')).default;

let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };

function loadTs(rel, deps) {
  const file = resolve(here, rel);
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
    throw new Error(`rewind-ui selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

// ── 最小 React 替身：足够渲染组件函数并驱动 useState ────────────────────────
let slots = [];
let cursor = 0;
function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
  };
}
const react = {
  __esModule: true,
  createElement,
  Fragment: Symbol.for('rewind.Fragment'),
  memo: (fn) => fn,
  useState(init) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = init;
    return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }];
  },
  useRef(value) { const i = cursor++; if (!(i in slots)) slots[i] = { current: value }; return slots[i]; },
  useEffect() {},
  useMemo(fn) { return fn(); },
  useCallback(fn) { return fn; },
};
react.default = react;
const beginRender = () => { cursor = 0; };
const resetHooks = () => { slots = []; cursor = 0; };
const render = (Comp, props) => { beginRender(); return Comp(props); };

function byTestId(node, id, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (node.props?.['data-testid'] === id) out.push(node);
  (node.children || []).forEach((child) => byTestId(child, id, out));
  return out;
}
function walkTree(node, out = []) {
  if (Array.isArray(node)) { node.forEach((item) => walkTree(item, out)); return out; }
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  (node.children || []).forEach((child) => walkTree(child, out));
  return out;
}
function flatten(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (Array.isArray(node)) { node.forEach((item) => flatten(item, out)); return out; }
  if (typeof node === 'object') {
    flatten(node.props?.title, out);
    flatten(node.children, out);
  }
  return out;
}
const textOf = (tree) => flatten(tree).join(' ');

const i18nStub = {
  resolveRendererLocale: () => locale,
  createCfgTexts: () => (key, ...args) => key + (args.length ? `(${args.join('|')})` : ''),
};
let locale = 'zh';
const textsRevert = loadTs('texts-revert.ts', { '../i18n': i18nStub });
const vm = loadTs('view-model.ts', {
  './types': { RELAY_MODEL_ID: '__relay__' },
  './context-budget': loadTs('context-budget.ts', {}),
  './followup-texts': { tFollow: (key) => key },
});
const bridge = loadTs('rewind-bridge.ts', {});
let clipboardReady = true;
let clipboardResult = { ok: true };
const clipboardWrites = [];
const resultApiStub = {
  exportMarkdown: async () => ({ ok: true }),
  hasRevealBridge: () => false,
  revealWorkspacePath: async () => ({ ok: false }),
  hasClipboardBridge: () => clipboardReady,
  copyConclusionText: async (text) => {
    clipboardWrites.push(text);
    return clipboardResult;
  },
};
const resultTextsStub = { tResult: (key) => key };
const messageRenderTexts = loadTs('message-render-texts.ts', {
  '../i18n': { getRendererLocale: () => 'zh' },
});
const textsStepRow = loadTs('texts-step-row.ts', {
  '../i18n': { getRendererLocale: () => 'zh' },
});
const stepRowHuman = loadTs('components/step-row-human.ts', {
  '../texts-step-row': textsStepRow,
});
const stepRowParts = loadTs('components/step-row-parts.tsx', {
  react,
  '../../ui': createUiStub(createElement),
  'lucide-react': createLucideStub(createElement),
  '../texts': { lt: (key) => key },
  '../message-render-texts': messageRenderTexts,
  '../texts-step-row': textsStepRow,
});
const sharedStepRow = loadTs('components/shared-step-row.tsx', {
  react,
  '../../ui': createUiStub(createElement),
  'lucide-react': createLucideStub(createElement),
  '../view-model': vm,
  '../api': resultApiStub,
  '../texts': { lt: (key) => key },
  '../texts-result': resultTextsStub,
  '../texts-context': { ctxCost: () => '', ctxNumber: (v) => String(v ?? '—'), tCtx: (key) => key },
  './step-row-parts': stepRowParts,
  '../texts-step-row': textsStepRow,
  './step-row-human': stepRowHuman,
});
const sharedRewind = loadTs('components/shared-rewind.tsx', {
  react,
  '../../ui': createUiStub(createElement),
  'lucide-react': createLucideStub(createElement),
  '../view-model': vm,
  '../texts-revert': textsRevert,
});
const shared = loadTs('components/shared.tsx', {
  react,
  '../../ui': createUiStub(createElement),
  '../../i18n': i18nStub,
  'lucide-react': createLucideStub(createElement),
  '../view-model': vm,
  '../texts': { lt: (key) => key },
  '../texts-context': { ctxCost: () => '', ctxNumber: (v) => String(v ?? '—'), tCtx: (key) => key },
  '../texts-revert': textsRevert,
  '../api': resultApiStub,
  '../texts-result': resultTextsStub,
  './ApprovalScopeControl': loadTs('components/ApprovalScopeControl.tsx', {
    react, '../../ui': createUiStub(createElement), '../texts': { lt: (key) => key },
  }),
  './shared-step-row': sharedStepRow,
  './shared-rewind': sharedRewind,
});

try {
  // ── ① zh/en 键集一致 + 新文案可解析 ────────────────────────────────────
  {
    const src = read('texts-revert.ts');
    const tableKeys = (name) => {
      const block = src.match(new RegExp(`const ${name}: Record<RevertKey, string> = \\{([\\s\\S]*?)\\n\\};`));
      ok(!!block, `${name} 文案表存在`);
      return [...block[1].matchAll(/'([^']+)'\s*:/g)].map((m) => m[1]).sort();
    };
    const zhKeys = tableKeys('ZH');
    const enKeys = tableKeys('EN');
    eq(zhKeys, enKeys, 'ZH/EN 键集逐项一致');
    ok(zhKeys.length >= 30, `新文案已入表（当前 ${zhKeys.length} 键）`);
    eq(textsRevert.tRevert('rewind.scope.both'), '对话+文件', 'zh 文案解析');
    locale = 'en';
    eq(textsRevert.tRevert('rewind.scope.both'), 'Conversation + files', 'en 文案解析');
    locale = 'zh';
  }

  // ── ② 桥缺失：按钮禁用 + 不发 IPC，失败原因明确 ─────────────────────────
  {
    const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
    const prevWindow = globalThis.window;
    delete globalThis.window;
    eq(bridge.hasRewindBridge(), false, '无 window 时桥不可用');
    const result = await bridge.callRewindToCheckpoint({ id: 's1', targetStepId: 'st1', scope: 'both' });
    eq(result.ok, false, '桥缺失不发 IPC 且返回失败');
    eq(result.error, 'bridge_unavailable', '桥缺失原因码上屏');
    if (hadWindow) globalThis.window = prevWindow; else delete globalThis.window;
  }

  // ── ③ 桥替身：裸结果 / 信封 / failed[] / throw 四类归一 ──────────────────
  {
    const calls = [];
    let reply = { ok: true, restored: 3 };
    globalThis.window = {
      electronAPI: {
        rewindToCheckpoint: async (input) => { calls.push(input); return reply; },
      },
    };
    ok(bridge.hasRewindBridge(), '桥方法存在时可用');
    const done = await bridge.callRewindToCheckpoint({ id: 's1', targetStepId: 'st1', scope: 'workspace' });
    eq(done.ok, true, '裸结果 ok 透传');
    eq(done.restored, 3, '恢复数量透传');
    eq(calls[0], { id: 's1', targetStepId: 'st1', scope: 'workspace' }, 'IPC 载荷形状符合服务契约');

    reply = { ok: true, data: { ok: false, failed: [{ seq: 3, path: 'a.ts', reason: 'changed_since_checkpoint' }] } };
    const failed = await bridge.callRewindToCheckpoint({ id: 's1', targetStepId: 'st1', scope: 'both' });
    eq(failed.ok, false, '信封内 ok:false 不吞成成功');
    eq(failed.failed[0].reason, 'changed_since_checkpoint', 'failed[] 原因码保留');
    eq(failed.failed[0].path, 'a.ts', 'failed[] 路径保留');

    reply = { ok: false, error: 'step_not_found' };
    eq((await bridge.callRewindToCheckpoint({ id: 's1', targetStepId: 'st1', scope: 'conversation' })).error,
      'step_not_found', '顶层 error 保留');

    globalThis.window.electronAPI.rewindToCheckpoint = async () => { throw new Error('ipc: 通道断开'); };
    const thrown = await bridge.callRewindToCheckpoint({ id: 's1', targetStepId: 'st1', scope: 'both' });
    eq(thrown.ok, false, 'throw 不吞成成功');
    ok(/通道断开/.test(thrown.error), 'throw 的具体消息上屏');
    delete globalThis.window;
  }

  // ── ④ checkpoint 派生：过滤脱敏/截断/无 change，旧步禁用 ────────────────
  const step = (over) => ({ seq: 1, kind: 'tool', summary: 'edit', timestamp: '2026-01-01T00:00:00.000Z', ...over });
  const changeStep = (over) => step({
    stepId: over.stepId,
    toolPart: { tool: 'local.preflight', status: 'ok', change: over.change },
  });
  const steps = [
    changeStep({ stepId: 'st-3', change: { path: 'src/a.ts', before: 'A', after: 'B' } }),
    changeStep({ stepId: 'st-redacted', change: { path: 'b.ts', before: '[redacted]', after: 'B' } }),
    changeStep({ stepId: 'st-truncated', change: { path: 'c.ts', before: Array.from({ length: 50 }, (_, i) => `L${i}`).join('\n'), after: 'B' } }),
    changeStep({ stepId: undefined, change: { path: 'legacy.ts', before: 'A', after: 'B' } }),
    step({ seq: 5, stepId: 'st-user', kind: 'user' }),
  ];
  const checkpoints = shared.rewindCheckpoints(steps);
  eq(checkpoints.map((c) => c.stepId), ['st-3', ''], '仅保留安全 change，旧步保留但禁用');
  eq(checkpoints[1].disabled, true, '旧会话无 stepId ⇒ 禁用');
  ok(/缺少 ID/.test(checkpoints[1].disabledReason), '禁用原因可读');

  eq(shared.rewindRequestOf(undefined, checkpoints[0], 'both'), null, '缺会话 id 不发 IPC');
  eq(shared.rewindRequestOf('s1', checkpoints[1], 'both'), null, '禁用节点不发 IPC');
  eq(shared.rewindRequestOf(' s1 ', checkpoints[0], 'workspace'),
    { id: 's1', targetStepId: 'st-3', scope: 'workspace' }, '合法载荷');

  // ── ⑤ 列表渲染：checkbox + 每步「回退到此处」，禁用态可见 ────────────────
  {
    const tree = render(shared.RewindCheckpointList, {
      checkpoints, selectedStepId: 'st-3', bridgeReady: true, busy: false,
      onSelect: () => {}, onRewind: () => {},
    });
    const buttons = byTestId(tree, 'rewind-from-step');
    eq(buttons.length, 2, '每个 checkpoint 一个回退按钮');
    eq(buttons[0].props.disabled, false, '合法按钮可点');
    eq(buttons[0].props['data-step-id'], 'st-3', '按钮带目标 stepId');
    eq(buttons[1].props.disabled, true, '旧步按钮禁用');
    ok(/缺少 ID/.test(buttons[1].props.title || ''), '禁用原因上屏');
    const boxes = byTestId(tree, 'rewind-checkpoint-checkbox');
    eq(boxes[0].props.checked, true, '选中目标 checkbox 勾选');
    const noBridge = render(shared.RewindCheckpointList, {
      checkpoints, selectedStepId: 'st-3', bridgeReady: false, busy: false,
      onSelect: () => {}, onRewind: () => {},
    });
    eq(byTestId(noBridge, 'rewind-from-step').every((b) => b.props.disabled === true), true,
      '桥缺失时所有回退按钮禁用');
    const empty = render(shared.RewindCheckpointList, {
      checkpoints: [], selectedStepId: null, bridgeReady: true, busy: false,
      onSelect: () => {}, onRewind: () => {},
    });
    ok(/没有可安全回退/.test(textOf(empty)), '空 checkpoint 列表有明确提示');
  }

  // ── ⑥ scope 三态 picker：渲染 / 切换 / 桥缺失禁用确认 ────────────────────
  {
    let confirmed = null;
    resetHooks();
    const props = (bridgeReady) => ({
      checkpoint: checkpoints[0], bridgeReady, busy: false,
      onConfirm: (scope) => { confirmed = scope; }, onCancel: () => {},
    });
    const blocked = render(shared.RewindScopePicker, props(false));
    eq(byTestId(blocked, 'rewind-scope-confirm')[0].props.disabled, true, '桥缺失时确认按钮禁用');
    eq(blocked.props.role, 'dialog', 'picker 以 dialog 渲染');
    const ids = ['workspace', 'both', 'conversation'];
    eq(ids.map((s) => byTestId(blocked, `rewind-scope-${s}`).length), [1, 1, 1], 'scope 三态按钮齐全');
    eq(byTestId(blocked, 'rewind-scope-both')[0].props['aria-pressed'], true, '默认对话+文件');

    const ready = render(shared.RewindScopePicker, props(true));
    eq(byTestId(ready, 'rewind-scope-confirm')[0].props.disabled, false, '桥就绪时确认按钮可点');
    byTestId(ready, 'rewind-scope-workspace')[0].props.onClick();
    const afterClick = render(shared.RewindScopePicker, props(true));
    eq(byTestId(afterClick, 'rewind-scope-workspace')[0].props['aria-pressed'], true, '切到仅文件');
    eq(byTestId(afterClick, 'rewind-scope-both')[0].props['aria-pressed'], false, '原选中态清除');
    byTestId(afterClick, 'rewind-scope-conversation')[0].props.onClick();
    const third = render(shared.RewindScopePicker, props(true));
    eq(byTestId(third, 'rewind-scope-conversation')[0].props['aria-pressed'], true, '切到仅对话');
    byTestId(third, 'rewind-scope-confirm')[0].props.onClick();
    eq(confirmed, 'conversation', '确认把选中的 scope 交给调用方');
  }

  // ── ⑦ 结果上屏：成功计数 / failed[] 具体原因 / 桥失败文案 ────────────────
  {
    const win = render(shared.RewindFeedback, {
      result: { ok: true, scope: 'workspace', restored: 3, failed: [] },
    });
    ok(/已恢复 3 处改动/.test(textOf(win)), 'workspace 原位显示恢复数');
    eq(win.props.role, 'status', '成功用 status');

    const fail = render(shared.RewindFeedback, {
      result: {
        ok: false, scope: 'both', restored: 0, error: 'changed_since_checkpoint',
        failed: [{ seq: 3, path: 'src/a.ts', reason: 'changed_since_checkpoint' }],
      },
    });
    const failText = textOf(fail);
    ok(/回退失败/.test(failText), '失败标题上屏');
    ok(/第 3 步/.test(failText), 'failed[] 步号上屏');
    ok(/src\/a\.ts/.test(failText), 'failed[] 路径上屏');
    ok(/工作区文件在该节点之后已被改动/.test(failText), 'failed[] 具体原因上屏');
    eq(fail.props.role, 'alert', '失败用 alert');
    eq(byTestId(fail, 'rewind-feedback')[0].props.role, 'alert', 'feedback testid 可定位');

    const noFailed = render(shared.RewindFeedback, {
      result: { ok: false, scope: 'conversation', restored: 0, failed: [], error: 'bridge_unavailable' },
    });
    ok(/回退通道不可用/.test(textOf(noFailed)), '无 failed[] 时 error 仍上屏');
    eq(render(shared.RewindFeedback, { result: null }), null, '无结果不渲染反馈');
  }

  // ── ⑧ rail 分叉标识：只读 title，不新增类型字段 ──────────────────────────
  {
    const railParts = loadTs('components/session-rail-parts.tsx', {
      react, '../../ui': createUiStub(createElement), 'lucide-react': createLucideStub(createElement),
      './shared': shared, '../texts': { lt: (key) => key },
    });
    const railOrdering = loadTs('components/session-rail-ordering.ts', {});
    const railShell = loadTs('components/session-rail-shell.tsx', {
      react, '../../ui': createUiStub(createElement), 'lucide-react': createLucideStub(createElement),
      '../texts': { lt: (key) => key },
      '../../i18n': { createCfgTexts: () => (key) => key, getRendererLocale: () => 'zh' },
    });
    const railList = loadTs('components/session-rail-list.tsx', {
      react, '../../ui': createUiStub(createElement), 'lucide-react': createLucideStub(createElement),
      '../texts': { lt: (key) => key }, './session-rail-parts': railParts,
      '../workspace-order': loadTs('workspace-order.ts', {}),
    });
    const railRow = loadTs('components/session-row.tsx', {
      react, '../../ui': createUiStub(createElement), 'lucide-react': createLucideStub(createElement),
      '../api': resultApiStub, '../texts': { lt: (key) => key }, '../texts-session': { tSession: (key) => key },
      './shared': shared, './session-rail-parts': railParts,
    });
    const rail = loadTs('components/SessionRail.tsx', {
      react,
      '../../ui': createUiStub(createElement),
      '../../components/shell/ShellChromeContext': { useShellChrome: () => null, ShellWindowButtons: () => null },
      '../../components/shell/ModeSwitch': { __esModule: true, default: function ModeSwitch() { return null; } },
      '../../components/shell/employee-attention': { useEmployeeAttentionBadge: () => null },
      '../../components/needsYou': { NeedsYouPanel: () => null, decideNeedsYouViaBridge: async () => ({ ok: true }), needsYouStatusOf: () => 'waiting', useAggregatedNeedsYouItems: () => [], readNeedsYouSeen: () => [], writeNeedsYouSeen: () => {} },
      './ExecutorMetrics': { __esModule: true, default: function ExecutorMetrics() { return null; } },
      '../../assets/acf-fox.png': { __esModule: true, default: '' },
      '../../components/Icon': { __esModule: true, default: () => null },
      'lucide-react': createLucideStub(createElement),
      '../api': { filterSessionsByQuery: (list) => list },
      '../view-model': vm,
      '../error-copy': { railLoadErrorKeyOf: () => null },
      '../types': { RELAY_MODEL_ID: '__relay__' },
      './shared': shared,
      '../texts': { lt: (key) => key },
      '../texts-workspace': { tWs: (key) => key },
      '../texts-session': { tSession: (key) => key },
      '../texts-revert': textsRevert,
      '../events': { requestWorkbenchRuntimePane() {} },
      './session-row': railRow,
      './session-rail-parts': railParts,
      './session-rail-ordering': railOrdering,
      './session-rail-shell': railShell,
      './session-rail-list': railList,
      '../workspace-order': loadTs('workspace-order.ts', {}),
    });
    eq(rail.forkLabelOf('分支自 原始目标'), '原始目标', '识别 title 中的分支自');
    eq(rail.forkLabelOf('普通会话'), null, '普通会话不误报');
    eq(rail.forkLabelOf(undefined), null, '缺 title 不误报');
    // 列表项外观由真机 e2e 断言，不再读源码字符串。
  }

  // ── ⑨ WB-16：工具输出复制按钮只复制当前可见文本，成功/失败原位反馈 ──────
  {
    const output = Array.from(
      { length: 63 },
      (_, index) => `line ${String(index + 1).padStart(3, '0')} ${'x'.repeat(24)}`,
    ).join('\n');
    const step = {
      seq: 1,
      kind: 'tool',
      summary: '读取 build.log',
      timestamp: '2026-01-01T00:00:00.000Z',
      toolPart: { tool: 'local.read', status: 'ok', output, outputTruncated: true, outputChars: 64_000 },
    };
    const renderStep = () => {
      beginRender();
      return shared.StepRow({ step, texts: (key) => key });
    };

    clipboardReady = true;
    clipboardResult = { ok: true };
    clipboardWrites.length = 0;
    resetHooks();
    const tree = renderStep();
    const hint = byTestId(tree, 'tool-output-truncated')[0];
    ok(hint, 'WB-16：截断提示在位');
    eq(textOf(hint), 'localWb2.tool.outputTruncated', 'WB-16：截断提示走 texts.ts 键，不写死文案');
    ok(byTestId(tree, 'tool-output-copy').length > 0, 'WB-16：工具输出块挂载复制按钮');
    const copyText = output.slice(0, 2000);
    const renderCopy = () => {
      beginRender();
      return shared.ToolOutputCopyButton({ text: copyText });
    };
    resetHooks();
    const copyTree = renderCopy();
    const copy = byTestId(copyTree, 'tool-output-copy')[0];
    ok(copy, 'WB-16：复制输出按钮在位');
    eq(copy.props.disabled, false, 'WB-16：复制桥可用时按钮可点');
    copy.props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const afterCopy = renderCopy();
    eq(clipboardWrites.length, 1, 'WB-16：点击只写一次剪贴板');
    eq(clipboardWrites[0].length, 2000, 'WB-16：只复制当前可见的 2,000 字符');
    const copiedFeedback = byTestId(afterCopy, 'tool-output-copy-feedback')[0];
    ok(copiedFeedback, 'WB-16：成功反馈原位可见');
    eq(textOf(copiedFeedback), 'localWb2.tool.copyOk', 'WB-16：成功反馈走双语键');

    clipboardResult = { ok: false, error: 'clipboard_denied' };
    resetHooks();
    const failTree = renderCopy();
    byTestId(failTree, 'tool-output-copy')[0].props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const failAfter = renderCopy();
    const failFeedback = byTestId(failAfter, 'tool-output-copy-feedback')[0];
    ok(failFeedback, 'WB-16：失败反馈原位可见');
    ok(textOf(failFeedback).includes('localWb2.tool.copyFail'), 'WB-16：失败反馈走双语键');
    ok(textOf(failFeedback).includes('clipboard_denied'), 'WB-16：失败原因上屏');

    clipboardReady = false;
    resetHooks();
    const noBridge = renderCopy();
    eq(byTestId(noBridge, 'tool-output-copy')[0].props.disabled, true, 'WB-16：复制桥缺失时按钮禁用');
    clipboardReady = true;
    clipboardResult = { ok: true };
  }

  // ── ⑩ 回退桥 guard 用真执行覆盖（②/③）；时间线接线由真机 e2e 断言。 ──

  console.log(`rewind-ui selftest: ${checks} checks passed`);
} catch (err) {
  console.error(`rewind-ui selftest FAILED (${checks} checks):`, err?.stack || err);
  process.exitCode = 1;
}

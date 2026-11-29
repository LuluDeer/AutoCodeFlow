/**
 * 离线诊断 UI 自检（纯函数 + 组件替身渲染；不跑 vite/tsc/e2e）。
 * 断言：401 分类定向配置、拒绝/取消/卡住阈值、敏感信息不进 hint、失败卡上屏。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const read = (rel) => readFileSync(resolve(here, rel), 'utf8');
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
    throw new Error(`offline-diag selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let locale = 'zh';
const i18nStub = { resolveRendererLocale: () => locale };
const tDiagMod = loadTs('texts-diag.ts', { '../i18n': i18nStub });
const vm = loadTs('view-model.ts', { './types': { RELAY_MODEL_ID: '__relay__' } });

const session = (overrides = {}) => ({
  id: 's1',
  title: 'demo',
  goal: 'demo goal',
  workspaceRoot: 'demo',
  status: 'failed',
  createdAt: '2026-11-29T00:00:00.000Z',
  updatedAt: '2026-11-29T00:00:00.000Z',
  model: 'local/demo',
  steps: [],
  approvals: [],
  error: 'llm relay failed (status=401)',
  ...overrides,
});
const step = (seq, kind, extra = {}) => ({
  seq, kind, summary: `step-${seq}`, timestamp: '2026-11-29T00:00:00.000Z', ...extra,
});
const NOW = Date.parse('2026-11-29T12:00:00.000Z');
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();

try {
  // ① zh/en 文案成对
  {
    const src = read('texts-diag.ts');
    const keys = (name) => {
      const block = src.match(new RegExp(`const ${name}: Record<string, TextEntry> = \\{([\\s\\S]*?)\\n\\};`));
      ok(!!block, `${name} 文案表存在`);
      return [...block[1].matchAll(/'([^']+)'\s*:/g)].map((m) => m[1]).sort();
    };
    eq(keys('ZH'), keys('EN'), '诊断文案 zh/en 键集一致');
    ok(keys('ZH').length >= 25, `诊断文案已入表（当前 ${keys('ZH').length} 键）`);
    eq(tDiagMod.tDiag('diag.failure.gotoConfig'), '去配置模型', 'zh 文案解析');
    locale = 'en';
    eq(tDiagMod.tDiag('diag.failure.gotoConfig'), 'Configure model', 'en 文案解析');
    locale = 'zh';
  }

  // ② 失败卡纯函数：401 定向配置，其它定向重新发起
  {
    const failed = session({
      steps: [step(1, 'plan'), step(2, 'tool', { toolName: 'local.trialRun' }), step(3, 'assistant')],
      lastFailure: {
        code: 'llm_unauthorized', stage: 'plan', stepSeq: 1, retryable: false,
        hint: '密钥无效，去配置模型',
      },
    });
    const card = vm.failureCardOf(failed);
    ok(card !== null, 'failed 会话出失败卡');
    eq(card.code, 'llm_unauthorized', '失败码透传');
    eq(card.cta, 'config', '401 定向去配置模型');
    eq(card.stage, 'plan', '失败阶段透传');
    eq(card.stepSeq, 1, '失败步骤定位');
    eq(card.stepCount, 2, '结论步不计入已做步数');
    eq(card.retryable, false, '401 标记需先处理根因');
    eq(vm.failureCardOf({ ...failed, status: 'running' }), null, '非 failed 不出卡');
    eq(vm.failureCardOf({ ...failed, lastFailure: { ...failed.lastFailure, code: 'approval_denied' } }).cta,
      'relaunch', '拒绝定向重新发起');
    const noFailure = vm.failureCardOf(session({ lastFailure: undefined }));
    eq(noFailure.cta, 'relaunch', '旧会话缺字段时回落重新发起');
    ok(noFailure.rootCause.length > 0, '旧会话仍保留 error 文案');
  }

  // ③ 敏感信息不进 hint
  {
    const hint = '密钥无效，去配置模型';
    ok(!/sk-|http:\/\/|\/Users\/|eyJ|Bearer/.test(hint), 'hint 无 token/URL/绝对路径');
    const card = vm.failureCardOf(session({
      lastFailure: { code: 'llm_unauthorized', stage: 'run', retryable: false, hint },
    }));
    ok(!/sk-|http:\/\/|\/Users\//.test(card.rootCause), '失败卡根因无敏感串');
  }

  // ④ 卡住阈值与 CTA
  {
    eq(vm.stallHintOf(session({ status: 'running', updatedAt: ago(9) }), NOW), null, '9 分钟不算卡住');
    const running = vm.stallHintOf(session({ status: 'running', updatedAt: ago(11) }), NOW);
    ok(running !== null, 'running 超 10 分钟出提示');
    eq(running.cta, 'cancel', '卡住 CTA 为取消重发');
    eq(running.minutes, 10, '提示含 10 分钟阈值');
    ok(vm.stallHintOf(session({ status: 'waiting_approval', updatedAt: ago(11) }), NOW) !== null,
      '等待审批同样算卡住');
    eq(vm.stallHintOf(session({ status: 'succeeded', updatedAt: ago(30) }), NOW), null,
      '终态出卡不提示卡住');
    eq(vm.stallHintOf(session({ status: 'running', updatedAt: 'invalid' }), NOW), null,
      '非法时间不误报卡住');
  }

  // ⑤ 组件替身渲染：失败卡字段上屏 + CTA 接线
  {
    let slots = [];
    let cursor = 0;
    const createElement = (type, props, ...children) => ({
      type: typeof type === 'function' ? (type.name || 'component') : String(type),
      props: props || {},
      children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
    });
    const react = {
      __esModule: true,
      createElement,
      Fragment: Symbol.for('diag.Fragment'),
      useState(init) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = init;
        return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }];
      },
    };
    react.default = react;
    const shared = {
      t: (key, ...args) => key + (args.length ? `(${args.join('|')})` : ''),
      ApprovalList: () => createElement('div', null),
      StepRow: () => createElement('div', null),
      StatusChip: () => createElement('span', null),
      StepActionMenu: () => createElement('div', null),
      RewindScopePicker: () => createElement('div', null),
      RewindFeedback: () => createElement('div', null),
      rewindRequestOf: () => null,
    };
    const Timeline = loadTs('components/SessionTimeline.tsx', {
      react,
      '../../components/Icon': { __esModule: true, default: () => createElement('span', null) },
      '../api': { hasForkBridge: () => false, forkSession: async () => ({ ok: true }) },
      '../../ipc-error': { ipcErrorMessage: () => '' },
      '../view-model': vm,
      './shared': shared,
      '../rewind-bridge': { callRewindToCheckpoint: async () => ({ ok: false }), hasRewindBridge: () => false },
      '../texts': { lt: (key) => key },
      '../texts-session': { tSession: (key) => key },
      '../texts-diag': tDiagMod,
    }).default;

    const byTestId = (node, id, out = []) => {
      if (!node || typeof node !== 'object') return out;
      if (node.props?.['data-testid'] === id) out.push(node);
      (node.children || []).forEach((child) => byTestId(child, id, out));
      return out;
    };
    const flatten = (node, out = []) => {
      if (node === null || node === undefined || typeof node === 'boolean') return out;
      if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
      if (Array.isArray(node)) { node.forEach((n) => flatten(n, out)); return out; }
      if (typeof node === 'object') { flatten(node.children, out); return out; }
      return out;
    };
    let configClicked = 0;
    let cancelClicked = 0;
    const baseProps = {
      activeSession: null, sessionsCount: 1, modelsCount: 1,
      guide: {}, guideGoal: '', onGuideGoalChange: () => {}, onGuideAction: () => {}, onGuideCreate: () => {},
      steps: [], approvals: [], detailError: null, message: '', busy: false, actingKey: null,
      expanded: true, canSend: true, canCancel: true, selectedPaths: [],
      onToggleExpanded: () => {}, onRetryDetail: () => {}, onDecide: () => {},
      onMessageChange: () => {}, onRemoveFile: () => {}, onSend: () => {},
      onCancel: () => { cancelClicked += 1; },
      onOpenConfig: () => { configClicked += 1; },
      onRelaunch: () => {},
    };
    slots = []; cursor = 0;
    const failedSession = session({
      error: '原始错误文案保留',
      steps: [step(1, 'plan'), step(2, 'tool', { toolName: 'local.trialRun' })],
      lastFailure: {
        code: 'llm_unauthorized', stage: 'plan', stepSeq: 1, retryable: false,
        hint: '密钥无效，去配置模型',
      },
    });
    const tree = Timeline({ ...baseProps, activeSession: failedSession });
    const card = byTestId(tree, 'failure-card')[0];
    ok(!!card, '失败卡渲染到 timeline 顶部');
    const cardText = flatten(card).join(' ');
    ok(cardText.includes('失败阶段'), '卡上显示失败阶段');
    ok(cardText.includes('根因'), '卡上显示根因');
    ok(cardText.includes('已做 2 步'), '卡上显示已做步数');
    ok(cardText.includes('失败步骤定位'), '卡上显示失败步骤定位');
    ok(cardText.includes('#1'), '卡上显示失败步骤序号');
    ok(flatten(tree).join(' ').includes('原始错误文案保留'), '既有 error 文案仍保留');
    const cta = byTestId(tree, 'failure-cta')[0];
    eq(flatten(cta).join(''), '去配置模型', '401 CTA 文案');
    cta.props.onClick();
    eq(configClicked, 1, '401 CTA 触发打开配置');

    slots = []; cursor = 0;
    const stalled = session({
      status: 'running', updatedAt: new Date(Date.now() - 11 * 60_000).toISOString(), lastFailure: undefined,
    });
    const stallTree = Timeline({ ...baseProps, activeSession: stalled });
    const stallCard = byTestId(stallTree, 'stall-card')[0];
    ok(!!stallCard, '卡住提示渲染到 timeline 顶部');
    ok(flatten(stallCard).join(' ').includes('取消重发'), '卡住提示含取消重发 CTA');
    const cancel = byTestId(stallTree, 'stall-cancel')[0];
    cancel.props.onClick();
    eq(cancelClicked, 1, '卡住 CTA 走既有 cancel');
  }

  console.log(`offline-diag.selftest.mjs OK: ${checks} assertions`);
} catch (err) {
  console.error(err);
  process.exit(1);
}

/**
 * C14 「查看本机日志」渲染层自检（裸 Node，ts.transpileModule 逐文件求值，无 DOM）。
 *
 * 运行：node src/renderer/employee/local-execution-link.selftest.mjs
 * 覆盖：
 *  ① 文案键位 zh/en 严格一致（含 not-found 那句的事实性措辞）；
 *  ② 响应归一：found / notFound / 失败 code / 坏形状 / preload 包络；
 *  ③ canJump 只在「本机确有这一行」为真；resolveLookupView 的禁用与文案；
 *  ④ 桥：缺桥 → bridge_missing（不抛）、假 window 传参、reject → ipc_failed；
 *  ⑤ 跳转走既有深链 requestTabSwitch('history',{historyExecutionId})；
 *  ⑥ 组件行为（hook harness）：非法 ID 禁用不发请求、点一次禁用防重复、
 *     found 才跳、notFound 只说不在本机、失败可重试、切 executionId 清结果；
 *  ⑦ 组件/模块护栏：不读文件系统、不 fetch、不展示路径、不伪造日志正文。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createLucideStub } from '../local-agent/selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const EXEC_ID = '11111111-2222-4333-8444-555555555555';
const TASK_ID = '99999999-8888-4777-8666-555555555555';

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireStub = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`local-execution-link selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

const tabSwitches = [];
const tabSwitchStub = {
  requestTabSwitch: (...args) => {
    tabSwitches.push(args);
  },
};
const link = loadTsModule(resolve(here, 'local-execution-link.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
  '../tab-switch': tabSwitchStub,
});
const linkEn = loadTsModule(resolve(here, 'local-execution-link.ts'), {
  '../i18n': { resolveRendererLocale: () => 'en' },
  '../tab-switch': tabSwitchStub,
});

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// ── ① 文案 ──────────────────────────────────────────────────────────────────

await test('zh/en 文案键位严格一致，not-found 一句如实说明「不在本机」', () => {
  const zh = Object.keys(link.LINK_TEXTS.zh).sort();
  const en = Object.keys(link.LINK_TEXTS.en).sort();
  assert.equal(zh.length, en.length, `键数量不一致 zh=${zh.length} en=${en.length}`);
  for (const key of zh) assert.ok(en.includes(key), `en 缺少键 ${key}`);
  assert.equal(link.tLink('localLog.action.view'), '查看本机日志');
  assert.equal(link.tLink('localLog.action.checking'), '查询中…');
  const notFound = link.tLink('localLog.notice.notFound');
  assert.ok(notFound.includes('不在本机'), `not-found 文案应明说不在本机：${notFound}`);
  assert.ok(notFound.includes('其它执行器'), 'not-found 文案应给出可能原因');
  assert.ok(!notFound.includes('暂无'), '不得把「不在本机」写成「暂无日志」');
  assert.ok(linkEn.tLink('localLog.notice.notFound').includes('not on this device'), 'en 文案应等价');
});

// ── ② 响应归一 ──────────────────────────────────────────────────────────────

await test('归一：found（含 taskId / null）与 notFound', () => {
  const found = link.normalizeLookupOutcome({
    ok: true,
    data: { found: true, executionId: EXEC_ID, taskId: TASK_ID },
  });
  assert.deepEqual(found, { ok: true, found: true, executionId: EXEC_ID, taskId: TASK_ID });

  const noTask = link.normalizeLookupOutcome({
    ok: true,
    data: { found: true, executionId: EXEC_ID },
  });
  assert.equal(noTask.ok && noTask.taskId, null, '缺 taskId 应为 null 而不是编造');

  const bare = link.normalizeLookupOutcome({ ok: true, found: false, executionId: EXEC_ID });
  assert.deepEqual(bare, { ok: true, found: false, executionId: EXEC_ID });
});

await test('归一：失败 code 收窄 + 本地化；未知 code 归 ipc_failed', () => {
  const invalid = link.normalizeLookupOutcome({ ok: false, code: 'invalid', error: 'invalid executionId' });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'invalid');
  assert.ok(invalid.error.includes('不合法'), '应给人话文案');

  const unavailable = link.normalizeLookupOutcome({ ok: false, code: 'unavailable', error: 'x' });
  assert.equal(unavailable.code, 'unavailable');
  assert.ok(unavailable.error.includes('未配置工作目录'), 'unavailable 文案应指向工作目录');

  const unknown = link.normalizeLookupOutcome({ ok: false, code: 'set_server_on_fire', error: 'raw' });
  assert.equal(unknown.code, 'ipc_failed');
  assert.ok(!unknown.error.includes('raw'), '不透出原始错误串');

  const envelope = link.normalizeLookupOutcome({ ok: false, error: 'acf_console_failed' });
  assert.equal(envelope.ok, false, 'preload 失败包络应归一失败');
});

await test('失败 code 回推：preload 只透 error 文本时仍能区分 invalid / unavailable', () => {
  assert.equal(link.failureCodeFromIpcError('invalid executionId'), 'invalid');
  assert.equal(
    link.failureCodeFromIpcError('local history unavailable: work dir is not configured'),
    'unavailable',
  );
  assert.equal(link.failureCodeFromIpcError('local history unavailable: meta read failed'), 'unavailable');
  assert.equal(link.failureCodeFromIpcError('local execution lookup failed'), 'unavailable');
  assert.equal(link.failureCodeFromIpcError('acf_console_failed'), 'ipc_failed');
  assert.equal(link.failureCodeFromIpcError(''), 'ipc_failed');
  assert.equal(link.failureCodeFromIpcError(null), 'ipc_failed');

  const viaPreload = link.normalizeLookupOutcome({
    ok: false,
    error: 'local history unavailable: work dir is not configured',
  });
  assert.equal(viaPreload.code, 'unavailable');
  assert.ok(viaPreload.error.includes('未配置工作目录'), '应给「未配置工作目录」人话');
  assert.ok(!viaPreload.error.includes('work dir'), '不透出 main 的原始错误串');
});

await test('归一：坏形状/缺 found 一律 bad_shape，绝不猜成 found 或 notFound', () => {
  for (const bad of [null, undefined, 'x', 3, [], {}, { ok: true }, { ok: true, found: 'yes' }, { ok: true, found: true }]) {
    const out = link.normalizeLookupOutcome(bad);
    assert.equal(out.ok, false, `应拒绝 ${JSON.stringify(bad)}`);
    assert.equal(out.code, 'bad_shape');
  }
});

await test('归一：found:false 不会被当成失败，失败也不会被当成 notFound', () => {
  const nf = link.normalizeLookupOutcome({ ok: true, found: false, executionId: EXEC_ID });
  assert.equal(nf.ok, true);
  assert.equal(link.canJump(nf), false);
  const fail = link.normalizeLookupOutcome({ ok: false, code: 'unavailable' });
  assert.notEqual(fail.ok, true);
  assert.equal(link.canJump(fail), false);
});

// ── ③ canJump / 可用性 ──────────────────────────────────────────────────────

await test('canJump：只有 found=true 才为真', () => {
  assert.equal(link.canJump({ ok: true, found: true, executionId: EXEC_ID, taskId: null }), true);
  assert.equal(link.canJump({ ok: true, found: false, executionId: EXEC_ID }), false);
  assert.equal(link.canJump({ ok: false, code: 'bridge_missing', error: 'x' }), false);
  assert.equal(link.canJump(null), false);
});

await test('isValidExecutionId：UUID 形状才通过（含注入串）', () => {
  assert.equal(link.isValidExecutionId(EXEC_ID), true);
  assert.equal(link.isValidExecutionId(` ${EXEC_ID} `), true);
  for (const bad of ['', '  ', null, undefined, 42, '../../etc/passwd', 'a'.repeat(65), `${EXEC_ID}-x`]) {
    assert.equal(link.isValidExecutionId(bad), false, `应拒绝 ${JSON.stringify(bad)}`);
  }
});

await test('resolveLookupView：非法 ID 禁用并说明原因；pending 禁用；有结果时给提示', () => {
  const noId = link.resolveLookupView({ executionId: null, pending: false, outcome: null });
  assert.equal(noId.disabled, true);
  assert.equal(noId.disabledReason, '缺少执行 ID，无法查询本机日志');
  assert.equal(noId.buttonLabel, '查看本机日志');
  assert.equal(noId.notice, null);

  const pending = link.resolveLookupView({ executionId: EXEC_ID, pending: true, outcome: null });
  assert.equal(pending.disabled, true);
  assert.equal(pending.buttonLabel, '查询中…');
  assert.equal(pending.canJump, false);

  const found = link.resolveLookupView({
    executionId: EXEC_ID,
    pending: false,
    outcome: { ok: true, found: true, executionId: EXEC_ID, taskId: TASK_ID },
  });
  assert.equal(found.disabled, false);
  assert.equal(found.canJump, true);
  assert.equal(found.notice.tone, 'success');
  assert.ok(found.notice.message.includes('本机历史'), 'found 提示应指向本机历史');

  const nf = link.resolveLookupView({
    executionId: EXEC_ID,
    pending: false,
    outcome: { ok: true, found: false, executionId: EXEC_ID },
  });
  assert.equal(nf.disabled, false, 'notFound 也应允许再查一次');
  assert.equal(nf.notice.tone, 'neutral');
  assert.ok(nf.notice.message.includes('不在本机'));

  const failed = link.resolveLookupView({
    executionId: EXEC_ID,
    pending: false,
    outcome: { ok: false, code: 'unavailable', error: '本机历史不可用（未配置工作目录），无法判断该执行是否在本机' },
  });
  assert.equal(failed.notice.tone, 'error');
  assert.equal(failed.disabled, false, '失败可重试，不是禁用');
  assert.equal(failed.canJump, false);
});

// ── ④ 桥 ────────────────────────────────────────────────────────────────────

await test('缺桥：无 window 时 bridge_missing（不抛、不猜结果）', async () => {
  assert.equal(typeof globalThis.window, 'undefined');
  const out = await link.lookupLocalExecution(EXEC_ID);
  assert.equal(out.ok, false);
  assert.equal(out.code, 'bridge_missing');
  assert.ok(out.error.includes('缺少'), '缺桥应给人话');
});

await test('假 window：入参原样传桥、解包络；桥 reject → ipc_failed（不透原始串）', async () => {
  const seen = [];
  globalThis.window = {
    electronAPI: {
      acfConsole: {
        employeeLocalExecutionLookup: async (input) => {
          seen.push(input);
          return { ok: true, data: { found: true, executionId: EXEC_ID, taskId: TASK_ID } };
        },
      },
    },
  };
  try {
    const out = await link.lookupLocalExecution(` ${EXEC_ID} `);
    assert.equal(out.ok, true);
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0], { executionId: EXEC_ID }, '桥入参只有 executionId（不带路径/正文）');

    globalThis.window.electronAPI.acfConsole.employeeLocalExecutionLookup = async () => {
      throw new Error('boom at stack');
    };
    const thrown = await link.lookupLocalExecution(EXEC_ID);
    assert.equal(thrown.ok, false);
    assert.equal(thrown.code, 'ipc_failed');
    assert.ok(!thrown.error.includes('boom'), '不透出原始异常文本');
  } finally {
    delete globalThis.window;
  }
});

await test('非法 ID 直接 invalid，不调桥', async () => {
  let calls = 0;
  globalThis.window = {
    electronAPI: {
      acfConsole: {
        employeeLocalExecutionLookup: async () => {
          calls += 1;
          return { ok: true, data: { found: false, executionId: '' } };
        },
      },
    },
  };
  try {
    const out = await link.lookupLocalExecution('../etc/passwd');
    assert.equal(out.code, 'invalid');
    assert.equal(calls, 0, '非法 ID 不得调桥');
  } finally {
    delete globalThis.window;
  }
});

// ── ⑤ 跳转（既有深链） ──────────────────────────────────────────────────────

await test('openLocalHistory：dispatch requestTabSwitch(history,{historyExecutionId})', () => {
  tabSwitches.length = 0;
  assert.equal(link.openLocalHistory(EXEC_ID), true);
  assert.equal(tabSwitches.length, 1);
  assert.equal(tabSwitches[0][0], 'history');
  assert.deepEqual(tabSwitches[0][1], { historyExecutionId: EXEC_ID });

  tabSwitches.length = 0;
  assert.equal(link.openLocalHistory('../../etc/passwd'), false);
  assert.equal(tabSwitches.length, 0, '非法 ID 不得触发切页');
});

// ── ⑥ 组件行为（hook harness） ──────────────────────────────────────────────

function makeHookRunner() {
  const state = new Map();
  const memo = new Map();
  const effects = new Map();
  const cleanups = new Map();
  let cursor = 0;
  const pending = [];
  const changed = (prev, next) =>
    !prev ||
    !Array.isArray(next) ||
    next.length !== prev.length ||
    next.some((value, i) => !Object.is(value, prev[i]));
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [
        state.get(i),
        (value) => {
          state.set(i, typeof value === 'function' ? value(state.get(i)) : value);
        },
      ];
    },
    useRef(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, { current: init });
      return state.get(i);
    },
    useMemo(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn() });
      return memo.get(i).value;
    },
    useCallback(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn });
      return memo.get(i).value;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = effects.get(i);
      if (!changed(prev?.deps, deps)) return;
      effects.set(i, { deps });
      pending.push({ i, fn });
    },
  };
  return {
    hooks,
    render(fn) {
      cursor = 0;
      return fn();
    },
    flush() {
      const list = pending.splice(0);
      for (const { i, fn } of list) {
        const off = cleanups.get(i);
        if (typeof off === 'function') off();
        const next = fn();
        cleanups.set(i, typeof next === 'function' ? next : null);
      }
    },
  };
}

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return out;
  }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.props?.children !== undefined) walk(node.props.children, out);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node === 'object' && node.props) return textOf(node.props.children);
  return '';
}

await test('组件行为（hook harness）：禁用/防重复/found 才跳/notFound/失败重试/切 ID 清结果', async () => {
  const runner = makeHookRunner();
  const reactStub = {
    ...React,
    __esModule: true,
    default: React,
    useState: (...args) => runner.hooks.useState(...args),
    useEffect: (...args) => runner.hooks.useEffect(...args),
    useCallback: (...args) => runner.hooks.useCallback(...args),
    useRef: (...args) => runner.hooks.useRef(...args),
    useMemo: (...args) => runner.hooks.useMemo(...args),
  };
  const ui = {
    __esModule: true,
    cn: (...parts) => parts.filter(Boolean).join(' '),
    Button: function Button({ children, ...rest }) {
      return React.createElement('button', rest, children);
    },
  };
  const Component = loadTsModule(resolve(here, 'LocalExecutionLink.tsx'), {
    react: reactStub,
    'lucide-react': createLucideStub(React.createElement),
    '../ui': ui,
    './local-execution-link': link,
  }).LocalExecutionLink;

  const responses = {
    found: { ok: true, data: { found: true, executionId: EXEC_ID, taskId: TASK_ID } },
    notFound: { ok: true, data: { found: false, executionId: EXEC_ID } },
    unavailable: { ok: false, error: 'local history unavailable: work dir is not configured' },
  };
  let calls = 0;
  let mode = 'found';
  let gate = null;
  globalThis.window = {
    electronAPI: {
      acfConsole: {
        employeeLocalExecutionLookup: async () => {
          calls += 1;
          if (gate) await gate;
          if (mode === 'throw') throw new Error('boom');
          return responses[mode];
        },
      },
    },
  };

  const props = { executionId: EXEC_ID, name: 'report.txt' };
  const render = () => runner.render(() => Component({ ...props }));
  const buttonOf = (tree) => walk(tree).find((el) => el.type === ui.Button);
  const settle = async () => {
    await new Promise((done) => setImmediate(done));
    await new Promise((done) => setImmediate(done));
  };

  try {
    // ① 非法/缺 ID：禁用 + 原因，不点也不查。
    props.executionId = null;
    let tree = render();
    runner.flush();
    let button = buttonOf(tree);
    assert.equal(button.props.disabled, true, '缺执行 ID 应禁用');
    assert.equal(button.props.title, '缺少执行 ID，无法查询本机日志');
    await button.props.onClick();
    await settle();
    assert.equal(calls, 0, '缺 ID 不得发请求');
    assert.ok(!renderToStaticMarkup(tree).includes('本机历史'), '缺 ID 不应出现结果提示');

    // ② 点一次 → 查询中禁用（第二次点击被吞，防重复）。
    props.executionId = EXEC_ID;
    tree = render();
    runner.flush();
    button = buttonOf(tree);
    assert.equal(button.props.disabled, false);
    let resolveGate = null;
    gate = new Promise((done) => {
      resolveGate = done;
    });
    button.props.onClick();
    await settle();
    tree = render();
    runner.flush();
    assert.ok(renderToStaticMarkup(tree).includes('查询中…'), '请求中应显示查询中');
    assert.equal(buttonOf(tree).props.disabled, true, '请求中应禁用');
    button.props.onClick(); // 第二次点击（旧 tree 的 handler）
    await settle();
    assert.equal(calls, 1, '重复点击不得发第二次请求');
    gate = null;
    resolveGate();
    await settle();

    // ③ found：提示 + 跳本机历史详情（用主进程回的原样 ID）。
    tree = render();
    runner.flush();
    tabSwitches.length = 0;
    calls = 0;
    mode = 'found';
    buttonOf(tree).props.onClick();
    await settle();
    tree = render();
    runner.flush();
    assert.equal(calls, 1, '点击应查一次');
    assert.equal(tabSwitches.length, 1, 'found 应触发一次跳转');
    assert.deepEqual(tabSwitches[0][1], { historyExecutionId: EXEC_ID }, '跳转带原样执行 ID');
    let markup = renderToStaticMarkup(tree);
    assert.ok(markup.includes('已在本机历史找到这次执行'), 'found 应有提示');

    // ④ notFound：明说不在本机，且**不跳**、不出现日志内容。
    mode = 'notFound';
    calls = 0;
    tabSwitches.length = 0;
    buttonOf(tree).props.onClick();
    await settle();
    tree = render();
    runner.flush();
    markup = renderToStaticMarkup(tree);
    assert.equal(calls, 1);
    assert.equal(tabSwitches.length, 0, '不在本机不得跳历史页');
    assert.ok(markup.includes('该执行不在本机（可能由其它执行器运行）'), '应如实说不在本机');
    assert.ok(!markup.includes('暂无日志'), '不得伪造「暂无日志」');
    assert.ok(!markup.includes('11111111'), '不得展示执行 ID/路径等细节');
    assert.equal(buttonOf(tree).props.disabled, false, '不在本机仍可再查');

    // ⑤ 失败：错误文案 + 可重试（不是「不在本机」）。
    mode = 'unavailable';
    calls = 0;
    tabSwitches.length = 0;
    buttonOf(tree).props.onClick();
    await settle();
    tree = render();
    runner.flush();
    markup = renderToStaticMarkup(tree);
    assert.equal(calls, 1);
    assert.equal(tabSwitches.length, 0);
    assert.ok(markup.includes('本机历史不可用'), '失败应显示不可用文案');
    assert.ok(!markup.includes('不在本机'), '失败不得伪装成「不在本机」');
    assert.equal(buttonOf(tree).props.disabled, false, '失败后允许重试');

    // ⑥ 桥抛错：ipc_failed 文案，不跳。
    mode = 'throw';
    calls = 0;
    tabSwitches.length = 0;
    buttonOf(tree).props.onClick();
    await settle();
    tree = render();
    runner.flush();
    assert.equal(tabSwitches.length, 0);
    assert.ok(renderToStaticMarkup(tree).includes('查询失败'), '抛错应给可理解文案');

    // ⑦ 切 executionId：清掉上一次结果，不串号、不再显示旧提示。
    mode = 'found';
    props.executionId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    tree = render();
    runner.flush();
    tree = render(); // effect 里的 setOutcome(null) 生效后重渲染（不然断言的是旧树）
    runner.flush();
    markup = renderToStaticMarkup(tree);
    assert.ok(!markup.includes('查询失败'), '切执行后应清掉旧提示');
    assert.ok(!markup.includes('该执行不在本机'), '切执行后不得残留旧结论');
    assert.equal(buttonOf(tree).props.disabled, false);
  } finally {
    delete globalThis.window;
  }
});

// ── ⑦ 静态护栏 ──────────────────────────────────────────────────────────────

await test('护栏：不读文件系统 / 不 fetch / 不展示路径 / 不伪造日志正文', () => {
  const component = readFileSync(resolve(here, 'LocalExecutionLink.tsx'), 'utf8');
  const module = readFileSync(resolve(here, 'local-execution-link.ts'), 'utf8');
  for (const source of [component, module]) {
    for (const banned of ["node:fs", "from 'fs'", "readFileSync", 'fetch(', 'XMLHttpRequest', 'dangerouslySetInnerHTML']) {
      assert.ok(!source.includes(banned), `不得出现 ${banned}`);
    }
  }
  // 组件不得自己拼切页事件/直连主进程：一律经 local-execution-link。
  assert.ok(!component.includes("from '../tab-switch'"), '组件不得直接 import tab-switch');
  assert.ok(!component.includes("from '../api'"), '组件不得直连员工 api');
  assert.ok(!component.includes('CUSTOM_EVENT'), '组件不得自造事件');
  assert.ok(component.includes('lookupLocalExecution'), '组件应经 link 模块查询');
  assert.ok(component.includes('openLocalHistory'), '组件应经 link 模块跳转');
  assert.ok(component.includes("tLink('localLog.action.view')") || component.includes('view.buttonLabel'), '按钮文案应来自文案表');
  // 不展示任何日志正文/路径类字段。
  for (const banned of ['artifactPaths', 'logPath', 'logs/', 'readLog', 'LOG_TEXT', 'taskName']) {
    assert.ok(!component.includes(banned), `不得渲染 ${banned}（只读跳转，不展示日志正文/路径）`);
  }
  assert.ok(module.includes('employeeLocalExecutionLookup'), '桥名应与 main 的 channel 对应');
  assert.ok(module.includes("requestTabSwitch('history'"), '跳转应复用历史深链');
  assert.ok(!module.includes('historyStatusFilter'), '跳转只带 historyExecutionId，不额外加过滤');
});

console.log(`\nlocal-execution-link.selftest: ${passed} passed`);

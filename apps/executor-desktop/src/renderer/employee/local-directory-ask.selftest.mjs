/**
 * C6 原生员工模块「询问本地目录」渲染层 selftest（裸 Node，ts.transpileModule 逐文件求值）。
 *
 * 运行：node src/renderer/employee/local-directory-ask.selftest.mjs
 * 覆盖：
 *  ① zh/en 文案键位严格一致 + 桥方法名字面量；
 *  ② 问题归一（trim / 1..4000 / 非字符串一律拒绝）；
 *  ③ 响应归一（回答 / 5 个拒绝状态 / error 信封 / 坏形状一律 invalid 不冒充回答）；
 *  ④ 文案与色调映射（不可用=warning，缺桥/失败=danger）；
 *  ⑤ 组件行为：active=false 不渲染、缺桥不崩、问题空拦截不调桥、
 *     已回答/拒绝/不支持/错误信封/桥抛异常、关闭复位、切会话清空、在途响应序号失效；
 *  ⑥ 源码护栏：不直接读 fs、不展示文件路径/目录路径、不 fetch、不写 localStorage、
 *     不 import ./api、桥动态读取、SessionPane 只挂一次。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { createLucideStub, createUiStub } from '../local-agent/selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));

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
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`local-directory-ask selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireShim, mod, mod.exports);
  return mod.exports;
}

const view = loadTsModule(resolve(here, 'local-directory-ask-view.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const viewEn = loadTsModule(resolve(here, 'local-directory-ask-view.ts'), {
  '../i18n': { resolveRendererLocale: () => 'en' },
});

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

async function testAsync(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

test('zh/en 文案键位严格一致 + 桥方法名字面量', () => {
  const zh = Object.keys(view.EMPLOYEE_LOCAL_DIRECTORY_ASK_TEXTS.zh).sort();
  const en = Object.keys(view.EMPLOYEE_LOCAL_DIRECTORY_ASK_TEXTS.en).sort();
  assert.equal(zh.length, en.length, `键数量不一致 zh=${zh.length} en=${en.length}`);
  for (const key of zh) assert.ok(en.includes(key), `en 缺少键 ${key}`);
  // 两种语言同键必须同类型（函数条目不能一边是字符串，否则插值静默丢失）
  for (const key of zh) {
    const zhEntry = view.EMPLOYEE_LOCAL_DIRECTORY_ASK_TEXTS.zh[key];
    const enEntry = view.EMPLOYEE_LOCAL_DIRECTORY_ASK_TEXTS.en[key];
    assert.equal(typeof zhEntry, typeof enEntry, `键 ${key} 的 zh/en 类型不一致`);
    assert.ok(typeof zhEntry === 'function' || zhEntry.length > 0, `键 ${key} 的 zh 文案不得为空`);
  }
  assert.equal(view.EMPLOYEE_LOCAL_DIRECTORY_ASK_BRIDGE, 'employeeLocalDirectoryAsk');
  assert.equal(view.tLocalDirectoryAsk('localDirectoryAsk.action'), '询问本地目录');
  assert.equal(viewEn.tLocalDirectoryAsk('localDirectoryAsk.action'), 'Ask about a local directory');
  assert.equal(view.tLocalDirectoryAsk('localDirectoryAsk.counter', 12), '12/4000');
});

test('问题归一：trim、1..4000、非字符串/空白拒绝', () => {
  assert.deepEqual(view.normalizeLocalDirectoryAskQuestion('  这个目录里有什么？ '), {
    ok: true,
    question: '这个目录里有什么？',
  });
  assert.deepEqual(view.normalizeLocalDirectoryAskQuestion('x'.repeat(4000)), {
    ok: true,
    question: 'x'.repeat(4000),
  });
  const bad = view.normalizeLocalDirectoryAskQuestion('x'.repeat(4001));
  assert.equal(bad.ok, false);
  assert.equal(bad.ok ? '' : bad.error, '问题需为 1–4000 字。');
  for (const value of ['', '   ', undefined, null, 42, {}, ['q']]) {
    const parsed = view.normalizeLocalDirectoryAskQuestion(value);
    assert.equal(parsed.ok, false, `非法问题必须拒绝：${String(value)}`);
  }
  assert.equal(viewEn.normalizeLocalDirectoryAskQuestion('').error, 'The question must be 1–4000 characters.');
});

test('响应归一：回答 / 拒绝状态 / error 信封 / 坏形状', () => {
  assert.deepEqual(view.normalizeLocalDirectoryAskResponse({ ok: true, data: { status: 'answered', answer: '  模型摘要  ' } }), {
    status: 'answered',
    answer: '模型摘要',
  });
  for (const status of ['denied', 'cancelled', 'unavailable', 'unsupported', 'failed']) {
    assert.deepEqual(
      view.normalizeLocalDirectoryAskResponse({ ok: true, data: { status, extra: 'dropped' } }),
      { status },
    );
  }
  assert.deepEqual(view.normalizeLocalDirectoryAskResponse({ ok: false, error: ' 未登录或会话已失效 ' }), {
    status: 'failed',
    error: '未登录或会话已失效',
  });
  assert.deepEqual(view.normalizeLocalDirectoryAskResponse({ ok: false }), { status: 'failed' });
  const dirty = view.normalizeLocalDirectoryAskResponse({ ok: false, error: 'a\u0000b\nc' });
  assert.equal(dirty.status, 'failed');
  assert.equal(dirty.error, 'a b c', '控制字符必须清成空格');
  for (const value of [
    null,
    undefined,
    'ok',
    [],
    { ok: true },
    { ok: true, data: null },
    { ok: true, data: { status: 'answered' } },
    { ok: true, data: { status: 'answered', answer: '   ' } },
    { ok: true, data: { status: 'approved' } },
    { ok: 'true', data: { status: 'answered', answer: 'x' } },
  ]) {
    assert.deepEqual(
      view.normalizeLocalDirectoryAskResponse(value),
      { status: 'invalid' },
      `坏形状必须 invalid：${JSON.stringify(value)}`,
    );
  }
  const long = view.normalizeLocalDirectoryAskResponse({
    ok: true,
    data: { status: 'answered', answer: 'a'.repeat(9000) },
  });
  assert.ok(long);
  assert.equal(long.answer.length, 8000, 'answer 超长截断');
});

test('文案 / 色调 / 短标签映射', () => {
  const answered = { status: 'answered', answer: '答案正文' };
  assert.equal(view.localDirectoryAskMessage(answered), '答案正文');
  assert.equal(view.localDirectoryAskTone(answered), 'success');
  assert.equal(view.localDirectoryAskLabel(answered), '已回答');

  assert.ok(view.localDirectoryAskMessage({ status: 'denied' }).includes('你拒绝了本次目录读取'));
  assert.equal(view.localDirectoryAskTone({ status: 'denied' }), 'neutral');
  assert.equal(view.localDirectoryAskLabel({ status: 'denied' }), '已拒绝');

  assert.ok(view.localDirectoryAskMessage({ status: 'cancelled' }).includes('已取消本次本地目录提问'));
  assert.equal(view.localDirectoryAskTone({ status: 'cancelled' }), 'neutral');
  assert.equal(view.localDirectoryAskLabel({ status: 'cancelled' }), '已取消');

  assert.ok(view.localDirectoryAskMessage({ status: 'unavailable' }).includes('当前不可用'));
  assert.equal(view.localDirectoryAskTone({ status: 'unavailable' }), 'warning');
  assert.equal(view.localDirectoryAskLabel({ status: 'unavailable' }), '不可用');

  // 不支持：既要说明「没有可读文本文件」，也要说明「平台不支持」
  const unsupported = view.localDirectoryAskMessage({ status: 'unsupported' });
  assert.ok(unsupported.includes('没有可读的文本文件'), '不支持需说明目录没有可读文本文件');
  assert.ok(unsupported.includes('不支持'), '不支持需说明平台限制');
  assert.equal(view.localDirectoryAskTone({ status: 'unsupported' }), 'neutral');
  assert.equal(view.localDirectoryAskLabel({ status: 'unsupported' }), '不支持');

  assert.equal(view.localDirectoryAskMessage({ status: 'failed' }), '本地目录问答失败，请稍后重试。');
  assert.equal(
    view.localDirectoryAskMessage({ status: 'failed', error: 'bind 被拒绝' }),
    '本地目录问答失败：bind 被拒绝',
  );
  assert.equal(view.localDirectoryAskTone({ status: 'failed' }), 'danger');

  assert.ok(view.localDirectoryAskMessage({ status: 'invalid' }).includes('无法识别'));
  assert.equal(view.localDirectoryAskTone({ status: 'invalid' }), 'danger');
  assert.ok(view.localDirectoryAskMessage({ status: 'bridge-missing' }).includes('缺少本地目录问答桥接'));
  assert.equal(view.localDirectoryAskTone({ status: 'bridge-missing' }), 'danger');
  assert.equal(view.localDirectoryAskLabel({ status: 'bridge-missing' }), '桥接缺失');

  assert.ok(viewEn.localDirectoryAskMessage({ status: 'denied' }).includes('did not receive'));
  assert.equal(viewEn.localDirectoryAskLabel({ status: 'unavailable' }), 'Unavailable');
});

// ── 组件 harness（与 local-file-ask.selftest.mjs 同款最小 hook 运行器）─────────
function makeHookRunner() {
  const state = new Map();
  const refs = new Map();
  const memo = new Map();
  const effects = new Map();
  const cleanups = new Map();
  let cursor = 0;
  const pending = [];
  const changed = (prev, next) => !prev
    || !Array.isArray(next)
    || next.length !== prev.length
    || next.some((value, i) => !Object.is(value, prev[i]));
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [state.get(i), (value) => {
        state.set(i, typeof value === 'function' ? value(state.get(i)) : value);
      }];
    },
    useRef(init) {
      const i = cursor++;
      if (!refs.has(i)) refs.set(i, typeof init === 'function' ? init() : { current: init });
      return refs.get(i);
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

function findByTestId(tree, id) {
  return walk(tree).find((node) => node.props?.['data-testid'] === id);
}

function findButton(tree, label) {
  return walk(tree).find(
    (node) => typeof node.props?.onClick === 'function' && textOf(node).trim() === label,
  );
}

async function componentTests() {
  const runner = makeHookRunner();
  const reactStub = {
    ...React,
    __esModule: true,
    default: React,
    useState: (...args) => runner.hooks.useState(...args),
    useEffect: (...args) => runner.hooks.useEffect(...args),
    useMemo: (...args) => runner.hooks.useMemo(...args),
    useCallback: (...args) => runner.hooks.useCallback(...args),
    useRef: (...args) => runner.hooks.useRef(...args),
  };
  const module = loadTsModule(resolve(here, 'employee-local-directory-ask.tsx'), {
    react: reactStub,
    'lucide-react': createLucideStub(React.createElement),
    '../ui': createUiStub(React.createElement),
    '../ipc-error': {
      ipcErrorMessage: (err) => (err instanceof Error ? err.message : String(err))
        .replace(/^Error invoking remote method '[^']*':\s*/, ''),
    },
    './shared': {
      InlineError: ({ message }) => (message
        ? React.createElement('div', { 'data-testid': 'inline-error' }, message)
        : null),
    },
    './local-directory-ask-view': view,
  });
  const Component = module.default;
  const props = { sessionId: 'bc310d07-0953-4d12-8abe-46366820d81b', active: true };
  const render = () => runner.render(() => Component({ ...props }));
  const settle = () => new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
  /** 把组件拉回「入口按钮」空闲态（同一 hook 状态跨用例复用，避免用例间耦合）。 */
  const resetUi = () => {
    const tree = render();
    if (findByTestId(tree, 'employee-local-directory-ask-trigger')) return;
    const close = findButton(tree, '关闭');
    if (close) close.props.onClick();
    const cancel = findButton(render(), '取消');
    if (cancel) cancel.props.onClick();
  };

  const answerBridge = async (input) => ({
    ok: true,
    data: { status: 'answered', answer: `关于「${input.question}」的摘要` },
  });

  await testAsync('组件：active=false 不渲染，active=true 显示入口按钮（与询问本地文件并列）', async () => {
    props.active = false;
    assert.equal(render(), null, 'active=false 必须返回 null（不挂隐藏原生对话框入口）');
    props.active = true;
    let tree = render();
    assert.ok(findByTestId(tree, 'employee-local-directory-ask-trigger'), '应有「询问本地目录」按钮');
    assert.ok(textOf(tree).includes('询问本地目录'), '按钮文案');
    assert.ok(!findByTestId(tree, 'employee-local-directory-ask-input'), '初始不展开表单');
    assert.equal(findByTestId(tree, 'employee-local-directory-ask-result'), undefined, '初始无结果卡');
  });

  await testAsync('组件：展开表单 → 空问题被拦（不调桥）→ 缺桥诚实提示不崩', async () => {
    let tree = render();
    findByTestId(tree, 'employee-local-directory-ask-trigger').props.onClick();
    tree = render();
    const input = findByTestId(tree, 'employee-local-directory-ask-input');
    assert.ok(input, '应展开输入框');
    assert.ok(textOf(tree).includes('可读的文本文件'), '应提示只读目录下可读文本文件');
    assert.equal(textOf(tree).includes('不显示文件名或目录路径'), true, '应声明不显示路径');

    const calls = [];
    globalThis.window = {
      electronAPI: { acfConsole: { employeeLocalDirectoryAsk: (arg) => { calls.push(arg); return answerBridge(arg); } } },
    };
    findByTestId(render(), 'employee-local-directory-ask-submit').props.onClick();
    tree = render();
    // InlineError 是函数组件元素，walk 只看 host 元素，故按 props.message 断言。
    assert.ok(
      walk(tree).some((node) => node.props?.message === '问题需为 1–4000 字。'),
      '空问题应就地报错',
    );
    assert.equal(calls.length, 0, '空问题绝不得调桥（不自动发送）');

    findByTestId(render(), 'employee-local-directory-ask-input').props.onChange({
      target: { value: '  这个目录里有什么？ ' },
    });
    delete globalThis.window.electronAPI.acfConsole.employeeLocalDirectoryAsk;
    findByTestId(render(), 'employee-local-directory-ask-submit').props.onClick();
    await settle();
    await settle();
    tree = render();
    assert.ok(findByTestId(tree, 'employee-local-directory-ask-result'), '缺桥应给出结果卡片');
    assert.ok(
      textOf(tree).includes('当前客户端缺少本地目录问答桥接'),
      '缺桥必须明确提示升级客户端，不能静默失败',
    );
    assert.equal(findByTestId(tree, 'employee-local-directory-ask-answer'), undefined, '缺桥不得渲染回答');
  });

  await testAsync('组件：已回答展示正文（问题 trim 后传桥、只传 sessionId+question）；关闭后复位到入口按钮', async () => {
    const calls = [];
    globalThis.window = {
      electronAPI: { acfConsole: { employeeLocalDirectoryAsk: (arg) => { calls.push(arg); return answerBridge(arg); } } },
    };
    findByTestId(render(), 'employee-local-directory-ask-result');
    findButton(render(), '关闭').props.onClick();
    let tree = render();
    findByTestId(tree, 'employee-local-directory-ask-trigger').props.onClick();
    tree = render();
    findByTestId(tree, 'employee-local-directory-ask-input').props.onChange({
      target: { value: '  这个目录里有什么？ ' },
    });
    render();
    findByTestId(render(), 'employee-local-directory-ask-submit').props.onClick();
    await settle();
    await settle();
    tree = render();
    const answer = findByTestId(tree, 'employee-local-directory-ask-answer');
    assert.ok(answer, '回答必须展示');
    assert.ok(textOf(answer).includes('关于「这个目录里有什么？」的摘要'), '问题应 trim 后传给桥');
    assert.equal(calls.length, 1, '一次点击只调一次桥');
    assert.deepEqual(Object.keys(calls[0]).sort(), ['question', 'sessionId'], '入参只允许 sessionId+question');
    assert.equal(calls[0].sessionId, props.sessionId);
    assert.equal(findByTestId(tree, 'employee-local-directory-ask-input'), undefined, '结果态收起表单');
    assert.equal(findByTestId(tree, 'employee-local-directory-ask-message'), undefined, '回答态不显示拒绝文案');
    findButton(tree, '关闭').props.onClick();
    tree = render();
    assert.ok(findByTestId(tree, 'employee-local-directory-ask-trigger'), '关闭后回到入口按钮');
    assert.equal(findByTestId(tree, 'employee-local-directory-ask-answer'), undefined, '关闭后不再展示回答');
  });

  await testAsync('组件：拒绝 / 不支持 / 错误信封 / 桥抛异常四种结果都诚实展示', async () => {
    const runCase = async (bridgeImpl, questionText) => {
      globalThis.window = { electronAPI: { acfConsole: { employeeLocalDirectoryAsk: bridgeImpl } } };
      findByTestId(render(), 'employee-local-directory-ask-trigger').props.onClick();
      render();
      findByTestId(render(), 'employee-local-directory-ask-input').props.onChange({
        target: { value: questionText },
      });
      findByTestId(render(), 'employee-local-directory-ask-submit').props.onClick();
      await settle();
      await settle();
      return render();
    };

    let tree = await runCase(async () => ({ ok: true, data: { status: 'denied' } }), 'q1');
    assert.ok(textOf(tree).includes('你拒绝了本次目录读取'), '拒绝文案');
    assert.ok(findByTestId(tree, 'employee-local-directory-ask-result'), '拒绝必须有结果卡');
    findButton(render(), '关闭').props.onClick();

    tree = await runCase(async () => ({ ok: true, data: { status: 'unsupported' } }), 'q2');
    assert.ok(textOf(tree).includes('没有可读的文本文件'), '不支持文案要说明目录没有可读文本文件');
    assert.equal(findByTestId(tree, 'employee-local-directory-ask-answer'), undefined, '不支持不得渲染回答');
    findButton(render(), '关闭').props.onClick();

    tree = await runCase(async () => ({ ok: false, error: '无法创建本地目录访问票据' }), 'q3');
    assert.ok(
      textOf(tree).includes('本地目录问答失败：无法创建本地目录访问票据'),
      '错误信封应展示脱敏原因',
    );
    findButton(render(), '关闭').props.onClick();

    tree = await runCase(async () => {
      throw new Error("Error invoking remote method 'acfConsole:employeeLocalDirectoryAsk': boom");
    }, 'q4');
    const text = textOf(tree);
    assert.ok(text.includes('本地目录问答失败：boom'), '异常原因应经 ipcErrorMessage 剥前缀');
    assert.equal(text.includes('Error invoking remote method'), false, '不得暴露 Electron 前缀');
  });

  await testAsync('组件：切会话清空已展示的回答（回答只属于当前会话）', async () => {
    resetUi();
    globalThis.window = { electronAPI: { acfConsole: { employeeLocalDirectoryAsk: answerBridge } } };
    findByTestId(render(), 'employee-local-directory-ask-trigger').props.onClick();
    render();
    findByTestId(render(), 'employee-local-directory-ask-input').props.onChange({ target: { value: 'q5' } });
    findByTestId(render(), 'employee-local-directory-ask-submit').props.onClick();
    await settle();
    await settle();
    assert.ok(findByTestId(render(), 'employee-local-directory-ask-answer'), '先有回答');
    props.sessionId = '0f25b8be-9d38-4a63-9fb0-1f8a2f7e4b1a';
    render();
    runner.flush();
    render();
    assert.equal(findByTestId(render(), 'employee-local-directory-ask-answer'), undefined, '切会话必须清空回答');
    assert.equal(findByTestId(render(), 'employee-local-directory-ask-result'), undefined, '切会话必须清空结果卡片');
    assert.ok(findByTestId(render(), 'employee-local-directory-ask-trigger'), '回到入口按钮');
    props.sessionId = 'bc310d07-0953-4d12-8abe-46366820d81b';
    render();
    runner.flush();
    delete globalThis.window;
  });

  await testAsync('组件：旧会话的在途响应不得落到新会话（序号失效）', async () => {
    resetUi();
    let release;
    const slowBridge = () => new Promise((resolvePromise) => {
      release = resolvePromise;
    });
    globalThis.window = { electronAPI: { acfConsole: { employeeLocalDirectoryAsk: slowBridge } } };
    props.sessionId = 'bc310d07-0953-4d12-8abe-46366820d81b';
    render();
    findByTestId(render(), 'employee-local-directory-ask-trigger').props.onClick();
    render();
    findByTestId(render(), 'employee-local-directory-ask-input').props.onChange({ target: { value: 'q6' } });
    findByTestId(render(), 'employee-local-directory-ask-submit').props.onClick();
    await settle();
    assert.ok(textOf(render()).includes('正在处理'), '请求中应有明确进度文案');
    props.sessionId = '0f25b8be-9d38-4a63-9fb0-1f8a2f7e4b1a';
    render();
    runner.flush();
    release({ ok: true, data: { status: 'answered', answer: '旧会话回答' } });
    await settle();
    await settle();
    assert.equal(textOf(render()).includes('旧会话回答'), false, '切会话后在途响应必须丢弃');
    assert.equal(findByTestId(render(), 'employee-local-directory-ask-result'), undefined, '也不得凭空出现结果卡');
    delete globalThis.window;
  });
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function sourceGuardTests() {
  test('组件护栏：动态读桥、会话重置、无本地存储、不接触路径、不直接摸文件系统', () => {
    const raw = readFileSync(resolve(here, 'employee-local-directory-ask.tsx'), 'utf8');
    const src = stripComments(raw);
    const viewSrc = stripComments(readFileSync(resolve(here, 'local-directory-ask-view.ts'), 'utf8'));
    assert.ok(!src.includes("from './api'"), '组件不得 import ./api');
    assert.ok(!src.includes('employeeLocalDirectoryAsk('), '不允许静态直调未声明的桥方法签名');
    assert.ok(src.includes('readAskBridge'), '桥必须动态读取（缺桥可兜底）');
    assert.ok(src.includes('EMPLOYEE_LOCAL_DIRECTORY_ASK_BRIDGE'), '桥方法名必须走 view 单一字面量');
    assert.ok(viewSrc.includes("'employeeLocalDirectoryAsk'"), 'view 必须持有字面量桥方法名（与主进程 channel 同名）');
    assert.ok(src.includes('typeof fn ==='), '运行期形状判定');
    assert.ok(src.includes('[sessionId]'), 'sessionId 变化必须触发重置');
    assert.ok(src.includes('requestRef'), '在途响应必须有序号失效');
    assert.ok(src.includes('aliveRef'), '卸载后不得再写状态');
    assert.ok(!src.includes('localStorage'), '不得本地存储问题/回答');
    assert.ok(!src.includes('filePath'), '不得展示或接收文件路径');
    assert.ok(!src.includes('fileName'), '不得展示文件名');
    assert.ok(!src.includes('directoryPath') && !src.includes('dirPath'), '不得展示目录路径');
    assert.ok(!/from 'node:fs'|from 'fs'|require\(['"]fs/.test(src), '组件不得直接读文件系统（只允许走桥）');
    assert.ok(!/readdir|readFile|statSync|opendir/.test(src), '组件不得自行枚举目录');
    assert.ok(!/fetch\s*\(|XMLHttpRequest/.test(src), '渲染层不得自行发网络请求');
    assert.ok(/role|InlineError|text-danger/.test(src), '错误态必须可见');
    assert.ok(src.includes("'localDirectoryAsk.answeredHint'"), '回答区应说明不写入会话');
    assert.ok(!/from 'node:fs'|require\(['"]fs/.test(viewSrc), '纯函数不得读文件系统');
    assert.ok(!/fetch\s*\(/.test(viewSrc), '纯函数不得发网络请求');
    assert.ok(!viewSrc.includes('electronAPI') && !viewSrc.includes('acfConsole'), '纯函数不得碰 IPC');
    assert.ok(!viewSrc.includes('localStorage'), '纯函数不得碰本地存储');
    assert.ok(!/console\./.test(src) && !/console\./.test(viewSrc), '渲染层不得打印');
  });

  test('接线护栏：SessionPane 只挂一次（与询问本地文件并列）', () => {
    const pane = stripComments(readFileSync(resolve(here, 'SessionPane.tsx'), 'utf8'));
    const mounts = pane.match(/<EmployeeLocalDirectoryAsk\b/g) ?? [];
    assert.equal(mounts.length, 1, `SessionPane 必须且只能挂载一次，实际 ${mounts.length} 次`);
    assert.ok(
      pane.includes("from './employee-local-directory-ask'"),
      'SessionPane 必须从切片模块 import（不得内联实现）',
    );
    assert.ok(
      pane.includes('<EmployeeLocalDirectoryAsk sessionId={sessionId} active={active} />'),
      '挂载必须透传 sessionId + active',
    );
    assert.ok(
      pane.indexOf('<EmployeeLocalFileAsk') >= 0
      && pane.indexOf('<EmployeeLocalFileAsk') < pane.indexOf('<EmployeeLocalDirectoryAsk'),
      '本地目录入口应紧跟本地文件入口之后',
    );
  });
}

await componentTests();
sourceGuardTests();

console.log(`local-directory-ask selftest ok (${passed} tests)`);

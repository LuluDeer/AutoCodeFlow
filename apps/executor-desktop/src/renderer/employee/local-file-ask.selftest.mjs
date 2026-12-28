/**
 * C5 原生员工模块「询问本地文件」渲染层 selftest（裸 Node，ts.transpileModule 逐文件求值）。
 *
 * 运行：node src/renderer/employee/local-file-ask.selftest.mjs
 * 覆盖：
 *  ① zh/en 文案键位严格一致；
 *  ② 问题归一（trim / 1..4000 / 非字符串一律拒绝）；
 *  ③ 响应归一（回答 / 5 个拒绝状态 / error 信封 / 坏形状一律 invalid 不冒充回答）；
 *  ④ 文案与色调映射（不可用=warning，缺桥/失败=danger）；
 *  ⑤ 组件行为：active=false 不渲染、缺桥不崩、问题空拦截、
 *     回答/拒绝/信封失败/异常失败、关闭复位、切会话清空回答；
 *  ⑥ 源码护栏：不碰 ./api、不写 localStorage、不展示路径、桥动态读取、切会话重置。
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
    throw new Error(`local-file-ask selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireShim, mod, mod.exports);
  return mod.exports;
}

const view = loadTsModule(resolve(here, 'local-file-ask-view.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const viewEn = loadTsModule(resolve(here, 'local-file-ask-view.ts'), {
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

test('zh/en 文案键位严格一致', () => {
  const zh = Object.keys(view.EMPLOYEE_LOCAL_FILE_ASK_TEXTS.zh).sort();
  const en = Object.keys(view.EMPLOYEE_LOCAL_FILE_ASK_TEXTS.en).sort();
  assert.equal(zh.length, en.length, `键数量不一致 zh=${zh.length} en=${en.length}`);
  for (const key of zh) assert.ok(en.includes(key), `en 缺少键 ${key}`);
  assert.equal(view.tLocalFileAsk('localFileAsk.action'), '询问本地文件');
  assert.equal(viewEn.tLocalFileAsk('localFileAsk.action'), 'Ask about a local file');
  assert.equal(view.tLocalFileAsk('localFileAsk.counter', 12), '12/4000');
});

test('问题归一：trim、1..4000、非字符串/空白拒绝', () => {
  assert.deepEqual(view.normalizeLocalFileAskQuestion('  这份日报讲了什么？ '), {
    ok: true,
    question: '这份日报讲了什么？',
  });
  assert.deepEqual(view.normalizeLocalFileAskQuestion('x'.repeat(4000)), {
    ok: true,
    question: 'x'.repeat(4000),
  });
  const bad = view.normalizeLocalFileAskQuestion('x'.repeat(4001));
  assert.equal(bad.ok, false);
  assert.equal(bad.ok ? '' : bad.error, '问题需为 1–4000 字。');
  for (const value of ['', '   ', undefined, null, 42, {}, ['q']]) {
    const parsed = view.normalizeLocalFileAskQuestion(value);
    assert.equal(parsed.ok, false, `非法问题必须拒绝：${String(value)}`);
  }
  assert.equal(viewEn.normalizeLocalFileAskQuestion('').error, 'The question must be 1–4000 characters.');
});

test('响应归一：回答 / 拒绝状态 / error 信封 / 坏形状', () => {
  assert.deepEqual(view.normalizeLocalFileAskResponse({ ok: true, data: { status: 'answered', answer: '  模型摘要  ' } }), {
    status: 'answered',
    answer: '模型摘要',
  });
  for (const status of ['denied', 'cancelled', 'unavailable', 'unsupported', 'failed']) {
    assert.deepEqual(
      view.normalizeLocalFileAskResponse({ ok: true, data: { status, extra: 'dropped' } }),
      { status },
    );
  }
  assert.deepEqual(view.normalizeLocalFileAskResponse({ ok: false, error: ' 未登录或会话已失效 ' }), {
    status: 'failed',
    error: '未登录或会话已失效',
  });
  assert.deepEqual(view.normalizeLocalFileAskResponse({ ok: false }), { status: 'failed' });
  const dirty = view.normalizeLocalFileAskResponse({ ok: false, error: 'a\u0000b\nc' });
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
      view.normalizeLocalFileAskResponse(value),
      { status: 'invalid' },
      `坏形状必须 invalid：${JSON.stringify(value)}`,
    );
  }
  const long = view.normalizeLocalFileAskResponse({
    ok: true,
    data: { status: 'answered', answer: 'a'.repeat(9000) },
  });
  assert.ok(long);
  assert.equal(long.answer.length, 8000, 'answer 超长截断');
});

test('文案 / 色调 / 短标签映射', () => {
  const answered = { status: 'answered', answer: '答案正文' };
  assert.equal(view.localFileAskMessage(answered), '答案正文');
  assert.equal(view.localFileAskTone(answered), 'success');
  assert.equal(view.localFileAskLabel(answered), '已回答');

  assert.equal(view.localFileAskMessage({ status: 'denied' }), '你拒绝了本次文件读取，模型没有收到文件内容。');
  assert.equal(view.localFileAskTone({ status: 'denied' }), 'neutral');
  assert.equal(view.localFileAskLabel({ status: 'denied' }), '已拒绝');

  assert.equal(view.localFileAskMessage({ status: 'cancelled' }), '已取消本次本地文件提问，没有读取任何文件。');
  assert.equal(view.localFileAskTone({ status: 'cancelled' }), 'neutral');

  assert.ok(view.localFileAskMessage({ status: 'unavailable' }).includes('当前不可用'));
  assert.equal(view.localFileAskTone({ status: 'unavailable' }), 'warning');
  assert.equal(view.localFileAskLabel({ status: 'unavailable' }), '不可用');

  assert.ok(view.localFileAskMessage({ status: 'unsupported' }).includes('不支持'));
  assert.equal(view.localFileAskTone({ status: 'unsupported' }), 'neutral');

  assert.equal(view.localFileAskMessage({ status: 'failed' }), '本地文件问答失败，请稍后重试。');
  assert.equal(
    view.localFileAskMessage({ status: 'failed', error: 'bind 被拒绝' }),
    '本地文件问答失败：bind 被拒绝',
  );
  assert.equal(view.localFileAskTone({ status: 'failed' }), 'danger');

  assert.ok(view.localFileAskMessage({ status: 'invalid' }).includes('无法识别'));
  assert.equal(view.localFileAskTone({ status: 'invalid' }), 'danger');
  assert.ok(view.localFileAskMessage({ status: 'bridge-missing' }).includes('缺少本地文件问答桥接'));
  assert.equal(view.localFileAskTone({ status: 'bridge-missing' }), 'danger');
  assert.equal(view.localFileAskLabel({ status: 'bridge-missing' }), '桥接缺失');

  assert.equal(viewEn.localFileAskMessage({ status: 'denied' }), 'You denied this file read, so the model did not receive the file.');
  assert.equal(viewEn.localFileAskLabel({ status: 'unavailable' }), 'Unavailable');
});

// ── 组件 harness（与 proactive.selftest.mjs 同款最小 hook 运行器）─────────────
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
  const module = loadTsModule(resolve(here, 'employee-local-file-ask.tsx'), {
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
    './local-file-ask-view': view,
  });
  const Component = module.default;
  const props = { sessionId: 'bc310d07-0953-4d12-8abe-46366820d81b', active: true };
  const render = () => runner.render(() => Component({ ...props }));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  /** 把组件拉回「入口按钮」空闲态（同一 hook 状态跨用例复用，避免用例间耦合）。 */
  const resetUi = () => {
    const tree = render();
    if (findByTestId(tree, 'employee-local-file-ask-trigger')) return;
    const close = findButton(tree, '关闭');
    if (close) close.props.onClick();
    const cancel = findButton(render(), '取消');
    if (cancel) cancel.props.onClick();
  };

  const answerBridge = async (input) => ({
    ok: true,
    data: { status: 'answered', answer: `关于「${input.question}」的摘要` },
  });

  await testAsync('组件：active=false 不渲染，active=true 显示入口按钮', async () => {
    props.active = false;
    assert.equal(render(), null, 'active=false 必须返回 null（不挂隐藏原生对话框入口）');
    props.active = true;
    let tree = render();
    assert.ok(findByTestId(tree, 'employee-local-file-ask-trigger'), '应有「询问本地文件」按钮');
    assert.ok(textOf(tree).includes('询问本地文件'), '按钮文案');
    assert.ok(!findByTestId(tree, 'employee-local-file-ask-input'), '初始不展开表单');
  });

  await testAsync('组件：展开表单 → 空问题被拦（不调桥）→ 缺桥诚实提示不崩', async () => {
    let tree = render();
    findByTestId(tree, 'employee-local-file-ask-trigger').props.onClick();
    tree = render();
    const input = findByTestId(tree, 'employee-local-file-ask-input');
    assert.ok(input, '应展开输入框');
    assert.equal(textOf(tree).includes('16 KiB'), true, '应提示单文件与发送范围');

    const submit = findByTestId(tree, 'employee-local-file-ask-submit');
    globalThis.window = { electronAPI: { acfConsole: { employeeLocalFileAsk: answerBridge } } };
    submit.props.onClick();
    tree = render();
    // InlineError 是函数组件元素，walk 只看 host 元素，故按 props.message 断言。
    assert.ok(
      walk(tree).some((node) => node.props?.message === '问题需为 1–4000 字。'),
      '空问题应就地报错',
    );
    assert.equal(textOf(tree).includes('关于'), false, '空问题不得调桥');

    input.props.onChange({ target: { value: '  这份日报讲了什么？ ' } });
    tree = render();
    delete globalThis.window.electronAPI.acfConsole.employeeLocalFileAsk;
    findByTestId(tree, 'employee-local-file-ask-submit').props.onClick();
    await settle();
    await settle();
    tree = render();
    assert.ok(findByTestId(tree, 'employee-local-file-ask-result'), '缺桥应给出结果卡片');
    assert.ok(
      textOf(tree).includes('当前客户端缺少本地文件问答桥接'),
      '缺桥必须明确提示升级客户端，不能静默失败',
    );
    assert.equal(findByTestId(tree, 'employee-local-file-ask-answer'), undefined, '缺桥不得渲染回答');
  });

  await testAsync('组件：已回答展示正文；关闭后复位到入口按钮', async () => {
    globalThis.window = { electronAPI: { acfConsole: { employeeLocalFileAsk: answerBridge } } };
    // 从缺桥结果卡片回到表单
    findByTestId(render(), 'employee-local-file-ask-result');
    const closeBtn = findButton(render(), '关闭');
    closeBtn.props.onClick();
    let tree = render();
    findByTestId(tree, 'employee-local-file-ask-trigger').props.onClick();
    tree = render();
    findByTestId(tree, 'employee-local-file-ask-input').props.onChange({
      target: { value: '  这份日报讲了什么？ ' },
    });
    tree = render();
    findByTestId(tree, 'employee-local-file-ask-submit').props.onClick();
    await settle();
    await settle();
    tree = render();
    const answer = findByTestId(tree, 'employee-local-file-ask-answer');
    assert.ok(answer, '回答必须展示');
    assert.ok(textOf(answer).includes('关于「这份日报讲了什么？」的摘要'), '问题应 trim 后传给桥');
    assert.equal(findByTestId(tree, 'employee-local-file-ask-input'), undefined, '结果态收起表单');
    assert.equal(findByTestId(tree, 'employee-local-file-ask-message'), undefined, '回答态不显示拒绝文案');
    const close = findButton(tree, '关闭');
    assert.ok(close);
    close.props.onClick();
    tree = render();
    assert.ok(findByTestId(tree, 'employee-local-file-ask-trigger'), '关闭后回到入口按钮');
    assert.equal(findByTestId(tree, 'employee-local-file-ask-answer'), undefined, '关闭后不再展示回答');
  });

  await testAsync('组件：拒绝 / 错误信封 / 桥抛异常三种失败都诚实展示', async () => {
    const deniedBridge = async () => ({ ok: true, data: { status: 'denied' } });
    globalThis.window = { electronAPI: { acfConsole: { employeeLocalFileAsk: deniedBridge } } };
    findByTestId(render(), 'employee-local-file-ask-trigger').props.onClick();
    render();
    findByTestId(render(), 'employee-local-file-ask-input').props.onChange({ target: { value: 'q1' } });
    findByTestId(render(), 'employee-local-file-ask-submit').props.onClick();
    await settle();
    await settle();
    assert.ok(textOf(render()).includes('你拒绝了本次文件读取'), '拒绝文案');
    assert.equal(findButton(render(), '关闭').props.onClick(), undefined);

    const errorBridge = async () => ({ ok: false, error: '无法创建本地文件访问票据' });
    globalThis.window = { electronAPI: { acfConsole: { employeeLocalFileAsk: errorBridge } } };
    findByTestId(render(), 'employee-local-file-ask-trigger').props.onClick();
    render();
    findByTestId(render(), 'employee-local-file-ask-input').props.onChange({ target: { value: 'q2' } });
    findByTestId(render(), 'employee-local-file-ask-submit').props.onClick();
    await settle();
    await settle();
    assert.ok(
      textOf(render()).includes('本地文件问答失败：无法创建本地文件访问票据'),
      '错误信封应展示脱敏原因',
    );
    findButton(render(), '关闭').props.onClick();

    const throwingBridge = async () => {
      throw new Error("Error invoking remote method 'acfConsole:employeeLocalFileAsk': boom");
    };
    globalThis.window = { electronAPI: { acfConsole: { employeeLocalFileAsk: throwingBridge } } };
    render();
    findByTestId(render(), 'employee-local-file-ask-trigger').props.onClick();
    render();
    findByTestId(render(), 'employee-local-file-ask-input').props.onChange({ target: { value: 'q3' } });
    findByTestId(render(), 'employee-local-file-ask-submit').props.onClick();
    await settle();
    await settle();
    const text = textOf(render());
    assert.ok(text.includes('本地文件问答失败：boom'), '异常原因应经 ipcErrorMessage 剥前缀');
    assert.equal(text.includes('Error invoking remote method'), false, '不得暴露 Electron 前缀');
  });

  await testAsync('组件：切会话清空已展示的回答（回答只属于当前会话）', async () => {
    resetUi();
    globalThis.window = { electronAPI: { acfConsole: { employeeLocalFileAsk: answerBridge } } };
    findByTestId(render(), 'employee-local-file-ask-trigger').props.onClick();
    render();
    findByTestId(render(), 'employee-local-file-ask-input').props.onChange({ target: { value: 'q4' } });
    findByTestId(render(), 'employee-local-file-ask-submit').props.onClick();
    await settle();
    await settle();
    assert.ok(findByTestId(render(), 'employee-local-file-ask-answer'), '先有回答');
    props.sessionId = '0f25b8be-9d38-4a63-9fb0-1f8a2f7e4b1a';
    render();
    runner.flush();
    render();
    assert.equal(findByTestId(render(), 'employee-local-file-ask-answer'), undefined, '切会话必须清空回答');
    assert.equal(findByTestId(render(), 'employee-local-file-ask-result'), undefined, '切会话必须清空结果卡片');
    assert.ok(findByTestId(render(), 'employee-local-file-ask-trigger'), '回到入口按钮');
    props.sessionId = 'bc310d07-0953-4d12-8abe-46366820d81b';
    render();
    runner.flush();
    delete globalThis.window;
  });

  await testAsync('组件：旧会话的在途响应不得落到新会话（序号失效）', async () => {
    resetUi();
    let release;
    const slowBridge = () => new Promise((resolve) => {
      release = resolve;
    });
    globalThis.window = { electronAPI: { acfConsole: { employeeLocalFileAsk: slowBridge } } };
    props.sessionId = 'bc310d07-0953-4d12-8abe-46366820d81b';
    render();
    findByTestId(render(), 'employee-local-file-ask-trigger').props.onClick();
    render();
    findByTestId(render(), 'employee-local-file-ask-input').props.onChange({ target: { value: 'q5' } });
    findByTestId(render(), 'employee-local-file-ask-submit').props.onClick();
    await settle();
    assert.ok(textOf(render()).includes('正在处理'), '请求中应有明确进度文案');
    props.sessionId = '0f25b8be-9d38-4a63-9fb0-1f8a2f7e4b1a';
    render();
    runner.flush();
    release({ ok: true, data: { status: 'answered', answer: '旧会话回答' } });
    await settle();
    await settle();
    assert.equal(textOf(render()).includes('旧会话回答'), false, '切会话后在途响应必须丢弃');
    delete globalThis.window;
  });
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function sourceGuardTests() {
  test('组件护栏：动态读桥、会话重置、无本地存储、不展示路径、不直连 ./api', () => {
    const raw = readFileSync(resolve(here, 'employee-local-file-ask.tsx'), 'utf8');
    const src = stripComments(raw);
    const viewSrc = stripComments(readFileSync(resolve(here, 'local-file-ask-view.ts'), 'utf8'));
    assert.ok(!src.includes("from './api'"), '组件不得 import ./api');
    assert.ok(!src.includes('employeeLocalFileAsk('), '不允许静态直调未声明的桥方法签名');
    assert.ok(src.includes('readAskBridge'), '桥必须动态读取（缺桥可兜底）');
    assert.ok(src.includes('employeeLocalFileAsk'), '必须调用字面量桥方法名');
    assert.ok(src.includes('typeof fn ==='), '运行期形状判定');
    assert.ok(src.includes('[sessionId]'), 'sessionId 变化必须触发重置');
    assert.ok(src.includes('requestRef'), '在途响应必须有序号失效');
    assert.ok(src.includes('aliveRef'), '卸载后不得再写状态');
    assert.ok(!src.includes('localStorage'), '不得本地存储问题/回答');
    assert.ok(!src.includes('filePath'), '不得展示或接收文件路径');
    assert.ok(!src.includes('fileName'), '不得展示文件名');
    assert.ok(/role|InlineError|text-danger/.test(src), '错误态必须可见');
    assert.ok(src.includes("'localFileAsk.answeredHint'"), '回答区应说明不写入会话');
    assert.ok(!viewSrc.includes('electronAPI') && !viewSrc.includes('acfConsole'), '纯函数不得碰 IPC');
    assert.ok(!/console\./.test(src) && !/console\./.test(viewSrc), '渲染层不得打印');
  });
}

await componentTests();
sourceGuardTests();

console.log(`local-file-ask selftest ok (${passed} tests)`);

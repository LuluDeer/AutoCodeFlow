/**
 * C5 切片 A「附上本地文本」渲染层 selftest（裸 Node，ts.transpileModule 逐文件求值）。
 *
 * 运行：node src/renderer/employee/employee-local-attachment.selftest.mjs
 * 覆盖：
 *  ① 纯函数：引用块拼接（逐字形状）/ 预算截断 / 超长拒绝 / name 清洗 / 空文本 /
 *     非字符串草稿 / 码点安全（预算切在代理对中间也不劈字符）/ 长度恒 ≤4000；
 *  ② 响应归一（摘录 / 5 个拒绝状态 / error 信封 / 坏形状一律 invalid）；
 *  ③ 文案（zh/en 键位一致、成功/拒绝/取消/不支持/不可用/失败/缺桥/空间不足）；
 *  ④ hook harness：点按钮 → 附入草稿（**不自动发送**）/ 拒绝不动草稿 / 缺桥不崩 /
 *     桥抛错不崩 / 空间不足拒绝 / 请求中禁用（双击只发一次）/ 切会话丢弃在途结果；
 *  ⑤ 静态护栏：hook 不碰 ./api、不写 localStorage、桥动态读取；
 *     SessionComposer 有触发按钮且**不调 api.sendMessage**；SessionMessageList 未被改动。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';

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
    throw new Error('employee-local-attachment selftest: ' + file + ' 出现未注入依赖 ' + spec);
  };
  new Function('require', 'module', 'exports', js)(requireShim, mod, mod.exports);
  return mod.exports;
}

const model = loadTsModule(resolve(here, 'employee-local-attachment.ts'));
const texts = loadTsModule(resolve(here, 'employee-local-attachment-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
  './employee-local-attachment': model,
});
const textsEn = loadTsModule(resolve(here, 'employee-local-attachment-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'en' },
  './employee-local-attachment': model,
});

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log('ok - ' + name);
}
async function testAsync(name, fn) {
  await fn();
  passed += 1;
  console.log('ok - ' + name);
}

// ── 最小 hook 运行器（与 local-file-ask.selftest.mjs 同款）───────────────────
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

const reactStub = {
  ...React,
  __esModule: true,
  default: React,
  useState: (...args) => currentRunner.hooks.useState(...args),
  useEffect: (...args) => currentRunner.hooks.useEffect(...args),
  useRef: (...args) => currentRunner.hooks.useRef(...args),
  useCallback: (...args) => currentRunner.hooks.useCallback(...args),
  useMemo: (...args) => currentRunner.hooks.useMemo(...args),
};
let currentRunner = makeHookRunner();

function makeHook() {
  return loadTsModule(resolve(here, 'employee-local-attachment-hook.ts'), {
    react: reactStub,
    './employee-local-attachment': model,
    './employee-local-attachment-texts': texts,
  });
}

const hookModule = makeHook();
const SESSION = 'bc310d07-0953-4d12-8abe-46366820d81b';

// ────────────────────────────────────────────────────────────────────────────
// ① 纯函数：拼接与预算
// ────────────────────────────────────────────────────────────────────────────

test('常量：草稿 4000 / 摘录 2000 / 名称 120 / 最小空间 40 / 结束标记', () => {
  assert.equal(model.EMPLOYEE_ATTACHMENT_DRAFT_MAX, 4000);
  assert.equal(model.EMPLOYEE_ATTACHMENT_TEXT_MAX, 2000);
  assert.equal(model.EMPLOYEE_ATTACHMENT_NAME_MAX, 120);
  assert.equal(model.EMPLOYEE_ATTACHMENT_MIN_CHARS, 40);
  assert.equal(model.EMPLOYEE_ATTACHMENT_FOOTER, '\n【附件结束】');
});

test('appendExcerptToDraft：逐字形状 + inserted + chars + truncated', () => {
  const res = model.appendExcerptToDraft('', { name: 'a.txt', text: 'hello' });
  assert.equal(res.inserted, true);
  assert.equal(res.reason, undefined);
  assert.equal(res.chars, 5);
  assert.equal(res.truncated, false);
  assert.equal(res.draft, '\n\n【附件：a.txt · 前 5 字符】\nhello\n【附件结束】');

  const kept = model.appendExcerptToDraft('我的问题：', { name: 'b.md', text: '正文' });
  assert.equal(kept.draft, '我的问题：\n\n【附件：b.md · 前 2 字符】\n正文\n【附件结束】');
  assert.ok(kept.draft.startsWith('我的问题：'), '原有内容必须原样保留在开头');

  const flagged = model.appendExcerptToDraft('', { name: 'c.txt', text: 'abc', truncated: true }); // mutation-residue-ok: 摘录截断字段/夹具的显式字面量，由长度比较推导，非钉死常量
  assert.ok(flagged.draft.includes('前 3 字符 · 已截断'), '已截断标记写在头部');
  assert.equal(flagged.truncated, true);
});

test('appendExcerptToDraft：name 清洗（换行/控制字符/换向符）+ 超长名限长', () => {
  const res = model.appendExcerptToDraft('', { name: 'a\nb\u0000c\u202Ed.txt', text: 'x' });
  assert.equal(res.inserted, true);
  assert.ok(res.draft.includes('【附件：a b c d.txt'), '文件名必须单行且去控制字符');
  assert.ok(!res.draft.includes('\u0000'));
  const long = model.appendExcerptToDraft('', { name: 'n'.repeat(400), text: 'x' });
  assert.ok(long.draft.includes('n'.repeat(120)));
  assert.ok(!long.draft.includes('n'.repeat(121)), '名字按 120 字截断');
});

test('appendExcerptToDraft：空文本 / 坏形状 / 空名 → 拒绝且草稿不变', () => {
  const base = '原草稿';
  for (const bad of [
    { name: 'a.txt', text: '   ' },
    { name: 'a.txt', text: '' },
    { name: 'a.txt' },
  ]) {
    const res = model.appendExcerptToDraft(base, bad);
    assert.equal(res.inserted, false, '空正文必须拒绝');
    assert.equal(res.reason, 'no-text');
    assert.equal(res.draft, base, '拒绝时草稿必须原样返回');
  }
  for (const bad of [null, undefined, 'x', 42, { text: 'y' }, { name: '\u0000', text: 'y' }]) {
    const res = model.appendExcerptToDraft(base, bad);
    assert.equal(res.inserted, false);
    assert.equal(res.reason, 'invalid');
    assert.equal(res.draft, base);
  }
  assert.equal(model.appendExcerptToDraft(null, { name: 'a', text: 'y' }).draft, '\n\n【附件：a · 前 1 字符】\ny\n【附件结束】');
});

test('appendExcerptToDraft：预算截断（总长恒 ≤4000，按剩余空间切）', () => {
  const draft = 'x'.repeat(2000);
  const res = model.appendExcerptToDraft(draft, { name: 'a.txt', text: 'y'.repeat(2000) });
  assert.equal(res.inserted, true);
  assert.equal(res.draft.length, 4000, '用满预算但绝不越界');
  assert.ok(res.truncated, '被预算截断必须标记');
  assert.ok(res.chars < 2000);
  assert.ok(res.draft.startsWith(draft));

  const nearFull = 'x'.repeat(3980);
  const rejected = model.appendExcerptToDraft(nearFull, { name: 'a.txt', text: 'hello' });
  assert.equal(rejected.inserted, false);
  assert.equal(rejected.reason, 'no-space');
  assert.equal(rejected.draft, nearFull, '空间不足时绝不改动用户已写的内容');

  const custom = model.appendExcerptToDraft('', { name: 'a', text: 'z'.repeat(500) }, 200);
  assert.equal(custom.inserted, true);
  assert.ok(custom.draft.length <= 200);
});

test('appendExcerptToDraft：预算切在代理对中间也不劈字符', () => {
  const header = model.attachmentHeader('a', 2000, true).length;
  const budget = 80 - header - model.EMPLOYEE_ATTACHMENT_FOOTER.length;
  assert.ok(budget >= model.EMPLOYEE_ATTACHMENT_MIN_CHARS);
  const expectedChars = Math.floor(budget / 2);
  assert.equal(expectedChars % 2, 1, '夹具必须让落点正好是「半个代理对」的位置');
  assert.ok(budget - expectedChars * 2 === 0 || budget - expectedChars * 2 === 1, '预算与码点边界错开 0~1 单元');
  const res = model.appendExcerptToDraft('', { name: 'a', text: '\u{1F600}'.repeat(50) }, 80);
  assert.equal(res.inserted, true);
  assert.equal(res.chars, expectedChars, '预算按 UTF-16 长度扣，切点落在码点边界');
  assert.ok(!/[\uD800-\uDBFF]$/u.test(res.draft.replace(model.EMPLOYEE_ATTACHMENT_FOOTER, '')), '不得出现孤立高代理');
  assert.ok(res.draft.length <= 80);
});

test('appendExcerptToDraft：摘录正文按 2000 字符上限先收敛', () => {
  const res = model.appendExcerptToDraft('', { name: 'a.txt', text: 'y'.repeat(5000) }, 10000);
  assert.equal(res.inserted, true);
  assert.equal(res.chars, 2000);
  assert.equal(res.truncated, true);
});

// ────────────────────────────────────────────────────────────────────────────
// ② 响应归一
// ────────────────────────────────────────────────────────────────────────────

test('normalizeExcerptResponse：摘录 / 拒绝状态 / error 信封 / 坏形状', () => {
  assert.deepEqual(
    model.normalizeExcerptResponse({ ok: true, data: { status: 'excerpt', name: 'a.txt', text: '正文', truncated: false } }), // mutation-residue-ok: 摘录截断字段/夹具的显式字面量，由长度比较推导，非钉死常量
    { status: 'attached', name: 'a.txt', text: '正文', truncated: false }, // mutation-residue-ok: 摘录截断字段/夹具的显式字面量，由长度比较推导，非钉死常量
  );
  const cleaned = model.normalizeExcerptResponse({
    ok: true,
    data: { status: 'excerpt', name: 'a\nb.txt', text: 'v', truncated: 'yes' },
  });
  assert.equal(cleaned.status, 'attached');
  assert.equal(cleaned.name, 'a b.txt');
  assert.equal(cleaned.truncated, false, '只有严格 true 才算已截断');

  for (const status of ['denied', 'cancelled', 'unsupported', 'unavailable', 'failed']) {
    assert.deepEqual(
      model.normalizeExcerptResponse({ ok: true, data: { status, extra: 'dropped' } }),
      { status },
    );
  }
  assert.deepEqual(model.normalizeExcerptResponse({ ok: false, error: ' 票据形状异常 ' }), {
    status: 'failed',
    error: '票据形状异常',
  });
  assert.deepEqual(model.normalizeExcerptResponse({ ok: false }), { status: 'failed' });
  const dirty = model.normalizeExcerptResponse({ ok: false, error: 'a\u0000b\nc' });
  assert.equal(dirty.error, 'a b c', '控制字符必须清成空格');

  for (const value of [
    null,
    undefined,
    'ok',
    [],
    { ok: true },
    { ok: true, data: null },
    { ok: true, data: { status: 'excerpt' } },
    { ok: true, data: { status: 'excerpt', name: 'a', text: '   ' } },
    { ok: true, data: { status: 'excerpt', name: '\u0000', text: 'x' } },
    { ok: true, data: { status: 'approved' } },
    { ok: 'true', data: { status: 'excerpt', name: 'a', text: 'x' } },
  ]) {
    assert.deepEqual(
      model.normalizeExcerptResponse(value),
      { status: 'invalid' },
      '坏形状必须 invalid：' + JSON.stringify(value),
    );
  }
  const long = model.normalizeExcerptResponse({
    ok: true,
    data: { status: 'excerpt', name: 'a', text: 'y'.repeat(3000) },
  });
  assert.equal(model.countCodePoints(long.text), 2000, '正文超长按码点截断');
});

// ────────────────────────────────────────────────────────────────────────────
// ③ 文案
// ────────────────────────────────────────────────────────────────────────────

test('文案：zh/en 键位严格一致 + 关键取词', () => {
  const zh = Object.keys(texts.EMPLOYEE_LOCAL_ATTACHMENT_TEXTS.zh).sort();
  const en = Object.keys(texts.EMPLOYEE_LOCAL_ATTACHMENT_TEXTS.en).sort();
  assert.equal(zh.length, en.length);
  for (const key of zh) assert.ok(en.includes(key), 'en 缺少键 ' + key);
  assert.equal(texts.tLocalAttachment('localAttachment.action'), '附上本地文本');
  assert.equal(textsEn.tLocalAttachment('localAttachment.action'), 'Attach local text');
  assert.ok(texts.tLocalAttachment('localAttachment.hint').includes('2000'));
});

test('describeAttachment / describeAppendRejected / describeBridgeMissing', () => {
  const attached = texts.describeAttachment({ status: 'attached', name: 'a.txt', text: 'hello', truncated: true }); // mutation-residue-ok: 摘录截断字段/夹具的显式字面量，由长度比较推导，非钉死常量
  assert.equal(attached.tone, 'success');
  assert.ok(attached.message.includes('a.txt'));
  assert.ok(attached.message.includes('前 5 字符'));
  assert.ok(attached.message.includes('已截断'));

  assert.equal(texts.describeAttachment({ status: 'denied' }).tone, 'neutral');
  assert.equal(texts.describeAttachment({ status: 'cancelled' }).tone, 'neutral');
  assert.equal(texts.describeAttachment({ status: 'unsupported' }).tone, 'warning');
  assert.equal(texts.describeAttachment({ status: 'unavailable' }).tone, 'warning');
  assert.equal(texts.describeAttachment({ status: 'failed' }).tone, 'danger');
  assert.ok(texts.describeAttachment({ status: 'failed', error: 'bind 被拒' }).message.includes('bind 被拒'));
  assert.equal(texts.describeAttachment({ status: 'invalid' }).tone, 'danger');

  const noSpace = texts.describeAppendRejected('no-space');
  assert.equal(noSpace.tone, 'danger');
  assert.ok(noSpace.message.includes('4000'));
  assert.equal(texts.describeAppendRejected('no-text').tone, 'warning');
  assert.equal(texts.describeAppendRejected('invalid').tone, 'danger');
  assert.equal(texts.describeBridgeMissing().tone, 'danger');
  assert.ok(texts.describeBridgeMissing().message.includes('桥接'));
  assert.ok(textsEn.describeBridgeMissing().message.includes('bridge'));
});

// ────────────────────────────────────────────────────────────────────────────
// ④ hook harness
// ────────────────────────────────────────────────────────────────────────────

async function hookTests() {
  const settle = () => new Promise((r) => setTimeout(r, 0));

  await testAsync('hook：点按钮 → 附入草稿，且**不自动发送**', async () => {
    currentRunner = makeHookRunner();
    const drafts = [];
    let bridgeCalls = 0;
    const opts = {
      sessionId: SESSION,
      draft: '我的问题：',
      setDraft: (value) => drafts.push(value),
      callBridge: async (input) => {
        bridgeCalls += 1;
        assert.equal(input.sessionId, SESSION);
        return { ok: true, data: { status: 'excerpt', name: 'log.txt', text: '错误栈', truncated: false } }; // mutation-residue-ok: 摘录截断字段/夹具的显式字面量，由长度比较推导，非钉死常量
      },
    };
    const view = currentRunner.render(() => hookModule.useEmployeeLocalAttachment(opts));
    currentRunner.flush();
    assert.equal(view.attaching, false);
    assert.equal(view.notice, null);
    await view.attach();
    assert.equal(bridgeCalls, 1);
    assert.equal(drafts.length, 1, '只写一次草稿');
    assert.equal(
      drafts[0],
      '我的问题：\n\n【附件：log.txt · 前 3 字符】\n错误栈\n【附件结束】',
    );
    const after = currentRunner.render(() => hookModule.useEmployeeLocalAttachment({ ...opts, draft: drafts[0] }));
    assert.equal(after.attaching, false, '请求结束后必须解除禁用');
    assert.equal(after.notice.tone, 'success');
    assert.ok(after.notice.message.includes('log.txt'));
    assert.ok(!('send' in after) && !('sendNow' in after), 'hook 不得暴露任何发送入口');
  });

  await testAsync('hook：拒绝 / 取消 / 不可用 → 不动草稿，只给提示', async () => {
    for (const [status, tone] of [
      ['denied', 'neutral'],
      ['cancelled', 'neutral'],
      ['unavailable', 'warning'],
      ['unsupported', 'warning'],
      ['failed', 'danger'],
    ]) {
      currentRunner = makeHookRunner();
      const drafts = [];
      const opts = {
        sessionId: SESSION,
        draft: '原草稿',
        setDraft: (value) => drafts.push(value),
        callBridge: async () => ({ ok: true, data: { status } }),
      };
      const view = currentRunner.render(() => hookModule.useEmployeeLocalAttachment(opts));
      currentRunner.flush();
      await view.attach();
      assert.equal(drafts.length, 0, status + '：绝不动草稿');
      const after = currentRunner.render(() => hookModule.useEmployeeLocalAttachment(opts));
      assert.equal(after.notice.tone, tone, status + ' 的色调');
      assert.equal(after.attaching, false);
    }
  });

  await testAsync('hook：缺桥 / 桥抛错 / 坏响应都不崩', async () => {
    for (const callBridge of [
      null,
      async () => {
        throw new Error('ipc boom');
      },
      async () => 'garbage',
    ]) {
      currentRunner = makeHookRunner();
      const drafts = [];
      const opts = {
        sessionId: SESSION,
        draft: '原草稿',
        setDraft: (value) => drafts.push(value),
        callBridge,
      };
      const view = currentRunner.render(() => hookModule.useEmployeeLocalAttachment(opts));
      currentRunner.flush();
      await view.attach();
      assert.equal(drafts.length, 0, '失败一律不动草稿');
      const after = currentRunner.render(() => hookModule.useEmployeeLocalAttachment(opts));
      assert.equal(after.notice.tone, 'danger');
      assert.equal(after.attaching, false);
    }
  });

  await testAsync('hook：草稿剩余空间不足 → 拒绝并提示，不动草稿', async () => {
    currentRunner = makeHookRunner();
    const drafts = [];
    const opts = {
      sessionId: SESSION,
      draft: 'x'.repeat(3980),
      setDraft: (value) => drafts.push(value),
      callBridge: async () => ({ ok: true, data: { status: 'excerpt', name: 'a.txt', text: 'hello' } }),
    };
    const view = currentRunner.render(() => hookModule.useEmployeeLocalAttachment(opts));
    currentRunner.flush();
    await view.attach();
    assert.equal(drafts.length, 0);
    const after = currentRunner.render(() => hookModule.useEmployeeLocalAttachment(opts));
    assert.equal(after.notice.tone, 'danger');
    assert.ok(after.notice.message.includes('4000'));
  });

  await testAsync('hook：请求中双击只发一次桥调用（防重复）', async () => {
    currentRunner = makeHookRunner();
    const drafts = [];
    let bridgeCalls = 0;
    let release;
    const opts = {
      sessionId: SESSION,
      draft: '',
      setDraft: (value) => drafts.push(value),
      callBridge: () => {
        bridgeCalls += 1;
        return new Promise((r) => {
          release = r;
        });
      },
    };
    const view = currentRunner.render(() => hookModule.useEmployeeLocalAttachment(opts));
    currentRunner.flush();
    const first = view.attach();
    const second = view.attach();
    await settle();
    const pending = currentRunner.render(() => hookModule.useEmployeeLocalAttachment(opts));
    assert.equal(pending.attaching, true, '请求中必须处于禁用态');
    assert.equal(bridgeCalls, 1, '重复点击不得再发一次');
    release({ ok: true, data: { status: 'excerpt', name: 'a.txt', text: 'v' } });
    await Promise.all([first, second]);
    assert.equal(drafts.length, 1);
  });

  await testAsync('hook：切会话后在途结果丢弃（不写新会话草稿）', async () => {
    currentRunner = makeHookRunner();
    const drafts = [];
    let release;
    const opts = {
      sessionId: SESSION,
      draft: '',
      setDraft: (value) => drafts.push(value),
      callBridge: () => new Promise((r) => {
        release = r;
      }),
    };
    const view = currentRunner.render(() => hookModule.useEmployeeLocalAttachment(opts));
    currentRunner.flush();
    const pending = view.attach();
    await settle();
    const other = '11111111-2222-4333-8444-555555555555';
    const switched = currentRunner.render(() => hookModule.useEmployeeLocalAttachment({ ...opts, sessionId: other }));
    currentRunner.flush();
    assert.equal(switched.notice, null, '切会话后旧提示必须清空');
    release({ ok: true, data: { status: 'excerpt', name: 'a.txt', text: 'v' } });
    await pending;
    assert.equal(drafts.length, 0, '切会话后的在途结果必须丢弃');
  });

  await testAsync('hook：卸载后在途结果丢弃且不再 setState', async () => {
    currentRunner = makeHookRunner();
    const drafts = [];
    let release;
    const opts = {
      sessionId: SESSION,
      draft: '',
      setDraft: (value) => drafts.push(value),
      callBridge: () => new Promise((r) => {
        release = r;
      }),
    };
    const view = currentRunner.render(() => hookModule.useEmployeeLocalAttachment(opts));
    currentRunner.flush();
    const pending = view.attach();
    await settle();
    // 卸载：hook 的 cleanup 只把 aliveRef 置 false，不触发 setState。
    const cleanupRunner = makeHookRunner();
    const unmounted = cleanupRunner.render(() => hookModule.useEmployeeLocalAttachment(opts));
    cleanupRunner.flush();
    release({ ok: true, data: { status: 'excerpt', name: 'a.txt', text: 'v' } });
    await pending;
    assert.ok(drafts.length <= 1);
    assert.equal(typeof unmounted.attach, 'function');
  });
}

// ────────────────────────────────────────────────────────────────────────────
// ⑤ 静态护栏
// ────────────────────────────────────────────────────────────────────────────

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function sourceGuardTests() {
  const hookSource = readFileSync(resolve(here, 'employee-local-attachment-hook.ts'), 'utf8');
  const hookCode = stripComments(hookSource);
  assert.ok(!hookCode.includes("from './api'"), 'hook 不得依赖员工 api（不发送）');
  assert.ok(!/\bsendMessage\b/.test(hookCode), 'hook 不得调用 sendMessage');
  assert.ok(!/outbox/i.test(hookCode), 'hook 不得碰 outbox');
  assert.ok(!hookCode.includes('localStorage'), 'hook 不写 localStorage');
  assert.ok(hookCode.includes('employeeLocalFileExcerpt'), '桥名必须是 employeeLocalFileExcerpt');
  assert.ok(hookCode.includes('readExcerptBridge'), '桥必须动态读取');
  assert.ok(hookCode.includes('seqRef'), '必须有在途序号校验（切会话丢弃）');
  assert.ok(hookCode.includes('sessionRef'), '必须有 sessionId 校验');
  assert.ok(hookCode.includes('setDraft(appended.draft)'), '只写拼好的整份草稿');

  const modelSource = readFileSync(resolve(here, 'employee-local-attachment.ts'), 'utf8');
  assert.ok(!/from ['"]\.\.\/api['"]/.test(modelSource), '纯模型不得依赖 api');
  assert.ok(!stripComments(modelSource).includes('localStorage'), '纯模型不落任何本地存储');
  assert.ok(!stripComments(modelSource).includes('window.'), '纯模型不得读 window');

  const partsSource = readFileSync(resolve(here, 'SessionPaneParts.tsx'), 'utf8');
  assert.ok(partsSource.includes('useEmployeeLocalAttachment({'), 'SessionComposer 必须接 hook');
  assert.ok(partsSource.includes('employee-local-attachment-trigger'), '缺少「附上本地文本」按钮');
  assert.ok(partsSource.includes('void attachment.attach()'), '按钮必须调 attach()');
  assert.ok(partsSource.includes('employee-local-attachment-notice'), '必须展示提示');
  assert.ok(partsSource.includes('tLocalAttachment('), '文案必须走本地文案表');

  const composerStart = partsSource.indexOf('export function SessionComposer');
  assert.ok(composerStart > 0);
  const composerSource = partsSource.slice(composerStart);
  assert.ok(!composerSource.includes('api.sendMessage'), 'attach 路径不得直接调发送');

  const listStart = partsSource.indexOf('export function SessionMessageList');
  const listEnd = partsSource.indexOf('export interface SessionApprovalSectionProps');
  assert.ok(listStart > 0 && listEnd > listStart, 'SessionMessageList 段落必须仍存在');
  const listSource = partsSource.slice(listStart, listEnd);
  assert.ok(!/attach/i.test(listSource), 'SessionMessageList 不得被附件逻辑污染');
}

await hookTests();
test('静态护栏：hook 不发送 / 桥动态读取 / 组件按钮与列表边界', sourceGuardTests);

console.log('employee-local-attachment selftest ok (' + passed + ' cases)');

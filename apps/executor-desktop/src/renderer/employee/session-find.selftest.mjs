/**
 * C4（Wave 30）员工会话**会话内查找** selftest（裸 Node：纯函数逐值 + 组件内存替身）。
 *
 * 运行：node src/renderer/employee/session-find.selftest.mjs
 *
 * 覆盖：
 *  ① 空 query / 纯空白 query ⇒ 无命中，但 loadedSteps 计数照给；
 *  ② 大小写不敏感 + 全角空格/制表/换行归一 + 连续空白折叠；
 *  ③ 命中模型：**一行一条**（content 优先、summary 回退）、片段来自原文且下标正确；
 *  ④ 只搜「会被渲染的行」：system 与无正文行不参与（与窗口化同一口径）；
 *  ⑤ 工具调用命中（toolName / errorMessage）+ `[data-find-toolcalls]` 滚动锚；
 *  ⑥ nextHit/prevHit 环绕与越界；resolveFindHit 钳位；
 *  ⑦ 超长 query 截断（按前 200 字搜，queryTruncated 可辨）+ 命中数上限截断；
 *  ⑧ 坏 detail（null / 非数组）不抛；
 *  ⑨ SessionFindBar：计数/无命中/「仅搜索已加载内容」+ Enter/Shift+Enter/Esc 键位；
 *  ⑩ 文案 zh/en 键集一致；
 *  ⑪ 静态护栏：纯函数层不碰 React/DOM/IPC；SessionPane 只挂一次查找条并接窗口化 focus；
 *     SessionPaneParts 用 data-* 标记而非 dangerouslySetInnerHTML。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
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
  const requireStub = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`session-find selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

const find = loadTsModule(resolve(here, 'session-find.ts'));
const textsZh = loadTsModule(resolve(here, 'session-find-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const textsEn = loadTsModule(resolve(here, 'session-find-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'en' },
});

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

/** 造一份最小 detail：steps 是 [seq, role, content, summary] 四元组。 */
function makeDetail(stepRows, toolCalls = []) {
  return {
    session: { id: 'sess-1', status: 'succeeded', title: null, summary: null, errorMessage: null, waitingFor: null },
    steps: stepRows.map(([seq, role, content, summary]) => ({
      id: `s${seq}`,
      seq,
      role,
      content,
      summary,
      createdAt: null,
    })),
    toolCalls: toolCalls.map((call) => ({
      id: call.id,
      toolName: call.toolName,
      status: 'failed',
      errorMessage: call.errorMessage ?? null,
      durationMs: null,
      createdAt: null,
    })),
    childrenCount: 0,
  };
}

/* ------------------------------ ① 空 query ------------------------------- */

test('① 空 query / 纯空白 query：无命中，但计数照给', () => {
  const detail = makeDetail([
    [1, 'user', '查一下订单'],
    [2, 'assistant', '订单已查到'],
    [3, 'system', '注入的系统提示'],
    [4, 'assistant', '', null],
  ], [{ id: 't1', toolName: 'read_file', errorMessage: 'EACCES' }]);
  for (const query of ['', '   ', '\n\t ', undefined, null]) {
    const result = find.findInSession(detail, query);
    assert.equal(result.hits.length, 0, `query=${JSON.stringify(query)} 不应有命中`);
    assert.equal(result.normalizedQuery, '');
    assert.equal(result.loadedSteps, 2, '已加载步骤只数会被渲染的行（跳过 system / 空正文）');
    assert.equal(result.loadedToolCalls, 1);
  }
  // 没有 detail：空结果，不抛。
  const empty = find.findInSession(null, '随便');
  assert.equal(empty.hits.length, 0);
  assert.equal(empty.loadedSteps, 0);
  assert.equal(find.findInSession({ steps: 'nope', toolCalls: 1 }, 'x').hits.length, 0);
});

/* --------------------------- ② 大小写/空白归一 --------------------------- */

test('② 大小写不敏感 + 全角空格/换行归一 + 连续空白折叠', () => {
  const detail = makeDetail([
    [1, 'user', 'ERROR: permission denied'],
    [2, 'assistant', '部署\u3000记录 已完成'],
    [3, 'assistant', 'line1\nline2 连着'],
  ]);
  const upper = find.findInSession(detail, 'error');
  assert.equal(upper.hits.length, 1, '小写 query 应命中大写正文');
  assert.equal(upper.hits[0].seq, 1);
  assert.equal(find.findInSession(detail, 'ERROR').hits.length, 1, '大写 query 应命中小写正文');

  const wide = find.findInSession(detail, '部署 记录');
  assert.equal(wide.hits.length, 1, '半角空格 query 应命中全角空格正文');
  assert.equal(find.findInSession(detail, '部署\u3000记录').hits.length, 1, '全角空格 query 应命中半角空格正文');

  assert.equal(find.findInSession(detail, 'line1   line2').hits.length, 1, '连续空白折叠后仍命中');
  assert.equal(find.findInSession(detail, 'line1 line2').hits.length, 1, '换行按空格处理');

  // 归一器本体：长度可回查，全角空格折叠成一个半角空格。
  const norm = find.normalizeFindText('A\u3000B');
  assert.equal(norm.text, 'a b');
  assert.deepEqual(norm.map, [0, 1, 2]);
  assert.equal(find.normalizeFindQuery('  A\u3000\u3000B  '), 'a b');
  assert.equal(find.normalizeFindQuery('   '), '');
});

/* --------------------------- ③ 命中模型（一行一条） ---------------------- */

test('③ 一行一条命中：content 优先、summary 回退、片段来自原文', () => {
  const detail = makeDetail([
    [1, 'assistant', '重复 token token token', null],
    [2, 'assistant', '', '只有摘要里有 token'],
    [3, 'user', '填充'.repeat(60) + ' 这里也有 token，而且正文很长'],
  ]);
  const result = find.findInSession(detail, 'token');
  assert.equal(result.hits.length, 3, '三个行各一条，同一行里的重复出现不重复计数');
  assert.deepEqual(result.hits.map((hit) => hit.seq), [1, 2, 3]);
  assert.equal(result.hits[0].field, 'content', '有正文时优先 content');
  assert.equal(result.hits[1].field, 'summary', '只有摘要时回退 summary');
  assert.equal(result.hits[2].field, 'content');
  assert.ok(result.hits[2].snippet.startsWith('…'), '命中靠后时片段前面应有省略号');
  assert.ok(result.hits[2].snippet.includes('token'), '片段必须含命中本体');
  assert.ok(result.hits[2].snippet.length <= find.SESSION_FIND_SNIPPET_MAX + 2, '片段长度应收敛');
  assert.equal(result.hits[0].index, 3, '命中下标应指向原文（「重复 」之后）');
  assert.equal(result.hits[0].key, 'step:1');
  assert.equal(result.hits[0].kind, 'step');
});

/* ------------------------ ④ 只搜会被渲染的行 ---------------------------- */

test('④ system 与无正文行不参与搜索（与窗口化同一口径）', () => {
  const detail = makeDetail([
    [1, 'system', 'token 在系统行里'],
    [2, 'assistant', 'token 在正文里'],
    [3, 'assistant', '', null],
    [4, 'assistant', '   ', null],
  ]);
  const result = find.findInSession(detail, 'token');
  assert.equal(result.hits.length, 1, 'system 行与空正文行不该命中（它们也不渲染、滚不过去）');
  assert.equal(result.hits[0].seq, 2);
  assert.equal(result.loadedSteps, 2, '仅渲染的行计入 loadedSteps');
});

/* ------------------------------ ⑤ 工具调用 ------------------------------- */

test('⑤ 工具调用命中：toolName / errorMessage，seq 为 null、带 toolCallId', () => {
  const detail = makeDetail([[1, 'user', '跑一下']], [
    { id: 'tc1', toolName: 'read_file', errorMessage: null },
    { id: 'tc2', toolName: 'shell', errorMessage: 'EACCES permission denied' },
  ]);
  const byToolName = find.findInSession(detail, 'read_file');
  assert.equal(byToolName.hits.length, 1);
  assert.equal(byToolName.hits[0].kind, 'toolCall');
  assert.equal(byToolName.hits[0].seq, null);
  assert.equal(byToolName.hits[0].toolCallId, 'tc1');
  assert.equal(byToolName.hits[0].key, 'tool:tc1');
  assert.equal(byToolName.hits[0].field, 'toolName');

  const byError = find.findInSession(detail, 'permission');
  assert.equal(byError.hits.length, 1);
  assert.equal(byError.hits[0].toolCallId, 'tc2');
  assert.equal(byError.hits[0].field, 'errorMessage');

  // 步骤命中排在工具调用命中之前（视觉顺序：工具调用折叠区在消息列表之后）。
  const both = find.findInSession(makeDetail([[1, 'user', 'shell 命令']], [{ id: 'tc3', toolName: 'shell' }]), 'shell');
  assert.deepEqual(both.hits.map((hit) => hit.kind), ['step', 'toolCall']);
});

/* ----------------------------- ⑥ 环绕/钳位 ------------------------------- */

test('⑥ nextHit / prevHit 环绕，resolveFindHit 越界钳位', () => {
  assert.equal(find.nextHit(0, 3), 1);
  assert.equal(find.nextHit(2, 3), 0, '末条绕回第一条');
  assert.equal(find.prevHit(0, 3), 2, '首条绕回末条');
  assert.equal(find.prevHit(2, 3), 1);
  assert.equal(find.nextHit(0, 0), -1);
  assert.equal(find.prevHit(0, 0), -1);
  assert.equal(find.nextHit(-1, 3), 0);
  assert.equal(find.prevHit(-1, 3), 2);
  assert.equal(find.nextHit(9, 3), 0);
  assert.equal(find.prevHit(9, 3), 2);
  assert.equal(find.nextHit(0, Number.NaN), -1);

  const result = find.findInSession(makeDetail([[1, 'user', 'a'], [2, 'user', 'a']]), 'a');
  assert.equal(find.resolveFindHit(result, 0).seq, 1);
  assert.equal(find.resolveFindHit(result, 5).seq, 2, '越界钳到最后一条');
  assert.equal(find.resolveFindHit(result, -3).seq, 1);
  assert.equal(find.resolveFindHit(find.findInSession(null, 'a'), 0), null);
});

/* --------------------------- ⑦ 截断（query/命中） ------------------------ */

test('⑦ 超长 query 截断、命中数上限截断，且都不抛', () => {
  const longText = 'q'.repeat(260);
  const result = find.findInSession(makeDetail([[1, 'user', longText]]), 'q'.repeat(250));
  assert.equal(result.queryTruncated, true, '超长 query 应标记被截断');
  assert.equal(result.query.length, find.SESSION_FIND_QUERY_MAX);
  assert.equal(result.hits.length, 1, '截断后前 200 字仍能命中');

  const manyRows = Array.from({ length: 260 }, (_, i) => [i + 1, 'user', `命中 token #${i + 1}`]);
  const many = makeDetail(manyRows);
  const capped = find.findInSession(many, 'token');
  assert.equal(capped.hits.length, find.SESSION_FIND_HITS_MAX, '命中数应被上限截断');
  assert.equal(capped.truncated, true, '被截断时必须标记（不能假装搜完了）');
  const few = find.findInSession(makeDetail(manyRows.slice(0, 3)), 'token');
  assert.equal(few.truncated, false);
});

/* ------------------------------- ⑧ 坏形状 ------------------------------- */

test('⑧ 坏 detail 不抛：null / 缺字段 / 非数组', () => {
  for (const detail of [null, undefined, {}, { steps: null, toolCalls: undefined }, { steps: {}, toolCalls: {} }]) {
    const result = find.findInSession(detail, 'x');
    assert.equal(result.hits.length, 0);
    assert.equal(result.loadedSteps, 0);
  }
  assert.equal(find.buildFindSnippet('', 0, 1), '');
  assert.equal(find.buildFindSnippet('abcdef', Number.NaN, Number.NaN).length > 0, true);
  assert.equal(find.findInText('', 'a'), null);
  assert.equal(find.findInText('abc', ''), null);
});

/* ------------------- ⑨ SessionFindBar（内存替身 + 键位） ---------------- */

const capturedProps = { input: null, buttons: [] };
const baseUi = createUiStub(React.createElement);
const uiStub = {
  ...baseUi,
  Input: ({ inputSize: _inputSize, invalid: _invalid, ...props }) => {
    capturedProps.input = props;
    return React.createElement('input', { ...props, 'data-slot': 'input' }, props.children);
  },
  IconButton: (props) => {
    capturedProps.buttons.push(props);
    return React.createElement('button', { ...props, 'data-slot': 'icon-button' }, props.children);
  },
};

const barModule = loadTsModule(resolve(here, 'SessionFindBar.tsx'), {
  react: { ...React, __esModule: true, default: React },
  'lucide-react': createLucideStub(React.createElement),
  '../ui': uiStub,
  './session-find-texts': textsZh,
});

function renderBar(overrides = {}) {
  capturedProps.input = null;
  capturedProps.buttons = [];
  const result = overrides.result ?? find.findInSession(makeDetail([[1, 'user', 'alpha']]), 'alpha');
  return renderToStaticMarkup(
    React.createElement(barModule.SessionFindBar, {
      query: overrides.query ?? 'alpha',
      result,
      current: overrides.current ?? 0,
      onQueryChange: () => {},
      onStep: () => {},
      onClose: () => {},
      ...(overrides.rest ?? {}),
    }),
  );
}

test('⑨ SessionFindBar：计数、仅搜索已加载、无命中、键位', () => {
  const threeHits = find.findInSession(
    makeDetail([[1, 'user', 'alpha'], [2, 'user', 'alpha 再一次'], [3, 'user', 'alpha 第三次']]),
    'alpha',
  );
  const markup = renderBar({ result: threeHits, current: 1 });
  assert.ok(markup.includes('data-testid="employee-session-find-bar"'), '缺少查找条锚点');
  assert.ok(markup.includes('data-testid="employee-session-find-input"'), '缺少输入框');
  assert.ok(markup.includes('2/3'), `计数应为 2/3，实际：${markup.slice(0, 400)}`);
  assert.ok(markup.includes(textsZh.tSessionFind('employee.find.loadedOnly', threeHits.loadedSteps)), '必须常驻「仅搜索已加载内容」');
  assert.ok(markup.includes(textsZh.tSessionFind('employee.find.prev')), '缺少上一条按钮');
  assert.ok(markup.includes(textsZh.tSessionFind('employee.find.next')), '缺少下一条按钮');

  const empty = renderBar({ result: find.findInSession(makeDetail([[1, 'user', 'alpha']]), 'zzz'), query: 'zzz' });
  assert.ok(empty.includes(textsZh.tSessionFind('employee.find.noMatch')), '无命中要明说');
  assert.ok(empty.includes('0/0'), '无命中时计数应为 0/0');
  assert.ok(
    (empty.match(/disabled=""/g) || []).length >= 2,
    '无命中时上/下一条按钮都应禁用',
  );
  assert.ok(!markup.includes('disabled'), '有命中时上/下一条按钮不该禁用');

  // 键位：Enter ⇒ onStep(+1)、Shift+Enter ⇒ onStep(-1)、Esc ⇒ onClose，且都 preventDefault。
  const events = [];
  const freshBar = loadTsModule(resolve(here, 'SessionFindBar.tsx'), {
    react: { ...React, __esModule: true, default: React },
    'lucide-react': createLucideStub(React.createElement),
    '../ui': uiStub,
    './session-find-texts': textsZh,
  });
  const probes = { keyDown: null };
  const probeUi = {
    ...uiStub,
    Input: ({ inputSize: _inputSize, invalid: _invalid, ...props }) => {
      probes.keyDown = props.onKeyDown;
      return React.createElement('input', { ...props, 'data-slot': 'input' }, props.children);
    },
  };
  const bars = loadTsModule(resolve(here, 'SessionFindBar.tsx'), {
    react: { ...React, __esModule: true, default: React },
    'lucide-react': createLucideStub(React.createElement),
    '../ui': probeUi,
    './session-find-texts': textsZh,
  });
  renderToStaticMarkup(
    React.createElement(bars.SessionFindBar, {
      query: 'alpha',
      result: threeHits,
      current: 0,
      onQueryChange: () => {},
      onStep: (direction) => events.push({ kind: 'step', direction }),
      onClose: () => events.push({ kind: 'close' }),
    }),
  );
  assert.ok(typeof probes.keyDown === 'function', '输入框必须处理按键');
  const makeEvent = (key, shiftKey = false) => ({
    key,
    shiftKey,
    nativeEvent: { isComposing: false },
    preventDefault: () => {},
    stopPropagation: () => {},
  });
  probes.keyDown(makeEvent('Enter'));
  probes.keyDown(makeEvent('Enter', true));
  probes.keyDown(makeEvent('Escape'));
  assert.deepEqual(events, [
    { kind: 'step', direction: 1 },
    { kind: 'step', direction: -1 },
    { kind: 'close' },
  ]);
  // IME 组合态不抢 Enter。
  events.length = 0;
  probes.keyDown({ ...makeEvent('Enter'), nativeEvent: { isComposing: true } });
  assert.equal(events.length, 0, 'IME 组合态的 Enter 必须放行');

  // 未注入依赖时加载会抛（反永真：说明文件确实只依赖这些）。
  assert.ok(freshBar.SessionFindBar);
});

/* --------------------------------- ⑩ 文案 -------------------------------- */

test('⑩ 文案：zh/en 键集严格一致，取词非空', () => {
  const zh = Object.keys(textsZh.SESSION_FIND_TEXTS.zh).sort();
  const en = Object.keys(textsEn.SESSION_FIND_TEXTS.en).sort();
  assert.deepEqual(zh, en);
  for (const key of zh) {
    assert.ok(textsZh.tSessionFind(key, 1, 2).length > 0, `zh 缺文案 ${key}`);
    assert.ok(textsEn.tSessionFind(key, 1, 2).length > 0, `en 缺文案 ${key}`);
  }
  assert.ok(textsZh.tSessionFind('employee.find.loadedOnly', 12).includes('已加载'));
  assert.ok(textsEn.tSessionFind('employee.find.loadedOnly', 12).includes('loaded'));
});

/* -------------------------------- ⑪ 护栏 -------------------------------- */

test('⑪ 静态护栏：纯函数层干净，Pane 接线与 Parts 标记在位', () => {
  const pure = readFileSync(resolve(here, 'session-find.ts'), 'utf8');
  const code = pure.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/from ['"]react['"]/.test(code), '纯函数层不得 import react');
  assert.ok(!/\bwindow\b|\bdocument\b/.test(code), '纯函数层不得碰 window/document');
  assert.ok(!code.includes('electron'), '纯函数层不得碰 IPC');
  for (const name of ['findInSession', 'nextHit', 'prevHit', 'normalizeFindQuery', 'buildFindSnippet']) {
    assert.ok(new RegExp(`export function ${name}\\(`).test(code), `缺少导出 ${name}`);
  }

  const pane = readFileSync(resolve(here, 'SessionPane.tsx'), 'utf8');
  for (const token of [
    "from './session-find'",
    'findInSession(',
    'nextHit(',
    'prevHit(',
    'SessionFindBar',
    'event.preventDefault()',
    "event.key.toLowerCase() === 'f'",
    "'Escape'",
    'findFocusSeq',
    'findHitSeqs',
    'data-step-seq="${findHit.seq}"',
    'ref={paneRootRef}',
  ]) {
    assert.ok(pane.includes(token), `SessionPane 缺少 C4 接线：${token}`);
  }
  // Ctrl/Cmd+F 只在会话面可见时注册（active 门禁），不能全局常驻。
  assert.ok(/if \(!active\) return undefined;/.test(pane), '快捷键必须受 active 门禁');
  assert.ok(!pane.includes('dangerouslySetInnerHTML'));

  const parts = readFileSync(resolve(here, 'SessionPaneParts.tsx'), 'utf8');
  for (const token of [
    'findHitSeqs',
    'findCurrentSeq',
    'findCurrentToolCallId',
    "data-find-hit={findHit ? 'true' : undefined}",
    "data-find-current={findCurrent ? 'true' : undefined}",
    'data-find-toolcalls="true"',
  ]) {
    assert.ok(parts.includes(token), `SessionPaneParts 缺少 C4 标记：${token}`);
  }
  assert.ok(!parts.includes('dangerouslySetInnerHTML'));
  // 展示组件不取数（会话内查找零后端）。
  const barSrc = readFileSync(resolve(here, 'SessionFindBar.tsx'), 'utf8');
  assert.ok(!/from '\.\/api'/.test(barSrc), '查找条不得取数');
  assert.ok(!barSrc.includes('dangerouslySetInnerHTML'));
  // 只窗口化渲染：命中行靠 focusSeq 进 DOM，而不是让 MessageList 自己算窗口。
  assert.ok(parts.includes('useSessionWindowing('), '窗口化仍归 hook（查找只标记，不改窗口）');
});

assert.ok(passed >= 11, `用例数偏少：${passed}`);
console.log(`session-find selftest: ${passed} passed`);

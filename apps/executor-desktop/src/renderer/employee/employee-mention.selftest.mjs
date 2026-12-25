/**
 * C8「员工 composer `@` 引用（本会话产物 / 最近步骤）」渲染层 selftest。
 *
 * 运行：node src/renderer/employee/employee-mention.selftest.mjs
 * 覆盖：
 *  ① 触发边界（行首 / 空白后 / 词中不触发 / `@@` 与 `@a@` 不叠加 / 光标钳制）；
 *  ② 过滤（名称前缀 → 摘要前缀 → 子串 → fuzzy / 大小写 / 空 query / 无匹配）；
 *  ③ 分组上限（各 6 条 / 步骤 seq 倒序与去重 / 坏行跳过 / 先过滤再截断）；
 *  ④ 键盘导航（↑↓ 回卷、Enter 确认、Esc 关闭、Tab 不参与、组合态不处理）；
 *  ⑤ IME 判据（isComposing / keyCode 229）；
 *  ⑥ 插入（token 形态、光标落点、替换 @ 词、非法区间拒绝、4000 预算拒绝不改草稿）；
 *  ⑦ 浮层（受控渲染：分组 / 上限 / 加载失败占位 / 无候选不渲染空壳）；
 *  ⑧ 切会话清空候选（acceptMentionArtifacts 状态机）；
 *  ⑨ 静态护栏（不 import local-agent、不调 api.sendMessage、无 dangerouslySetInnerHTML、
 *      zh/en 键位一致、IME/光标/文案接线齐全）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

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
    throw new Error(`employee-mention selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireShim, mod, mod.exports);
  return mod.exports;
}

const m = loadTsModule(resolve(here, 'employee-mention.ts'));
const model = loadTsModule(resolve(here, 'model.ts'));

const i18nZh = { resolveRendererLocale: () => 'zh' };
const i18nEn = { resolveRendererLocale: () => 'en' };
const textsZh = loadTsModule(resolve(here, 'employee-mention-texts.ts'), {
  '../i18n': i18nZh,
  './employee-mention': m,
});
const textsEn = loadTsModule(resolve(here, 'employee-mention-texts.ts'), {
  '../i18n': i18nEn,
  './employee-mention': m,
});

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log('ok - ' + name);
}

const lucideStub = new Proxy({}, { get: (_t, name) => () => React.createElement('svg', { 'data-icon': String(name) }) });
const uiStub = { cn: (...parts) => parts.filter(Boolean).join(' ') };
const reactStub = { ...React, __esModule: true, default: React, createElement: React.createElement, Fragment: React.Fragment };

function loadPopover(locale = 'zh') {
  return loadTsModule(resolve(here, 'EmployeeMentionPopover.tsx'), {
    react: reactStub,
    'lucide-react': lucideStub,
    '../ui': uiStub,
    './model': model,
    './employee-mention': m,
    './employee-mention-texts': locale === 'en' ? textsEn : textsZh,
  }).EmployeeMentionPopover;
}

const Popover = loadPopover('zh');
const PopoverEn = loadPopover('en');

/** 造产物夹具：`n` 条，名为 `报告-<i>.pdf`。 */
function artifactsFixture(n, prefix = '报告') {
  return Array.from({ length: n }, (_v, i) => ({
    id: `a${i}`,
    name: `${prefix}-${i}.pdf`,
    sizeBytes: (i + 1) * 1024,
    contentType: 'application/pdf',
  }));
}

function stepsFixture(n, prefix = '第') {
  return Array.from({ length: n }, (_v, i) => ({
    id: `s${i}`,
    seq: i + 1,
    summary: `${prefix}${i + 1} 步的结论：跑通了`,
  }));
}

// ────────────────────────────────────────────────────────────────────────────
// ① 触发边界
// ────────────────────────────────────────────────────────────────────────────

test('触发：行首 @ 打开，query 取自 @ 之后', () => {
  assert.deepEqual(m.findMentionQuery('@', 1), { start: 0, end: 1, query: '' });
  assert.deepEqual(m.findMentionQuery('@ab', 3), { start: 0, end: 3, query: 'ab' });
  assert.deepEqual(m.findMentionQuery('@报告', 3), { start: 0, end: 3, query: '报告' });
  // 光标停在 @ 之后（不是整段末尾）也用光标前的文本判定。
  assert.deepEqual(m.findMentionQuery('@ab cd', 3), { start: 0, end: 3, query: 'ab' });
});

test('触发：空白之后可触发（半角空格 / 换行 / 全角空格 / Tab）', () => {
  const cases = [' ', '\n', '\t', '\u3000'];
  for (const ws of cases) {
    const text = `你好${ws}@报告`; // 2 + ws + '@' + 2
    const start = 2 + ws.length;
    assert.deepEqual(
      m.findMentionQuery(text, text.length),
      { start, end: text.length, query: '报告' },
      '空白后必须触发：' + JSON.stringify(ws),
    );
  }
});

test('触发：词中不触发（a@b / 邮箱式 / 紧贴中文）', () => {
  assert.equal(m.findMentionQuery('a@b', 3), null);
  assert.equal(m.findMentionQuery('user@example.com', 16), null);
  assert.equal(m.findMentionQuery('你好@报告', 5), null);
  assert.equal(m.findMentionQuery('@abc', 0), null, '光标在 @ 之前不触发');
});

test('触发：再次输入 @ 不叠加（@@ / @a@ 直接关闭）', () => {
  assert.equal(m.findMentionQuery('@@', 2), null);
  assert.equal(m.findMentionQuery('@a@', 3), null);
  assert.equal(m.findMentionQuery('@a@b', 4), null);
  assert.equal(m.findMentionQuery('@artifact:x@', 13), null, 'token 后紧跟 @ 也不叠加');
});

test('触发：query 遇到空白即结束（不再算作同一词）', () => {
  assert.equal(m.findMentionQuery('@ab cd', 6), null);
  // 第二个 @ 前面是空格 → 是一个新的引用词；紧贴词中（cd@e）则不算。
  assert.deepEqual(m.findMentionQuery('@ab cd @e', 9), { start: 7, end: 9, query: 'e' });
  assert.equal(m.findMentionQuery('@ab cd@e', 9), null);
});

test('触发：坏入参 / caret 越界 / 空文本不抛', () => {
  assert.equal(m.findMentionQuery('', 0), null);
  assert.equal(m.findMentionQuery(null, 0), null);
  assert.equal(m.findMentionQuery('@ab', -5), null, '负光标钳到 0 → @ 之前无词');
  assert.deepEqual(m.findMentionQuery('@ab', 99), { start: 0, end: 3, query: 'ab' }, '超长 caret 钳到末尾');
  assert.deepEqual(m.findMentionQuery('@ab', 2.9), { start: 0, end: 2, query: 'a' }, '小数 caret 向下取整');
});

// ────────────────────────────────────────────────────────────────────────────
// ② 过滤
// ────────────────────────────────────────────────────────────────────────────

test('过滤：名称前缀 > 摘要前缀 > 子串 > fuzzy', () => {
  const rows = [
    ...m.mentionArtifactRows([{ id: 'z', name: 'zzz.pdf' }, { id: 'q', name: 'qx 报告.pdf' }], 6),
    ...m.mentionStepRows([{ seq: 1, summary: '报告已生成' }, { seq: 2, summary: '其它' }], 6),
  ];
  const filtered = m.filterEmployeeMentions(rows, '报告');
  // 步骤摘要「报告…」是前缀档（0）> 产物名「qx 报告.pdf」是子串档（1）。
  assert.deepEqual(filtered.map((row) => row.kind), ['step', 'artifact']);
  assert.equal(filtered[0].summary, '报告已生成');
  assert.equal(filtered[1].name, 'qx 报告.pdf');
  assert.equal(filtered.length, 2, '无匹配的两行必须被滤掉');
  assert.ok(m.normalizeMentionQuery('@报告') === '报告');
});

test('过滤：大小写不敏感 + 剥掉前导 @ + 空白 query 返回全部', () => {
  const rows = m.mentionArtifactRows([{ id: 'a', name: 'Report.PDF' }], 6);
  assert.equal(m.filterEmployeeMentions(rows, 'report').length, 1);
  assert.equal(m.filterEmployeeMentions(rows, 'REPORT').length, 1);
  assert.equal(m.filterEmployeeMentions(rows, '  ').length, 1, '空 query 保留全部');
  assert.equal(m.filterEmployeeMentions(rows, '@@report').length, 1, '前导 @ 全部剥掉');
});

test('过滤：无匹配返回空（由上层据此不显示浮层）', () => {
  const rows = m.mentionArtifactRows([{ id: 'a', name: '报告.pdf' }], 6);
  assert.equal(m.filterEmployeeMentions(rows, 'zzzzz').length, 0);
  assert.equal(m.filterEmployeeMentions(rows, '报告q'.repeat(3)).length, 0, '超长子序列也不误命中');
});

// ────────────────────────────────────────────────────────────────────────────
// ③ 分组与上限
// ────────────────────────────────────────────────────────────────────────────

test('分组：产物 / 步骤各一组，各限 6 条（5–8 之间取 6）', () => {
  assert.equal(m.EMPLOYEE_MENTION_GROUP_LIMIT, 6);
  const groups = m.employeeMentionGroups(
    { artifacts: artifactsFixture(10), steps: stepsFixture(10) },
    '',
  );
  assert.equal(groups.artifacts.length, 6);
  assert.equal(groups.steps.length, 6);
  assert.equal(groups.total, 12);
  assert.equal(groups.artifactsUnavailable, false);
});

test('分组：步骤按 seq 倒序（最近在最前）、同 seq 去重、坏行跳过', () => {
  const steps = [
    { seq: 7, summary: '七' },
    { seq: 2, summary: '二' },
    { seq: 9, summary: '九' },
    { seq: 2, summary: '二（重放）' },
    { seq: -1, summary: '负数跳过' },
    { seq: 'x', summary: '非数字跳过' },
    null,
    { summary: '没有 seq' },
  ];
  const rows = m.mentionStepRows(steps, 6);
  assert.deepEqual(rows.map((row) => row.seq), [9, 7, 2]);
  assert.equal(rows[2].summary, '二', '同 seq 取第一次出现');
});

test('分组：产物坏名/空名跳过，摘要按 60 字截断并保证 token 干净', () => {
  const rows = m.mentionArtifactRows(
    [{ id: 'a', name: 'a\nb\u0000c.txt' }, { id: 'b', name: '   ' }, { id: 'c' }, null, 42],
    6,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].token, '@artifact:a b c.txt', '控制字符/换行不得进 token');
  assert.equal(m.mentionTokenOfArtifact(''), '@artifact:artifact', '空名退回占位名');
  const long = m.mentionTokenOfArtifact('n'.repeat(200));
  assert.equal(long.length, '@artifact:'.length + 80, '名字按 80 字截断');

  const stepRows = m.mentionStepRows([{ seq: 3, summary: 'x'.repeat(200) }], 6);
  assert.equal(stepRows[0].summary.length, m.EMPLOYEE_MENTION_SUMMARY_MAX + 1, '超长摘要截断 + 省略号');
  assert.ok(stepRows[0].summary.endsWith('…'));
  assert.equal(m.mentionTokenOfStep(-4), '@step:0');
  assert.equal(m.mentionTokenOfStep(12.7), '@step:12');
});

test('分组：先过滤再截断（第 7 条产物在明确 query 下仍可被找到）', () => {
  const artifacts = [
    ...artifactsFixture(6, '普通'),
    { id: 'x', name: '唯一目标.csv', sizeBytes: 1, contentType: 'text/csv' },
  ];
  const groups = m.employeeMentionGroups({ artifacts, steps: [] }, '唯一目标');
  assert.equal(groups.artifacts.length, 1);
  assert.equal(groups.artifacts[0].name, '唯一目标.csv');
});

test('分组：产物 null/undefined → artifactsUnavailable（≠ 空数组）', () => {
  assert.equal(m.employeeMentionGroups({ artifacts: null, steps: [] }, '').artifactsUnavailable, true);
  assert.equal(m.employeeMentionGroups({ steps: [] }, '').artifactsUnavailable, true);
  assert.equal(m.employeeMentionGroups({ artifacts: [], steps: [] }, '').artifactsUnavailable, false);
  const none = m.employeeMentionGroups({ artifacts: [], steps: [] }, '');
  assert.equal(none.total, 0, '既无产物也无步骤 → total 0（上层据此不开口）');
});

test('枢纽：limit 0 / 非数字 时不返回候选也不抛', () => {
  assert.deepEqual(m.mentionArtifactRows(artifactsFixture(3), 0), []);
  assert.deepEqual(m.mentionStepRows(stepsFixture(3), -1), []);
  assert.equal(m.flattenEmployeeMentionGroups(null).length, 0);
});

// ────────────────────────────────────────────────────────────────────────────
// ④ 键盘导航
// ────────────────────────────────────────────────────────────────────────────

test('键盘：↑↓ 移动且回卷，Enter 确认，Esc 关闭', () => {
  assert.deepEqual(m.employeeMentionKey('ArrowDown', { composing: false, open: true, itemCount: 3 }), {
    handled: true, move: 1,
  });
  assert.deepEqual(m.employeeMentionKey('ArrowUp', { composing: false, open: true, itemCount: 3 }), {
    handled: true, move: -1,
  });
  assert.deepEqual(m.employeeMentionKey('Enter', { composing: false, open: true, itemCount: 3 }), {
    handled: true, confirm: true,
  });
  assert.deepEqual(m.employeeMentionKey('Escape', { composing: false, open: true, itemCount: 3 }), {
    handled: true, close: true,
  });
  assert.equal(m.mentionMoveIndex(0, -1, 3), 2);
  assert.equal(m.mentionMoveIndex(2, 1, 3), 0);
  assert.equal(m.mentionMoveIndex(99, 1, 3), 0, '越界索引先钳到 2，再 +1 回卷到 0');
  assert.equal(m.mentionMoveIndex(0, 1, 0), 0);
});

test('键盘：组合态 / 浮层关闭 / 空候选时一律不接管', () => {
  assert.deepEqual(m.employeeMentionKey('Enter', { composing: true, open: true, itemCount: 3 }), { handled: false });
  assert.deepEqual(m.employeeMentionKey('ArrowDown', { composing: false, open: false, itemCount: 3 }), { handled: false });
  assert.deepEqual(m.employeeMentionKey('Enter', { composing: false, open: true, itemCount: 0 }), { handled: false });
  assert.deepEqual(m.employeeMentionKey('Escape', { composing: false, open: false, itemCount: 0 }), { handled: false });
});

test('键盘：Tab 不参与（保留既有焦点导航），Shift+Enter 不确认（换行）', () => {
  assert.deepEqual(m.employeeMentionKey('Tab', { composing: false, open: true, itemCount: 3 }), { handled: false });
  assert.deepEqual(
    m.employeeMentionKey('Enter', { composing: false, open: true, itemCount: 3, shiftKey: true }),
    { handled: false },
  );
});

// ────────────────────────────────────────────────────────────────────────────
// ⑤ IME 判据
// ────────────────────────────────────────────────────────────────────────────

test('IME 判据与 local-agent 同口径：isComposing / keyCode 229 / 常态', () => {
  assert.equal(m.isComposingEvent({ nativeEvent: { isComposing: true } }), true);
  assert.equal(m.isComposingEvent({ nativeEvent: { keyCode: 229 } }), true);
  assert.equal(m.isComposingEvent({ isComposing: true }), true);
  assert.equal(m.isComposingEvent({ keyCode: 229 }), true);
  assert.equal(m.isComposingEvent({ nativeEvent: { isComposing: false, keyCode: 13 } }), false);
  assert.equal(m.isComposingEvent(null), false);
  assert.equal(m.isComposingEvent(undefined), false);
});

// ────────────────────────────────────────────────────────────────────────────
// ⑥ 插入
// ────────────────────────────────────────────────────────────────────────────

test('插入：产物/步骤 token 形态 + 尾部空格 + 光标落点', () => {
  const artifact = m.mentionArtifactRows(artifactsFixture(1), 6)[0];
  const draft = '看看 @报告';
  const range = m.findMentionQuery(draft, draft.length);
  assert.deepEqual(range, { start: 3, end: 6, query: '报告' });
  const res = m.insertMentionRow(draft, range, artifact);
  assert.equal(res.ok, true);
  assert.equal(res.draft, '看看 @artifact:报告-0.pdf ');
  assert.equal(res.caret, '看看 @artifact:报告-0.pdf '.length, '光标在 token 与空格之后');
  assert.equal(m.findMentionQuery(res.draft, res.caret), null, '插入后浮层条件不再成立（自动关闭）');

  const stepDraft = '@7';
  const stepRange = m.findMentionQuery(stepDraft, stepDraft.length);
  const stepRow = m.mentionStepRows([{ seq: 7, summary: '七' }], 6)[0];
  assert.deepEqual(stepRange, { start: 0, end: 2, query: '7' });
  assert.equal(m.insertMentionRow(stepDraft, stepRange, stepRow).draft, '@step:7 ');
});

test('插入：行中/行尾替换只吃 @ 词，前后文原样保留', () => {
  const row = { token: '@step:3' };
  const draft = '前文 @3 后文';
  const range = { start: 3, end: 5, query: '3' };
  const res = m.insertMentionRow(draft, range, row);
  assert.equal(res.draft, '前文 @step:3  后文');
  assert.equal(res.caret, 3 + '@step:3 '.length);

  const tail = m.insertMentionRow('@', { start: 0, end: 1, query: '' }, row);
  assert.equal(tail.draft, '@step:3 ');
  assert.equal(tail.caret, 8);
});

test('插入：非法区间（起点不是 @ / start > end / 空 token）拒绝且草稿不变', () => {
  const draft = 'abc @x';
  assert.deepEqual(
    m.insertMentionRow(draft, { start: 0, end: 3, query: 'abc' }, { token: '@step:1' }),
    { ok: false, draft, caret: 3, reason: 'invalid' },
  );
  assert.deepEqual(
    m.insertMentionRow(draft, { start: 5, end: 2, query: '' }, { token: '@step:1' }),
    { ok: false, draft, caret: 2, reason: 'invalid' },
  );
  assert.deepEqual(
    m.insertMentionRow(draft, { start: 4, end: 6, query: 'x' }, { token: '   ' }),
    { ok: false, draft, caret: draft.length, reason: 'invalid' },
  );
  assert.equal(m.insertMentionRow(draft, null, { token: '@step:1' }).ok, false);
  assert.equal(m.insertMentionRow(draft, undefined, null).ok, false);
  assert.equal(m.insertMentionRow(null, { start: 0, end: 0, query: '' }, null).ok, false);
});

test('插入：4000 预算——超预算拒绝并原样返回用户已写内容（不截断）', () => {
  const draft = `${'x'.repeat(3989)}@`; // 3990 字符，末位是触发用的 @
  const range = { start: 3989, end: 3990, query: '' };
  const row = { token: '@artifact:一个很长的产物名字.pdf' };
  const rejected = m.insertMentionRow(draft, range, row);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'no-space');
  assert.equal(rejected.draft, draft, '拒绝时绝不动用户内容');
  assert.equal(rejected.caret, 3990, '光标留在原位');

  // 恰好用满 4000 → 允许；再多 1 字符 → 拒绝（边界两侧各测一次）。
  const fitRow = { token: '@step:1' }; // token 7 + 尾部空格 1 = 8 字符
  const fitDraft = `${'x'.repeat(3992)}@`; // 3993 字符：替换掉末尾 @ 后 3993 - 1 + 8 = 4000
  const fit = m.insertMentionRow(fitDraft, { start: 3992, end: 3993, query: '' }, fitRow);
  assert.equal(fit.ok, true);
  assert.equal(fit.draft.length, 4000, '刚好用满预算');
  const overDraft = `${'x'.repeat(3993)}@`; // 3994 字符：再插 8 字符会到 4001
  const over = m.insertMentionRow(overDraft, { start: 3993, end: 3994, query: '' }, fitRow);
  assert.equal(over.ok, false);
  assert.equal(over.reason, 'no-space');
  assert.equal(over.draft, overDraft, '超 1 字符即拒绝且草稿不变');
  assert.equal(m.EMPLOYEE_MENTION_DRAFT_MAX, 4000);
});

// ────────────────────────────────────────────────────────────────────────────
// ⑦ 浮层（受控渲染）
// ────────────────────────────────────────────────────────────────────────────

const basePopoverProps = {
  query: '',
  activeIndex: 0,
  onHoverIndex: () => {},
  onSelect: () => {},
  onClose: () => {},
};

test('浮层：open=false 或 total=0 一律不渲染空壳', () => {
  assert.equal(renderToStaticMarkup(React.createElement(Popover, {
    ...basePopoverProps,
    open: false,
    groups: m.employeeMentionGroups({ artifacts: artifactsFixture(3), steps: stepsFixture(3) }, ''),
  })), '');
  assert.equal(renderToStaticMarkup(React.createElement(Popover, {
    ...basePopoverProps,
    open: true,
    groups: m.employeeMentionGroups({ artifacts: [], steps: [] }, ''),
  })), '', '无候选不显示浮层');
});

test('浮层：分组标题 + 行数 + data-token，产物显示大小/类型', () => {
  const groups = m.employeeMentionGroups({ artifacts: artifactsFixture(2), steps: stepsFixture(2) }, '');
  const html = renderToStaticMarkup(React.createElement(Popover, { ...basePopoverProps, open: true, groups }));
  assert.ok(html.includes('employee-mention-popover'));
  assert.ok(html.includes(textsZh.tMention('mention.group.artifact')));
  assert.ok(html.includes(textsZh.tMention('mention.group.step')));
  assert.equal(html.split('data-testid="employee-mention-item"').length - 1, 4, '2 产物 + 2 步骤');
  assert.ok(html.includes('data-token="@artifact:报告-0.pdf"'));
  assert.ok(html.includes('data-token="@step:2"'), '步骤按 seq 倒序（第 2 步在前）');
  assert.ok(html.includes('1.0 KB'), '产物大小格式化');
  assert.ok(html.includes('application/pdf'), '产物类型可见');
  assert.ok(html.includes(textsZh.tMention('mention.step.label', 1)), '步骤行显示「第 N 步」');
  assert.ok(html.includes('role="listbox"'));
});

test('浮层：产物加载失败 → 「暂无可引用产物」，不是空列表', () => {
  const groups = m.employeeMentionGroups({ artifacts: null, steps: stepsFixture(2) }, '');
  const html = renderToStaticMarkup(React.createElement(Popover, { ...basePopoverProps, open: true, groups }));
  assert.ok(html.includes(textsZh.tMention('mention.artifact.unavailable')), '失败态必须有占位文案');
  assert.ok(html.includes('employee-mention-group-artifact-empty'));
  assert.equal(html.split('data-kind="artifact"').length - 1, 0);
  assert.equal(html.split('data-testid="employee-mention-item"').length - 1, 2, '步骤仍可选');
});

test('浮层：确有产物但被过滤词滤空 → 不得说「没有产物」', () => {
  const groups = m.employeeMentionGroups({ artifacts: artifactsFixture(3), steps: stepsFixture(3) }, '结论');
  assert.equal(groups.artifacts.length, 0);
  assert.ok(groups.steps.length > 0);
  const html = renderToStaticMarkup(React.createElement(Popover, { ...basePopoverProps, open: true, groups, query: '结论' }));
  assert.ok(!html.includes(textsZh.tMention('mention.artifact.empty')), '过滤空 ≠ 本会话没有产物');
  assert.ok(!html.includes(textsZh.tMention('mention.artifact.unavailable')), '过滤空 ≠ 加载失败');
});

test('浮层：高亮行 aria-selected / 英文文案 / 键盘提示', () => {
  const groups = m.employeeMentionGroups({ artifacts: artifactsFixture(2), steps: stepsFixture(2) }, '');
  const html = renderToStaticMarkup(React.createElement(Popover, {
    ...basePopoverProps, open: true, groups, activeIndex: 2,
  }));
  assert.equal(html.split('aria-selected="true"').length - 1, 1, '只有一行高亮');
  assert.ok(html.includes(textsZh.tMention('mention.hintNav')));

  const enHtml = renderToStaticMarkup(React.createElement(PopoverEn, { ...basePopoverProps, open: true, groups }));
  assert.ok(enHtml.includes(textsEn.tMention('mention.group.artifact')));
  assert.ok(enHtml.includes('Step 1'), '英文步骤标签');
});

// ────────────────────────────────────────────────────────────────────────────
// ⑧ 切会话清空候选
// ────────────────────────────────────────────────────────────────────────────

test('切会话：旧会话产物不得带进新会话（切会话瞬间的旧引用被记为已见并丢弃）', () => {
  const aItems = artifactsFixture(3, 'A');
  let state = m.acceptMentionArtifacts(null, { sessionId: 'A', artifacts: null });
  state = m.acceptMentionArtifacts(state, { sessionId: 'A', artifacts: aItems });
  assert.deepEqual(state.artifacts, aItems);
  // 切到 B：父组件这一帧仍然传 A 的同一份数组 → 必须清空。
  state = m.acceptMentionArtifacts(state, { sessionId: 'B', artifacts: aItems });
  assert.equal(state.sessionId, 'B');
  assert.equal(state.artifacts, null, '切会话必须清空候选');
  // 同一份旧数组再次渲染也不能被接收。
  state = m.acceptMentionArtifacts(state, { sessionId: 'B', artifacts: aItems });
  assert.equal(state.artifacts, null);
  // B 自己的产物回传（新引用）才接收。
  const bItems = artifactsFixture(1, 'B');
  state = m.acceptMentionArtifacts(state, { sessionId: 'B', artifacts: bItems });
  assert.deepEqual(state.artifacts, bItems);
  // 同引用重复渲染不产生新对象（避免无谓 re-render）。
  const stable = m.acceptMentionArtifacts(state, { sessionId: 'B', artifacts: bItems });
  assert.equal(stable, state);
  // B 的空回传（[]）也要接收：那是「确实没有产物」。
  const empty = m.acceptMentionArtifacts(state, { sessionId: 'B', artifacts: [] });
  assert.deepEqual(empty.artifacts, []);
});

test('切会话：新会话加载失败（null）→ 保持清空态并显示「暂无可引用产物」', () => {
  const aItems = artifactsFixture(2, 'A');
  let state = m.acceptMentionArtifacts(null, { sessionId: 'A', artifacts: aItems });
  state = m.acceptMentionArtifacts(state, { sessionId: 'B', artifacts: aItems });
  state = m.acceptMentionArtifacts(state, { sessionId: 'B', artifacts: null });
  assert.equal(state.artifacts, null);
});

// ────────────────────────────────────────────────────────────────────────────
// ⑨ 静态护栏
// ────────────────────────────────────────────────────────────────────────────

const stripComments = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

test('静态护栏：employee-mention.ts 是纯函数（无 React/DOM/网络/存储）', () => {
  const pure = stripComments(readFileSync(resolve(here, 'employee-mention.ts'), 'utf8'));
  for (const banned of [/from ['"]react['"]/, /from ['"]node:/, /from ['"]\.\.\/api['"]/, /\bfetch\(/, /localStorage/, /\bwindow\b/, /\bdocument\b/, /\belectronAPI\b/]) {
    assert.ok(!banned.test(pure), `纯函数层不得出现 ${banned}`);
  }
});

test('静态护栏：不依赖 local-agent、不发送、无 innerHTML', () => {
  for (const file of ['employee-mention.ts', 'employee-mention-texts.ts', 'EmployeeMentionPopover.tsx', 'SessionPaneParts.tsx', 'employee-mention.selftest.mjs']) {
    const src = stripComments(readFileSync(resolve(here, file), 'utf8'));
    // 只扫 import/require 说明符：本文件正文里出现「local-agent」这个词（护栏注释）不算依赖。
    assert.ok(!/from\s+['"][^'"]*local-agent/.test(src), `${file} 不得 import renderer/local-agent`);
    assert.ok(!/require\(['"][^'"]*local-agent/.test(src), `${file} 不得 require local-agent`);
  }
  for (const file of ['employee-mention.ts', 'employee-mention-texts.ts', 'EmployeeMentionPopover.tsx', 'SessionPaneParts.tsx']) {
    const src = readFileSync(resolve(here, file), 'utf8');
    assert.ok(!src.includes('dangerouslySetInnerHTML'), `${file} 不得用 dangerouslySetInnerHTML`);
    assert.ok(!/\.innerHTML\s*=/.test(src), `${file} 不得写 innerHTML`);
  }

  const popoverSrc = stripComments(readFileSync(resolve(here, 'EmployeeMentionPopover.tsx'), 'utf8'));
  assert.ok(!/from ['"]\.\/api['"]/.test(popoverSrc), '展示组件不得取数');
  assert.ok(!popoverSrc.includes('sendMessage'), '展示组件不得发送');

  const partsSrc = readFileSync(resolve(here, 'SessionPaneParts.tsx'), 'utf8');
  const composerSrc = partsSrc.slice(partsSrc.indexOf('export function SessionComposer'));
  assert.ok(composerSrc.length > 0, 'SessionComposer 必须仍在 SessionPaneParts 里');
  assert.ok(!composerSrc.includes('api.sendMessage'), 'composer 的 @ 路径不得直接调发送');
  // 发送入口仍只有两处既有调用：Enter 键与「发送」按钮；插入引用不得新增任何发送。
  assert.equal(composerSrc.split('void send()').length - 1, 2, '发送入口不得因 @ 引用而增加');
  assert.ok(composerSrc.includes("onClick={() => void send()}"), '发送按钮语义不得变');
  const pickStart = composerSrc.indexOf('const pickMention =');
  const pickEnd = composerSrc.indexOf('const send = async');
  assert.ok(pickStart > 0 && pickEnd > pickStart, 'pickMention 段落必须存在');
  const pickSrc = composerSrc.slice(pickStart, pickEnd);
  assert.ok(!pickSrc.includes('send'), 'pickMention 不得发送');

  // 附件/窗口化的既有段落不得被我改动。
  assert.ok(partsSrc.includes('employee-local-attachment-trigger'), 'C5-A 附件按钮仍在');
  assert.ok(partsSrc.includes('useSessionWindowing('), '窗口化接线仍在');
});

test('静态护栏：IME 保护 / 光标回填 / 浮层与提示接线齐全', () => {
  const partsSrc = readFileSync(resolve(here, 'SessionPaneParts.tsx'), 'utf8');
  assert.ok(partsSrc.includes('onCompositionStart'), '缺 compositionstart 保护');
  assert.ok(partsSrc.includes('onCompositionEnd'), '缺 compositionend 保护');
  assert.ok(partsSrc.includes('setComposing(true)') && partsSrc.includes('setComposing(false)'), '组合态标志未接');
  assert.ok(partsSrc.includes('isComposingEvent(e)'), '键盘必须先过 IME 判据');
  assert.ok(partsSrc.includes('employeeMentionKey('), '键盘裁决必须走纯函数');
  assert.ok(partsSrc.includes('insertMentionRow('), '插入必须走纯函数');
  assert.ok(partsSrc.includes('acceptMentionArtifacts('), '切会话必须走会话闸门');
  assert.ok(partsSrc.includes('setSelectionRange('), '插入后必须把光标落到 token 之后');
  assert.ok(partsSrc.includes('employee-mention-notice'), '插入被拒必须有提示位');
  assert.ok(partsSrc.includes('EmployeeMentionPopover'), 'composer 必须挂浮层');

  const paneSrc = readFileSync(resolve(here, 'SessionPane.tsx'), 'utf8');
  assert.ok(paneSrc.includes('artifacts={artifacts}'), 'SessionPane 未传产物');
  assert.ok(paneSrc.includes('steps={detail?.steps ?? []}'), 'SessionPane 未传步骤');
});

test('静态护栏：文案 zh/en 键位严格一致 + 关键取词', () => {
  const zh = Object.keys(textsZh.EMPLOYEE_MENTION_TEXTS.zh).sort();
  const en = Object.keys(textsEn.EMPLOYEE_MENTION_TEXTS.en).sort();
  assert.equal(zh.length, en.length, `键数量不一致 zh=${zh.length} en=${en.length}`);
  for (const key of zh) assert.ok(en.includes(key), 'en 缺少键 ' + key);
  assert.equal(textsZh.tMention('mention.artifact.unavailable'), '暂无可引用产物');
  assert.ok(textsEn.tMention('mention.artifact.unavailable').includes('No artifacts'));
  assert.ok(textsZh.tMention('mention.insert.noSpace', 4000).includes('4000'));
  assert.ok(textsEn.tMention('mention.insert.noSpace', 4000).includes('4000'));
  assert.equal(textsZh.describeMentionRejected('no-space').tone, 'danger');
  assert.equal(textsZh.describeMentionRejected('invalid').tone, 'warning');
  assert.equal(textsZh.tMention('mention.hintNav').includes('Enter'), true);
});

console.log(`employee-mention selftest ok (${passed} cases)`);

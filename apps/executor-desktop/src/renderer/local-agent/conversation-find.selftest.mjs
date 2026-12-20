/**
 * D12 对话内查找自检（无 DOM 依赖）。
 * 覆盖：空 query 无命中 / 多片段顺序与 key 稳定 / 大小写与中文 / prev-next 回环 /
 *       文案 zh-en / ConversationPane 与 MarkdownProse 组件源码接线。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

function loadTs(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`conversation-find selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const find = loadTs(resolve(here, 'conversation-find.ts'));
const turnUnits = loadTs(resolve(here, 'conversation', 'turn-units.ts'));

const { findConversationMatches, conversationFindSegments, cycleConversationFindIndex } = find;

const steps = [
  { seq: 1, kind: 'user', summary: '请检查 Alpha 文件', timestamp: '2026-12-19T10:00:00.000Z' },
  { seq: 2, kind: 'assistant', summary: '我会先读 **Alpha** 文件', timestamp: '2026-12-19T10:00:01.000Z' },
  { seq: 3, kind: 'tool', summary: '读取 Alpha 文件', timestamp: '2026-12-19T10:00:01.500Z' },
  { seq: 4, kind: 'user', summary: '再次确认 alpha', timestamp: '2026-12-19T10:00:02.000Z' },
  { seq: 5, kind: 'assistant', summary: '已完成 ALPHA 检查', timestamp: '2026-12-19T10:00:03.000Z' },
];
const approvals = [
  {
    key: 'a1',
    title: 'Alpha 审批',
    detail: '允许读取 Alpha 文件',
    reason: '需要 Alpha',
    createdAt: '2026-12-19T10:00:00.500Z',
    status: 'pending',
  },
];
const groups = turnUnits.conversationTurnGroups(steps, approvals);
const before = JSON.stringify(groups);

// ① 空 query / trim 后空 query：无命中。
for (const query of ['', '   ', '\t\n', null, undefined]) {
  assert.deepEqual(findConversationMatches(groups, query), [], `空 query ${JSON.stringify(query)} 必须无命中`);
}
assert.equal(findConversationMatches(groups, 'no-such-term-xyz').length, 0, '无子串无命中');

// ② 投影：多片段有序，且来自用户问题、助手正文、步骤摘要、审批标题/详情。
const segments = conversationFindSegments(groups);
assert.deepEqual(
  segments.map((s) => s.kind),
  ['question', 'assistant', 'step', 'approval-title', 'approval-detail', 'approval-reason', 'question', 'assistant'],
  '片段投影覆盖四类来源并按阅读顺序',
);
assert.deepEqual(segments.map((s) => s.turnIndex), [0, 0, 0, 0, 0, 0, 1, 1], 'turnIndex 与 group.index 一致');
assert.equal(segments[0].text, '请检查 Alpha 文件');
assert.equal(segments[1].text, '我会先读 **Alpha** 文件');
assert.equal(segments[2].text, '读取 Alpha 文件');
assert.equal(segments[3].text, 'Alpha 审批');
assert.equal(segments[4].text, '允许读取 Alpha 文件');
assert.equal(segments[5].text, '需要 Alpha');
assert.equal(new Set(segments.map((s) => s.key)).size, segments.length, '片段 key 唯一');

const lower = findConversationMatches(groups, 'alpha');
assert.equal(lower.length, 8, 'alpha 的 8 次命中都投影出来');
assert.ok(lower.every((m) => m.text.slice(m.start, m.end).toLowerCase() === 'alpha'), 'start/end 指向原文片段');
assert.deepEqual(lower.map((m) => m.turnIndex), [0, 0, 0, 0, 0, 0, 1, 1], '命中也按 turn 顺序');
assert.deepEqual(
  lower.map((m) => m.text),
  [segments[0].text, segments[1].text, segments[2].text, segments[3].text, segments[4].text, segments[5].text, segments[6].text, segments[7].text],
  '命中顺序 = 片段投影顺序',
);
assert.equal(new Set(lower.map((m) => m.key)).size, lower.length, 'match key 唯一');

// key 稳定：同输入两次结果逐字段一致（不依赖调用序号/随机数/对象地址）。
const again = findConversationMatches(groups, 'alpha');
assert.deepEqual(again, lower, '同输入重复调用，key 与顺序稳定');
assert.equal(JSON.stringify(groups), before, 'helper 不修改输入');
assert.deepEqual(findConversationMatches(turnUnits.conversationTurnGroups(steps, approvals), 'alpha'), lower, '重建同形输入 key 仍一致');

// ③ 大小写与中文子串；query 先 trim；同片段内不重叠。
assert.deepEqual(findConversationMatches(groups, 'ALPHA'), lower, '大小写不敏感，命中位置一致');
assert.deepEqual(findConversationMatches(groups, '  alpha  '), lower, '首尾空白被 trim');
const zh = findConversationMatches(groups, '检查');
assert.equal(zh.length, 2, '中文子串命中');
assert.deepEqual(zh.map((m) => m.turnIndex), [0, 1]);
assert.equal(findConversationMatches(groups, '审批').length, 1, '中文审批标题命中');
const one = { key: 'tiny', index: 0, units: [{ kind: 'message', step: { seq: 1, kind: 'user', summary: 'aaaa', timestamp: '' } }], approvals: [] };
assert.deepEqual(findConversationMatches([one], 'aa').map((m) => [m.start, m.end]), [[0, 2], [2, 4]], '同片段不重叠、从左到右');

// ④ prev/next 回环。
assert.equal(cycleConversationFindIndex(0, -1, 3), 2, '第一项上一条回到最后一项');
assert.equal(cycleConversationFindIndex(2, 1, 3), 0, '最后一项下一条回到第一项');
assert.equal(cycleConversationFindIndex(0, 1, 1), 0, '单项回环仍为 0');
assert.equal(cycleConversationFindIndex(4, 1, 3), 2, '越界索引也可归一');
assert.equal(cycleConversationFindIndex(0, 1, 0), -1, '无命中返回 -1');

// ⑤ 文案 zh/en 成对（同 getRendererLocale 机制）。
{
  let locale = 'zh';
  const texts = loadTs(resolve(here, 'conversation-find-texts.ts'), {
    '../i18n': { getRendererLocale: () => locale },
  });
  const zhKeys = Object.keys(texts.CONVERSATION_FIND_TEXTS_ZH).sort();
  const enKeys = Object.keys(texts.CONVERSATION_FIND_TEXTS_EN).sort();
  assert.deepEqual(enKeys, zhKeys, 'zh/en 文案键成对');
  assert.equal(texts.conversationFindT('conversationFind.count', 1, 3), '1/3');
  assert.equal(texts.conversationFindT('conversationFind.noResults'), '无匹配');
  locale = 'en';
  assert.equal(texts.conversationFindT('conversationFind.noResults'), 'No matches');
  assert.equal(texts.conversationFindT('conversationFind.next'), 'Next match');
}

// ⑥ 组件源码接线断言（不依赖 DOM）：find bar / 快捷键 / mark / scrollIntoView。
{
  const pane = readFileSync(resolve(here, 'components', 'ConversationPane.tsx'), 'utf8');
  const prose = readFileSync(resolve(here, 'components', 'MarkdownProse.tsx'), 'utf8');
  for (const id of [
    'wb-conversation-find', 'wb-conversation-find-input', 'wb-conversation-find-count',
    'wb-conversation-find-prev', 'wb-conversation-find-next', 'wb-conversation-find-close',
  ]) {
    assert.ok(pane.includes(`data-testid="${id}"`), `ConversationPane 必须渲染 ${id}`);
  }
  assert.ok(prose.includes('data-testid="wb-conversation-find-hit"'), 'MarkdownProse 命中节点用 mark data-testid');
  assert.match(prose, /<mark[^>]*data-testid="wb-conversation-find-hit"/, '命中节点是 mark 元素');
  assert.ok(prose.includes('data-current='), '当前命中带 data-current');

  assert.match(pane, /event\.ctrlKey \|\| event\.metaKey/, 'pane 级 Ctrl/Cmd+F 修饰键判断');
  assert.match(pane, /key\.toLowerCase\(\) === 'f'|key === 'f'/, 'F 键判断');
  assert.ok(pane.includes('onKeyDown={handleConversationFindKeyDown}'), '快捷键绑在 pane 上，不是全局');
  assert.ok(!pane.includes('document.addEventListener'), '不得用 document 全局快捷键');
  assert.ok(!pane.includes("window.addEventListener('keydown'"), '不得用 window 全局快捷键');
  assert.ok(pane.includes('event.shiftKey'), 'Shift+Enter 走上一条');
  assert.ok(pane.includes('const input = findInputRef.current') && pane.includes('input.focus()'), '打开后聚焦搜索框');
  assert.ok(pane.includes('findReturnFocusRef'), '关闭后归焦');
  assert.ok(pane.includes('scrollIntoView'), '当前项滚动');
  assert.ok(pane.includes("block: 'center'"), 'scrollIntoView block center');
  assert.ok(pane.includes("behavior: 'instant'"), 'reduced-motion 下 instant');
  assert.ok(pane.includes('prefers-reduced-motion: reduce'), '读取 reduced-motion');
  assert.ok(pane.includes('findConversationMatches'), 'pane 消费纯 helper findConversationMatches');
  assert.ok(pane.includes('cycleConversationFindIndex'), 'prev/next 回环走纯 helper');

  const contract = pane.slice(pane.indexOf('export interface ConversationPaneProps'), pane.indexOf('export default function ConversationPane'));
  assert.ok(!/find/i.test(contract), 'ConversationPaneProps 对外契约不新增 find prop');
  assert.ok(pane.includes('data-testid="wb-turn"'), '既有 wb-turn 不得改名');
  assert.ok(pane.includes('handlePaneKeyDown'), '既有审批键盘 handler 仍在');
}

console.log('conversation-find selftest: 全部通过');

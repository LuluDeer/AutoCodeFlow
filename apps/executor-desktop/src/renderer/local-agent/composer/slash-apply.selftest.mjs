/**
 * R29 Slash 应用纯函数自检：模板占位符 / 空值 / 旧提示回退 / 空输入插入 /
 * /clear 清理计划 / 前缀 + 子序列过滤。node 直接跑，不依赖 React / DOM。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

function loadTs(name) {
  const file = resolve(here, name);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (spec === '../../i18n') return { resolveRendererLocale: () => 'zh' };
    throw new Error(`slash-apply selftest: unexpected dep ${spec}`);
  });
  return mod.exports;
}

const slashApply = loadTs('slash-apply.ts');
const mention = loadTs('mention.ts');
const commands = mention.slashCommandsFrom();
const plan = commands.find((item) => item.id === 'plan');
const review = commands.find((item) => item.id === 'review');

// ① 模板原样插入（有 /token 时只替换 token）
const planApplied = slashApply.applySlashCommand(plan, {
  value: '/pl', caret: 3, range: { start: 0, end: 3 }, chips: [],
});
assert.equal(planApplied.text, plan.template, '模板原样插入（/pl → /plan template）');
assert.equal(planApplied.caret, plan.template.length, '光标落在模板末尾');
assert.equal(planApplied.usedTemplate, true, '标记使用了真实模板');
assert.equal(planApplied.cleared, false, '普通命令不清空');
assert.deepEqual(planApplied.removedPaths, [], '普通命令不移除 chips');
const tokenApplied = slashApply.applySlashCommand(review, {
  value: '请 /re 重点看边界', caret: 5, range: { start: 2, end: 5 }, chips: [],
});
assert.equal(tokenApplied.text, `请 ${review.template} 重点看边界`, '只替换触发 token，保留前后文');

// ② 占位符替换（{files} / {hint} / {command} / {label} / {description}）
const placeholder = slashApply.slashInsertionOf(
  { command: '/review', label: '代码审查', description: '检查改动', hint: '可附加关注文件', template: '请审查 {files}（{hint}）：' },
  ['src/a.ts', 'docs/notes.md'],
);
assert.equal(placeholder.text, '请审查 @src/a.ts @docs/notes.md（可附加关注文件）：', '{files} / {hint} 占位符被替换');
assert.equal(placeholder.usedTemplate, true, '占位符模板标记 usedTemplate');
assert.equal(
  slashApply.slashInsertionOf({ command: '/x', label: '命令', description: '说明', hint: '', template: '{command} {label}：{description}' }, []).text,
  '/x 命令：说明',
  '{command} / {label} / {description} 占位符被替换',
);
assert.equal(
  slashApply.slashInsertionOf({ command: '/review', hint: '', template: '请审查：{files}' }, []).text,
  '请审查：',
  '占位符空值替换为空串',
);
assert.equal(
  slashApply.slashInsertionOf({ command: '/x', hint: '', template: '保留 {unknown} 原样' }, []).text,
  '保留 {unknown} 原样',
  '未知占位符不误删',
);

// ③ 无 template / 空白 template / 渲染为空 ⇒ 回退旧提示文本
assert.equal(
  slashApply.slashInsertionOf({ command: '/deploy', hint: '环境', template: '' }, []).text,
  '/deploy 环境',
  '空 template 回退旧提示文本（command + hint）',
);
assert.equal(
  slashApply.slashInsertionOf({ command: '/deploy', hint: '', template: '   ' }, []).text,
  '/deploy',
  '空白 template 回退旧提示文本（无 hint 不追加空格）',
);
assert.equal(
  slashApply.slashInsertionOf({ command: '/deploy', hint: '', template: '{files}' }, []).text,
  '/deploy',
  '模板渲染结果为空时也回退旧提示文本',
);
const fallbackApplied = slashApply.applySlashCommand(
  { command: '/deploy', hint: '环境', template: '', action: 'insert' },
  { value: '/dep', caret: 4, range: { start: 0, end: 4 }, chips: [] },
);
assert.equal(fallbackApplied.text, '/deploy 环境', '回退路径同样完成 token 替换');
assert.equal(fallbackApplied.usedTemplate, false, '回退路径 usedTemplate=false');

// ④ 空输入 / 无 /token（工具栏手动打开面板）⇒ 在光标处插入
const emptyManual = slashApply.applySlashCommand(plan, { value: '', caret: 0, range: null, chips: [] });
assert.equal(emptyManual.text, plan.template, '空输入手动打开面板选命令 → 模板插入正文');
assert.equal(emptyManual.caret, plan.template.length, '空输入插入后光标到末尾');
assert.equal(emptyManual.usedTemplate, true, '空输入插入仍使用模板');
const midManual = slashApply.applySlashCommand(
  { command: '/diff', hint: '', template: '总结变更。' },
  { value: '前面后面', caret: 2, range: null, chips: [] },
);
assert.equal(midManual.text, '前面 总结变更。 后面', '无 /token 时在光标处插入并补边界空格');
assert.equal(midManual.caret, 2 + 1 + '总结变更。'.length, '手动插入后光标落在插入文本末尾');
const startManual = slashApply.applySlashCommand(
  { command: '/diff', hint: '', template: '总结变更。' },
  { value: 'abc', caret: 0, range: null, chips: [] },
);
assert.equal(startManual.text, '总结变更。 abc', '行首插入与后文之间补空格');
const endManual = slashApply.applySlashCommand(
  { command: '/diff', hint: '', template: '总结变更。' },
  { value: 'abc', caret: 3, range: null, chips: [] },
);
assert.equal(endManual.text, 'abc 总结变更。', '行尾插入与前文之间补空格');
const clamped = slashApply.applySlashCommand(plan, { value: 'hi', caret: 99, range: null, chips: [] });
assert.equal(clamped.text, `hi ${plan.template}`, '越界 caret 被钳制到正文末尾');

// ⑤ /clear：清全文并返回全部相关 chips（picker 勾选 + 正文提及）
const clear = slashApply.applySlashCommand(
  { command: '/clear', hint: '', template: '', action: 'clear' },
  { value: '草稿 @src/a.ts /clear', caret: 19, range: { start: 13, end: 19 }, chips: ['src/b.ts', 'src/a.ts'] },
);
assert.deepEqual(clear, {
  text: '',
  caret: 0,
  removedPaths: ['src/b.ts', 'src/a.ts'],
  cleared: true,
  usedTemplate: false,
}, '/clear 清空全文并返回待移除 chips');
const clearEmpty = slashApply.applySlashCommand(
  { command: '/clear', action: 'clear' },
  { value: '', caret: 0, range: null, chips: [] },
);
assert.equal(clearEmpty.text, '', '/clear 空输入仍是空串');
assert.deepEqual(clearEmpty.removedPaths, [], '/clear 无 chips 时返回空数组');

// ⑥ /re 前缀 / 模糊过滤
assert.equal(mention.filterSlashCommands('re', commands)[0].command, '/review', '/re 前缀命中 review 置顶');
assert.equal(mention.filterSlashCommands('/re', commands)[0].command, '/review', '带斜杠 query 同样前缀命中');
assert.equal(mention.filterSlashCommands('RE', commands)[0].command, '/review', 'slash 过滤大小写不敏感');
assert.equal(mention.filterSlashCommands('rvw', commands)[0].command, '/review', 'slash 子序列 fuzzy 命中');
assert.equal(mention.filterSlashCommands('', commands).length, 5, '空 query 仍列出全部 5 条默认命令');

console.log('slash-apply.selftest: 6 组断言全通过');

/**
 * S3 Composer 纯函数自检：fuzzy、chips、attachment、context、key。
 * 不依赖 React / DOM，node 直接跑。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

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
    throw new Error(`composer selftest: unexpected dep ${spec}`);
  });
  return mod.exports;
}

const mention = loadTs('mention.ts');
const attachments = loadTs('attachments.ts');
const context = loadTs('context.ts');
const keys = loadTs('keys.ts');
const texts = loadTs('texts.ts');

// ① 双语键集一致
assert.deepEqual(texts.COMPOSER_ZH_KEYS, texts.COMPOSER_EN_KEYS, 'composer texts zh/en 键集一致');

// ② mention 分组预览 + fuzzy + chip 删除 + canonical
const files = [
  { path: 'src/a.ts' },
  { path: 'src/components/App.tsx' },
  { path: 'docs/notes.md' },
  { path: 'assets/', kind: 'dir' },
];
assert.deepEqual(mention.filterMentionEntries(files, '').map((item) => item.path), files.map((item) => item.path), '空 query 全部预览');
assert.equal(mention.filterMentionEntries(files, 'apx')[0].path, 'src/components/App.tsx', 'fuzzy apx 命中 App');
assert.equal(mention.mentionCanonical({ path: 'src/a.ts' }), '@src/a.ts', 'canonical 用完整路径');
const chip = mention.mentionChipOf({ path: 'src/a.ts' });
assert.equal(chip.label, 'a.ts', 'chip label 是 basename');
const draft = '看一下 @src/a.ts 和 @docs/notes.md';
assert.deepEqual(
  mention.selectedPathsFromText(draft, files),
  ['src/a.ts', 'docs/notes.md'],
  '正文恢复 mention paths',
);
assert.deepEqual(
  mention.selectedPathsFromText('看一下 @docs/notes.md', files),
  ['docs/notes.md'],
  '删除 chip 后不再注入已删 path',
);
const range = mention.findMentionQuery('please @src/a', 13);
assert.equal(range.start, 7, 'mention range start');
assert.equal(mention.replaceRange('please @src/a', range, '@src/a.ts ').text, 'please @src/a.ts ', '光标处插入 chip canonical');
const slashRange = mention.findSlashQuery('hello /rev', 10);
assert.equal(mention.replaceRange('hello /rev', slashRange, '/review 关注点').text, 'hello /review 关注点', '斜杠只替换触发 token');

// ③ slash catalog 动态化
const dynamic = mention.slashCommandsFrom([
  { id: 'deploy', label: '发布', description: '走发布流程', hint: '环境' },
  { id: 'clear', label: '清空', hint: '', description: '' },
]);
assert.equal(dynamic[0].command, '/deploy', 'catalog command');
assert.equal(dynamic[0].hint, '环境', 'catalog hint 保留');
assert.equal(dynamic[1].action, 'clear', 'clear 动态项仍清空');
assert.equal(mention.slashCommandsFrom(undefined).length, 5, '回退 5 条默认命令');
assert.equal(mention.filterSlashCommands('dep', dynamic)[0].id, 'deploy', 'slash fuzzy 过滤');

// ④ attachments 限额与长文本
const t = (key, ...args) => `${key}(${args.join('|')})`;
const big = attachments.buildAttachment({ name: 'big.txt', size: attachments.ATTACHMENT_MAX_BYTES + 1, type: 'text/plain' });
const accepted = attachments.acceptAttachments([], [big], t);
assert.equal(accepted.accepted.length, 0, '超限附件被拒');
assert.match(accepted.error, /composer\.attach\.error\.tooLarge/, '超限错误明确');
const textAtt = attachments.buildAttachment({ name: 'note.md', size: 12, type: 'text/markdown' }, '# note');
assert.equal(textAtt.kind, 'text', '文本文件 kind');
assert.equal(attachments.attachmentKindOf({ name: 'x.exe', type: 'application/octet-stream' }), null, '二进制被拒');
assert.equal(attachments.isLongPaste('x'.repeat(5120)), true, '>=5120 转附件');
assert.equal(attachments.isLongPaste('x'.repeat(5119)), false, '短文本保留正文');

// ⑤ context 未知不伪造 0
const unknown = context.contextUsageOf(10, null, t);
assert.equal(unknown.text, '—', '未知窗口显示破折号');
assert.equal(unknown.percent, null, '未知窗口 percent=null');
const known = context.contextUsageOf(70, 100, t);
assert.equal(known.text, '70%', '百分比');
assert.equal(known.tone, 'warn', '70% 阈值色');
assert.equal(context.contextUsageOf(95, 100, t).tone, 'danger', '95% 危险色');

// ⑥ IME 守卫 + 面板优先级
assert.equal(keys.isComposingEvent({ nativeEvent: { isComposing: true } }), true, 'isComposing 守卫');
assert.equal(keys.isComposingEvent({ nativeEvent: { keyCode: 229 } }), true, 'keyCode 229 守卫');
const nav = keys.composerKey('ArrowDown', { composing: false, panel: 'mention', itemCount: 3, emptyText: true });
assert.equal(nav.move, 1, '面板打开时 ↑↓ 优先面板');
const hist = keys.composerKey('ArrowUp', { composing: false, panel: null, itemCount: 0, emptyText: true });
assert.equal(hist.history, 'up', '空正文历史导航');
const enter = keys.composerKey('Enter', { composing: false, panel: null, itemCount: 0, emptyText: false });
assert.equal(enter.submit, true, 'Enter 发送');
assert.equal(keys.composerKey('Enter', { composing: true, panel: null, itemCount: 0, emptyText: true }).handled, false, '组合态不发送');

console.log('composer.selftest: 6 组断言全通过');

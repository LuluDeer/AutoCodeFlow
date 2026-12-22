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

function loadTsWithDeps(name, deps) {
  const file = resolve(here, name);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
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

// ④-b R30：附件正文真正进入发送载荷；纯附件/长粘贴可发；图片不伪造多模态
const longText = '行'.repeat(6000);
const longAtt = attachments.longTextAttachment(longText, 'pasted-r30.txt');
assert.ok(longAtt.content.includes('行'), '长粘贴正文保存在附件里（不再只留 preview）');
assert.equal(longAtt.preview.length, 160, 'chip preview 仍然有界');
const injected = attachments.attachmentInjectedMessages([longAtt]);
assert.equal(injected.length, 1, '一个文本附件产生一条 injectedMessages');
assert.ok(injected[0].includes('pasted-r30.txt'), 'injectedMessages 标注附件文件名');
assert.ok(injected[0].includes('行'.repeat(100)), 'injectedMessages 带真实正文');
assert.ok(injected[0].length <= attachments.ATTACHMENT_INJECTED_MAX_CHARS, 'injectedMessages 单条有界');
const imageAtt = attachments.buildAttachment({ name: 'shot.png', size: 10, type: 'image/png' }, 'blob:stub');
assert.deepEqual(attachments.attachmentInjectedMessages([imageAtt]), [], '图片附件不注入正文/不伪造视觉');
assert.equal(attachments.resolveComposerText('  ', [longAtt]), attachments.ATTACHMENT_ONLY_MESSAGE, '纯附件发送用固定占位');
assert.equal(attachments.resolveComposerText('  看这个  ', [longAtt]), '看这个', '有正文时保持可见正文');
assert.equal(attachments.resolveComposerText('  '), '', '无正文无附件仍为空');
const hugeAtt = attachments.buildAttachment({ name: 'huge.txt', size: 1, type: 'text/plain' }, 'x'.repeat(30000));
assert.ok(hugeAtt.content.length <= attachments.ATTACHMENT_CONTENT_MAX_CHARS, '附件正文有界');
assert.ok(hugeAtt.content.includes('已截断'), '超长正文带截断标记');
let stagedNotices = 0;
const unsubscribe = attachments.subscribeStagedAttachments(() => { stagedNotices += 1; });
attachments.writeStagedAttachments([longAtt]);
assert.deepEqual(attachments.readStagedAttachments().map((item) => item.name), ['pasted-r30.txt'], '暂存读写往返');
assert.ok(stagedNotices >= 1, '暂存变化通知订阅者');
attachments.clearStagedAttachments();
assert.deepEqual(attachments.readStagedAttachments(), [], '清空暂存供发送/切会话使用');
unsubscribe();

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

// ⑦ slash-apply 纯函数：真实模板 / 占位符 / 空值 / 旧提示回退 / 空输入 / /clear / 前缀过滤
await import('./slash-apply.selftest.mjs');

// ⑧ useComposerCore 接线：工具栏空输入点选模板 + /clear 清全文与 chips（极简 React hook stub）
const slashApply = loadTs('slash-apply.ts');
const chipsModule = loadTs('chips.ts');
const hookSlots = [];
let hookCursor = 0;
let hookDirty = false;
const pendingEffects = [];
const reactStub = {
  useState(initial) {
    const i = hookCursor++;
    if (!(i in hookSlots)) hookSlots[i] = typeof initial === 'function' ? initial() : initial;
    return [hookSlots[i], (next) => {
      const prev = hookSlots[i];
      const value = typeof next === 'function' ? next(prev) : next;
      if (!Object.is(value, prev)) {
        hookSlots[i] = value;
        hookDirty = true;
      }
    }];
  },
  useRef(initial) {
    const i = hookCursor++;
    if (!(i in hookSlots)) hookSlots[i] = { current: initial };
    return hookSlots[i];
  },
  useMemo(fn) { hookCursor += 1; return fn(); },
  useCallback(fn) { hookCursor += 1; return fn; },
  useEffect(effect, deps) {
    const i = hookCursor++;
    if (!(i in hookSlots)) hookSlots[i] = { deps: undefined };
    const slot = hookSlots[i];
    const changed = slot.deps === undefined || deps === undefined
      || deps.length !== slot.deps.length
      || deps.some((dep, k) => !Object.is(dep, slot.deps[k]));
    if (!changed) return;
    slot.deps = deps;
    pendingEffects.push(effect);
  },
};
const useComposerCore = loadTsWithDeps('useComposerCore.ts', {
  react: reactStub,
  './attachments': attachments,
  './chips': chipsModule,
  './context': context,
  './keys': keys,
  './mention': mention,
  './texts': texts,
  './slash-apply': slashApply,
}).useComposerCore;

let hookValue = '';
let hookSelected = [];
const hookRemoved = [];
const hookChanges = [];
const hookFiles = [{ path: 'src/a.ts' }, { path: 'docs/notes.md' }];

function renderComposerHook() {
  for (let pass = 0; pass < 8; pass += 1) {
    hookCursor = 0;
    hookDirty = false;
    pendingEffects.length = 0;
    const result = useComposerCore({
      value: hookValue,
      onChange(next) { hookValue = next; hookChanges.push(next); },
      onSend() {},
      files: hookFiles,
      selectedPaths: hookSelected,
      onToggleFile(path) {
        hookSelected = hookSelected.includes(path) ? hookSelected.filter((p) => p !== path) : [...hookSelected, path];
      },
      onRemoveFile(path) {
        hookRemoved.push(path);
        hookSelected = hookSelected.filter((p) => p !== path);
      },
      slashCatalog: undefined,
      contextWindow: null,
      usageTotal: null,
      disabled: false,
    });
    for (const effect of pendingEffects) effect();
    if (!hookDirty) return result;
  }
  throw new Error('composer selftest: hook render did not settle');
}

let hook = renderComposerHook();
assert.equal(hook.slashOpen, false, '空输入默认不打开 slash 面板');
hook.toggleSlash();
hook = renderComposerHook();
assert.equal(hook.slashOpen, true, '工具栏 toggleSlash 打开空输入面板');
assert.equal(hook.slashItems.length, 5, '空输入面板列出全部 5 条命令');
hook.applySlash(hook.slashItems[0]);
hook = renderComposerHook();
assert.equal(hookValue, mention.slashCommandsFrom()[0].template, '空输入点选命令插入真实模板');
assert.equal(hookChanges[hookChanges.length - 1], mention.slashCommandsFrom()[0].template, 'onChange 收到模板正文');
assert.equal(hook.slashOpen, false, '点选后面板关闭');
assert.equal(hook.chips.length, 0, '模板插入不产生 chips');

// /clear：正文 + picker 勾选 + 正文 @提及一起清
hookValue = '草稿 @src/a.ts 与 @docs/notes.md';
hookSelected = ['src/b.ts'];
hookRemoved.length = 0;
hook = renderComposerHook();
hook.setCaret(hookValue.length);
hook = renderComposerHook();
assert.deepEqual(hook.chips.map((chip) => chip.path), ['src/b.ts', 'src/a.ts', 'docs/notes.md'], 'chips 合并 picker 与正文提及');
hook.toggleSlash();
hook = renderComposerHook();
const clearCommand = hook.slashCommands.find((command) => command.action === 'clear');
assert.ok(clearCommand, 'slash 命令表含 clear');
hook.applySlash(clearCommand);
hook = renderComposerHook();
assert.equal(hookValue, '', '/clear 清空全文');
assert.deepEqual([...hookRemoved].sort(), ['docs/notes.md', 'src/a.ts', 'src/b.ts'], '/clear 移除全部相关 chips（picker + 正文）');
assert.equal(hook.chips.length, 0, '/clear 后 chips 清空');
assert.equal(hook.slashOpen, false, '/clear 后面板关闭');

// 文本变化复位 dismissed：选中命令后重新键入 /token 自动弹面板；Esc 关闭后同文本不重开
const reviewTemplate = mention.slashCommandsFrom().find((command) => command.id === 'review').template;
hookValue = '请 /re';
hookSelected = [];
hookRemoved.length = 0;
hook = renderComposerHook();
hook.setCaret(hookValue.length);
hook = renderComposerHook();
assert.equal(hook.slashOpen, true, '文本变化复位 dismissed：重新键入 /re 自动弹面板');
assert.equal(hook.slashItems[0].command, '/review', '/re 前缀过滤命中 review');
hook.closePanels();
hook = renderComposerHook();
assert.equal(hook.slashOpen, false, 'Esc 关闭后文本未变不强行重开');
hookValue = '请 /rev';
hook.setCaret(hookValue.length);
hook = renderComposerHook();
assert.equal(hook.slashOpen, true, '继续输入（文本变化）后 /rev 重新弹面板');
assert.equal(hook.slashItems[0].command, '/review', '/rev 前缀过滤命中 review');
hook.applySlash(hook.slashItems[0]);
hook = renderComposerHook();
assert.equal(hookValue, `请 ${reviewTemplate}`, '斜杠 token 被真实模板替换（保留前后文）');

// ⑨ R30：发送成功 / 切会话的程序化清空能同步到 composer hook
hookValue = '';
attachments.writeStagedAttachments([longAtt]);
hook = renderComposerHook();
assert.equal(hook.attachments.length, 1, '暂存附件在 hook 中可见');
assert.equal(hook.submitDisabled, false, '纯附件时发送按钮不被禁用');
attachments.clearStagedAttachments();
hook = renderComposerHook();
assert.equal(hook.attachments.length, 0, '外部清空后 chip 消失');
assert.equal(hook.submitDisabled, true, '无正文无附件时恢复禁用');

// ⑩ R30：controller 接线锚点（载荷/清空），行为由 hook 与运行时自检覆盖
const controllerSrc = readFileSync(resolve(here, '..', 'components', 'useLocalWorkbenchController.ts'), 'utf8');
const sendBlock = controllerSrc.slice(
  controllerSrc.indexOf('async function send('),
  controllerSrc.indexOf('async function cancel('),
);
assert.ok(sendBlock.includes('resolveComposerText(message, stagedAttachments)'), '纯附件用占位正文发送');
assert.ok(sendBlock.includes('attachmentInjectedMessages(stagedAttachments)'), '附件正文进 injectedMessages');
assert.ok(sendBlock.includes('clearStagedAttachments()'), '发送/入队成功后清附件');
const chooseBlock = controllerSrc.slice(
  controllerSrc.indexOf('function choose('),
  controllerSrc.indexOf('function writeDetail('),
);
assert.ok(chooseBlock.includes('clearStagedAttachments()'), '切会话清当前会话附件');

console.log('composer.selftest: 10 组断言全通过');

/**
 * 文件树拖拽到 composer（R16 H10）纯函数 + 组件接线自检。
 * 无 DOM / Electron / IPC；可直接 `node file-tree-dnd.selftest.mjs`。
 * 接线：由 local-agent.selftest.mjs 尾部 import 本文件后随 test:renderer 执行。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

function loadTs(name, deps = {}) {
  const file = resolve(here, name);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`file-tree-dnd selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let completed = 0;

export function check() {
  if (completed > 0) return completed;
  let checks = 0;
  const ok = (condition, message) => {
    assert.ok(condition, message);
    checks += 1;
  };
  const eq = (actual, expected, message) => {
    assert.deepEqual(actual, expected, message);
    checks += 1;
  };

  const dnd = loadTs('file-tree-dnd.ts');
  let locale = 'zh';
  const texts = loadTs('file-tree-dnd-texts.ts', {
    '../i18n': { resolveRendererLocale: () => locale },
  });

  // ① 合法 JSON：只带相对 path/name，不泄漏绝对路径。
  const payload = dnd.buildWorkspaceFileDragPayload('src/components/App.tsx', 'App.tsx');
  eq(payload, JSON.stringify({ path: 'src/components/App.tsx', name: 'App.tsx' }), '合法载荷是最小 JSON');
  eq(dnd.readWorkspaceFileDragPayload(payload), {
    path: 'src/components/App.tsx',
    name: 'App.tsx',
  }, '合法 JSON 解析回 path/name');
  ok(!JSON.stringify(payload).includes('/Users/'), '载荷不含绝对路径');
  eq(dnd.WORKSPACE_FILE_DND_MIME, 'application/x-acf-workspace-file', '使用自定义 MIME');

  // ② 非法 / 超长路径与坏 JSON。
  for (const bad of [
    null,
    '',
    '/abs/a.ts',
    'C:\\work\\a.ts',
    '\\\\server\\share\\a.ts',
    '../a.ts',
    'src//a.ts',
    'src/a.ts/',
    'src/a b.ts',
    'src/a@b.ts',
    'src/a\n.ts',
    'a'.repeat(1025),
  ]) {
    eq(dnd.buildWorkspaceFileDragPayload(bad, 'a.ts'), null, `非法路径被拒：${String(bad).slice(0, 24)}`);
  }
  eq(dnd.buildWorkspaceFileDragPayload('src/a.ts', 'wrong.ts'), null, 'name 与 path basename 不一致被拒');
  eq(dnd.readWorkspaceFileDragPayload('not json'), null, '坏 JSON 被拒');
  eq(dnd.readWorkspaceFileDragPayload(JSON.stringify({ path: '/abs/a.ts', name: 'a.ts' })), null, '绝对 path 被拒');
  eq(dnd.readWorkspaceFileDragPayload(JSON.stringify({ path: 'src/a.ts' })), null, '缺 name 被拒');
  eq(dnd.readWorkspaceFileDragPayload(JSON.stringify({ name: 'a.ts', path: 'src/a.ts', kind: 'file' })), null, '多余键被拒');
  eq(dnd.readWorkspaceFileDragPayload(JSON.stringify({ path: 'a'.repeat(1025), name: 'a' })), null, '解析侧拒绝超长路径');
  eq(dnd.readWorkspaceFileDragPayload('x'.repeat(4097)), null, '解析侧拒绝超长载荷');

  // ③ 目录拒绝：helper 不产载荷，尾斜杠视为目录。
  eq(dnd.buildWorkspaceFileDragPayload('src', 'src', 'dir'), null, '目录 kind 不产载荷');
  eq(dnd.buildWorkspaceFileDragPayload('src/', 'src', 'file'), null, '目录尾斜杠不产载荷');

  // ④ MIME 门控与 dataTransfer 结构读取。
  eq(dnd.hasWorkspaceFileMime(['text/plain']), false, '普通文本拖拽不接管');
  eq(dnd.hasWorkspaceFileMime([dnd.WORKSPACE_FILE_DND_MIME]), true, '自定义 MIME 命中');
  eq(dnd.readWorkspaceFileDragData(null), null, '空 dataTransfer 安全返回 null');
  eq(dnd.readWorkspaceFileDragData({ types: ['text/plain'], getData: () => payload }), null, '非本切片 MIME 不读取');
  eq(dnd.readWorkspaceFileDragData({ types: [dnd.WORKSPACE_FILE_DND_MIME], getData: () => payload }), {
    path: 'src/components/App.tsx',
    name: 'App.tsx',
  }, 'dataTransfer 读取合法载荷');

  // ⑤ 去重与确定性追加。
  const first = dnd.appendWorkspaceFileMentions('看一下', ['src/a.ts', 'src/a.ts'], []);
  eq(first, { text: '看一下 @src/a.ts ', added: ['src/a.ts'], changed: true }, '重复路径只追加一次');
  const second = dnd.appendWorkspaceFileMentions(first.text, ['src/a.ts'], ['src/a.ts']);
  eq(second, { text: first.text, added: [], changed: false }, '正文/已选都已有则不再改变');
  const third = dnd.appendWorkspaceFileMentions('', ['src/a.ts', 'docs/b.md'], []);
  eq(third, { text: '@src/a.ts @docs/b.md ', added: ['src/a.ts', 'docs/b.md'], changed: true }, '空正文追加多个 canonical');
  const fourth = dnd.appendWorkspaceFileMentions('看一下 ', ['src/a.ts'], []);
  eq(fourth.text, '看一下 @src/a.ts ', '已有尾随空白不重复加空格');
  eq(dnd.appendWorkspaceFileMentions('x', ['/abs/a.ts'], []), { text: 'x', added: [], changed: false }, '非法路径不写入正文');

  // ⑥ 生成文本 / chip 与既有 mention canonical 口径一致。
  eq(dnd.workspaceFileMention('src/components/App.tsx'), {
    id: 'mention:src/components/App.tsx',
    canonical: '@src/components/App.tsx',
    path: 'src/components/App.tsx',
    label: 'App.tsx',
  }, 'chip id/canonical/label 正确');
  eq(dnd.mentionedWorkspaceFilePaths('看一下 @src/a.ts 和 @docs/b.md'), ['src/a.ts', 'docs/b.md'], '正文恢复 mention 路径');
  ok(dnd.appendWorkspaceFileMentions('', ['src/a.ts'], []).text.includes('@src/a.ts'), '追加文本含 @<path>');

  // ⑦ 文案 zh/en 成对且可按 locale 解析。
  eq(texts.FILE_TREE_DND_ZH_KEYS, texts.FILE_TREE_DND_EN_KEYS, '拖拽文案 zh/en 键集一致');
  eq(texts.ftDndForLocale('zh', 'fileTree.dnd.dirDisabled'), '目录不能拖入输入框，请拖动文件', 'zh 文案');
  eq(texts.ftDndForLocale('en', 'fileTree.dnd.dirDisabled'), 'Folders cannot be dropped here; drag a file instead', 'en 文案');
  eq(texts.ftDndForLocale('en', 'fileTree.dnd.dropTitle'), 'Drop a file here to add a reference', 'en 拖放区文案');
  locale = 'en';
  eq(texts.ftDnd('fileTree.dnd.dropActive'), 'Release to add the file reference', '当前 locale 跟随 resolveRendererLocale');

  // ⑧ 组件接线：文件行可拖 / 目录禁用 / composer 只 onChange 不发送不聚焦。
  const treeSrc = readFileSync(resolve(here, 'components', 'WorkspaceFileTreeView.tsx'), 'utf8');
  ok(treeSrc.includes('data-testid="file-tree-file"'), '沿用 file-tree-file testid');
  ok(treeSrc.includes('data-dnd-kind="file"') && /\bdraggable\b/.test(treeSrc), '文件行可拖');
  ok(treeSrc.includes('data-dnd-disabled="dir"') && treeSrc.includes('draggable={false}'), '目录行明确禁用态');
  ok(treeSrc.includes('setData(WORKSPACE_FILE_DND_MIME, payload)'), '自定义 MIME 写入载荷');
  const composerSrc = readFileSync(resolve(here, 'components', 'WorkbenchComposer.tsx'), 'utf8');
  ok(composerSrc.includes('data-testid="wb-composer-drop"'), 'composer 显式拖放区 testid');
  ok(composerSrc.includes('onDrop={handleDrop}') && composerSrc.includes('appendWorkspaceFileMentions'), 'composer 接入纯 helper');
  const dropBody = composerSrc.match(/const handleDrop[\s\S]*?\n  };/)?.[0] ?? '';
  ok(dropBody.length > 0, '能解析 handleDrop 函数体');
  ok(dropBody.includes('onChange(next.text)'), '拖放只写 composer 文本');
  ok(!/onSubmit\s*\(/.test(dropBody), '拖放不自动发送');
  ok(!/\.focus\s*\(/.test(dropBody), '拖放不改变焦点');
  ok(!/electronAPI|ipcRenderer/.test(composerSrc), '不新增 IPC');
  ok(!/tooLarge|size-cap/i.test(composerSrc), '不新增 size-cap error');

  completed = checks;
  console.log(`file-tree-dnd selftest: ${checks} checks passed`);
  return checks;
}

check();

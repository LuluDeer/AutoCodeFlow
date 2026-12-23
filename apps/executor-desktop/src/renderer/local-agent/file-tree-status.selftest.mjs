/**
 * 文件树 Git 状态 / 上下文菜单纯函数自检。
 * 入口：node src/renderer/local-agent/file-tree-status.selftest.mjs（apps/executor-desktop 下）。
 * 不依赖 DOM / 浏览器：用 typescript.transpileModule 在内存里加载 TS 模块。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };

function loadTs(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`file-tree-status selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let fakeLocale = 'zh';
const textModule = loadTs(resolve(here, 'file-tree-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => fakeLocale },
});
const status = loadTs(resolve(here, 'file-tree-status.ts'), { './file-tree-texts': textModule });
const context = loadTs(resolve(here, 'file-tree-context.tsx'), {
  react: { createElement: () => null, Fragment: Symbol('Fragment'), useState: () => [null, () => {}] },
  'lucide-react': new Proxy({}, { get: () => () => null }),
  '../ui': {
    DropdownMenu: () => null,
    DropdownMenuContent: () => null,
    DropdownMenuItem: () => null,
    DropdownMenuTrigger: () => null,
  },
  './file-tree-texts': textModule,
});

// ① 状态码映射：M/A/D/R/U/? 六类 + staged/unstaged + 未知/坏值。
{
  for (const code of ['M', 'A', 'D', 'R', 'U', '?']) {
    eq(status.gitStatusCodeOf({ path: 'a.ts', status: code, staged: false }), code, `status ${code}`);
  }
  eq(status.gitStatusCodeOf({ status: 'm' }), 'M', '小写归一');
  eq(status.gitStatusCodeOf({ status: ' M ' }), 'M', '带空白归一');
  eq(status.gitStatusCodeOf({ status: '??' }), '?', '?? 未跟踪归一');
  eq(status.gitStatusCodeOf({ status: 'A ', staged: true }), 'A', 'staged 新增仍然是 A');
  eq(status.gitStatusCodeOf({ status: 'M', staged: false }), 'M', 'unstaged 修改仍然是 M');
  eq(status.gitStatusCodeOf({ status: 'T' }), 'M', 'typechange 归入 M');
  eq(status.gitStatusCodeOf({ status: 'C' }), 'A', 'copy 归入 A');
  for (const bad of [null, undefined, 0, 'M', [], {}, { status: 42 }, { status: '' }, { status: 'Z' }]) {
    eq(status.gitStatusCodeOf(bad), null, '未知/坏值返回 null 不抛');
  }
  const hostile = Object.defineProperty({}, 'status', { get() { throw new Error('boom'); } });
  eq(status.gitStatusCodeOf(hostile), null, 'getter 抛错也不抛');
}

// ② 同路径 staged/unstaged 合并：优先级 U > D > R > A > M > ?。
{
  const map = status.gitStatusByPathOf([
    { path: 'src/a.ts', status: 'M', staged: true },
    { path: 'src/a.ts', status: 'M', staged: false },
    { path: 'src/b.ts', status: 'M', staged: false },
    { path: 'src/b.ts', status: 'A', staged: true },
    { path: '.\\src\\c.ts', status: 'D', staged: false },
    { path: 'src/c.ts', status: 'U', staged: true },
    { path: '', status: 'M' },
    null,
    { path: 'x.ts', status: 'Z' },
  ]);
  eq(map.get('src/a.ts'), 'M', '同路径 all-M 合并 M');
  eq(map.get('src/b.ts'), 'A', 'staged A + unstaged M 取 A');
  eq(map.get('src/c.ts'), 'U', 'U 高于 D');
  eq(map.size, 3, '坏值被跳过');
  eq(status.gitStatusByPathOf(null).size, 0, '非数组不抛');
  eq(status.gitStatusByPathOf([{ path: 'a', status: 'D' }, { path: 'a', status: 'R' }]).get('a'), 'D', 'D 高于 R');
}

// ③ 目录聚合与优先级：U > D > R > A > M > ?；空/坏值安全。
{
  eq(status.aggregateDirStatus([]), null, '空目录 null');
  eq(status.aggregateDirStatus(['?', 'M']), 'M', 'M 高于 ?');
  eq(status.aggregateDirStatus(['M', 'A']), 'A', 'A 高于 M');
  eq(status.aggregateDirStatus(['A', 'R']), 'R', 'R 高于 A');
  eq(status.aggregateDirStatus(['R', 'D']), 'D', 'D 高于 R');
  eq(status.aggregateDirStatus(['D', 'U']), 'U', 'U 最高');
  eq(status.aggregateDirStatus(['m', null, undefined, 42, 'X']), 'M', '小写与坏值忽略');
  eq(status.aggregateDirStatus(null), null, '非数组不抛');
  eq(status.aggregateDirStatus([status.aggregateDirStatus(['M', 'A']), 'D']), 'D', '嵌套聚合');
  eq(status.aggregateDirStatus([{ status: 'A' }, { status: 'M' }]), 'A', '接受 entry 对象');
  eq(status.GIT_STATUS_PRIORITY.join(''), 'UDRAM?', '优先常量保持');
}

// ④ 可读 title：zh/en、staged 后缀、未知不抛。
{
  eq(status.statusTitleOf('M', 'zh'), '已修改', 'zh M');
  eq(status.statusTitleOf('M', 'en'), 'Modified', 'en M');
  eq(status.statusTitleOf('?', 'zh'), '未跟踪', 'zh ?');
  eq(status.statusTitleOf('U', 'en'), 'Unmerged (conflict)', 'en U');
  ok(status.statusTitleOf('M', 'zh', true).includes('已暂存'), 'staged标题');
  ok(status.statusTitleOf('M', 'en', false).includes('unstaged'), 'unstaged标题');
  eq(status.statusTitleOf('Z', 'zh'), '', '未知 code 空串不抛');
  eq(status.statusTitleOf(undefined, 'en'), '', '坏值不抛');
  eq(status.statusTitleOf('?', 'zh', false), '未跟踪', '? 不追加 staged 后缀');
  eq(Object.keys(textModule.FILE_TREE_ZH).sort().join('|'), Object.keys(textModule.FILE_TREE_EN).sort().join('|'), 'zh/en 键集一致');
  fakeLocale = 'en';
  eq(textModule.ft('fileTree.context.copyPath'), 'Copy path', 'ft 走 locale');
  fakeLocale = 'zh';
  eq(textModule.ft('fileTree.context.copyPath'), '复制路径', 'ft 中文');
}

// ⑤ 复制路径优先顺序：electronAPI.writeClipboardText → navigator.clipboard.writeText 降级。
{
  const calls = [];
  const both = await context.copyFileTreePath('src/a.ts', {
    electronAPI: { writeClipboardText: async (text) => { calls.push(['electron', text]); return { ok: true }; } },
    navigator: { clipboard: { writeText: async (text) => { calls.push(['navigator', text]); } } },
  });
  eq(both, 'electron', '优先 electron');
  eq(calls, [['electron', 'src/a.ts']], 'electron 成功不碰 navigator');

  const navCalls = [];
  const onlyNav = await context.copyFileTreePath('src/b.ts', {
    navigator: { clipboard: { writeText: async (text) => { navCalls.push(text); } } },
  });
  eq(onlyNav, 'navigator', '无桥降级 navigator');
  eq(navCalls, ['src/b.ts'], 'navigator 被调用一次');

  let navFallback = 0;
  const thrown = await context.copyFileTreePath('src/c.ts', {
    electronAPI: { writeClipboardText: async () => { throw new Error('bridge down'); } },
    navigator: { clipboard: { writeText: async () => { navFallback += 1; } } },
  });
  eq(thrown, 'navigator', '桥抛错后降级');
  eq(navFallback, 1, '降级确实发生');

  const rejected = await context.copyFileTreePath('src/d.ts', {
    electronAPI: { writeClipboardText: async () => ({ ok: false, error: 'tooLarge' }) },
    navigator: { clipboard: { writeText: async () => {} } },
  });
  eq(rejected, 'navigator', '桥返回 ok:false 也降级');

  eq(await context.copyFileTreePath('src/e.ts', {}), 'unavailable', '无任何剪贴板 API');
  eq(await context.copyFileTreePath('', { electronAPI: { writeClipboardText: async () => {} } }), 'unavailable', '空路径不写');
}

// ⑥ 组件源码接线断言（纯文本，不渲染 DOM）。
{
  const view = readFileSync(resolve(here, 'components', 'WorkspaceFileTreeView.tsx'), 'utf8');
  const menu = readFileSync(resolve(here, 'file-tree-context.tsx'), 'utf8');
  const inspector = readFileSync(resolve(here, 'components', 'InspectorFilesContent.tsx'), 'utf8');
  ok(view.includes('onContextMenu'), '文件/目录行有 onContextMenu');
  ok(view.includes('onKeyDown'), '文件/目录行有键盘菜单入口');
  ok(view.includes("'F10'") && view.includes('shiftKey'), 'Shift+F10 键盘菜单');
  ok(view.includes('file-tree-git-status') && view.includes('data-status'), '状态 badge testid/data-status');
  ok(view.includes('file-tree-dir-changed'), '目录聚合点 testid');
  ok(view.includes('gitEntries?:'), 'gitEntries 可选 prop 向后兼容');
  ok(view.includes("from '../file-tree-status'") && view.includes('aggregateDirStatus'), 'helper 接线');
  ok(!view.includes('antd'), '无 antd');
  for (const id of ['file-tree-context', 'file-tree-context-preview', 'file-tree-context-copy-path', 'file-tree-context-reveal']) {
    ok(menu.includes(id), `菜单 testid ${id}`);
  }
  ok(menu.includes('role="menu"') && menu.includes('role="menuitem"'), 'role menu/menuitem');
  ok(menu.includes('onEscapeKeyDown'), 'Escape 关闭');
  ok(menu.includes('writeClipboardText') && menu.includes('navigator'), '剪贴板接线');
  ok(menu.includes('DropdownMenu') && menu.includes('DropdownMenuContent') && menu.includes('DropdownMenuItem'), '复用 ui overlays DropdownMenu');
  ok(!menu.includes('<button'), '菜单不写裸 button');
  ok(inspector.includes('gitEntries={gitStatus?.entries}'), 'SessionInspector FilesContent 传真实 git entries');
  ok(inspector.includes("if (subView === 'diff') return undefined"), 'tree/git 子视图会加载只读 git 状态');
}

console.log(`file-tree-status selftest passed (${checks} checks)`);

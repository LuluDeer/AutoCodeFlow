/**
 * 文件树「仅看变更」过滤自检。
 * 入口：node src/renderer/local-agent/file-tree-git-filter.selftest.mjs（apps/executor-desktop 下）。
 * 不依赖 DOM / 浏览器：typescript.transpileModule 在内存里加载 TS 模块。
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
const paths = (entries) => entries.map((entry) => entry.path);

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
    throw new Error(`file-tree-git-filter selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let fakeLocale = 'zh';
const texts = loadTs(resolve(here, 'file-tree-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => fakeLocale },
});
const status = loadTs(resolve(here, 'file-tree-status.ts'), { './file-tree-texts': texts });
const filter = loadTs(resolve(here, 'file-tree-git-filter.ts'), { './file-tree-status': status });

// ① M/A/D/R/U/? 六类 Git 变更保留；无变更与坏状态隐藏。
{
  const entries = [
    { path: 'src/mod.ts' },
    { path: 'src/add.ts' },
    { path: 'src/del.ts' },
    { path: 'src/ren.ts' },
    { path: 'src/conflict.ts' },
    { path: 'src/untracked.ts' },
    { path: 'docs/clean.md' },
  ];
  const gitEntries = [
    { path: './src/mod.ts', status: 'M', staged: false },
    { path: '.\\src\\add.ts', status: 'A', staged: true },
    { path: '/src/del.ts', status: 'D' },
    { path: 'src/ren.ts', status: 'R' },
    { path: 'src/conflict.ts', status: 'U' },
    { path: 'src/untracked.ts', status: '??' },
    { path: 'docs/clean.md', status: 'Z' },
  ];
  eq(
    paths(filter.filterFileTreeEntries({ entries, gitEntries, changedPaths: [], onlyChanged: true })),
    ['src/mod.ts', 'src/add.ts', 'src/del.ts', 'src/ren.ts', 'src/conflict.ts', 'src/untracked.ts'],
    'M/A/D/R/U/? 全保留，坏状态与无变更隐藏',
  );
  eq(filter.filterFileTreeEntries({ entries, gitEntries, onlyChanged: false }).length, entries.length, '关闭即恢复全部');
}

// ② changedPaths 与 Git 状态同一路径归一、去重；步骤改动文件也保留。
{
  const entries = [
    { path: 'src/mod.ts' },
    { path: 'src/add.ts' },
    { path: 'docs/step.md' },
    { path: 'docs/other.md' },
  ];
  const gitEntries = [{ path: 'src/mod.ts', status: 'M' }];
  const changedPaths = ['./src/mod.ts', '.\\src\\add.ts', 'docs/step.md', '', null, 42];
  eq(
    paths(filter.filterFileTreeEntries({ entries, gitEntries, changedPaths, onlyChanged: true })),
    ['src/mod.ts', 'src/add.ts', 'docs/step.md'],
    'Git 与 changedPaths 归一后同一路径只保留一条',
  );
}

// ③ 目录聚合：只保留含匹配文件的分支，无匹配子树整枝消失。
{
  const entries = [
    { path: 'src/a/keep.ts' },
    { path: 'src/a/drop.ts' },
    { path: 'src/b/clean.ts' },
    { path: 'root-clean.ts' },
  ];
  const gitEntries = [{ path: 'src/a/keep.ts', status: 'M' }];
  eq(
    paths(filter.filterFileTreeEntries({ entries, gitEntries, changedPaths: [], onlyChanged: true })),
    ['src/a/keep.ts'],
    '无变更子树不留空枝',
  );
}

// ④ 搜索与「仅看变更」同时生效；关闭变更开关后搜索仍生效。
{
  const entries = [
    { path: 'src/keep.ts' },
    { path: 'src/drop.ts' },
    { path: 'docs/keep.md' },
  ];
  const gitEntries = entries.map((entry) => ({ path: entry.path, status: 'M' }));
  eq(
    paths(filter.filterFileTreeEntries({ entries, gitEntries, onlyChanged: true, query: 'KEEP' })),
    ['src/keep.ts', 'docs/keep.md'],
    '搜索与变更过滤同时生效',
  );
  eq(
    paths(filter.filterFileTreeEntries({ entries, gitEntries, onlyChanged: false, query: 'keep' })),
    ['src/keep.ts', 'docs/keep.md'],
    '关闭变更开关后保留搜索',
  );
  eq(
    filter.filterFileTreeEntries({ entries, gitEntries, onlyChanged: true, query: 'no-match' }).length,
    0,
    '双重过滤无命中返回空',
  );
}

// ⑤ 坏值安全、不改入参；truthy 非 true 不当作开启。
{
  const frozenEntries = Object.freeze([
    Object.freeze({ path: 'a.ts', size: 1 }),
    Object.freeze({ path: 'b.ts' }),
  ]);
  const frozenGit = Object.freeze([Object.freeze({ path: 'a.ts', status: 'M' })]);
  const frozenChanged = Object.freeze(['b.ts']);
  const off = filter.filterFileTreeEntries({
    entries: frozenEntries, gitEntries: frozenGit, changedPaths: frozenChanged, onlyChanged: false,
  });
  eq(paths(off), ['a.ts', 'b.ts'], '关闭恢复全部条目');
  ok(!Object.is(off, frozenEntries), '返回新数组，不把入参数组交回调用方');
  eq(off[0], frozenEntries[0], '条目对象原样保留，不被改写');
  eq(
    paths(filter.filterFileTreeEntries({
      entries: frozenEntries, gitEntries: frozenGit, changedPaths: frozenChanged, onlyChanged: 'yes',
    })),
    ['a.ts', 'b.ts'],
    'truthy 非 true 视为关闭',
  );
  eq(filter.filterFileTreeEntries(undefined).length, 0, '空输入安全');
  eq(filter.filterFileTreeEntries({ entries: null, onlyChanged: true }).length, 0, '非数组 entries 安全');
  eq(
    filter.filterFileTreeEntries({
      entries: [null, 42, 'x', [], {}, { path: 42 }, { path: '' }],
      gitEntries: null,
      changedPaths: {},
      onlyChanged: true,
    }).length,
    0,
    '坏条目全部跳过不抛',
  );
  eq(
    paths(filter.filterFileTreeEntries({
      entries: [{ path: 'ok.ts' }],
      gitEntries: [{ path: null, status: 'M' }, { path: 'ok.ts', status: 42 }],
      changedPaths: [null, {}, 'ok.ts'],
      onlyChanged: true,
    })),
    ['ok.ts'],
    '坏 Git entry 跳过，changedPaths 仍生效',
  );
}

// ⑥ 空态与本地文案 zh/en 成对。
{
  eq(
    filter.filterFileTreeEntries({ entries: [{ path: 'clean.ts' }], gitEntries: [], onlyChanged: true }).length,
    0,
    '无变更返回空数组供空态渲染',
  );
  eq(Object.keys(texts.FILE_TREE_ZH).sort().join('|'), Object.keys(texts.FILE_TREE_EN).sort().join('|'), 'zh/en 键集一致');
  fakeLocale = 'zh';
  eq(texts.ft('fileTree.changed.toggle'), '仅看变更', '中文开关文案');
  ok(texts.ft('fileTree.changed.empty').includes('关闭'), '中文空态含关闭指引');
  fakeLocale = 'en';
  eq(texts.ft('fileTree.changed.toggle'), 'Only changed', '英文开关文案');
  ok(/turn off/i.test(texts.ft('fileTree.changed.empty')), '英文空态含关闭指引');
  fakeLocale = 'zh';
}

// ⑦ 组件源码接线：开关、空态、组合过滤与既有 badge 不回归。
{
  const view = readFileSync(resolve(here, 'components', 'WorkspaceFileTreeView.tsx'), 'utf8');
  const inspector = readFileSync(resolve(here, 'components', 'InspectorFilesContent.tsx'), 'utf8');
  ok(view.includes("from '../file-tree-git-filter'"), '组件引用纯 helper');
  ok(view.includes('filterFileTreeEntries('), '过滤实际走 helper');
  ok(view.includes('data-testid="file-tree-changed-toggle"'), '开关 testid');
  ok(view.includes('aria-pressed={onlyChanged}'), '开关 aria-pressed');
  ok(view.includes('setOnlyChanged((value) => !value)'), '开关可再次点击关闭恢复');
  ok(view.includes('onClick={toggleChangedFilter}'), '关闭开关保留已展开目录');
  ok(view.includes('data-testid="file-tree-changed-empty"'), '变更空态 testid');
  ok(view.includes('data-testid="file-tree-filter-input"'), '原搜索框不回归');
  ok(view.includes('data-testid="file-tree-empty"'), '原空态 testid 不回归');
  ok(view.includes('data-testid="file-tree-git-status"') && view.includes('data-status={node.status}'), 'Git badge 不回归');
  ok(view.includes('normalizedQuery || onlyChanged'), '过滤态目录自动展开');
  ok(inspector.includes('gitEntries={gitStatus?.entries}'), 'SessionInspector 仍传真实 git entries');
}

console.log(`file-tree-git-filter selftest passed (${checks} checks)`);

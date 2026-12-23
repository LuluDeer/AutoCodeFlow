/**
 * 文件树虚拟化 selftest：纯 helper 行为 + 组件接线断言（无 DOM/浏览器）。
 * 可直接 `node file-tree-virtual.selftest.mjs`；集成接线由父 agent 收口。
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

/** 把 TS/TSX 转成 CJS 后在内存里求值；依赖显式注入，缺一个就红（不静默）。 */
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
    throw new Error(`file-tree-virtual selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const virtual = loadTs(resolve(here, 'file-tree-virtual.ts'));
// R28：组件新增键盘导航 / 引导线静态依赖，按严格依赖表显式注入（不改断言）。
const keyboard = loadTs(resolve(here, 'file-tree-keyboard.ts'));
const guide = loadTs(resolve(here, 'file-tree-guide.ts'));

// ① 全展开：目录优先、深度正确、key 沿用 <type>:<path>。
const tree = [
  {
    type: 'dir',
    path: 'src',
    children: [
      {
        type: 'dir',
        path: 'src/core',
        children: [
          { type: 'file', path: 'src/core/a.ts' },
          { type: 'file', path: 'src/core/b.ts' },
        ],
      },
      { type: 'file', path: 'src/index.ts' },
    ],
  },
  {
    type: 'dir',
    path: 'docs',
    children: [{ type: 'file', path: 'docs/readme.md' }],
  },
  { type: 'file', path: 'root.ts' },
];
const all = virtual.flattenVisibleTree(tree, () => true);
eq(
  all.map((row) => row.key),
  [
    'dir:src', 'dir:src/core', 'file:src/core/a.ts', 'file:src/core/b.ts',
    'file:src/index.ts', 'dir:docs', 'file:docs/readme.md', 'file:root.ts',
  ],
  '全展开顺序：目录优先，子项紧跟父目录',
);
eq(all.map((row) => row.depth), [0, 1, 2, 2, 1, 0, 1, 0], '深度按层级递增');
eq(virtual.flattenVisibleTree(tree, () => true, 2)[0].depth, 2, 'depth 参数作为起始层级');
eq(
  virtual.flattenVisibleTree(tree, null)[0].key,
  'dir:src',
  'isExpanded 非函数时只展开根层且不抛',
);

// ② 折叠目录：目录自身保留，子项整枝不进入可见行。
const collapsed = virtual.flattenVisibleTree(tree, (node) => node.path !== 'src/core');
eq(
  collapsed.map((row) => row.key),
  ['dir:src', 'dir:src/core', 'file:src/index.ts', 'dir:docs', 'file:docs/readme.md', 'file:root.ts'],
  '折叠 src/core 后其子文件消失，兄弟节点保留',
);

// ③ 过滤后的行集：只喂过滤后的树，行数立即收缩。
const filteredTree = [
  {
    type: 'dir',
    path: 'src',
    children: [
      { type: 'file', path: 'src/keep-a.ts' },
      { type: 'file', path: 'src/keep-b.ts' },
    ],
  },
];
eq(virtual.flattenVisibleTree(filteredTree, () => true).length, 3, '过滤后仅 1 目录 + 2 文件可见');
eq(virtual.flattenVisibleTree([], () => true), [], '空树返回空数组');

// ④ slice 基础：无 overscan 时只取视口行；中段带 overscan 时首尾各扩 2 行。
const rows = Array.from({ length: 100 }, (_, i) => ({
  node: { type: 'file', path: `f${i}` },
  depth: 0,
  key: `file:f${i}`,
}));
const head = virtual.sliceVisibleRows(rows, 0, 56, 28, 0);
eq({ start: head.start, end: head.end, keys: head.rows.map((r) => r.key) },
  { start: 0, end: 2, keys: ['file:f0', 'file:f1'] }, '56px 视口 = 2 行');
const middle = virtual.sliceVisibleRows(rows, 280, 56, 28, 2);
eq({ start: middle.start, end: middle.end, keys: middle.rows.map((r) => r.key) },
  {
    start: 8, end: 14,
    keys: ['file:f8', 'file:f9', 'file:f10', 'file:f11', 'file:f12', 'file:f13'],
  }, 'scrollTop=280 且 overscan=2 时渲染 8..13');

// ⑤ 边界与坏值：超大 scrollTop 钳到末尾，负数/NaN/Infinity/0 行高不越界。
const tail = virtual.sliceVisibleRows(rows, 99999, 56, 28, 2);
eq({ start: tail.start, end: tail.end, last: tail.rows[tail.rows.length - 1].key },
  { start: 96, end: 100, last: 'file:f99' }, '超大 scrollTop 钳到末尾窗口');
const bad = virtual.sliceVisibleRows(rows, -100, -20, 0, -5);
eq({ start: bad.start, end: bad.end }, { start: 0, end: 0 }, '负滚动/负视口归零，0 行高回退 28，负 overscan 钳为 0');
const hostile = virtual.sliceVisibleRows(rows, NaN, Infinity, NaN, Infinity);
eq({ start: hostile.start, end: hostile.end }, { start: 0, end: 8 }, 'NaN/Infinity 不产生 NaN 索引');
eq(virtual.sliceVisibleRows([], 10, 100), { start: 0, end: 0, rows: [] }, '空数组安全返回');
eq(virtual.sliceVisibleRows(null, 0, 100), { start: 0, end: 0, rows: [] }, '非数组安全返回');

// ⑥ 不改入参、返回新数组。
const frozenRows = Object.freeze(rows.map((row) => Object.freeze(row)));
const sliced = virtual.sliceVisibleRows(frozenRows, 0, 28, 28, 0);
ok(!Object.is(sliced.rows, frozenRows), '返回新数组，不把入参数组交回调用方');
eq(sliced.rows[0], frozenRows[0], '行对象原样保留');
eq(frozenRows.length, 100, '入参长度不变');

// ⑦ 组件接线：虚拟化 helper、固定行高、滚动测量与全部既有 testid 仍在。
{
  const view = readFileSync(resolve(here, 'components', 'WorkspaceFileTreeView.tsx'), 'utf8');
  const context = readFileSync(resolve(here, 'file-tree-context.tsx'), 'utf8');
  ok(view.includes("from '../file-tree-virtual'"), '组件引用虚拟化 helper');
  ok(view.includes('flattenVisibleTree('), '可见行来自扁平化');
  ok(view.includes('sliceVisibleRows('), '只渲染 slice 窗口');
  ok(view.includes('FILE_TREE_ROW_HEIGHT'), '固定行高常量接线');
  ok(view.includes('overflow-x-hidden'), '滚动容器禁止横向溢出');
  ok(view.includes('role="tree"') && view.includes('onScroll='), '保持 tree 语义并监听滚动');
  ok(view.includes('ResizeObserver'), '视口高度随容器测量');
  ok(view.includes('[normalizedQuery, onlyChanged]'), '过滤切换回顶语义');
  for (const testid of [
    'file-tree-dir', 'file-tree-file', 'file-tree-git-status', 'file-tree-dir-changed',
    'file-tree-context', 'file-tree-filter-input', 'file-tree-changed-toggle', 'file-tree-empty',
    'file-tree-checkbox',
  ]) {
    ok(
      view.includes(`data-testid="${testid}"`) || context.includes(`data-testid="${testid}"`),
      `testid 保留：${testid}`,
    );
  }
  ok(view.includes('onContextMenu') && view.includes('onKeyDown'), '右键与键盘菜单入口保留');
  ok(view.includes("'F10'") && view.includes('shiftKey'), 'Shift+F10 语义保留');
  ok(view.includes('aria-level='), '扁平行保留层级语义');
}

// ⑧ R21 compact folders：单链合并 / 分叉与文件子节点停止 / 状态保留 / 不改入参 / 坏节点。
{
  const dir = (path, children = [], extra = {}) => ({
    type: 'dir',
    name: path.split('/').pop(),
    path,
    children,
    hasChanged: false,
    status: null,
    changedCount: 0,
    ...extra,
  });
  const file = (path, status = null) => ({ type: 'file', name: path.split('/').pop(), path, status });

  // 纯单链：a → b → c，只有最深目录带文件与聚合状态。
  const chain = [
    dir('a', [dir('a/b', [dir('a/b/c', [file('a/b/c/x.ts')], { status: 'M', changedCount: 3, hasChanged: true })])]),
  ];
  const snapshot = JSON.stringify(chain);
  const compacted = virtual.compactDirectoryChains(chain);
  eq(compacted.length, 1, '单链合并成一行');
  eq(compacted[0].name, 'a/b/c', '显示名累积成 父/子/...');
  eq(compacted[0].path, 'a/b/c', 'path 取最深目录真实路径');
  eq(compacted[0].children.map((child) => child.path), ['a/b/c/x.ts'], 'children 取最深目录的真实子项');
  eq(
    [compacted[0].status, compacted[0].changedCount, compacted[0].hasChanged],
    ['M', 3, true],
    'status / changedCount / hasChanged 取最深目录真实值',
  );
  ok(!Object.is(compacted[0], chain[0]), '合并行是新建对象，不把入参交回调用方');

  // 分叉停止：src 两个目录子项各自成链，src 自己不再与子目录合并。
  const forked = virtual.compactDirectoryChains([
    dir('src', [
      dir('src/a', [dir('src/a/deep', [file('src/a/deep/1.ts')])]),
      dir('src/b', [file('src/b/2.ts')]),
    ]),
  ]);
  eq(forked.length, 1, '分叉处保留父目录一行');
  eq(forked[0].path, 'src', '分叉目录 path 不变');
  eq(
    forked[0].children.map((child) => child.path),
    ['src/a/deep', 'src/b'],
    '目录子链继续合并；只有文件子项的目录不再合并',
  );

  // 文件子节点停止：src 同时有目录与文件。
  const stopped = virtual.compactDirectoryChains([
    dir('src', [file('src/index.ts'), dir('src/core', [file('src/core/a.ts')])]),
  ]);
  eq(stopped[0].path, 'src', '文件子节点处停止合并');
  eq(
    stopped[0].children.map((child) => child.path),
    ['src/index.ts', 'src/core'],
    '文件与目录都保留（helper 不改顺序，排序由 buildFileTree 负责）',
  );

  // 不改入参：深快照不变，冻结入参也能合并。
  const frozen = Object.freeze([
    Object.freeze(dir('f', [Object.freeze(dir('f/g', [Object.freeze(file('f/g/h.ts'))]))])),
  ]);
  const frozenOut = virtual.compactDirectoryChains(frozen);
  ok(!Object.is(frozenOut, frozen), '返回新数组');
  eq(frozen[0].path, 'f', '入参目录 path 未被改写');
  eq(frozen[0].children[0].path, 'f/g', '入参子目录 path 未被改写');
  eq(JSON.stringify(chain), snapshot, '原树字段（name/path/status/changedCount）未变');

  // 坏节点：null/非对象跳过，children 非数组当空目录，坏 path 不回传 undefined。
  const bad = virtual.compactDirectoryChains([
    null,
    undefined,
    0,
    'x',
    dir('ok', null),
    dir('p', [null, dir('p/q', [undefined, file('p/q/r.ts')])]),
  ]);
  eq(bad.map((node) => node.path), ['ok', 'p/q'], '坏节点安全跳过，好节点保留');
  eq(bad[0].children, [], 'children 非数组按空目录处理');
  eq(virtual.compactDirectoryChains(null), [], '非数组安全返回');
  eq(virtual.compactDirectoryChains(undefined), [], 'undefined 安全返回');

  // 合并后 flatten：行数 / depth / key 都按合并行与最深 path。
  const flat = virtual.flattenVisibleTree(compacted, () => true);
  eq(flat.map((row) => row.key), ['dir:a/b/c', 'file:a/b/c/x.ts'], '合并后 key 落在最深 path');
  eq(flat.map((row) => row.depth), [0, 1], '合并行只占一层，子项 depth+1');
  eq(
    virtual.flattenVisibleTree(forked, () => true).map((row) => row.key),
    ['dir:src', 'dir:src/a/deep', 'file:src/a/deep/1.ts', 'dir:src/b', 'file:src/b/2.ts'],
    '分叉结构 flatten 行数与层级不变',
  );

  // 展开折叠按最深 path：只有最深 path 的展开态能放出子项。
  eq(
    virtual.flattenVisibleTree(compacted, (node) => node.path === 'a/b/c').map((row) => row.key),
    ['dir:a/b/c', 'file:a/b/c/x.ts'],
    'isExpanded 命中合并行的最深 path 时展开',
  );
  eq(
    virtual.flattenVisibleTree(compacted, (node) => node.path === 'a').length,
    1,
    '旧中间目录 path 不再控制合并行（折叠/展开按最深 path）',
  );

  // 幂等：已合并的树再合并不会二次拼接名字。
  eq(
    virtual.compactDirectoryChains(compacted).map((node) => [node.name, node.path]),
    [['a/b/c', 'a/b/c']],
    '合并幂等',
  );
}

// ⑨ 组件真实接线：buildFileTree → compact → flatten，合并行的 data-path / 显示名 / 展开折叠。
{
  const texts = loadTs(resolve(here, 'file-tree-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  const statusMod = loadTs(resolve(here, 'file-tree-status.ts'), { './file-tree-texts': texts });
  const filterMod = loadTs(resolve(here, 'file-tree-git-filter.ts'), {
    './file-tree-status': statusMod,
  });
  const workspaceLazyTree = loadTs(resolve(here, 'workspace-lazy-tree.ts'));

  // 最小 React 替身：hook 槽位按调用顺序固定，重渲染沿用同一批槽位（useMemo 每次重算）。
  function createReactRuntime() {
    const slots = [];
    let cursor = 0;
    let effects = [];
    const react = {
      useState(init) {
        const index = cursor;
        cursor += 1;
        if (!slots[index]) slots[index] = { value: typeof init === 'function' ? init() : init };
        const slot = slots[index];
        const set = (next) => {
          slot.value = typeof next === 'function' ? next(slot.value) : next;
        };
        return [slot.value, set];
      },
      useRef(init) {
        const index = cursor;
        cursor += 1;
        if (!slots[index]) slots[index] = { current: init };
        return slots[index];
      },
      useEffect(effect) {
        effects.push(effect);
      },
      useMemo(factory) {
        return factory();
      },
    };
    return {
      react,
      beginRender() {
        cursor = 0;
        effects = [];
      },
      takeEffects() {
        const list = effects;
        effects = [];
        return list;
      },
    };
  }

  const icon = () => null;
  const createElement = (type, props, ...children) => ({
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && typeof child !== 'boolean'),
  });
  const elements = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const item of node) elements(item, out);
      return out;
    }
    out.push(node);
    return elements(node.children, out);
  };
  const byTestId = (tree, id) => elements(tree).filter((el) => el.props['data-testid'] === id);
  const byRole = (tree, role) => elements(tree).filter((el) => el.props.role === role);
  const textOf = (node) => {
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (!node || typeof node !== 'object') return '';
    if (Array.isArray(node)) return node.map(textOf).join('');
    return textOf(node.children);
  };

  function mountView(initialProps) {
    const runtime = createReactRuntime();
    const reactBase = { ...runtime.react, createElement };
    const component = loadTs(resolve(here, 'components', 'WorkspaceFileTreeView.tsx'), {
      react: { __esModule: true, default: reactBase, ...reactBase },
      '../../ui': { Button: icon, cn: (...values) => values.filter(Boolean).join(' ') },
      'lucide-react': {
        ChevronDown: icon, ChevronRight: icon, Eye: icon, EyeOff: icon, File: icon, FileCode2: icon,
        FileJson: icon, FileText: icon, Filter: icon, Folder: icon, FolderOpen: icon, Search: icon, X: icon,
      },
      '../file-tree-context': { FileTreeContextMenu: icon },
      '../file-tree-dnd': { buildWorkspaceFileDragPayload: () => null, WORKSPACE_FILE_DND_MIME: 'application/x-acf' },
      '../file-tree-dnd-texts': { ftDnd: (key) => key },
      '../file-tree-git-filter': filterMod,
      '../file-tree-status': statusMod,
      '../file-tree-texts': texts,
      '../file-tree-virtual': virtual,
      '../file-tree-keyboard': keyboard,
      '../file-tree-guide': guide,
      '../workspace-lazy-tree': workspaceLazyTree,
    });
    return () => {
      runtime.beginRender();
      const tree = component.WorkspaceFileTreeView({ ...initialProps });
      for (const effect of runtime.takeEffects()) effect();
      return tree;
    };
  }

  const dirRow = (tree, path) => byTestId(tree, 'file-tree-dir').find((el) => el.props['data-path'] === path);
  const baseProps = {
    selectedPaths: [],
    changedPaths: [],
    onToggleSelect: () => {},
    onPreview: () => {},
  };

  // 真实树：src 分叉（index.ts + core 目录），core 与 utils 合成一行。
  const renderView = mountView({
    ...baseProps,
    entries: [
      { path: 'src/core/utils/a.ts', size: 10 },
      { path: 'src/core/utils/b.ts', size: 20 },
      { path: 'src/index.ts', size: 30 },
    ],
    gitEntries: [{ path: 'src/core/utils/b.ts', status: 'M' }],
  });

  let tree = renderView();
  eq(
    byTestId(tree, 'file-tree-dir').map((el) => el.props['data-path']),
    ['src', 'src/core/utils'],
    '目录行：单链合并成 src/core/utils 一行（data-path = 最深真实路径）',
  );
  eq(byTestId(tree, 'file-tree-dir').map(textOf), ['src', 'core/utils'], '合并行显示名为 父/子');
  eq(
    byTestId(tree, 'file-tree-file').map((el) => el.props['data-path']),
    ['src/core/utils/a.ts', 'src/core/utils/b.ts', 'src/index.ts'],
    '文件行仍用真实完整路径',
  );
  eq(
    byTestId(tree, 'file-tree-dir').map((el) => el.props.style.paddingLeft),
    [8, 22],
    '合并行只占一层缩进（depth 0/1）',
  );
  eq(
    byTestId(tree, 'file-tree-file').map((el) => el.props.style.paddingLeft),
    [36, 36, 22],
    '合并行的子项 depth 只 +1',
  );
  eq(
    byRole(tree, 'treeitem').map((el) => el.props['aria-level']),
    [1, 2, 3, 3, 2],
    '合并后 aria-level 与 flatten 行数/层级一致',
  );
  eq(byRole(tree, 'treeitem')[1].props['aria-expanded'], true, '合并行默认按 depth<2 展开');
  eq(
    byRole(tree, 'presentation').map((el) => el.props.style.height),
    [5 * virtual.FILE_TREE_ROW_HEIGHT],
    '虚拟容器高度 = 合并后 5 行 × 28px',
  );
  ok(dirRow(tree, 'src/core/utils').props.title.includes('src/core/utils'), '合并行 title 用最深真实路径');

  // 折叠：点合并行 → dirOverrides 记在最深 path，子项收起并出现聚合状态徽标。
  dirRow(tree, 'src/core/utils').props.onClick();
  tree = renderView();
  eq(
    byTestId(tree, 'file-tree-file').map((el) => el.props['data-path']),
    ['src/index.ts'],
    '折叠合并行后其子项收起（override 写在最深 path）',
  );
  eq(byTestId(tree, 'file-tree-dir-changed').map((el) => el.props['data-status']), ['M'], '折叠态显示聚合 Git 状态');
  eq(
    byTestId(tree, 'file-tree-dir-changed').map((el) => el.props.title),
    ['目录包含 1 个变更'],
    'changedCount 取最深目录真实值（1）',
  );
  eq(
    byTestId(tree, 'file-tree-dir-changed').map((el) => el.props['aria-label']),
    ['目录包含 1 个变更'],
    '状态徽标 aria 同步',
  );

  // 再点一次展开：子项回来、徽标消失（同一最深 path 的 override 往返）。
  dirRow(tree, 'src/core/utils').props.onClick();
  tree = renderView();
  eq(byTestId(tree, 'file-tree-file').length, 3, '再次点击恢复展开，子项回来');
  eq(byTestId(tree, 'file-tree-dir-changed').length, 0, '展开态不再显示折叠徽标');

  // 文件子节点停止：src 同时有文件与目录时不合并 src 本身。
  const renderFileStop = mountView({
    ...baseProps,
    entries: [{ path: 'src/index.ts' }, { path: 'src/core/a.ts' }],
  });
  const fileStopTree = renderFileStop();
  eq(
    byTestId(fileStopTree, 'file-tree-dir').map((el) => [el.props['data-path'], textOf(el)]),
    [['src', 'src'], ['src/core', 'core']],
    '文件子节点处停止：src 与 src/core 各自成行',
  );

  // 源码接线：compact 必须在 buildFileTree 之后、flattenVisibleTree 之前，且交互沿用 node.path。
  const view = readFileSync(resolve(here, 'components', 'WorkspaceFileTreeView.tsx'), 'utf8');
  ok(view.includes('compactDirectoryChains('), '组件调用 compactDirectoryChains');
  ok(view.includes('compactDirectoryChains(buildFileTree('), '先 buildFileTree 再 compact（同一表达式）');
  ok(
    view.indexOf('buildFileTree(') < view.indexOf('compactDirectoryChains(')
      && view.indexOf('compactDirectoryChains(') < view.indexOf('flattenVisibleTree('),
    'compact 位于 buildFileTree 之后、flattenVisibleTree 之前',
  );
  ok(view.includes('onToggleDir(node.path, state.depth)'), '合并行点击写回行 node.path（= 最深 path）');
  ok(view.includes('dirExpanded(dirOverrides, node.path, depth'), 'flatten 展开判定按 node.path（= 最深 path）');
  ok(view.includes('data-path={node.path}'), 'data-path 用合并行真实 path');
  ok(view.includes('data-testid="file-tree-dir"'), '旧行 testid 仍为 file-tree-dir');
}

console.log(`file-tree-virtual selftest: ${checks} checks passed`);

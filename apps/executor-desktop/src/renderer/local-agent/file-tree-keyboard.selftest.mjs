/**
 * R28「文件树键盘树导航 + 层级引导线 / sticky 祖先条」自检。
 * 入口：node src/renderer/local-agent/file-tree-keyboard.selftest.mjs（apps/executor-desktop 下）。
 *
 * 不依赖 DOM / 浏览器：typescript.transpileModule 在内存里加载 TS，React 用最小替身；
 * 覆盖 ① 键盘导航纯函数（边界 / 折叠 / 入子回父 / compact 深度）② ensureRowVisible
 * ③ 引导线 depth ④ sticky 祖先链 ⑤ 组件 roving tabindex 与真实回调 ⑥ 源码接线 ⑦ 文案。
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
    throw new Error(`file-tree-keyboard selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const keyboard = loadTs(resolve(here, 'file-tree-keyboard.ts'));
const guide = loadTs(resolve(here, 'file-tree-guide.ts'));
const virtual = loadTs(resolve(here, 'file-tree-virtual.ts'));
const texts = loadTs(resolve(here, 'file-tree-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const statusMod = loadTs(resolve(here, 'file-tree-status.ts'), { './file-tree-texts': texts });
const filterMod = loadTs(resolve(here, 'file-tree-git-filter.ts'), {
  './file-tree-status': statusMod,
});
const workspaceLazyTree = loadTs(resolve(here, 'workspace-lazy-tree.ts'));

// ── ① 键盘导航纯函数：逐行 / 边界 / 折叠 / 入子回父 / Enter / Space ──────────
{
  const rows = [
    { key: 'dir:src', depth: 0, type: 'dir', childrenCount: 2, expanded: true },
    { key: 'dir:src/core', depth: 1, type: 'dir', childrenCount: 1, expanded: true },
    { key: 'file:src/core/a.ts', depth: 2, type: 'file' },
    { key: 'file:src/index.ts', depth: 1, type: 'file' },
    { key: 'dir:docs', depth: 0, type: 'dir', childrenCount: 1, expanded: false },
    { key: 'file:root.ts', depth: 0, type: 'file' },
  ];
  const snapshot = JSON.stringify(rows);
  const at = (key, from = 'dir:src') => keyboard.resolveTreeKeyCommand(rows, from, key);

  eq(at('ArrowDown'), { handled: true, action: 'move', index: 1, key: 'dir:src/core' }, 'ArrowDown 逐可见行');
  eq(at('ArrowDown', 'file:root.ts'), { handled: true, action: 'move', index: 5, key: 'file:root.ts' }, 'ArrowDown 末行钳制');
  eq(at('ArrowUp', 'dir:src'), { handled: true, action: 'move', index: 0, key: 'dir:src' }, 'ArrowUp 首行钳制');
  eq(at('ArrowUp', 'file:src/index.ts'), { handled: true, action: 'move', index: 2, key: 'file:src/core/a.ts' }, 'ArrowUp 跳到上一可见行');
  eq(at('Home', 'file:src/index.ts'), { handled: true, action: 'move', index: 0, key: 'dir:src' }, 'Home 到首行');
  eq(at('End', 'dir:src'), { handled: true, action: 'move', index: 5, key: 'file:root.ts' }, 'End 到末行');
  eq(at('End', 'dir:docs'), { handled: true, action: 'move', index: 5, key: 'file:root.ts' }, '折叠目录的子项不可达：End 仍是末可见行');

  eq(at('ArrowRight', 'dir:src'), { handled: true, action: 'move', index: 1, key: 'dir:src/core' }, 'ArrowRight 已展开目录入首子');
  eq(at('ArrowRight', 'dir:src/core'), { handled: true, action: 'move', index: 2, key: 'file:src/core/a.ts' }, 'ArrowRight 已展开目录入首子（第二层）');
  eq(at('ArrowRight', 'file:src/core/a.ts'), { handled: true, action: 'none', index: 2, key: 'file:src/core/a.ts' }, 'ArrowRight 文件无动作但吃掉按键');
  eq(at('ArrowRight', 'dir:docs'), { handled: true, action: 'expand', index: 4, key: 'dir:docs' }, 'ArrowRight 折叠目录先展开');
  eq(at('ArrowRight', 'file:root.ts'), { handled: true, action: 'none', index: 5, key: 'file:root.ts' }, 'ArrowRight 顶层文件无动作');

  eq(at('ArrowLeft', 'dir:src'), { handled: true, action: 'collapse', index: 0, key: 'dir:src' }, 'ArrowLeft 展开目录先折叠');
  eq(at('ArrowLeft', 'dir:src/core'), { handled: true, action: 'collapse', index: 1, key: 'dir:src/core' }, 'ArrowLeft 展开子目录先折叠');
  eq(at('ArrowLeft', 'file:src/core/a.ts'), { handled: true, action: 'move', index: 1, key: 'dir:src/core' }, 'ArrowLeft 文件回父行');
  eq(at('ArrowLeft', 'file:src/index.ts'), { handled: true, action: 'move', index: 0, key: 'dir:src' }, 'ArrowLeft 回扫 depth 找到父行（跳过深层兄弟）');
  eq(at('ArrowLeft', 'dir:docs'), { handled: true, action: 'none', index: 4, key: 'dir:docs' }, 'ArrowLeft 顶层行无父行');
  eq(at('ArrowLeft', 'file:root.ts'), { handled: true, action: 'none', index: 5, key: 'file:root.ts' }, 'ArrowLeft 顶层文件无父行');

  eq(at('Enter', 'file:src/core/a.ts'), { handled: true, action: 'preview', index: 2, key: 'file:src/core/a.ts' }, 'Enter 文件 = 预览');
  eq(at('Enter', 'dir:docs'), { handled: true, action: 'toggleDir', index: 4, key: 'dir:docs' }, 'Enter 目录 = 展开/折叠');
  eq(at(' ', 'file:src/core/a.ts'), { handled: true, action: 'select', index: 2, key: 'file:src/core/a.ts' }, 'Space 文件 = 选择');
  eq(at(' ', 'dir:src'), { handled: true, action: 'toggleDir', index: 0, key: 'dir:src' }, 'Space 目录 = 展开/折叠');
  eq(at('x').handled, false, '未识别按键不拦截（保留浏览器默认行为）');
  eq(at('Tab').handled, false, 'Tab 不被树导航吞掉');

  eq(
    keyboard.resolveTreeKeyCommand(rows, 'file:missing', 'ArrowDown'),
    { handled: true, action: 'none', index: -1, key: null },
    '当前行不存在时安全返回 none',
  );
  eq(
    keyboard.resolveTreeKeyCommand(rows, 'file:missing', 'q'),
    { handled: false, action: 'none', index: -1, key: null },
    '当前行不存在 + 未识别按键 = 未处理',
  );
  eq(
    keyboard.resolveTreeKeyCommand([], 'dir:src', 'ArrowDown'),
    { handled: true, action: 'none', index: -1, key: null },
    '空行集不越界',
  );
  eq(
    keyboard.resolveTreeKeyCommand(null, 'dir:src', 'Home'),
    { handled: true, action: 'none', index: -1, key: null },
    '非数组行集安全返回',
  );

  // 折叠目录：子项已不在可见行 → ArrowDown 直接到下一个兄弟行；无子目录不可展开。
  const collapsed = [
    { key: 'dir:docs', depth: 0, type: 'dir', childrenCount: 1, expanded: false },
    { key: 'file:root.ts', depth: 0, type: 'file' },
  ];
  eq(
    keyboard.resolveTreeKeyCommand(collapsed, 'dir:docs', 'ArrowDown'),
    { handled: true, action: 'move', index: 1, key: 'file:root.ts' },
    '折叠目录的子项不在可见行，ArrowDown 走下一可见兄弟',
  );
  eq(
    keyboard.resolveTreeKeyCommand(
      [{ key: 'dir:empty', depth: 0, type: 'dir', childrenCount: 0, expanded: false }],
      'dir:empty',
      'ArrowRight',
    ).action,
    'none',
    '没有子节点的折叠目录不可展开',
  );

  // compact 单链合并后的 depth：根行 depth 0、子文件 depth 1，导航照常。
  const compactRows = [
    { key: 'dir:src/core/utils', depth: 0, type: 'dir', childrenCount: 2, expanded: true },
    { key: 'file:src/core/utils/a.ts', depth: 1, type: 'file' },
    { key: 'file:src/core/utils/b.ts', depth: 1, type: 'file' },
  ];
  eq(
    keyboard.resolveTreeKeyCommand(compactRows, 'dir:src/core/utils', 'ArrowRight'),
    { handled: true, action: 'move', index: 1, key: 'file:src/core/utils/a.ts' },
    'compact 合并行 ArrowRight 进入首子',
  );
  eq(
    keyboard.resolveTreeKeyCommand(compactRows, 'file:src/core/utils/b.ts', 'ArrowLeft'),
    { handled: true, action: 'move', index: 0, key: 'dir:src/core/utils' },
    'compact 子文件 ArrowLeft 回到合并行',
  );
  eq(
    keyboard.resolveTreeKeyCommand(compactRows, 'dir:src/core/utils', 'ArrowLeft'),
    { handled: true, action: 'collapse', index: 0, key: 'dir:src/core/utils' },
    'compact 展开行 ArrowLeft 折叠',
  );

  eq(keyboard.findTreeParentIndex(rows, 2), 1, '父行下标：a.ts → core');
  eq(keyboard.findTreeParentIndex(rows, 3), 0, '父行下标：index.ts → src');
  eq(keyboard.findTreeParentIndex(rows, 0), -1, '首行无父行');
  eq(keyboard.findTreeParentIndex(rows, 99), -1, '越界下标无父行');
  eq(keyboard.findTreeParentIndex(rows, -1), -1, '负下标无父行');

  const frozen = Object.freeze(rows.map((row) => Object.freeze({ ...row })));
  keyboard.resolveTreeKeyCommand(frozen, 'dir:src', 'ArrowDown');
  keyboard.resolveTreeKeyCommand(frozen, 'dir:src', 'ArrowRight');
  eq(JSON.stringify(rows), snapshot, '导航函数不修改入参');
}

// ── ② ensureRowVisible：只做最小滚动，坏值不滚飞 ──────────────────────────
{
  eq(keyboard.ensureRowVisible(1, 0, 100, 28), 0, '目标行已完整可见：不滚动');
  eq(keyboard.ensureRowVisible(3, 0, 100, 28), 12, '目标行在下方：贴齐行底（112-100）');
  eq(keyboard.ensureRowVisible(1, 56, 100, 28), 28, '目标行在上方：贴齐行顶');
  eq(keyboard.ensureRowVisible(2, 50, 100, 28), 50, '视口中间行：不滚动');
  eq(keyboard.ensureRowVisible(0, 0, 100, 28), 0, '首行无需滚动');
  eq(keyboard.ensureRowVisible(2, 0, 0, 28), 0, '视口未测量（0）不滚动');
  eq(keyboard.ensureRowVisible(3, 0, 100, 0), 12, '行高 0 回退 28');
  eq(keyboard.ensureRowVisible(3, 0, 100, NaN), 12, '行高 NaN 回退 28');
  eq(keyboard.ensureRowVisible(0, -10, 100, 28), 0, '负 scrollTop 归零');
  eq(keyboard.ensureRowVisible(3, NaN, 100, 28), 12, 'NaN scrollTop 归零后计算');
  eq(keyboard.ensureRowVisible(-1, 40, 100, 28), 40, '负行号不滚动');
  eq(keyboard.ensureRowVisible(0, 0, NaN, 28), 0, 'NaN 视口不滚动');
}

// ── ③ 引导线 depth：0 层无线，每层一条竖线落在对应缩进格中线 ───────────────
{
  eq(guide.guideLineOffsets(0), [], 'depth 0 不画引导线');
  eq(guide.guideLineOffsets(1), [15], 'depth 1 一条线在 8+7');
  eq(guide.guideLineOffsets(3), [15, 29, 43], 'depth 3 三条线逐层 14px');
  eq(guide.guideLineOffsets(2, 20, 4), [14, 34], '自定义 indent/base 几何一致');
  eq(guide.guideLineOffsets(2, 0, -5), [7, 21], 'indent 0 回退 14，负 base 归零');
  eq(guide.guideLineOffsets(-2), [], '负 depth 归零');
  eq(guide.guideLineOffsets(NaN), [], 'NaN depth 归零');
  eq(guide.guideLineOffsets(Infinity), [], 'Infinity depth 归零');
  eq(guide.guideLineOffsets(undefined), [], 'undefined depth 归零');
  eq(guide.guideLineOffsets(1000).length, 64, '病态深树封顶 64 层');
  eq(guide.guideLineOffsets(1000)[63], 8 + 63 * 14 + 7, '封顶后最深层坐标正确');
  ok(
    guide.guideLineOffsets(8).every((offset, i) => offset === 8 + i * 14 + 7),
    '引导线坐标 = base + i*indent + indent/2',
  );
  ok(
    guide.guideLineOffsets(8).every((offset) => offset < 8 * 14 + 8),
    '引导线都在行 paddingLeft 之前，不压内容',
  );
  ok(
    guide.guideLineOffsets(4) !== guide.guideLineOffsets(4),
    '每次返回新数组，调用方修改不串缓存',
  );
}

// ── ④ sticky 祖先链：当前可视首行的 root→parent 链 ─────────────────────────
{
  const rows = [
    { key: 'dir:src', depth: 0, path: 'src', name: 'src', type: 'dir' },
    { key: 'dir:src/core', depth: 1, path: 'src/core', name: 'core', type: 'dir' },
    { key: 'file:src/core/a.ts', depth: 2, path: 'src/core/a.ts', name: 'a.ts', type: 'file' },
    { key: 'file:src/index.ts', depth: 1, path: 'src/index.ts', name: 'index.ts', type: 'file' },
    { key: 'dir:docs', depth: 0, path: 'docs', name: 'docs', type: 'dir' },
    { key: 'file:docs/readme.md', depth: 1, path: 'docs/readme.md', name: 'readme.md', type: 'file' },
  ];
  const snapshot = JSON.stringify(rows);
  const bar = (scrollTop, rowHeight) => guide.stickyAncestors(rows, scrollTop, rowHeight);

  eq(bar(0), { rowIndex: 0, rowKey: 'dir:src', ancestors: [] }, '顶部首行是顶层目录：无祖先');
  eq(bar(28).ancestors.map((a) => a.path), ['src'], '滚动到 core：祖先 src');
  eq(bar(56).ancestors.map((a) => a.path), ['src', 'src/core'], '滚动到 a.ts：祖先 src→core（root→parent）');
  eq(bar(56).ancestors.map((a) => a.depth), [0, 1], '祖先 depth 升序');
  eq(bar(56).rowIndex, 2, 'scrollTop 56 / 28 = 首行下标 2');
  eq(bar(84).ancestors.map((a) => a.path), ['src'], '滚动到 index.ts：祖先只剩 src');
  eq(bar(112).ancestors, [], '滚动到下一个顶层目录 docs：祖先清空');
  eq(bar(140).ancestors.map((a) => a.path), ['docs'], '滚动到 readme：祖先 docs');
  eq(bar(99999).rowIndex, 5, '超大 scrollTop 钳到末行');
  eq(bar(99999).ancestors.map((a) => a.path), ['docs'], '末行祖先仍正确');
  eq(bar(-50).rowIndex, 0, '负 scrollTop 归零');
  eq(bar(NaN).rowIndex, 0, 'NaN scrollTop 归零');
  eq(bar(56, 0).rowIndex, 2, 'rowHeight 0 回退 28');
  eq(bar(56, NaN).rowIndex, 2, 'rowHeight NaN 回退 28');
  eq(bar(45, 20).rowIndex, 2, '自定义 rowHeight=20');
  eq(bar(45, 20).ancestors.map((a) => a.path), ['src', 'src/core'], '自定义 rowHeight 下祖先链一致');
  eq(guide.stickyAncestors([], 0), { rowIndex: -1, rowKey: null, ancestors: [] }, '空树安全返回');
  eq(guide.stickyAncestors(null, 0), { rowIndex: -1, rowKey: null, ancestors: [] }, '非数组安全返回');

  // 名字坏值兜底为 path 最后一段；祖先对象字段完整。
  const noName = guide.stickyAncestors(
    [
      { key: 'dir:a/b', depth: 0, path: 'a/b', type: 'dir' },
      { key: 'file:a/b/c.ts', depth: 1, path: 'a/b/c.ts' },
    ],
    28,
  );
  eq(noName.ancestors[0].name, 'b', '缺 name 时取 path 最后一段');
  eq(
    { key: noName.ancestors[0].key, path: noName.ancestors[0].path, depth: noName.ancestors[0].depth, type: noName.ancestors[0].type },
    { key: 'dir:a/b', path: 'a/b', depth: 0, type: 'dir' },
    '祖先对象字段完整',
  );
  eq(noName.rowKey, 'file:a/b/c.ts', 'rowKey 为首行 key');

  // 病态 depth 跳层：不伪造不存在的祖先。
  eq(
    guide.stickyAncestors(
      [
        { key: 'dir:a', depth: 0, path: 'a' },
        { key: 'file:a/x.ts', depth: 3, path: 'a/x.ts' },
      ],
      28,
    ).ancestors,
    [],
    'depth 跳层时只收集真实存在的祖先，不伪造中间层',
  );
  eq(
    guide.stickyAncestors(
      [
        { key: 'dir:a', depth: 0, path: 'a' },
        { key: 'file:a/x.ts', depth: 1, path: 'a/x.ts' },
      ],
      0,
    ).ancestors,
    [],
    '首行自身的祖先不包含自己',
  );
  eq(JSON.stringify(rows), snapshot, 'stickyAncestors 不修改入参');
}

// ── ⑤ 组件：roving tabindex / 键盘回调 / 引导线 / sticky 条 / 真实挂载 ──────
{
  const icon = () => null;

  function createReactRuntime() {
    const slots = [];
    let cursor = 0;
    let effects = [];
    const react = {
      useState(init) {
        const index = cursor;
        cursor += 1;
        if (!slots[index] || slots[index].kind !== 'state') {
          slots[index] = { kind: 'state', value: typeof init === 'function' ? init() : init };
        }
        const slot = slots[index];
        const set = (next) => {
          slot.value = typeof next === 'function' ? next(slot.value) : next;
        };
        return [slot.value, set];
      },
      useRef(init) {
        const index = cursor;
        cursor += 1;
        if (!slots[index] || slots[index].kind !== 'ref') {
          slots[index] = { kind: 'ref', ref: { current: init } };
        }
        return slots[index].ref;
      },
      useEffect(effect, deps) {
        const index = cursor;
        cursor += 1;
        const prev = slots[index];
        const changed = !prev
          || prev.kind !== 'effect'
          || deps === undefined
          || !Array.isArray(deps)
          || !Array.isArray(prev.deps)
          || deps.length !== prev.deps.length
          || deps.some((dep, i) => !Object.is(dep, prev.deps[i]));
        slots[index] = { kind: 'effect', deps: Array.isArray(deps) ? [...deps] : undefined };
        if (changed) effects.push(effect);
      },
      useMemo(factory) {
        return factory();
      },
    };
    return {
      react,
      beginRender() { cursor = 0; effects = []; },
      takeEffects() { const list = effects; effects = []; return list; },
    };
  }

  const createElement = (type, props, ...children) => ({
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter(
      (child) => child !== null && child !== undefined && typeof child !== 'boolean',
    ),
  });
  const walk = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, out);
      return out;
    }
    out.push(node);
    walk(node.children, out);
    return out;
  };
  const byTestId = (tree, id) => walk(tree).filter((el) => el.props['data-testid'] === id);
  const byRole = (tree, role) => walk(tree).filter((el) => el.props.role === role);
  const textOf = (node) => {
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (!node || typeof node !== 'object') return '';
    if (Array.isArray(node)) return node.map(textOf).join('');
    return textOf(node.children);
  };

  function createViewHarness(initialProps) {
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
      '../file-tree-dnd': {
        buildWorkspaceFileDragPayload: () => null,
        WORKSPACE_FILE_DND_MIME: 'application/x-acf',
      },
      '../file-tree-dnd-texts': { ftDnd: (key) => key },
      '../file-tree-git-filter': filterMod,
      '../file-tree-status': statusMod,
      '../file-tree-texts': texts,
      '../file-tree-virtual': virtual,
      '../file-tree-keyboard': keyboard,
      '../file-tree-guide': guide,
      '../workspace-lazy-tree': workspaceLazyTree,
    });
    let props = { ...initialProps };
    const render = () => {
      runtime.beginRender();
      const tree = component.WorkspaceFileTreeView({ ...props });
      for (const effect of runtime.takeEffects()) effect();
      return tree;
    };
    return {
      render,
      setProps(next) { props = { ...props, ...next }; },
    };
  }

  const baseProps = (overrides = {}) => ({
    entries: [],
    selectedPaths: [],
    changedPaths: [],
    onToggleSelect: () => {},
    onPreview: () => {},
    ...overrides,
  });
  const itemsOf = (tree) => byRole(tree, 'treeitem');
  const itemOf = (tree, key) => itemsOf(tree).find((el) => el.props['data-tree-key'] === key);
  const roving = (tree) => itemsOf(tree).map((el) => el.props.tabIndex);
  const keyList = (tree) => itemsOf(tree).map((el) => el.props['data-tree-key']);
  const barPath = (bar) => walk(bar).find(
    (el) => el.props['data-ancestor-path'] !== undefined,
  )?.props['data-ancestor-path'];

  // 与真实树一致：docs / src 两个顶层目录 + src/core 子目录 + root.ts。
  const entries = [
    { path: 'src/index.ts' },
    { path: 'src/core/a.ts' },
    { path: 'src/core/b.ts' },
    { path: 'docs/readme.md' },
    { path: 'root.ts' },
  ];
  const expectedKeys = [
    'dir:docs', 'file:docs/readme.md', 'dir:src', 'dir:src/core',
    'file:src/core/a.ts', 'file:src/core/b.ts', 'file:src/index.ts', 'file:root.ts',
  ];

  function press(element, key, options = {}) {
    const calls = { prevented: 0, stopped: 0 };
    const event = {
      key,
      shiftKey: options.shiftKey === true,
      target: options.target === undefined ? element : options.target,
      currentTarget: options.currentTarget === undefined ? element : options.currentTarget,
      preventDefault() { calls.prevented += 1; },
      stopPropagation() { calls.stopped += 1; },
    };
    ok(typeof element.props.onKeyDown === 'function', `treeitem 有 onKeyDown（${key}）`);
    element.props.onKeyDown(event);
    return calls;
  }

  // 初始渲染：8 行，roving 仅首行 0，其余 -1；内部控件全部退出 Tab 序。
  const harness = createViewHarness(baseProps({ entries }));
  let tree = harness.render();
  let items = itemsOf(tree);
  eq(keyList(tree), expectedKeys, '初始可见行顺序：目录优先 + 默认展开 depth<2');
  eq(items.map((el) => el.props['aria-level']), [1, 2, 1, 2, 3, 3, 2, 1], 'aria-level 与 depth 一致');
  eq(roving(tree), [0, -1, -1, -1, -1, -1, -1, -1], '初始 roving：仅首行 tabIndex=0');
  eq(items.filter((el) => el.props.tabIndex === 0).length, 1, 'DOM 中恰有一个 Tab 入口');

  const innerControls = items.flatMap((el) => walk(el.children).filter(
    (child) => child.type === 'input' || child.type === 'button',
  ));
  ok(innerControls.length > 0, '行内仍有 checkbox / 按钮等原生控件');
  ok(innerControls.every((child) => child.props.tabIndex === -1), '行内原生控件全部 tabIndex=-1（仅 treeitem 一个 Tab 位）');

  // 引导线：每行按 depth 画线（0/1/2 层 → 0/1/2 条），token 色 + 不拦点击。
  const guideCounts = items.map((el) => walk(el.children).filter(
    (child) => child.props['data-testid'] === 'file-tree-guide',
  ).length);
  eq(guideCounts, [0, 1, 0, 1, 2, 2, 1, 0], '每行引导线条数 = depth');
  const depth2Guides = walk(items[4].children).filter((child) => child.props['data-testid'] === 'file-tree-guide');
  eq(depth2Guides.map((el) => el.props.style.left), [15, 29], 'depth 2 行两条线位于 15 / 29');
  eq(depth2Guides.map((el) => el.props['data-guide-level']), ['0', '1'], '引导线带层级标记');
  ok(
    depth2Guides.every((el) => el.props.className.includes('bg-border-subtle')
      && el.props.className.includes('pointer-events-none')
      && el.props['aria-hidden'] === 'true'),
    '引导线用 token 色、aria-hidden 且不拦指针',
  );
  eq(
    byRole(tree, 'presentation')[0].props.style.height,
    8 * virtual.FILE_TREE_ROW_HEIGHT,
    '虚拟容器高度仍是 rows × 行高（引导线不改变定位）',
  );
  ok(byTestId(tree, 'file-tree-ancestor-bar').length === 0, '顶部无祖先时不渲染祖先条');

  // ArrowDown / ArrowUp：roving 跟随，恰好一个 0。
  let calls = press(items[0], 'ArrowDown');
  eq([calls.prevented, calls.stopped], [1, 1], 'ArrowDown 被树消费（preventDefault + stopPropagation）');
  tree = harness.render();
  eq(roving(tree), [-1, 0, -1, -1, -1, -1, -1, -1], 'ArrowDown 后 roving 移到第二行');
  eq(itemOf(tree, 'file:docs/readme.md').props.tabIndex, 0, '新焦点行 tabIndex=0');
  calls = press(itemOf(tree, 'file:docs/readme.md'), 'ArrowUp');
  tree = harness.render();
  eq(roving(tree), [0, -1, -1, -1, -1, -1, -1, -1], 'ArrowUp 回到首行');
  press(itemOf(tree, 'dir:docs'), 'ArrowUp');
  tree = harness.render();
  eq(roving(tree)[0], 0, '首行 ArrowUp 钳制，不越界');

  // Home / End。
  press(itemOf(tree, 'dir:docs'), 'End');
  tree = harness.render();
  eq(roving(tree), [-1, -1, -1, -1, -1, -1, -1, 0], 'End 到末可见行');
  press(itemOf(tree, 'file:root.ts'), 'Home');
  tree = harness.render();
  eq(roving(tree)[0], 0, 'Home 回首行');

  // 走到 src（第 3 行）→ ArrowLeft 折叠 → ArrowRight 展开 → ArrowRight 入首子。
  press(itemOf(tree, 'dir:docs'), 'ArrowDown');
  tree = harness.render();
  press(itemOf(tree, 'file:docs/readme.md'), 'ArrowDown');
  tree = harness.render();
  eq(roving(tree)[2], 0, '两次 ArrowDown 到 src');

  press(itemOf(tree, 'dir:src'), 'ArrowLeft');
  tree = harness.render();
  eq(keyList(tree), ['dir:docs', 'file:docs/readme.md', 'dir:src', 'file:root.ts'], 'ArrowLeft 折叠 src：子项从可见行消失');
  eq(itemOf(tree, 'dir:src').props['aria-expanded'], false, 'src aria-expanded=false');
  eq(roving(tree)[2], 0, '折叠后焦点仍在 src');
  calls = press(itemOf(tree, 'dir:src'), 'ArrowLeft');
  eq(calls.prevented, 1, '折叠目录 ArrowLeft 仍被树消费（不跑父级）');
  eq(roving(harness.render())[2], 0, '顶层折叠目录 ArrowLeft 不移动');

  press(itemOf(tree, 'dir:src'), 'ArrowRight');
  tree = harness.render();
  eq(keyList(tree), expectedKeys, 'ArrowRight 展开 src，子项回来');
  eq(itemOf(tree, 'dir:src').props['aria-expanded'], true, 'src aria-expanded=true');
  eq(roving(tree)[2], 0, '展开时焦点留在 src');

  press(itemOf(tree, 'dir:src'), 'ArrowRight');
  tree = harness.render();
  eq(roving(tree)[3], 0, '已展开目录 ArrowRight 进入首子 src/core');

  press(itemOf(tree, 'dir:src/core'), 'ArrowLeft');
  tree = harness.render();
  eq(keyList(tree), ['dir:docs', 'file:docs/readme.md', 'dir:src', 'dir:src/core', 'file:src/index.ts', 'file:root.ts'], 'ArrowLeft 折叠 core，子文件收起');
  eq(roving(tree)[3], 0, '折叠 core 后焦点留在 core');

  press(itemOf(tree, 'dir:src/core'), 'ArrowLeft');
  tree = harness.render();
  eq(roving(tree)[2], 0, '折叠目录 ArrowLeft 回到父行 src');

  press(itemOf(tree, 'dir:src'), 'ArrowRight');
  tree = harness.render();
  eq(roving(tree)[3], 0, 'src ArrowRight 再次进入 core');

  press(itemOf(tree, 'dir:src/core'), 'ArrowRight');
  tree = harness.render();
  eq(keyList(tree), expectedKeys, 'ArrowRight 展开 core');
  eq(roving(tree)[3], 0, '展开 core 时焦点留在 core');

  press(itemOf(tree, 'dir:src/core'), 'ArrowDown');
  tree = harness.render();
  eq(roving(tree)[4], 0, 'ArrowDown 到 a.ts');
  press(itemOf(tree, 'file:src/core/a.ts'), 'ArrowLeft');
  tree = harness.render();
  eq(roving(tree)[3], 0, '文件 ArrowLeft 回到父目录 core');

  // 未知按键：不 preventDefault、不移动 roving。
  calls = press(itemOf(tree, 'dir:src/core'), 'x');
  eq([calls.prevented, calls.stopped], [0, 0], '未识别按键不被树拦截');
  eq(roving(harness.render())[3], 0, '未识别按键不移动焦点');

  // ── sticky 祖先条：滚动后显示当前首行祖先，滚动容器外，不占虚拟定位 ──
  tree = harness.render();
  byRole(tree, 'tree')[0].props.onScroll({ currentTarget: { scrollTop: 84 } });
  tree = harness.render();
  let bars = byTestId(tree, 'file-tree-ancestor-bar');
  eq(bars.length, 1, '滚动到 depth1 首行时出现祖先条');
  eq(bars[0].props['data-ancestor-top-index'], '3', '祖先条记录可视首行下标');
  eq(bars[0].props['data-ancestor-count'], '1', '祖先条数量 1');
  eq(barPath(bars[0]), 'src', '祖先条最深祖先 path');
  eq(textOf(bars[0]).trim(), 'src', '祖先条文本 = 祖先名');
  ok(bars[0].props.title.length > 0, '祖先条有本地化 title');
  eq(
    byRole(tree, 'presentation')[0].props.style.height,
    8 * virtual.FILE_TREE_ROW_HEIGHT,
    '祖先条出现后虚拟容器高度不变（行定位不受影响）',
  );
  const scrollContainer = byRole(tree, 'tree')[0];
  ok(
    !walk(scrollContainer).includes(bars[0]),
    '祖先条渲染在滚动容器之外：不覆盖行内容、不改变 scrollTop 映射',
  );

  byRole(tree, 'tree')[0].props.onScroll({ currentTarget: { scrollTop: 140 } });
  tree = harness.render();
  bars = byTestId(tree, 'file-tree-ancestor-bar');
  eq(bars[0].props['data-ancestor-count'], '2', '滚动到 depth2 首行：祖先链两层');
  eq(barPath(bars[0]), 'src/core', '祖先条最深祖先 path=src/core');
  eq(textOf(bars[0]).trim(), 'src / core', '祖先路径 root→parent 拼接');

  byRole(tree, 'tree')[0].props.onScroll({ currentTarget: { scrollTop: 56 } });
  tree = harness.render();
  eq(byTestId(tree, 'file-tree-ancestor-bar').length, 0, '首行为顶层目录时祖先条隐藏');

  // ── 回调：Enter 预览 / Space 选择 / 目录展开折叠 / 内部控件不双触发 ──
  const log = { preview: [], select: [] };
  const cbHarness = createViewHarness(baseProps({
    entries: [{ path: 'a.ts' }, { path: 'dir/b.ts' }],
    onPreview: (path) => log.preview.push(path),
    onToggleSelect: (path) => log.select.push(path),
  }));
  let cbTree = cbHarness.render();
  eq(keyList(cbTree), ['dir:dir', 'file:dir/b.ts', 'file:a.ts'], '回调树可见行');
  press(itemOf(cbTree, 'file:a.ts'), 'Enter');
  eq(log.preview, ['a.ts'], 'Enter 文件调用 onPreview');
  press(itemOf(cbTree, 'file:a.ts'), ' ');
  eq(log.select, ['a.ts'], 'Space 文件调用 onToggleSelect');
  press(itemOf(cbTree, 'dir:dir'), 'Enter');
  cbTree = cbHarness.render();
  eq(keyList(cbTree), ['dir:dir', 'file:a.ts'], 'Enter 目录折叠');
  eq(log.preview, ['a.ts'], 'Enter 目录不触发 onPreview');
  press(itemOf(cbTree, 'dir:dir'), ' ');
  cbTree = cbHarness.render();
  eq(keyList(cbTree), ['dir:dir', 'file:dir/b.ts', 'file:a.ts'], 'Space 目录展开');

  // 焦点落在行内原生按钮上时，Enter/Space 由控件自己处理，树不重复触发。
  calls = press(itemOf(cbTree, 'file:a.ts'), 'Enter', { target: { tagName: 'BUTTON' } });
  eq([calls.prevented, calls.stopped], [0, 0], '内部控件 Enter 不冒泡成第二次预览');
  eq(log.preview, ['a.ts'], '内部控件 Enter 不重复调用 onPreview');
  press(itemOf(cbTree, 'file:a.ts'), 'Enter');
  eq(log.preview, ['a.ts', 'a.ts'], 'treeitem 自身 Enter 仍正常预览');

  // Shift+F10 / ContextMenu 打开上下文菜单，沿用原回调与坐标。
  const rect = { left: 10, right: 120, top: 20, bottom: 48 };
  const rectTarget = { getBoundingClientRect: () => rect };
  press(itemOf(cbTree, 'file:a.ts'), 'F10', { shiftKey: true, currentTarget: rectTarget });
  cbTree = cbHarness.render();
  let menu = walk(cbTree).find((el) => el.props.request && typeof el.props.request === 'object');
  ok(!!menu, 'Shift+F10 打开上下文菜单');
  eq(
    { path: menu.props.request.path, kind: menu.props.request.kind, x: menu.props.request.x, y: menu.props.request.y },
    { path: 'a.ts', kind: 'file', x: 10, y: 48 },
    'Shift+F10 菜单 request 用行 rect 定位',
  );
  press(itemOf(cbTree, 'dir:dir'), 'ContextMenu', { currentTarget: rectTarget });
  cbTree = cbHarness.render();
  menu = walk(cbTree).find((el) => el.props.request && typeof el.props.request === 'object');
  eq(
    { path: menu.props.request.path, kind: menu.props.request.kind },
    { path: 'dir', kind: 'dir' },
    'ContextMenu 键对目录同样打开菜单',
  );

  // ── compact 单链合并下的键盘导航 ──
  const compactHarness = createViewHarness(baseProps({
    entries: [{ path: 'src/core/utils/a.ts' }, { path: 'src/core/utils/b.ts' }],
  }));
  let compactTree = compactHarness.render();
  eq(keyList(compactTree), ['dir:src/core/utils', 'file:src/core/utils/a.ts', 'file:src/core/utils/b.ts'], 'compact 合并行 + 两个子文件');
  press(itemOf(compactTree, 'dir:src/core/utils'), 'ArrowRight');
  compactTree = compactHarness.render();
  eq(roving(compactTree)[1], 0, 'compact 合并行 ArrowRight 进入首个子文件');
  press(itemOf(compactTree, 'file:src/core/utils/a.ts'), 'ArrowLeft');
  compactTree = compactHarness.render();
  eq(roving(compactTree)[0], 0, 'compact 子文件 ArrowLeft 回到合并行');
  press(itemOf(compactTree, 'dir:src/core/utils'), 'ArrowLeft');
  compactTree = compactHarness.render();
  eq(keyList(compactTree), ['dir:src/core/utils'], 'compact 合并行 ArrowLeft 折叠');

  // ── 过滤 / 仅变更：行集收缩后 roving 与导航仍按可见行 ──
  const filterHarness = createViewHarness(baseProps({
    entries: [
      { path: 'src/core/a.ts' }, { path: 'src/core/b.ts' }, { path: 'docs/readme.md' },
    ],
    filterQuery: 'a.ts',
  }));
  let filterTree = filterHarness.render();
  eq(keyList(filterTree), ['dir:src/core', 'file:src/core/a.ts'], '过滤后只剩匹配文件与其祖先目录（单链合并 src/core）');
  press(itemOf(filterTree, 'dir:src/core'), 'ArrowDown');
  filterTree = filterHarness.render();
  eq(roving(filterTree)[1], 0, '过滤态 ArrowDown 到匹配文件');
  press(itemOf(filterTree, 'file:src/core/a.ts'), 'ArrowLeft');
  filterTree = filterHarness.render();
  eq(roving(filterTree)[0], 0, '过滤态文件 ArrowLeft 回到合并目录行');
  press(itemOf(filterTree, 'dir:src/core'), 'ArrowRight');
  filterTree = filterHarness.render();
  eq(roving(filterTree)[1], 0, '过滤态 ArrowRight 进入首子 a.ts');

  // ── 过滤输入框可读名称：aria-label 走 zh 文案，placeholder / testid / 值保留 ──
  const filterLabelHarness = createViewHarness(baseProps({
    entries: [{ path: 'src/a.ts' }],
    filterQuery: 'a',
    onFilterQueryChange: () => {},
  }));
  const filterLabelTree = filterLabelHarness.render();
  const filterInput = byTestId(filterLabelTree, 'file-tree-filter-input')[0];
  ok(filterInput, '过滤输入框 testid 保留');
  eq(filterInput.props['aria-label'], texts.FILE_TREE_ZH['fileTree.filter.aria'], '过滤输入 aria-label 取本地化文案');
  ok(filterInput.props['aria-label'].length > 0, '过滤输入有非空可读名称');
  eq(filterInput.props.placeholder, texts.FILE_TREE_ZH['fileTree.filter.placeholder'], 'placeholder 保留');
  eq(filterInput.props.value, 'a', '受控过滤值不变');

  const changedHarness = createViewHarness(baseProps({
    entries: [
      { path: 'src/core/a.ts' }, { path: 'src/index.ts' }, { path: 'docs/readme.md' },
    ],
    gitEntries: [{ path: 'src/core/a.ts', status: 'M' }],
  }));
  let changedTree = changedHarness.render();
  eq(itemsOf(changedTree).length, 6, '仅变更前 6 行可见');
  byTestId(changedTree, 'file-tree-changed-toggle')[0].props.onClick();
  changedTree = changedHarness.render();
  eq(keyList(changedTree), ['dir:src/core', 'file:src/core/a.ts'], '仅变更后只剩变更文件与其祖先目录（单链合并 src/core）');
  eq(roving(changedTree)[0], 0, '仅变更后首行仍是唯一 Tab 入口');
  press(itemOf(changedTree, 'dir:src/core'), 'ArrowDown');
  changedTree = changedHarness.render();
  eq(roving(changedTree)[1], 0, '仅变更态 ArrowDown 到变更文件');
  press(itemOf(changedTree, 'file:src/core/a.ts'), 'ArrowLeft');
  changedTree = changedHarness.render();
  eq(roving(changedTree)[0], 0, '仅变更态文件 ArrowLeft 回到合并目录行');
  press(itemOf(changedTree, 'dir:src/core'), 'ArrowLeft');
  changedTree = changedHarness.render();
  eq(keyList(changedTree), ['dir:src/core'], '仅变更态 ArrowLeft 折叠合并行，子文件收起');
  press(itemOf(changedTree, 'dir:src/core'), 'ArrowDown');
  changedTree = changedHarness.render();
  eq(roving(changedTree)[0], 0, '仅变更态末行 ArrowDown 钳制');

  // ── 隐藏文件（entries 已由上游按 showHidden 归一）：导航同样可达 ──
  const hiddenHarness = createViewHarness(baseProps({
    entries: [{ path: '.env' }, { path: 'src/a.ts' }],
    showHidden: true,
    onToggleHidden: () => {},
  }));
  let hiddenTree = hiddenHarness.render();
  eq(keyList(hiddenTree), ['dir:src', 'file:src/a.ts', 'file:.env'], '隐藏文件行参与可见行列表');
  eq(
    byTestId(hiddenTree, 'file-tree-file').find((el) => el.props['data-path'] === '.env').props['data-hidden'],
    'true',
    '隐藏文件行仍带 data-hidden',
  );
  press(itemOf(hiddenTree, 'dir:src'), 'End');
  hiddenTree = hiddenHarness.render();
  eq(roving(hiddenTree)[2], 0, 'End 可达隐藏文件行');
  press(itemOf(hiddenTree, 'file:.env'), 'ArrowUp');
  hiddenTree = hiddenHarness.render();
  eq(roving(hiddenTree)[1], 0, 'ArrowUp 从隐藏文件回到上一可见行');
}

// ── ⑥ 源码接线：静态 import / roving / 引导线 / sticky 条 / 旧 testid 不变 ──
{
  const view = readFileSync(resolve(here, 'components', 'WorkspaceFileTreeView.tsx'), 'utf8');
  for (const needle of [
    "from '../file-tree-keyboard'",
    "from '../file-tree-guide'",
    'resolveTreeKeyCommand(',
    'ensureRowVisible(',
    'guideLineOffsets(',
    'stickyAncestors(',
    'tabIndex={isRoving ? 0 : -1}',
    'data-tree-key={row.key}',
    'data-testid="file-tree-guide"',
    'data-testid="file-tree-ancestor-bar"',
    'data-guide-level=',
    'onKeyDown={(event) => rowCallbacks.onKeyDown(event, node, row.key, row.depth)}',
    'onFocus={() => rowCallbacks.onFocus(row.key)}',
    "aria-label={ft('fileTree.tree.aria')}",
    "aria-label={ft('fileTree.filter.aria')}",
    'bg-border-subtle',
    'sticky top-0',
    'tabIndex={-1}',
    'paddingLeft = state.depth * FILE_TREE_INDENT + FILE_TREE_BASE_PADDING',
  ]) {
    ok(view.includes(needle), `源码接线：${needle}`);
  }
  for (const testid of [
    'file-tree-dir', 'file-tree-file', 'file-tree-checkbox', 'file-tree-preview-trigger',
    'file-tree-git-status', 'file-tree-dir-changed', 'file-tree-changed-toggle',
    'file-tree-hidden-toggle', 'file-tree-filter-input', 'file-tree-empty',
  ]) {
    ok(view.includes(`data-testid="${testid}"`), `旧 testid 保留：${testid}`);
  }
  ok(view.includes('role="treeitem"') && view.includes('role="tree"'), 'tree / treeitem 语义保留');
  ok(view.includes('aria-level='), 'aria-level 保留');
  ok(view.includes('onContextMenu') && view.includes('onKeyDown'), '右键与键盘菜单入口保留');
  ok(view.includes("'F10'") && view.includes('shiftKey'), 'Shift+F10 语义保留');
  ok(view.includes('onToggleDir(node.path, state.depth)'), '目录点击回调不变');
  ok(view.includes('data-path={node.path}'), 'data-path 不变');
  ok(view.includes('sliceVisibleRows(') && view.includes('flattenVisibleTree('), '虚拟化链路保留');
}

// ── ⑦ 文案：zh/en 成对新增 ────────────────────────────────────────────────
{
  eq(
    Object.keys(texts.FILE_TREE_ZH).sort().join('|'),
    Object.keys(texts.FILE_TREE_EN).sort().join('|'),
    '文件树 zh/en 键集一致',
  );
  for (const key of ['fileTree.tree.aria', 'fileTree.ancestor.label', 'fileTree.filter.aria']) {
    ok(typeof texts.FILE_TREE_ZH[key] === 'string' && texts.FILE_TREE_ZH[key].length > 0, `zh 文案非空：${key}`);
    ok(typeof texts.FILE_TREE_EN[key] === 'string' && texts.FILE_TREE_EN[key].length > 0, `en 文案非空：${key}`);
    ok(texts.FILE_TREE_ZH[key] !== texts.FILE_TREE_EN[key], `zh/en 文案不同：${key}`);
  }
  eq(texts.ftForLocale('zh', 'fileTree.ancestor.label'), '当前所在层级', 'zh 祖先条 title');
  eq(texts.ftForLocale('en', 'fileTree.ancestor.label'), 'Current location', 'en 祖先条 title');
  ok(texts.FILE_TREE_ZH['fileTree.tree.aria'].includes('方向键'), 'zh 树 aria 说明键盘操作');
  ok(/arrow keys/i.test(texts.FILE_TREE_EN['fileTree.tree.aria']), 'en 树 aria 说明键盘操作');
  eq(texts.ftForLocale('zh', 'fileTree.filter.aria'), '过滤文件路径', 'zh 过滤输入 aria-label');
  eq(texts.ftForLocale('en', 'fileTree.filter.aria'), 'Filter file paths', 'en 过滤输入 aria-label');
  ok(texts.FILE_TREE_ZH['fileTree.filter.aria'] !== texts.FILE_TREE_ZH['fileTree.filter.placeholder'], 'zh aria-label 不照抄 placeholder');
  ok(texts.FILE_TREE_EN['fileTree.filter.aria'] !== texts.FILE_TREE_EN['fileTree.filter.placeholder'], 'en aria-label 不照抄 placeholder');
}

console.log(`file-tree-keyboard selftest: ${checks} checks passed`);

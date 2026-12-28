/**
 * Git diff 审阅底座自检（纯函数 + 组件内存替身）。
 *
 * 入口：node apps/executor-desktop/src/renderer/local-agent/git-diff.selftest.mjs
 * 不依赖浏览器/Electron，不修改公共 selftest 入口；覆盖 diff 解析、阈值降级、
 * 缺桥/错误文案分支与路径变化取消（防旧请求混写）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;

function loadTsModule(file, deps = {}) {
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
    throw new Error(`git-diff selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let hookStates = [];
let hookRefs = [];
let hookIndex = 0;
let pendingEffects = [];
let effectCleanups = [];
let effectDeps = [];

/** 与 React.createElement 同签名；保留 data-testid / aria-* / onClick 等 props。 */
function createElement(type, props, ...children) {
  const normalized = children.flat(Infinity)
    .filter((child) => child !== null && child !== undefined && child !== false && child !== true)
    .map((child) => (
      typeof child === 'object' && child !== null && 'type' in child
        ? child
        : { type: '#text', text: String(child) }
    ));
  return { type, props: props ?? {}, children: normalized };
}

function byTestId(tree, id) {
  const out = [];
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (node.props?.['data-testid'] === id) out.push(node);
    const children = node.children;
    if (Array.isArray(children)) children.forEach(walk);
    else if (children && typeof children === 'object') walk(children);
  }
  walk(tree);
  return out;
}

function textOf(node) {
  let out = '';
  function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (typeof n.text === 'string') out += n.text;
    const children = n.children;
    if (Array.isArray(children)) children.forEach(walk);
    else if (children && typeof children === 'object') walk(children);
  }
  walk(node);
  return out;
}

const ReactStub = {
  createElement,
  useEffect(fn, deps) {
    const idx = hookIndex;
    hookIndex += 1;
    pendingEffects.push({ idx, fn, deps });
  },
  useMemo(fn) { hookIndex += 1; return fn(); },
  useRef(initial) {
    const idx = hookIndex;
    hookIndex += 1;
    if (!(idx in hookRefs)) hookRefs[idx] = { current: initial };
    return hookRefs[idx];
  },
  useState(initial) {
    const idx = hookIndex;
    hookIndex += 1;
    if (!(idx in hookStates)) hookStates[idx] = initial;
    const setState = (next) => {
      hookStates[idx] = typeof next === 'function' ? next(hookStates[idx]) : next;
    };
    return [hookStates[idx], setState];
  },
};

function resetRender() {
  hookIndex = 0;
  pendingEffects = [];
}

function resetComponent() {
  hookStates = [];
  hookRefs = [];
  effectCleanups = [];
  effectDeps = [];
  resetRender();
}

function renderPane(props) {
  resetRender();
  // 最小替身不展开函数组件：直接调用组件函数，JSX 内部仍走 React.createElement。
  return Pane(props);
}

/** 只在 deps 真变化时先跑 cleanup 再跑 effect，模拟 React 的更新语义。 */
function commitEffects() {
  for (const entry of pendingEffects) {
    const prev = effectDeps[entry.idx];
    const changed = !prev
      || !Array.isArray(entry.deps)
      || entry.deps.length !== prev.length
      || entry.deps.some((value, i) => !Object.is(value, prev[i]));
    if (!changed) continue;
    if (typeof effectCleanups[entry.idx] === 'function') effectCleanups[entry.idx]();
    const cleanup = entry.fn();
    effectCleanups[entry.idx] = typeof cleanup === 'function' ? cleanup : null;
    effectDeps[entry.idx] = entry.deps;
  }
}

const originalBridge = globalThis.electronAPI;
const tick = () => new Promise((done) => setImmediate(done));

const texts = loadTsModule(resolve(here, 'components', 'git-change-review-texts.ts'), {
  '../../i18n': { getRendererLocale: () => 'zh' },
});
const diff = loadTsModule(resolve(here, 'git-diff.ts'));
const Pane = loadTsModule(resolve(here, 'components', 'GitChangeReviewPane.tsx'), {
  react: ReactStub,
  'lucide-react': createLucideStub(createElement),
  '../../ui': createUiStub(createElement),
  '../git-diff': diff,
  '../git-hunk-parser': { parseGitDiffHunks: () => ({ hunkByHeaderLine: new Map(), hunks: [] }) },
  './GitHunkActionBar': { GitHunkActionBar: () => null },
  './git-change-review-texts': texts,
}).default;

// ① diff 解析：CRLF、hunk/meta/add/del/context、增删统计与空态。
{
  const payload = diff.isGitDiffPayload({
    path: 'src/a.ts',
    diff: 'diff --git a/src/a.ts b/src/a.ts\r\n--- a/src/a.ts\r\n+++ b/src/a.ts\r\n@@ -1 +1 @@\r\n-old\r\n+new\r\n same\r\n',
  });
  assert.ok(payload);
  const parsed = diff.parseGitDiff(payload);
  assert.deepEqual(parsed.lines.map((l) => l.kind), ['meta', 'meta', 'meta', 'hunk', 'del', 'add', 'context']);
  assert.equal(parsed.added, 1);
  assert.equal(parsed.removed, 1);
  assert.equal(parsed.truncated, false);
  assert.equal(parsed.empty, false);
  assert.deepEqual(diff.parseGitDiff(diff.isGitDiffPayload({ path: 'x', diff: '' })).lines, []);
  assert.equal(diff.isGitDiffPayload({ path: 'x' }), null, '坏字段必须降级为 null');
}

// ② 阈值：超过渲染上限或后端标 truncated，计算 omitted 不伪造 totalLines。
{
  const many = Array.from({ length: diff.GIT_DIFF_RENDER_LINE_LIMIT + 5 }, (_, i) => `+line-${i}`).join('\n');
  const parsed = diff.parseGitDiff({ path: 'x', diff: many, truncated: true, totalLines: 1800 });
  assert.equal(parsed.lines.length, diff.GIT_DIFF_RENDER_LINE_LIMIT);
  assert.equal(parsed.totalLines, 1800);
  assert.equal(parsed.omitted, 200, '1800 - 1600 = 200 行未展示');
  assert.equal(parsed.truncated, true);
  const localOnly = diff.parseGitDiff({ path: 'x', diff: many });
  assert.equal(localOnly.omitted, 5, '后端未给 totalLines 时按本地全量行数计省略');
}

// ③ 缺桥：typeof 守卫后显示明确降级，不发 IPC。
{
  resetComponent();
  delete globalThis.electronAPI;
  const tree = renderPane({ sessionId: 's1', path: 'src/a.ts', staged: true });
  commitEffects();
  assert.equal(byTestId(tree, 'git-change-review-degraded').length, 1);
  assert.match(textOf(tree), /升级桌面客户端/);
  assert.equal(byTestId(tree, 'git-change-review-loading').length, 0);
}

// ④ 路径变化取消：旧请求晚到时不得覆盖新 path 的结果。
{
  resetComponent();
  const pending = [];
  globalThis.electronAPI = {
    getWorkspaceGitDiff: (input) => new Promise((resolvePromise) => pending.push({ input, resolvePromise })),
  };
  const props = { sessionId: 's1', path: 'src/old.ts', onOpenFile() {} };
  renderPane(props);
  commitEffects();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].input.path, 'src/old.ts');

  // 同一组件实例换 path：旧 effect cleanup 必须让旧 promise 失效。
  const loadingTree = renderPane({ ...props, path: 'src/new.ts' });
  commitEffects();
  assert.equal(byTestId(loadingTree, 'git-change-review-loading')[0]?.props.role, 'status', '加载容器 role=status');
  assert.equal(byTestId(loadingTree, 'git-change-review-loading')[0]?.props['aria-busy'], 'true', '加载容器 aria-busy=true');
  assert.equal(pending.length, 2, '路径变化必须发起新请求');
  assert.equal(pending[1].input.path, 'src/new.ts');

  pending[0].resolvePromise({
    ok: true,
    data: { path: 'src/old.ts', diff: '@@ -1 +1 @@\n-old\n+new\n' },
  });
  await tick();
  assert.equal(hookStates[0], null, '旧请求晚到不得写回新 path 的 envelope');

  pending[1].resolvePromise({
    ok: true,
    data: { path: 'src/new.ts', diff: '@@ -1 +1 @@\n-old\n+new\n' },
  });
  await tick();
  const fresh = renderPane({ ...props, path: 'src/new.ts' });
  commitEffects();
  assert.equal(pending.length, 2, 'deps 未变不得重复发请求');
  assert.equal(byTestId(fresh, 'git-change-review-body').length, 1);
  assert.match(textOf(fresh), /\+new/);
}

// ⑤ 错误降级：ok:false 显示可读错误，不把 diff 正文渲染出来。
{
  resetComponent();
  globalThis.electronAPI = {
    getWorkspaceGitDiff: async () => ({ ok: false, error: 'denied' }),
  };
  const errProps = { sessionId: 's1', path: 'src/err.ts', staged: true };
  renderPane(errProps);
  commitEffects();
  await tick();
  const tree = renderPane(errProps);
  commitEffects();
  assert.equal(byTestId(tree, 'git-change-review-error').length, 1);
  assert.equal(byTestId(tree, 'git-change-review-error')[0].props.role, 'alert', '错误容器 role=alert');
  assert.equal(byTestId(tree, 'git-change-review-loading').length, 0, '错误态不残留 loading');
  assert.match(textOf(tree), /denied/);
  assert.equal(byTestId(tree, 'git-change-review-body').length, 0);
}

if (originalBridge === undefined) delete globalThis.electronAPI;
else globalThis.electronAPI = originalBridge;

console.log('git-diff selftest: all cases passed');

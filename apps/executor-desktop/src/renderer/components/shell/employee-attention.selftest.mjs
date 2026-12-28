/**
 * C1（Wave 22）：数字员工待办角标渲染层自检（裸 Node，无 DOM）。
 *
 * 覆盖：
 *  - 视图/角标解析：{ok,data} 包络与裸 view、total=null ⇒ null（隐藏，不显示 0）、非法形状；
 *  - 共享 store：首次挂载读一次 get()，onChanged 推送更新；null 推送把角标藏回；
 *  - rememberEmployeeAttentionSessions：把 {employeeName, sessionIds} 注入主进程本地目录；
 *  - ModeSwitch：employeeBadge=3 渲染角标；null / 0 / undefined 均不渲染；
 *  - 源码锚点：Sidebar 与 SessionRail 两个调用点都传 employeeBadge；
 *    ModeSwitch 的 employeeBadge 类型允许 null。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const rendererRoot = resolve(here, '..', '..');
const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));
const { renderToStaticMarkup } = await import('react-dom/server');
const { createUiStub, createLucideStub } = await import('../../local-agent/selftest-ui-stub.mjs');

function loadTsModule(file, deps) {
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
  new Function('require', 'module', 'exports', js)((id) => {
    if (Object.prototype.hasOwnProperty.call(deps, id)) return deps[id];
    throw new Error(`employee-attention selftest: 未注入依赖 ${id}`);
  }, mod, mod.exports);
  return mod.exports;
}

let cases = 0;
const failures = [];
async function check(name, fn) {
  cases += 1;
  try {
    await fn();
    console.log('  ✓ ' + name);
  } catch (err) {
    failures.push(name + ': ' + (err?.message ?? String(err)));
    console.error('  ✘ ' + name);
    console.error('    ' + (err?.message ?? String(err)));
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// ── 最小 hooks 运行时（只够驱动本 hook：useState + useEffect）───────────────
function createHookRuntime() {
  let slots = [];
  let cursor = 0;
  let queued = [];
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [
        slots[i],
        (next) => {
          slots[i] = typeof next === 'function' ? next(slots[i]) : next;
        },
      ];
    },
    useEffect(effect, deps) {
      const i = cursor++;
      const prev = slots[i];
      const changed =
        !prev ||
        !deps ||
        deps.length !== prev.deps.length ||
        deps.some((d, k) => d !== prev.deps[k]);
      if (!changed) return;
      if (prev && typeof prev.cleanup === 'function') prev.cleanup();
      const entry = { deps: deps || null, cleanup: null };
      slots[i] = entry;
      queued.push(() => {
        entry.cleanup = effect() ?? null;
      });
    },
  };
  return {
    react,
    render(hook) {
      cursor = 0;
      queued = [];
      const value = hook();
      for (const run of queued) run();
      return value;
    },
    reset() {
      slots = [];
      cursor = 0;
      queued = [];
    },
  };
}

// ── 假 preload 桥 ───────────────────────────────────────────────────────────
function installBridge(initial) {
  const calls = { get: 0, remember: [] };
  let pushed = null;
  let stopped = 0;
  const bridge = {
    get: async () => {
      calls.get += 1;
      return { ok: true, data: initial };
    },
    remember: async (input) => {
      calls.remember.push(input);
      return { ok: true, data: { remembered: input.sessionIds.length } };
    },
    onChanged: (cb) => {
      pushed = cb;
      return () => {
        stopped += 1;
      };
    },
  };
  globalThis.window = { electronAPI: { acfConsole: { employeeAttention: bridge } } };
  return {
    calls,
    push: (view) => pushed && pushed(view),
    stopped: () => stopped,
  };
}

const hooks = createHookRuntime();
const attn = loadTsModule(resolve(here, 'employee-attention.ts'), { react: hooks.react });

// ── ① 纯解析 ────────────────────────────────────────────────────────────────
await check('employeeAttentionBadgeOf：包络 / 裸 view / null total / 非法 → null', () => {
  assert.equal(attn.employeeAttentionBadgeOf({ ok: true, data: { total: 3, degraded: false } }), 3); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  assert.equal(attn.employeeAttentionBadgeOf({ total: 2, degraded: false }), 2); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  assert.equal(attn.employeeAttentionBadgeOf({ ok: true, data: { total: null, degraded: true } }), null); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  assert.equal(attn.employeeAttentionBadgeOf({ ok: true, data: { total: 0, degraded: false } }), 0); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  assert.equal(attn.employeeAttentionBadgeOf({ ok: false, error: 'x' }), null);
  assert.equal(attn.employeeAttentionBadgeOf({ total: -1 }), null);
  assert.equal(attn.employeeAttentionBadgeOf({ total: '3' }), null);
  assert.equal(attn.employeeAttentionBadgeOf(null), null);
  assert.equal(attn.employeeAttentionBadgeOf('x'), null);
});

await check('employeeAttentionViewOf：byKind / degraded 透传', () => {
  const view = attn.employeeAttentionViewOf({
    ok: true,
    data: { total: 4, byKind: { approval: 3, stalled: 1 }, degraded: true }, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  });
  assert.deepEqual(view, { total: 4, byKind: { approval: 3, stalled: 1 }, degraded: true }); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  const unknown = attn.employeeAttentionViewOf({ total: null, degraded: true }); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  assert.deepEqual(unknown, { total: null, byKind: { approval: null, stalled: null }, degraded: true }); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
});

// ── ② 共享 store：首次挂载 get 一次 + 推送更新 ─────────────────────────────
await check('hook：首次挂载读 get() 一次，推送更新角标；null 推送把角标藏回', async () => {
  attn.resetEmployeeAttentionStoreForTest();
  hooks.reset();
  const bridge = installBridge({ total: 3, byKind: { approval: 3, stalled: 0 }, degraded: false }); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  const first = hooks.render(() => attn.useEmployeeAttentionBadge());
  assert.equal(first, null, 'get 还没回来时是 null（不是 0）');
  await tick();
  await tick();
  assert.equal(bridge.calls.get, 1, '首次挂载只读一次 get');
  assert.equal(hooks.render(() => attn.useEmployeeAttentionBadge()), 3);

  bridge.push({ total: 5, byKind: { approval: 5, stalled: 0 }, degraded: false }); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  assert.equal(hooks.render(() => attn.useEmployeeAttentionBadge()), 5);

  bridge.push({ total: null, byKind: { approval: null, stalled: null }, degraded: true }); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  assert.equal(hooks.render(() => attn.useEmployeeAttentionBadge()), null, 'null 必须隐藏，不得显示 0');

  bridge.push({ ok: false, error: 'boom' });
  assert.equal(hooks.render(() => attn.useEmployeeAttentionBadge()), null, '非法包络保持 null');

  assert.equal(bridge.calls.get, 1, '重复 render 不再重读 get');
  attn.resetEmployeeAttentionStoreForTest();
});

await check('hook：桥缺失（旧 preload）→ 永远 null，不抛错', async () => {
  attn.resetEmployeeAttentionStoreForTest();
  hooks.reset();
  globalThis.window = { electronAPI: { acfConsole: {} } };
  assert.equal(hooks.render(() => attn.useEmployeeAttentionBadge()), null);
  await tick();
  assert.equal(hooks.render(() => attn.useEmployeeAttentionBadge()), null);
  attn.resetEmployeeAttentionStoreForTest();
});

await check('rememberEmployeeAttentionSessions：把员工名 + sessionIds 注入主进程目录', async () => {
  const bridge = installBridge({ total: 0, degraded: false }); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  attn.rememberEmployeeAttentionSessions('小王', ['s1', 's2', '', 's3']);
  assert.deepEqual(bridge.calls.remember, [{ employeeName: '小王', sessionIds: ['s1', 's2', 's3'] }]);
  attn.resetEmployeeAttentionStoreForTest();
});

// ── ③ ModeSwitch 角标渲染 ───────────────────────────────────────────────────
await check('ModeSwitch：employeeBadge=3 渲染；null / 0 / undefined 都不渲染', () => {
  const lt = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
  const ui = createUiStub(React.createElement);
  ui.Tooltip = ({ children }) => React.createElement(React.Fragment, null, children);
  ui.TooltipTrigger = ({ children }) => children;
  ui.TooltipContent = ({ children }) => React.createElement('span', null, children);
  const ModeSwitch = loadTsModule(resolve(here, 'ModeSwitch.tsx'), {
    react: { ...React, __esModule: true, default: React },
    'lucide-react': createLucideStub(React.createElement),
    '../../ui': ui,
    '../../local-agent/texts': { lt },
  }).default;

  const html = renderToStaticMarkup(
    React.createElement(ModeSwitch, { mode: 'executor', onSelect() {}, compact: false, employeeBadge: 3 }),
  );
  assert.ok(html.includes('data-testid="mode-switch-employee-badge"'), '有角标');
  assert.ok(html.includes('>3</span>'), '角标显示计数');

  for (const badge of [null, 0, undefined]) {
    const hidden = renderToStaticMarkup(
      React.createElement(ModeSwitch, { mode: 'executor', onSelect() {}, compact: false, employeeBadge: badge }),
    );
    assert.ok(!hidden.includes('mode-switch-employee-badge'), `employeeBadge=${badge} 必须隐藏（不得显示 0）`);
  }
});

// ── ④ 源码锚点：两个调用点都传了 employeeBadge ─────────────────────────────
await check('两个调用点（Sidebar / SessionRail）都传 employeeBadge 并读共享 hook', () => {
  const sidebar = readFileSync(resolve(here, 'Sidebar.tsx'), 'utf8');
  assert.ok(sidebar.includes("from './employee-attention'"), 'Sidebar 读共享 store');
  assert.ok(sidebar.includes('useEmployeeAttentionBadge()'), 'Sidebar 调 hook');
  assert.ok(sidebar.includes('employeeBadge={employeeBadge}'), 'Sidebar 给 ModeSwitch 传 employeeBadge');

  const rail = readFileSync(
    resolve(rendererRoot, 'local-agent', 'components', 'SessionRail.tsx'),
    'utf8',
  );
  assert.ok(rail.includes("from '../../components/shell/employee-attention'"), 'SessionRail 读共享 store');
  assert.ok(rail.includes('useEmployeeAttentionBadge()'), 'SessionRail 调 hook');
  assert.ok(rail.includes('employeeBadge={employeeBadge}'), 'SessionRail 给 ModeSwitch 传 employeeBadge');

  const modeSwitch = readFileSync(resolve(here, 'ModeSwitch.tsx'), 'utf8');
  assert.ok(modeSwitch.includes('employeeBadge?: number | null'), 'employeeBadge 类型允许 null');
});

if (failures.length) {
  console.error(`\n${failures.length}/${cases} 失败：`);
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log(`\nemployee-attention renderer selftest: ${cases} 项全部通过`);

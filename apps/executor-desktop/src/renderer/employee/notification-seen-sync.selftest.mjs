/**
 * C8（Wave 30）通知已读水位跨窗口同步 —— 渲染层 selftest（裸 Node，ts.transpileModule
 * 逐文件求值 + 假 hook harness，无 DOM）。
 *
 * 运行：node src/renderer/employee/notification-seen-sync.selftest.mjs
 *
 * 覆盖：
 *  ① 纯函数：主进程投影解析（读回 / 写回 / 广播三种形状、坏包 / 错员工 / 非 main 一律 null）、
 *     广播收敛门槛（revision 只进不退、串号丢弃）、来源标注（local 必须说「仅本机」）；
 *  ② 组件（桥可用）：读主进程投影 → 未读角标与逐条未读点同一份；「全部已读」走桥、
 *     不写 localStorage；广播把另一窗口的水位并进来；乱序广播被丢弃；
 *  ③ 组件（桥读失败 / 写失败）：退回本机 localStorage 并显式标注「仅本机」；
 *  ④ 组件（桥强制缺失 seenBridge:null）：只走本机、零桥调用、标注「仅本机」；
 *  ⑤ 静态护栏：已读真相源唯一（view 拥有 localStorage key 前缀、组件不另立前缀）、
 *     未读角标与列表读同一 `seen.keys`、组件不直连字面量 channel、main 侧两条
 *     请求 channel + 一条广播 channel 是字面量、存储模块不碰 electron。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { createLucideStub, createUiStub } from '../local-agent/selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`notification-seen-sync selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireShim, mod, mod.exports);
  return mod.exports;
}

const view = loadTsModule(resolve(here, 'notification-center-view.ts'), {
  '../i18n': { formatLocaleDateTime: (value) => new Date(value).toISOString() },
});

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

async function testAsync(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const EMP = 'emp-1';

/** 通知中心一行（对齐 employee-notification-feed 的 item 形状）。 */
function row(overrides = {}) {
  return {
    source: 'approval',
    key: 'approval:a1',
    sessionId: 's-1',
    employeeId: null,
    title: '整理会议纪要',
    label: 'bash',
    detail: '需要写文件权限',
    createdAt: '2026-12-25T09:00:00.000Z',
    ...overrides,
  };
}

function feed(overrides = {}) {
  return {
    items: [row()],
    sources: { approvals: 'ok', proactive: 'ok', counts: 'ok' },
    counts: { pendingApprovals: 1, degraded: false }, // mutation-residue-ok: 测试夹具：真实响应字段
    fetchedAt: '2026-12-25T12:00:00.000Z',
    ...overrides,
  };
}

/** 一份主进程投影（读回 / 广播共用）。 */
function projectionOf(keys, revision = 1, employeeId = EMP) {
  return {
    employeeId,
    keys,
    seenAt: null,
    updatedAt: '2026-12-26T02:00:00.000Z',
    revision,
    source: 'main',
  };
}

// ── ① 纯函数 ──────────────────────────────────────────────────────────────

function pureTests() {
  test('投影解析：读回 / 写回 / 裸广播三种形状都认，坏包一律 null（不冒充全未读）', () => {
    const projection = projectionOf(['approval:a1', 'approval:a1', 42, ''], 3);

    assert.deepEqual(
      view.notificationSeenProjectionOf({ ok: true, data: projection }, EMP),
      {
        employeeId: EMP,
        keys: ['approval:a1'],
        seenAt: null,
        updatedAt: '2026-12-26T02:00:00.000Z',
        revision: 3,
        source: 'main',
      },
      '读回形状；keys 走与 main 同口径的归一（去重丢非法项）',
    );
    assert.deepEqual(
      view.notificationSeenProjectionOf(projection, EMP).keys,
      ['approval:a1'],
      '裸投影（广播载荷）同解析',
    );
    assert.deepEqual(
      view.notificationSeenProjectionOf(
        { ok: true, data: { projection, added: 1, dropped: 0 } },
        EMP,
      ).keys,
      ['approval:a1'],
      '写回形状（data.projection）同解析',
    );

    assert.equal(view.notificationSeenProjectionOf({ ok: false, error: 'x' }), null, 'ok:false ⇒ 不可用');
    assert.equal(view.notificationSeenProjectionOf({ ok: true, data: { nope: 1 } }), null, '缺 keys');
    assert.equal(view.notificationSeenProjectionOf(projectionOf(['a'], 1, 'other'), EMP), null, '员工不符 ⇒ 丢弃（防串号）');
    assert.equal(view.notificationSeenProjectionOf({ ...projection, source: 'local' }), null, '只认 source=main');
    assert.equal(view.notificationSeenProjectionOf({ ...projection, employeeId: '' }), null, '空员工 id');
    assert.equal(view.notificationSeenProjectionOf(null), null);
    assert.equal(view.notificationSeenProjectionOf('nope'), null);

    const coerced = view.notificationSeenProjectionOf({
      ...projection,
      revision: 'x',
      seenAt: 'not-a-time',
      updatedAt: '2026-12-26T02:00:00.000Z',
    });
    assert.equal(coerced.revision, 0, 'revision 非数字 ⇒ 0');
    assert.equal(coerced.seenAt, null, '坏 ISO ⇒ null');

    const capped = view.notificationSeenProjectionOf(
      { ...projection, keys: Array.from({ length: 510 }, (_, i) => `k${i}`) },
    );
    assert.equal(capped.keys.length, 500, '与 main 同口径 500 上限');
    assert.equal(capped.keys[0], 'k10', '保留最近尾部');
  });

  test('广播载荷解析与收敛门槛：revision 只进不退，pending 期间直接接受', () => {
    const broadcast = view.notificationSeenChangedOf(projectionOf(['a'], 4));
    assert.equal(broadcast.revision, 4);

    const current = { source: 'main', revision: 4 };
    assert.equal(view.shouldApplyNotificationSeenProjection(EMP, current, broadcast), true, '同 revision 幂等接受');
    assert.equal(
      view.shouldApplyNotificationSeenProjection(EMP, current, projectionOf(['b'], 3)),
      false,
      '乱序（更早一次写）丢弃，水位不倒退',
    );
    assert.equal(
      view.shouldApplyNotificationSeenProjection(EMP, current, projectionOf(['b'], 5)),
      true,
    );
    assert.equal(
      view.shouldApplyNotificationSeenProjection(EMP, current, projectionOf(['b'], 5, 'emp-2')),
      false,
      '别的员工的广播不上身',
    );
    assert.equal(view.shouldApplyNotificationSeenProjection(EMP, current, null), false);
    assert.equal(
      view.shouldApplyNotificationSeenProjection(EMP, { source: 'pending', revision: 0 }, projectionOf(['z'], 1)),
      true,
      '还没取到水位时先到的广播照样接受',
    );
    assert.equal(
      view.shouldApplyNotificationSeenProjection('', current, projectionOf(['z'], 1)),
      false,
      '空员工 id 不接受',
    );
  });

  test('来源标注：local 必须明说「仅本机」，pending 不渲染（避免闪错来源）', () => {
    assert.match(view.notificationSeenSourceLabel('local'), /仅本机/);
    assert.match(view.notificationSeenSourceLabel('local'), /不会同步/);
    const mainLabel = view.notificationSeenSourceLabel('main');
    assert.ok(mainLabel.includes('主进程同步'));
    assert.ok(!mainLabel.includes('仅本机'), '主进程路径不得出现「仅本机」');
    assert.equal(view.notificationSeenSourceLabel('pending'), null);
  });

  test('空视图：keys 走归一，不影响「按员工分键」的既有语义', () => {
    assert.deepEqual(view.emptyNotificationSeenView('local'), { keys: [], source: 'local', revision: 0 });
    assert.deepEqual(view.emptyNotificationSeenView('main', ['a', 'a', 1]), {
      keys: ['a'],
      source: 'main',
      revision: 0,
    });
  });
}

// ── hook harness（与 notification-center.selftest.mjs 同源的最小实现）────────

function makeHookRunner() {
  const state = new Map();
  const memo = new Map();
  const effects = new Map();
  const cleanups = new Map();
  let cursor = 0;
  const pending = [];
  const changed = (prev, next) =>
    !prev ||
    !Array.isArray(next) ||
    next.length !== prev.length ||
    next.some((value, i) => !Object.is(value, prev[i]));
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [
        state.get(i),
        (value) => {
          state.set(i, typeof value === 'function' ? value(state.get(i)) : value);
        },
      ];
    },
    useRef(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, { current: init });
      return state.get(i);
    },
    useMemo(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn() });
      return memo.get(i).value;
    },
    useCallback(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn });
      return memo.get(i).value;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = effects.get(i);
      if (!changed(prev?.deps, deps)) return;
      effects.set(i, { deps });
      pending.push({ i, fn });
    },
  };
  return {
    hooks,
    render(fn) {
      cursor = 0;
      return fn();
    },
    flush() {
      const list = pending.splice(0);
      for (const { i, fn } of list) {
        const off = cleanups.get(i);
        if (typeof off === 'function') off();
        const next = fn();
        cleanups.set(i, typeof next === 'function' ? next : null);
      }
    },
  };
}

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return out;
  }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.props?.children !== undefined) walk(node.props.children, out);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node === 'object' && node.props) return textOf(node.props.children);
  return '';
}

/**
 * 每组组件用例一个**独立** hook runner：runner 的 state/effects 是模块级共享的，
 * 多组用例共用会把上一组的 view/seen 状态带进来（本文件刻意按组重建）。
 */
function loadCenter(runner) {
  const reactStub = {
    ...React,
    __esModule: true,
    default: React,
    useState: (...args) => runner.hooks.useState(...args),
    useEffect: (...args) => runner.hooks.useEffect(...args),
    useMemo: (...args) => runner.hooks.useMemo(...args),
    useCallback: (...args) => runner.hooks.useCallback(...args),
    useRef: (...args) => runner.hooks.useRef(...args),
  };
  const module = loadTsModule(resolve(here, 'EmployeeNotificationCenter.tsx'), {
    react: reactStub,
    'lucide-react': createLucideStub(React.createElement),
    '../ui': createUiStub(React.createElement),
    './shared': {
      InlineError: ({ message, onRetry }) =>
        message
          ? React.createElement('div', { 'data-testid': 'inline-error', onClick: onRetry }, message)
          : null,
    },
    './texts': { tEmployee: (key) => key },
    './notification-center-view': view,
  });
  return module.default;
}

function seenStorage(initial) {
  const map = new Map(initial);
  return {
    map,
    storage: {
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => map.set(key, value),
    },
  };
}

const settle = async () => {
  await new Promise((res) => setTimeout(res, 0));
  await new Promise((res) => setTimeout(res, 0));
};

const feedApi = {
  loadFeed: async () => ({
    ok: true,
    data: feed({
      items: [
        row({ key: 'approval:a1', sessionId: 's-9', title: '整理会议纪要' }),
        row({
          source: 'proactive',
          key: 'proactive:r1',
          sessionId: null,
          title: '任务失败',
          label: 'sent',
          createdAt: '2026-12-25T07:00:00.000Z',
        }),
      ],
    }),
  }),
};

/** 假桥：记录 get/set 入参，可回放广播；缺省返回值可逐用例覆盖。 */
function makeBridge(options = {}) {
  const calls = { get: [], set: [] };
  const listeners = [];
  const bridge = {
    get: async (input) => {
      calls.get.push(input);
      if (options.getThrows) throw new Error('bridge broken');
      return options.getResult ?? { ok: true, data: projectionOf(['approval:a1'], 2) };
    },
    set: async (input) => {
      calls.set.push(input);
      if (options.setThrows) throw new Error('bridge broken');
      if (options.setResult !== undefined) return options.setResult;
      return { ok: true, data: { projection: projectionOf(input.keys, 3), added: input.keys.length, dropped: 0 } };
    },
    subscribe: (listener) => {
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
  };
  return {
    bridge,
    calls,
    emit: (payload) => {
      for (const listener of [...listeners]) listener(payload);
    },
    listenerCount: () => listeners.length,
  };
}

function unreadLabel(tree) {
  const node = walk(tree).find((n) => n.props?.['data-testid'] === 'notification-unread');
  return node === undefined ? null : node.props['aria-label'];
}

function itemUnread(tree) {
  return walk(tree)
    .filter((n) => n.props?.['data-testid'] === 'notification-item')
    .map((n) => [n.props['data-kind'], n.props['data-unread']]);
}

function seenScopeText(tree) {
  const node = walk(tree).find((n) => n.props?.['data-testid'] === 'notification-seen-scope');
  return node === undefined ? null : textOf(node);
}

// ── ② 组件：桥可用 ─────────────────────────────────────────────────────────

async function bridgeAvailableTests() {
  const runner = makeHookRunner();
  const Center = loadCenter(runner);
  const storageBox = seenStorage();
  const { bridge, calls, emit, listenerCount } = makeBridge();
  const props = {
    employeeId: EMP,
    active: true,
    api: feedApi,
    storage: storageBox.storage,
    seenBridge: bridge,
  };
  const render = () => runner.render(() => Center({ ...props }));

  let tree = render();
  runner.flush();
  await settle();
  tree = render();
  runner.flush();
  await settle();
  tree = render();

  await testAsync('桥可用：读主进程投影 → 未读角标/逐条未读点同一份，且不写 localStorage', () => {
    assert.equal(calls.get.length, 1, '挂载时读一次主进程水位');
    assert.deepEqual(calls.get[0], { employeeId: EMP });
    assert.equal(listenerCount(), 1, '订阅了广播');
    assert.equal(unreadLabel(tree), '1 条未读', '主进程说 approval:a1 已读 ⇒ 只剩汇报未读');
    assert.deepEqual(itemUnread(tree), [
      ['approval', 'false'],
      ['proactive', 'true'],
    ]);
    assert.equal(seenScopeText(tree).includes('主进程同步'), true);
    const scope = walk(tree).find((n) => n.props?.['data-testid'] === 'notification-seen-scope');
    assert.equal(scope.props['data-seen-source'], 'main');
    assert.equal(storageBox.map.size, 0, '桥可用时不得再写 localStorage（不产生第二真相源）');
  });

  await testAsync('桥可用：全部已读走桥（带 employeeId+keys），未读清零，仍不写 localStorage', async () => {
    const button = walk(tree).find((n) => n.props?.['data-testid'] === 'notification-mark-all-read');
    assert.equal(button.props.disabled, false);
    assert.ok(!String(button.props.title).includes('仅记录在本机'), '主进程路径的标题不得说「仅本机」');
    button.props.onClick();
    tree = render();
    assert.deepEqual(seenKeysOf(tree), ['approval:a1', 'proactive:r1'], '乐观先更新本窗');
    await settle();
    tree = render();
    assert.equal(calls.set.length, 1);
    assert.deepEqual(calls.set[0], { employeeId: EMP, keys: ['approval:a1', 'proactive:r1'] });
    assert.equal(unreadLabel(tree), null, '未读角标消失');
    assert.deepEqual(itemUnread(tree), [
      ['approval', 'false'],
      ['proactive', 'false'],
    ]);
    assert.equal(storageBox.map.size, 0, '仍然不写本地');
    const after = walk(tree).find((n) => n.props?.['data-testid'] === 'notification-mark-all-read');
    assert.equal(after.props.disabled, true, '无未读后「全部已读」禁用');
  });

  await testAsync('广播：另一窗口写成功后本窗角标同步；乱序广播被丢弃（水位不倒退）', () => {
    emit({ ok: true, data: { projection: projectionOf(['proactive:r1'], 4) } });
    tree = render();
    assert.deepEqual(seenKeysOf(tree), ['proactive:r1'], '另一窗口把汇报标已读 ⇒ 本窗同步');
    assert.equal(unreadLabel(tree), '1 条未读', '审批重新变成未读（与另一窗口一致）');
    assert.equal(seenScopeText(tree).includes('主进程同步'), true);

    emit(projectionOf([], 1));
    tree = render();
    assert.deepEqual(seenKeysOf(tree), ['proactive:r1'], 'revision 更旧的广播不得把水位倒退');
    assert.equal(unreadLabel(tree), '1 条未读');
  });

  await testAsync('广播：坏载荷（缺 keys / 非 main）被忽略，界面不崩、水位不变', () => {
    emit({ ok: true, data: { nope: true } });
    emit({ ...projectionOf([], 9), source: 'local' });
    tree = render();
    assert.deepEqual(seenKeysOf(tree), ['proactive:r1']);
    assert.equal(unreadLabel(tree), '1 条未读');
  });
}

/** 从 tree 里反推当前已读 key 集合：全未读 ⇒ []，全已读 ⇒ 两条 key。 */
function seenKeysOf(tree) {
  const state = itemUnread(tree);
  const keys = [];
  for (const [kind, unread] of state) {
    if (unread !== 'false') continue;
    keys.push(kind === 'approval' ? 'approval:a1' : kind === 'proactive' ? 'proactive:r1' : kind);
  }
  return keys;
}

// ── ②b 组件：广播先到、读回后到（乱序）────────────────────────────────────

async function orderingTests() {
  const runner = makeHookRunner();
  const Center = loadCenter(runner);
  let resolveGet = null;
  const listeners = [];
  const bridge = {
    get: () =>
      new Promise((res) => {
        resolveGet = res;
      }),
    set: async (input) => ({
      ok: true,
      data: { projection: projectionOf(input.keys, 3), added: input.keys.length, dropped: 0 },
    }),
    subscribe: (listener) => {
      listeners.push(listener);
      return () => {};
    },
  };
  const props = { employeeId: EMP, active: true, api: feedApi, storage: seenStorage().storage, seenBridge: bridge };
  const render = () => runner.render(() => Center({ ...props }));

  let tree = render();
  runner.flush();
  await settle();
  tree = render();

  await testAsync('读回未返回前：不渲染来源标注（pending 不冒充任何来源）', () => {
    assert.equal(seenScopeText(tree), null, 'pending 期间不显示「仅本机」也不显示「主进程同步」');
    assert.equal(itemUnread(tree).length, 2);
  });

  await testAsync('广播先到 → 读回后到且更旧：慢读回不得把水位倒退', async () => {
    for (const listener of listeners) listener({ ok: true, data: { projection: projectionOf([], 5) } });
    tree = render();
    assert.equal(seenScopeText(tree).includes('主进程同步'), true, '广播把来源确定为 main');
    assert.equal(unreadLabel(tree), '2 条未读');

    resolveGet({ ok: true, data: projectionOf(['approval:a1'], 2) });
    await settle();
    tree = render();
    assert.deepEqual(itemUnread(tree), [
      ['approval', 'true'],
      ['proactive', 'true'],
    ], 'revision 2 的旧读回不得撤销 revision 5 的水位');
    assert.equal(seenScopeText(tree).includes('主进程同步'), true);
  });
}

// ── ③ 组件：桥读/写失败 → 本机 +「仅本机」标注 ───────────────────────────

async function bridgeDegradedTests() {
  const runner = makeHookRunner();
  const Center = loadCenter(runner);
  const storageBox = seenStorage();
  storageBox.map.set(view.notificationSeenStorageKey(EMP), JSON.stringify(['approval:a1']));
  const { bridge, calls } = makeBridge({
    getResult: { ok: false, error: 'seen store read failed', reason: 'read_failed' },
    setResult: { ok: false, error: 'seen store write failed', reason: 'write_failed' },
  });
  const props = {
    employeeId: EMP,
    active: true,
    api: feedApi,
    storage: storageBox.storage,
    seenBridge: bridge,
  };
  const render = () => runner.render(() => Center({ ...props }));

  let tree = render();
  runner.flush();
  await settle();
  tree = render();
  runner.flush();
  await settle();
  tree = render();

  await testAsync('桥读失败：退回本机 localStorage 水位，标注「仅本机」', () => {
    assert.equal(seenScopeText(tree).includes('仅本机'), true);
    const scope = walk(tree).find((n) => n.props?.['data-testid'] === 'notification-seen-scope');
    assert.equal(scope.props['data-seen-source'], 'local');
    assert.equal(unreadLabel(tree), '1 条未读', '本机水位里 approval:a1 已读 ⇒ 只剩汇报');
  });

  await testAsync('桥写失败：本窗仍标已读（乐观）但**落回本机**并标注「仅本机」', async () => {
    const button = walk(tree).find((n) => n.props?.['data-testid'] === 'notification-mark-all-read');
    button.props.onClick();
    tree = render();
    await settle();
    tree = render();
    assert.equal(calls.set.length, 1, '仍先尝试主进程');
    assert.equal(
      JSON.parse(storageBox.map.get(view.notificationSeenStorageKey(EMP))).join(','),
      'approval:a1,proactive:r1',
      '写失败 ⇒ 退回本机落盘',
    );
    assert.equal(unreadLabel(tree), null);
    assert.equal(seenScopeText(tree).includes('仅本机'), true);
    assert.ok(String(
      walk(tree).find((n) => n.props?.['data-testid'] === 'notification-mark-all-read').props.title,
    ).includes('仅记录在本机'));
  });
}

// ── ④ 组件：桥强制缺失 ───────────────────────────────────────────────────

async function bridgeMissingTests() {
  const runner = makeHookRunner();
  const Center = loadCenter(runner);
  const storageBox = seenStorage();
  const props = {
    employeeId: EMP,
    active: true,
    api: feedApi,
    storage: storageBox.storage,
    seenBridge: null,
  };
  const render = () => runner.render(() => Center({ ...props }));

  let tree = render();
  runner.flush();
  await settle();
  tree = render();

  await testAsync('桥缺失（seenBridge:null）：只走本机、零桥调用、标注「仅本机」', () => {
    assert.equal(seenScopeText(tree).includes('仅本机'), true);
    assert.equal(itemUnread(tree).length, 2);
    assert.equal(unreadLabel(tree), '2 条未读');
    const scope = walk(tree).find((n) => n.props?.['data-testid'] === 'notification-seen-scope');
    assert.equal(scope.props['data-seen-source'], 'local');
  });

  await testAsync('桥缺失：全部已读只写本机 localStorage（Wave 26 降级路径保留）', () => {
    walk(tree).find((n) => n.props?.['data-testid'] === 'notification-mark-all-read').props.onClick();
    tree = render();
    assert.deepEqual(
      JSON.parse(storageBox.map.get(view.notificationSeenStorageKey(EMP))),
      ['approval:a1', 'proactive:r1'],
    );
    assert.equal(unreadLabel(tree), null);
    assert.equal(seenScopeText(tree).includes('仅本机'), true);
  });
}

// ── ⑤ 静态护栏 ───────────────────────────────────────────────────────────

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function staticGuards() {
  test('静态：已读真相源唯一（未读角标与列表读同一 seen.keys，组件不另立 localStorage 前缀）', () => {
    const componentSrc = stripComments(readFileSync(resolve(here, 'EmployeeNotificationCenter.tsx'), 'utf8'));
    const viewSrc = stripComments(readFileSync(resolve(here, 'notification-center-view.ts'), 'utf8'));

    assert.ok(
      componentSrc.includes('unreadNotificationKeys(items, seen.keys)'),
      '逐条未读点读 seen.keys（同一份投影）',
    );
    assert.ok(
      componentSrc.includes('newNotificationCount(items, seen.keys)'),
      '未读角标读同一 seen.keys（两个入口不各算一份）',
    );
    assert.ok(
      !componentSrc.includes("'acf.employee.notifications.seen.'"),
      '组件不得再定义 localStorage 前缀（真相源归 view）',
    );
    assert.ok(
      viewSrc.includes("'acf.employee.notifications.seen.'"),
      '降级水位 key 仍由 view 的纯函数拥有（唯一命名处）',
    );
    assert.ok(
      componentSrc.includes('seenBridge'),
      '组件接受可注入的已读水位桥（selftest 能覆盖桥缺失路径）',
    );
    assert.ok(
      componentSrc.includes('writeNotificationSeenKeys(') && componentSrc.includes('readNotificationSeenKeys('),
      '桥缺失时仍走本机 localStorage（降级保留）',
    );
    assert.ok(
      componentSrc.includes('notificationSeenSourceLabel(seen.source)'),
      '来源标注由唯一投影驱动',
    );
    assert.ok(
      !componentSrc.includes('acfConsole:employeeNotificationSeenGet') &&
        !componentSrc.includes('acfConsole:employeeNotificationSeenChanged'),
      'channel 字面量只在主进程出现',
    );
    assert.ok(
      !componentSrc.includes('method:') && !componentSrc.includes('fetch('),
      '只读：组件不做网络请求',
    );
    assert.ok(
      viewSrc.includes('notificationSeenProjectionOf') && viewSrc.includes('notificationSeenChangedOf'),
      '主进程投影解析在 view 的纯函数里',
    );
    assert.ok(
      !viewSrc.includes('window') && !viewSrc.includes('electronAPI'),
      '纯函数不得碰 DOM / IPC',
    );
  });

  test('静态：main 侧两条请求 channel + 一条广播 channel 是字面量，存储模块不碰 electron', () => {
    const mainDir = resolve(here, '../../main/acf-console');
    const storeSrc = stripComments(readFileSync(resolve(mainDir, 'employee-notification-seen.ts'), 'utf8'));
    const ipcSrc = stripComments(readFileSync(resolve(mainDir, 'employee-notification-seen-ipc.ts'), 'utf8'));

    assert.ok(ipcSrc.includes("'acfConsole:employeeNotificationSeenGet'"), 'get channel 字面量');
    assert.ok(ipcSrc.includes("'acfConsole:employeeNotificationSeenSet'"), 'set channel 字面量');
    assert.ok(ipcSrc.includes("'acfConsole:employeeNotificationSeenChanged'"), '广播 channel 字面量');
    assert.ok(ipcSrc.includes('broadcastToAllWindows'), '写成功向所有窗口广播');
    assert.ok(ipcSrc.includes('safeBroadcast(result.data.projection)'), '只有写成功才广播投影');
    assert.ok(!ipcSrc.includes('fetch('), '不做网络请求');
    assert.ok(
      !storeSrc.includes("from 'electron'") && !storeSrc.includes('BrowserWindow'),
      '存储模块必须是纯逻辑（fs/路径可注入，selftest 不拉 electron）',
    );
    assert.ok(
      storeSrc.includes('EMPLOYEE_NOTIFICATION_SEEN_MAX = 500'),
      '与渲染层同口径的 500 上限',
    );
    assert.ok(storeSrc.includes('writeTextAtomic'), '原子写（临时文件 + rename）');
  });
}

async function main() {
  pureTests();
  await bridgeAvailableTests();
  await orderingTests();
  await bridgeDegradedTests();
  await bridgeMissingTests();
  staticGuards();
  console.log(`\nnotification-seen-sync.selftest: ${passed} cases passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

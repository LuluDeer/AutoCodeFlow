/**
 * C11（Wave 26）「我的设备」多设备只读视图自检（node 直接运行）。
 *
 * 覆盖：
 *  ① 纯函数逐值：多设备/在线/离线/孤立/吊销/未知、本机前缀唯一匹配 0/1/多、
 *     前缀过短、能力未知折叠、空数组/坏形状/坏行、排序、心跳相对短语、zh/en 文案对齐；
 *     能力 join（node.executorId → executors/mine）：命中填人话/未知折叠、空数组=empty、
 *     未匹配=missing、id 大小写与 trim、node 自带优先、executors 坏形状忽略；
 *     解释器池三态（缺键/null=missing、[]=empty、非空=list）、available 三值
 *     （false 显式不可用 / 缺键不读成不可用）、坏条目丢弃计数与去重、全坏落 missing；
 *     死信计数三态（0=zero、>0=pending、缺键/非数/负数=missing 不写 0）；
 *     冻结入参照常可读（纯函数不写业务状态）；
 *  ② loader 状态机：缺桥不崩（unavailable）、抛错与 ok:false（error）、坏信封（malformed）、
 *     本机状态失败不影响列表、executors/mine 并行且失败只降级能力列；
 *  ③ 组件护栏：active 门禁、只读（无写按钮/无写操作）、离线不误判在线、原始 key 保留。
 *
 * 与 node-capability.selftest.mjs 同款：用 TypeScript transpileModule 逐文件求值，
 * 不跑 tsc / vite。
 * ALLOW: 我的设备纯函数 / 组件 / loader 行为段共用同一份 fixture 与内存桥替身，拆分需先抽共享夹具，属独立测试重构任务。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { createLucideStub, createUiStub } from '../local-agent/selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function loadTsModule(file, deps = {}, jsx = false) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: jsx ? ts.JsxEmit.React : ts.JsxEmit.Preserve,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`my-devices selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const capabilityView = loadTsModule(resolve(here, 'node-capability-view.ts'));
const view = loadTsModule(resolve(here, 'my-devices-view.ts'), {
  './node-capability-view': capabilityView,
});
const {
  buildMyDevicesView,
  createMyDevicesTexts,
  MY_DEVICES_TEXTS,
  MY_DEVICES_STATUS_TONE,
  MIN_LOCAL_PREFIX_CHARS,
} = view;
const { CAPABILITY_LABEL_KEYS, NODE_CAPABILITY_TEXTS } = capabilityView;

// 用例先注册、末尾顺序执行：纯函数用例同步，loader/组件用例 async，全部 await。
const cases = [];
function test(name, fn) {
  cases.push({ name, fn });
}
let passed = 0;

// ── 固定夹具 ────────────────────────────────────────────────────────────────
const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const ID_C = '33333333-3333-4333-8333-333333333333';
const EXEC_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const EXEC_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PREFIX_B = ID_B.slice(0, 8);
const NOW = new Date('2026-12-25T12:00:00.000Z');
const NOW_MS = NOW.getTime();

function iso(offsetMs) {
  return new Date(NOW_MS + offsetMs).toISOString();
}

function row(overrides = {}) {
  return {
    id: ID_A,
    deviceFingerprint: 'fingerprint-must-not-leak',
    ownerUserId: 7,
    executorId: null,
    capabilityProfile: 'personal',
    assetOwnership: 'personal',
    status: 'online',
    resourceLimits: {},
    clientVersion: '1.12.4',
    lastHeartbeatAt: iso(-30_000),
    createdAt: iso(-86_400_000),
    updatedAt: iso(-30_000),
    ...overrides,
  };
}

function build(input = {}) {
  return buildMyDevicesView({ now: NOW, ...input });
}

// ── ① 纯函数：形状与空态 ─────────────────────────────────────────────────────
test('纯函数：nodes 缺失/坏形状返回 null（读取失败 ≠ 0 台设备）', () => {
  for (const nodes of [undefined, null, 'nope', 42, {}, { data: 'x' }, { data: null }, { data: {} }]) {
    assert.equal(buildMyDevicesView({ nodes, now: NOW }), null, `nodes=${JSON.stringify(nodes)}`);
  }
  assert.equal(buildMyDevicesView({ now: NOW }), null);
});

test('纯函数：空数组 → 空态视图（明确为空，不是不可用）', () => {
  const empty = build({ nodes: [] });
  assert.notEqual(empty, null);
  assert.equal(empty.state, 'empty');
  assert.deepEqual(empty.devices, []);
  assert.equal(empty.total, 0);
  assert.equal(empty.onlineCount, 0);
  assert.equal(empty.historicalCount, 0);
  assert.equal(empty.localDeviceId, null);
  assert.equal(empty.noticeKey, null);
  assert.equal(empty.generatedAt, NOW.toISOString());
});

test('纯函数：{data:[...]} 包络与裸数组等价；坏行丢弃、同 id 去重', () => {
  const rows = [
    null,
    'string-row',
    42,
    [],
    { id: '' },
    { id: '   ' },
    { id: 42 },
    row({ id: ID_A }),
    row({ id: ID_A.toUpperCase(), status: 'offline' }),
    row({ id: ID_B }),
  ];
  const bare = build({ nodes: rows });
  const wrapped = build({ nodes: { data: rows } });
  assert.equal(bare.state, 'ready');
  assert.equal(bare.total, 2, '坏行丢弃 + 同 id 去重');
  assert.deepEqual(
    bare.devices.map((d) => d.id),
    wrapped.devices.map((d) => d.id),
    '包络与裸数组排序一致',
  );
  assert.ok(bare.devices.some((d) => d.id === ID_A));
  assert.ok(bare.devices.some((d) => d.id === ID_B));
});

test('纯函数：只有坏行时按空态处理，不崩', () => {
  const bad = build({ nodes: [null, 'x', [], [[]], { id: '' }, { noId: true }] });
  assert.equal(bad.state, 'empty');
  assert.equal(bad.total, 0);
});

// ── ① 纯函数：状态 ──────────────────────────────────────────────────────────
test('纯函数：五种状态逐值，只有 online 为 online:true / success', () => {
  const expected = {
    online: { tone: 'success', online: true },
    offline: { tone: 'danger', online: false },
    orphaned: { tone: 'danger', online: false },
    revoked: { tone: 'danger', online: false },
  };
  for (const [token, want] of Object.entries(expected)) {
    const v = build({ nodes: [row({ status: token })] });
    const device = v.devices[0];
    assert.equal(device.status.token, token);
    assert.equal(device.status.tone, want.tone);
    assert.equal(device.status.online, want.online, `${token} online 标记`);
    assert.equal(device.status.labelKey, `nodeCapability.status.${token}`);
    assert.equal(device.status.hintKey, `nodeCapability.status.${token}.hint`);
  }
  for (const bad of [undefined, null, 'ONLINE', 'Online', '', 'weird']) {
    const v = build({ nodes: [row({ status: bad })] });
    const device = v.devices[0];
    assert.equal(device.status.token, 'unknown', `status=${String(bad)}`);
    assert.equal(device.status.online, false, '未知/非法状态不得当作在线');
    assert.equal(device.status.tone, 'neutral');
  }
  assert.deepEqual(MY_DEVICES_STATUS_TONE, {
    online: 'success',
    offline: 'danger',
    orphaned: 'danger',
    revoked: 'danger',
    unknown: 'neutral',
  });
});

test('纯函数：onlineCount 只数 online；历史行计入 historicalCount', () => {
  const v = build({
    localNodeId: PREFIX_B,
    nodes: [
      row({ id: ID_A, status: 'online' }),
      row({ id: ID_B, status: 'offline' }),
      row({ id: ID_C, status: 'revoked' }),
      row({ id: '44444444-4444-4444-8444-444444444444', status: 'orphaned' }),
    ],
  });
  assert.equal(v.total, 4);
  assert.equal(v.onlineCount, 1);
  assert.equal(v.historicalCount, 2);
  assert.equal(v.noticeKey, 'myDevices.notice.historical');
});

test('纯函数：capabilityProfile 人话化，缺失落 unknown', () => {
  const v = build({
    nodes: [
      row({ id: ID_A, capabilityProfile: 'personal' }),
      row({ id: ID_B, capabilityProfile: 'shared' }),
      row({ id: ID_C, capabilityProfile: 'weird' }),
    ],
  });
  const byId = new Map(v.devices.map((d) => [d.id, d]));
  assert.equal(byId.get(ID_A).profileToken, 'personal');
  assert.equal(byId.get(ID_B).profileToken, 'shared');
  assert.equal(byId.get(ID_C).profileToken, 'unknown');
  for (const device of v.devices) {
    assert.equal(device.profileLabelKey, `nodeCapability.profile.${device.profileToken}`);
    assert.equal(device.profileLabel, createMyDevicesTexts('zh')(device.profileLabelKey));
  }
});

// ── ① 纯函数：本机前缀匹配 ──────────────────────────────────────────────────
test('纯函数：本机前缀唯一命中才标 isLocal', () => {
  const v = build({
    localNodeId: PREFIX_B,
    nodes: [row({ id: ID_A }), row({ id: ID_B }), row({ id: ID_C })],
  });
  assert.equal(v.localDeviceId, ID_B);
  assert.equal(v.localNodePrefix, PREFIX_B);
  assert.equal(v.noticeKey, null);
  assert.deepEqual(
    v.devices.filter((d) => d.isLocal).map((d) => d.id),
    [ID_B],
  );
  const local = v.devices.find((d) => d.isLocal);
  assert.equal(local.labelKey, 'myDevices.label.local');
  assert.equal(local.label, MY_DEVICES_TEXTS.zh['myDevices.label.local']);
});

test('纯函数：完整 id 也按前缀匹配（大小写不敏感、已 trim）', () => {
  const v = build({
    localNodeId: `  ${ID_B.toUpperCase()}  `,
    nodes: [row({ id: ID_A }), row({ id: ID_B })],
  });
  assert.equal(v.localDeviceId, ID_B);
  assert.equal(v.localNodePrefix, ID_B.toLowerCase());
  assert.equal(v.devices.find((d) => d.isLocal).id, ID_B);
});

test('纯函数：0 命中不标本机（不猜首行）', () => {
  const v = build({
    localNodeId: 'ffffffff',
    nodes: [row({ id: ID_A }), row({ id: ID_B })],
  });
  assert.equal(v.localDeviceId, null);
  assert.equal(v.devices.filter((d) => d.isLocal).length, 0);
  assert.equal(v.noticeKey, 'myDevices.notice.localUnmatched');
  assert.ok(v.devices.every((d) => d.labelKey === 'myDevices.label.other'));
});

test('纯函数：多命中（前缀歧义）不标本机', () => {
  const v = build({
    localNodeId: 'abababab',
    nodes: [row({ id: 'abababab-1111-4111-8111-111111111111' }), row({ id: 'abababab-2222-4222-8222-222222222222' })],
  });
  assert.equal(v.localDeviceId, null);
  assert.equal(v.devices.filter((d) => d.isLocal).length, 0);
  assert.equal(v.noticeKey, 'myDevices.notice.localAmbiguous');
});

test('纯函数：前缀过短/缺失分别给说明 key', () => {
  const short = 'a'.repeat(MIN_LOCAL_PREFIX_CHARS - 1);
  const tooShort = build({ localNodeId: short, nodes: [row({ id: `${short}-1111-4111-8111-111111111111` })] });
  assert.equal(tooShort.localDeviceId, null);
  assert.equal(tooShort.noticeKey, 'myDevices.notice.prefixTooShort');
  assert.equal(tooShort.localNodePrefix, short);

  for (const missing of [undefined, null, '', '   ', 42, {}]) {
    const v = build({ localNodeId: missing, nodes: [row({ id: ID_A })] });
    assert.equal(v.localDeviceId, null, `localNodeId=${String(missing)}`);
    assert.equal(v.noticeKey, 'myDevices.notice.localMissing');
    assert.equal(v.localNodePrefix, null);
  }
  assert.equal(MIN_LOCAL_PREFIX_CHARS, 8);
});

test('纯函数：空列表不再追溯本机/历史说明（无设备可标）', () => {
  const v = build({ localNodeId: PREFIX_B, nodes: [] });
  assert.equal(v.state, 'empty');
  assert.equal(v.noticeKey, null);
  assert.equal(v.localDeviceId, null);
});

// ── ① 纯函数：能力 ──────────────────────────────────────────────────────────
test('纯函数：能力无数据落 missing（不是 0 项），capabilityCount 为 null', () => {
  for (const capabilities of [undefined, null, 'execute', 42, [null, 42, '', '   ']]) {
    const v = build({ nodes: [row({ capabilities })] });
    const device = v.devices[0];
    assert.equal(device.capabilities.snapshot, 'missing', `capabilities=${JSON.stringify(capabilities)}`);
    assert.equal(device.capabilityCount, null, '无数据不得写成 0');
    assert.deepEqual(device.capabilities.known, []);
    assert.deepEqual(device.capabilities.rawKeys, []);
    assert.equal(device.capabilities.unknownCount, 0);
  }
});

test('纯函数：明确上报为空 → empty，capabilityCount 为 0', () => {
  const v = build({ nodes: [row({ capabilities: [] })] });
  const device = v.devices[0];
  assert.equal(device.capabilities.snapshot, 'empty');
  assert.equal(device.capabilityCount, 0);
  assert.deepEqual(device.capabilities.rawKeys, []);
});

test('纯函数：能力键人话化 + 未知折叠 + 原始键保留', () => {
  const v = build({
    nodes: [row({ capabilities: ['execute', 'sandbox:bwrap', 'mystery:one', 'mystery:two', 'execute', ' execute '] })],
  });
  const caps = v.devices[0].capabilities;
  assert.equal(caps.snapshot, 'ready');
  assert.deepEqual(caps.rawKeys, ['execute', 'sandbox:bwrap', 'mystery:one', 'mystery:two'], '去重且 trim');
  assert.equal(v.devices[0].capabilityCount, 4);
  assert.equal(caps.unknownCount, 2);
  const recognized = caps.known.filter((item) => item.recognized);
  assert.deepEqual(recognized.map((item) => item.key), ['execute', 'sandbox:bwrap']);
  assert.equal(recognized[0].labelKey, CAPABILITY_LABEL_KEYS.execute);
  assert.equal(recognized[1].labelKey, CAPABILITY_LABEL_KEYS['sandbox:bwrap']);
  const folded = caps.known.at(-1);
  assert.equal(folded.recognized, false, '未知键折叠为最后一项');
  assert.equal(folded.count, 2);
  assert.equal(folded.labelKey, 'nodeCapability.capability.unknown');
  assert.equal(caps.known.length, 3);
});

test('纯函数：resourceLimits.capabilities 作为兼容来源被读取', () => {
  const v = build({ nodes: [row({ resourceLimits: { capabilities: ['shell'] } })] });
  assert.equal(v.devices[0].capabilities.snapshot, 'ready');
  assert.deepEqual(v.devices[0].capabilities.rawKeys, ['shell']);
  const direct = build({ nodes: [row({ capabilities: ['python'], resourceLimits: { capabilities: ['shell'] } })] });
  assert.deepEqual(direct.devices[0].capabilities.rawKeys, ['python'], 'capabilities 优先');
});

test('纯函数：全部键未收录时 known 只有一条折叠项，snapshot 仍为 ready', () => {
  const v = build({ nodes: [row({ capabilities: ['zzz:1', 'zzz:2', 'zzz:3'] })] });
  const caps = v.devices[0].capabilities;
  assert.equal(caps.snapshot, 'ready');
  assert.equal(caps.known.length, 1);
  assert.equal(caps.known[0].count, 3);
  assert.equal(caps.unknownCount, 3);
  assert.equal(v.devices[0].capabilityCount, 3);
});

// ── ① 纯函数：能力 join（node.executorId → executors/mine） ──────────────────
test('纯函数：executor 能力 join —— 人话标签 + 未知折叠 + 原始键', () => {
  const v = build({
    nodes: [row({ id: ID_A, executorId: EXEC_A })],
    executors: [
      { id: EXEC_A, name: '公司台式', capabilities: ['execute', 'sandbox:bwrap', 'mystery:op'] },
    ],
  });
  const device = v.devices[0];
  assert.equal(device.capabilitiesSource, 'executor');
  assert.equal(device.capabilities.snapshot, 'ready');
  assert.deepEqual(device.capabilities.rawKeys, ['execute', 'sandbox:bwrap', 'mystery:op']);
  assert.equal(device.capabilityCount, 3);
  assert.equal(device.capabilities.unknownCount, 1);
  const recognized = device.capabilities.known.filter((item) => item.recognized);
  assert.deepEqual(recognized.map((item) => item.key), ['execute', 'sandbox:bwrap']);
  assert.equal(recognized[0].labelKey, CAPABILITY_LABEL_KEYS.execute);
  assert.equal(recognized[1].labelKey, CAPABILITY_LABEL_KEYS['sandbox:bwrap']);
  const folded = device.capabilities.known.at(-1);
  assert.equal(folded.recognized, false);
  assert.equal(folded.count, 1);
  assert.equal(folded.labelKey, 'nodeCapability.capability.unknown');
});

test('纯函数：executor 明确上报空数组 → empty（不是 missing）', () => {
  const v = build({
    nodes: [row({ executorId: EXEC_A })],
    executors: [{ id: EXEC_A, capabilities: [] }],
  });
  const device = v.devices[0];
  assert.equal(device.capabilitiesSource, 'executor');
  assert.equal(device.capabilities.snapshot, 'empty');
  assert.equal(device.capabilityCount, 0);
  assert.deepEqual(device.capabilities.rawKeys, []);
});

test('纯函数：未匹配 executor → missing/来源 none（仍写「未回传」）', () => {
  for (const extra of [
    {},
    { executors: [] },
    { executors: [{ id: EXEC_B, capabilities: ['execute'] }] },
    { executors: { data: [{ id: EXEC_B, capabilities: ['execute'] }] } },
  ]) {
    const v = build({ nodes: [row({ id: ID_A, executorId: EXEC_A })], ...extra });
    const device = v.devices[0];
    assert.equal(device.capabilitiesSource, 'none', JSON.stringify(extra));
    assert.equal(device.capabilities.snapshot, 'missing');
    assert.equal(device.capabilityCount, null);
  }
  // node 行没有 executorId：不去猜第一行执行器（不按顺序配）。
  const noRef = build({
    nodes: [row({ executorId: null })],
    executors: [{ id: EXEC_A, capabilities: ['execute'] }],
  });
  assert.equal(noRef.devices[0].capabilitiesSource, 'none');
  assert.equal(noRef.devices[0].capabilities.snapshot, 'missing');
});

test('纯函数：executorId 匹配大小写不敏感、已 trim（双向）', () => {
  const upper = build({
    nodes: [row({ executorId: `  ${EXEC_A.toUpperCase()}  ` })],
    executors: [{ id: EXEC_A, capabilities: ['execute'] }],
  });
  assert.equal(upper.devices[0].capabilitiesSource, 'executor');
  assert.deepEqual(upper.devices[0].capabilities.rawKeys, ['execute']);

  const lower = build({
    nodes: [row({ executorId: EXEC_A })],
    executors: [{ id: ` ${EXEC_A.toUpperCase()} `, capabilities: ['python'] }],
  });
  assert.equal(lower.devices[0].capabilitiesSource, 'executor');
  assert.deepEqual(lower.devices[0].capabilities.rawKeys, ['python']);
});

test('纯函数：node 自带 capabilities / resourceLimits.capabilities 优先于 executor', () => {
  const direct = build({
    nodes: [row({ executorId: EXEC_A, capabilities: ['python'] })],
    executors: [{ id: EXEC_A, capabilities: ['execute'] }],
  });
  assert.equal(direct.devices[0].capabilitiesSource, 'node');
  assert.deepEqual(direct.devices[0].capabilities.rawKeys, ['python']);

  const viaLimits = build({
    nodes: [row({ executorId: EXEC_A, resourceLimits: { capabilities: ['shell'] } })],
    executors: [{ id: EXEC_A, capabilities: ['execute'] }],
  });
  assert.equal(viaLimits.devices[0].capabilitiesSource, 'node');
  assert.deepEqual(viaLimits.devices[0].capabilities.rawKeys, ['shell']);

  // 节点行「明确为空」也是节点说了话，不得被 executor 覆盖。
  const explicitEmpty = build({
    nodes: [row({ executorId: EXEC_A, capabilities: [] })],
    executors: [{ id: EXEC_A, capabilities: ['execute'] }],
  });
  assert.equal(explicitEmpty.devices[0].capabilitiesSource, 'node');
  assert.equal(explicitEmpty.devices[0].capabilities.snapshot, 'empty');
});

test('纯函数：executors 坏形状忽略（不崩、不伪造能力）', () => {
  for (const executors of [
    undefined,
    null,
    'nope',
    42,
    {},
    { data: 'x' },
    { data: null },
    [],
    [null, 'x', 42, { id: '' }, { id: '   ' }, { id: 42 }],
    [{ id: EXEC_A }],
    [{ id: EXEC_A, capabilities: null }],
    [{ id: EXEC_A, capabilities: 'execute' }],
  ]) {
    const v = build({ nodes: [row({ id: ID_A, executorId: EXEC_A })], executors });
    const device = v.devices[0];
    assert.equal(device.capabilitiesSource, 'none', `executors=${JSON.stringify(executors)}`);
    assert.equal(device.capabilities.snapshot, 'missing', `executors=${JSON.stringify(executors)}`);
    assert.equal(device.capabilityCount, null);
    assert.deepEqual(device.capabilities.rawKeys, []);
  }
  // 数组里全是无效键：来源是 executor，但仍是「没有数据」（不是 0 项能力）。
  const unusable = build({
    nodes: [row({ executorId: EXEC_A })],
    executors: [{ id: EXEC_A, capabilities: [null, 42, '', '   '] }],
  });
  assert.equal(unusable.devices[0].capabilitiesSource, 'executor');
  assert.equal(unusable.devices[0].capabilities.snapshot, 'missing');
  assert.equal(unusable.devices[0].capabilityCount, null);
});

test('纯函数：executors 裸数组与 {data:[...]} 包络等价；坏行丢弃、同 id 只认首行', () => {
  const executorRow = { id: EXEC_A, capabilities: ['execute'] };
  const bare = build({ nodes: [row({ executorId: EXEC_A })], executors: [executorRow] });
  const wrapped = build({
    nodes: [row({ executorId: EXEC_A })],
    executors: { data: [null, 'x', executorRow] },
  });
  assert.deepEqual(wrapped.devices[0].capabilities.rawKeys, bare.devices[0].capabilities.rawKeys);
  assert.equal(wrapped.devices[0].capabilitiesSource, 'executor');

  const dupes = build({
    nodes: [row({ executorId: EXEC_A })],
    executors: [
      { id: EXEC_A, capabilities: ['execute'] },
      { id: EXEC_A.toUpperCase(), capabilities: ['python'] },
    ],
  });
  assert.deepEqual(dupes.devices[0].capabilities.rawKeys, ['execute'], '同 id 只认首行');
});

// ── ① 纯函数：解释器池三态（C11） ───────────────────────────────────────────
test('纯函数：解释器池三态 —— 缺键/null=missing（不是空池）、[]=empty、非空=list', () => {
  for (const executors of [
    undefined,
    null,
    [],
    { data: [] },
    [{ id: EXEC_A }],
    [{ id: EXEC_A, interpreters: null }],
    [{ id: EXEC_A, interpreters: 'nope' }],
    [{ id: EXEC_A, interpreters: {} }],
    [{ id: EXEC_A, interpreters: [null, 42, '', 'x', { nope: 1 }] }],
  ]) {
    const v = build({ nodes: [row({ executorId: EXEC_A })], executors });
    const pool = v.devices[0].interpreters;
    assert.equal(pool.snapshot, 'missing', `executors=${JSON.stringify(executors)}`);
    assert.deepEqual(pool.items, []);
    assert.equal(pool.total, 0);
    assert.equal(pool.unavailableCount, 0);
  }

  // 节点没引用执行器：不猜第一行（死信与解释器都不许"配"过来）。
  const noRef = build({
    nodes: [row({ executorId: null })],
    executors: [{ id: EXEC_A, interpreters: [{ version: '3.12.4' }] }],
  });
  assert.equal(noRef.devices[0].interpreters.snapshot, 'missing');

  // 执行器 id 匹配大小写不敏感、已 trim（与能力 join 同一份索引）。
  const spaced = build({
    nodes: [row({ executorId: `  ${EXEC_A.toUpperCase()}  ` })],
    executors: [{ id: EXEC_A, interpreters: [{ version: '3.12.4' }] }],
  });
  assert.equal(spaced.devices[0].interpreters.snapshot, 'list');

  const empty = build({
    nodes: [row({ executorId: EXEC_A })],
    executors: [{ id: EXEC_A, interpreters: [] }],
  });
  assert.equal(empty.devices[0].interpreters.snapshot, 'empty', '[] 是明确空池，不是"没有数据"');
  assert.deepEqual(empty.devices[0].interpreters.items, []);
  assert.equal(empty.devices[0].interpreters.total, 0);

  const list = build({
    nodes: [row({ executorId: EXEC_A })],
    executors: [{ id: EXEC_A, interpreters: [{ version: '3.12.4' }] }],
  });
  assert.equal(list.devices[0].interpreters.snapshot, 'list');
  assert.equal(list.devices[0].interpreters.total, 1);
  assert.equal(list.devices[0].interpreters.items[0].version, '3.12.4');
});

test('纯函数：解释器 available 三值 —— false 显式不可用，缺键/非布尔不读成不可用', () => {
  const v = build({
    nodes: [row({ executorId: EXEC_A })],
    executors: [
      {
        id: EXEC_A,
        interpreters: [
          { version: '3.12.4', path: '/pool/cpython-3.12.4/bin/python3', available: true },
          { version: '3.11.9', available: false },
          { version: '3.10.13' },
          { version: '3.9.18', available: 'false' },
        ],
      },
    ],
  });
  const pool = v.devices[0].interpreters;
  assert.equal(pool.snapshot, 'list');
  assert.equal(pool.total, 4);
  assert.equal(pool.unavailableCount, 1, '只数显式 available:false');
  const byVersion = new Map(pool.items.map((item) => [item.version, item]));
  assert.equal(byVersion.get('3.12.4').available, true);
  assert.equal(byVersion.get('3.12.4').path, '/pool/cpython-3.12.4/bin/python3');
  assert.equal(byVersion.get('3.11.9').available, false);
  assert.equal(byVersion.get('3.11.9').path, null, '路径未上报必须是 null，不编造');
  assert.equal(byVersion.get('3.10.13').available, null, '缺键不得读成不可用');
  assert.equal(byVersion.get('3.9.18').available, null, '非布尔同样不猜');
});

test('纯函数：解释器坏条目丢弃计数、重复项去重、全坏落 missing（不伪装空池）', () => {
  const v = build({
    nodes: [row({ executorId: EXEC_A })],
    executors: [
      {
        id: EXEC_A,
        interpreters: [
          { version: ' 3.12.4 ' },
          { version: '3.12.4' },
          { version: '3.12.4', path: '/a' },
          null,
          42,
          'x',
          {},
          { version: '' },
          { version: '   ' },
          { version: 3.12 },
          [1],
        ],
      },
    ],
  });
  const pool = v.devices[0].interpreters;
  assert.equal(pool.snapshot, 'list');
  assert.equal(pool.total, 2, '同 version+path 只留首条，不同 path 是不同条目');
  assert.deepEqual(pool.items.map((item) => item.version), ['3.12.4', '3.12.4']);
  assert.deepEqual(pool.items.map((item) => item.path), [null, '/a']);
  assert.equal(pool.droppedCount, 8, '坏条目（非对象 / 无版本 / 版本非字符串）逐条计数');

  const allBad = build({
    nodes: [row({ executorId: EXEC_A })],
    executors: [{ id: EXEC_A, interpreters: [null, {}, { version: 42 }] }],
  });
  assert.equal(allBad.devices[0].interpreters.snapshot, 'missing', '有数据但读不懂 ≠ 空池');
  assert.equal(allBad.devices[0].interpreters.droppedCount, 3);
});

// ── ① 纯函数：死信计数三态（C13） ───────────────────────────────────────────
test('纯函数：死信计数三态 —— 0=zero、>0=pending、缺键/非法=missing（不写 0）', () => {
  const matrix = [
    [undefined, 'missing', null],
    [null, 'missing', null],
    ['3', 'missing', null],
    [-1, 'missing', null],
    [Number.NaN, 'missing', null],
    [Number.POSITIVE_INFINITY, 'missing', null],
    [0, 'zero', 0],
    [7, 'pending', 7],
    [3.9, 'pending', 3],
  ];
  for (const [value, snapshot, count] of matrix) {
    const executors = value === undefined ? [{ id: EXEC_A }] : [{ id: EXEC_A, deadLetterCount: value }];
    const v = build({ nodes: [row({ executorId: EXEC_A })], executors });
    const letters = v.devices[0].deadLetters;
    assert.equal(letters.snapshot, snapshot, `deadLetterCount=${String(value)}`);
    assert.equal(letters.count, count, `deadLetterCount=${String(value)}`);
  }

  // 节点没引用执行器 / 坏形状：一律未上报，绝不当成 0 条。
  for (const executors of [undefined, null, [], { data: [] }, 'nope', [{ deadLetterCount: 5 }]]) {
    const v = build({ nodes: [row({ executorId: EXEC_A })], executors });
    assert.equal(v.devices[0].deadLetters.snapshot, 'missing', `executors=${JSON.stringify(executors)}`);
    assert.equal(v.devices[0].deadLetters.count, null);
  }
});

test('纯函数：不修改入参（冻结的 node / executor 行照常可读）', () => {
  const executors = Object.freeze([
    Object.freeze({
      id: EXEC_A,
      capabilities: Object.freeze(['execute']),
      interpreters: Object.freeze([Object.freeze({ version: '3.12.4', available: false })]),
      deadLetterCount: 2,
    }),
  ]);
  const nodes = Object.freeze([Object.freeze(row({ executorId: EXEC_A }))]);
  const v = buildMyDevicesView({ nodes, executors, now: NOW });
  const device = v.devices[0];
  assert.equal(device.capabilitiesSource, 'executor');
  assert.equal(device.interpreters.snapshot, 'list');
  assert.equal(device.interpreters.unavailableCount, 1);
  assert.equal(device.deadLetters.count, 2);
});

test('纯函数：解释器/死信词条 zh/en 齐备，三态文案互不相同', () => {
  const keys = [
    'myDevices.col.interpreters',
    'myDevices.col.deadLetter',
    'myDevices.interpreters.count',
    'myDevices.interpreters.countWithUnavailable',
    'myDevices.interpreters.empty',
    'myDevices.interpreters.missing',
    'myDevices.interpreters.unavailable',
    'myDevices.interpreters.unavailableHint',
    'myDevices.interpreters.pathUnknown',
    'myDevices.interpreters.more',
    'myDevices.interpreters.dropped',
    'myDevices.deadLetter.pendingLocal',
    'myDevices.deadLetter.pending',
    'myDevices.deadLetter.zero',
    'myDevices.deadLetter.missing',
    'myDevices.deadLetter.hint',
  ];
  for (const locale of ['zh', 'en']) {
    for (const key of keys) {
      assert.ok(key in MY_DEVICES_TEXTS[locale], `${locale} 缺词条 ${key}`);
      assert.notEqual(MY_DEVICES_TEXTS[locale][key].trim(), '', `${locale} ${key} 为空`);
    }
    const three = [
      MY_DEVICES_TEXTS[locale]['myDevices.interpreters.missing'],
      MY_DEVICES_TEXTS[locale]['myDevices.interpreters.empty'],
      MY_DEVICES_TEXTS[locale]['myDevices.interpreters.count'],
    ];
    assert.equal(new Set(three).size, 3, '未上报 / 空池 / 清单 三态文案必须互不相同');
    const deadThree = [
      MY_DEVICES_TEXTS[locale]['myDevices.deadLetter.missing'],
      MY_DEVICES_TEXTS[locale]['myDevices.deadLetter.zero'],
      MY_DEVICES_TEXTS[locale]['myDevices.deadLetter.pendingLocal'],
    ];
    assert.equal(new Set(deadThree).size, 3, '未上报 / 0 条 / 有积压 三态文案必须互不相同');
  }
});

// ── ① 纯函数：心跳 ──────────────────────────────────────────────────────────
test('纯函数：最近心跳相对短语逐档（无负数）', () => {
  const cases = [
    { at: iso(-30_000), key: 'myDevices.heartbeat.justNow', count: null },
    { at: iso(30_000), key: 'myDevices.heartbeat.justNow', count: null },
    { at: iso(-5 * 60_000), key: 'myDevices.heartbeat.minutes', count: 5 },
    { at: iso(-3 * 3_600_000), key: 'myDevices.heartbeat.hours', count: 3 },
    { at: iso(-2 * 86_400_000), key: 'myDevices.heartbeat.days', count: 2 },
    { at: iso(-30 * 86_400_000), key: 'myDevices.heartbeat.absolute', count: null },
  ];
  for (const { at, key, count } of cases) {
    const device = build({ nodes: [row({ lastHeartbeatAt: at })] }).devices[0];
    assert.equal(device.lastHeartbeatKey, key, `at=${at}`);
    assert.equal(device.lastHeartbeatCount, count, `at=${at}`);
    assert.equal(device.lastHeartbeatAt, at);
    if (key === 'myDevices.heartbeat.absolute') {
      assert.equal(device.lastHeartbeatLabel, at.slice(0, 10), '绝对值落 YYYY-MM-DD');
    } else {
      assert.ok(!device.lastHeartbeatLabel.includes('-'), `不得出现负数：${device.lastHeartbeatLabel}`);
    }
  }
  const absolute = build({ nodes: [row({ lastHeartbeatAt: iso(-30 * 86_400_000) })] }).devices[0];
  assert.equal(absolute.lastHeartbeatLabel, '2026-11-25');
});

test('纯函数：从未上报 ≠ 时间不可解析（两条不同说明）', () => {
  for (const at of [null, undefined, '', '   ']) {
    const device = build({ nodes: [row({ lastHeartbeatAt: at })] }).devices[0];
    assert.equal(device.lastHeartbeatAt, null, `at=${String(at)}`);
    assert.equal(device.lastHeartbeatKey, 'myDevices.heartbeat.never');
    assert.equal(device.lastHeartbeatLabel, '从未上报');
  }
  for (const at of ['not-a-date', '2026-13-45T99:99:99Z']) {
    const device = build({ nodes: [row({ lastHeartbeatAt: at })] }).devices[0];
    assert.equal(device.lastHeartbeatKey, 'myDevices.heartbeat.unknown', `at=${at}`);
    assert.equal(device.lastHeartbeatAt, at, '原始值保留供排障');
    assert.notEqual(device.lastHeartbeatLabel, '从未上报');
  }
});

test('纯函数：now 非法/缺失时用当前时间且不崩', () => {
  for (const now of [undefined, null, 'nonsense', Number.NaN, {}]) {
    const v = buildMyDevicesView({ nodes: [row({ lastHeartbeatAt: iso(-60_000) })], now });
    assert.notEqual(v, null);
    assert.ok(Number.isFinite(Date.parse(v.generatedAt)), `now=${String(now)}`);
  }
  const numeric = buildMyDevicesView({ nodes: [row()], now: NOW_MS });
  assert.equal(numeric.generatedAt, NOW.toISOString());
  const isoString = buildMyDevicesView({ nodes: [row()], now: NOW.toISOString() });
  assert.equal(isoString.generatedAt, NOW.toISOString());
});

// ── ① 纯函数：排序 ──────────────────────────────────────────────────────────
test('纯函数：排序 = 在线优先 → 本机其次 → id 升序（确定性）', () => {
  const v = build({
    localNodeId: PREFIX_B,
    nodes: [
      row({ id: ID_C, status: 'offline' }),
      row({ id: ID_B, status: 'offline' }),
      row({ id: ID_A, status: 'online' }),
    ],
  });
  assert.deepEqual(v.devices.map((d) => d.id), [ID_A, ID_B, ID_C]);

  const localOnline = build({
    localNodeId: PREFIX_B,
    nodes: [row({ id: ID_A, status: 'online' }), row({ id: ID_B, status: 'online' })],
  });
  assert.deepEqual(localOnline.devices.map((d) => d.id), [ID_B, ID_A], '同为在线时本机在前');

  const shuffled = [
    row({ id: 'cccccccc-3333-4333-8333-333333333333', status: 'unknown' }),
    row({ id: 'bbbbbbbb-2222-4222-8222-222222222222', status: 'unknown' }),
    row({ id: 'aaaaaaaa-1111-4111-8111-111111111111', status: 'unknown' }),
  ];
  const once = build({ nodes: shuffled }).devices.map((d) => d.id);
  const twice = build({ nodes: [...shuffled].reverse() }).devices.map((d) => d.id);
  assert.deepEqual(once, twice, '输入顺序不影响结果');
  assert.deepEqual(once, [
    'aaaaaaaa-1111-4111-8111-111111111111',
    'bbbbbbbb-2222-4222-8222-222222222222',
    'cccccccc-3333-4333-8333-333333333333',
  ]);
});

// ── ① 纯函数：短 id / 隐私 / 文案 ───────────────────────────────────────────
test('纯函数：shortId 复用 shortNodeId，且不泄露指纹/归属', () => {
  const v = build({ nodes: [row({ id: ID_A })] });
  const device = v.devices[0];
  assert.equal(device.shortId, capabilityView.shortNodeId(ID_A));
  const serialized = JSON.stringify(v);
  for (const banned of ['fingerprint-must-not-leak', 'machineTokenHash', 'ownerUserId', 'resourceLimits', 'executorId']) {
    assert.ok(!serialized.includes(banned), `视图不得包含 ${banned}`);
  }
});

test('纯函数：zh/en 词条键集合严格相等，且视图产生的 key 都有词条', () => {
  const zhKeys = Object.keys(MY_DEVICES_TEXTS.zh).sort();
  const enKeys = Object.keys(MY_DEVICES_TEXTS.en).sort();
  assert.deepEqual(enKeys, zhKeys, 'zh/en 键位必须一致');
  assert.deepEqual(
    Object.keys(NODE_CAPABILITY_TEXTS.zh).sort(),
    Object.keys(NODE_CAPABILITY_TEXTS.en).sort(),
    '被复用的 nodeCapability 表两侧一致',
  );

  const v = build({
    nodes: [
      row({ id: ID_A, status: 'online', capabilities: ['execute', 'mystery:x'], capabilityProfile: 'personal' }),
      row({ id: ID_B, status: 'offline', lastHeartbeatAt: null }),
      row({ id: ID_C, status: 'weird' }),
    ],
  });
  for (const locale of ['zh', 'en']) {
    const t = createMyDevicesTexts(locale);
    const keys = [
      'myDevices.title',
      'myDevices.desc',
      'myDevices.readOnly',
      'myDevices.loading',
      'myDevices.empty',
      'myDevices.unavailable',
      'myDevices.malformed',
      'myDevices.retry',
      'myDevices.retryHint',
      ...v.devices.flatMap((device) => [
        device.labelKey,
        device.profileLabelKey,
        device.status.labelKey,
        device.status.hintKey,
        device.lastHeartbeatKey,
        ...device.capabilities.known.map((item) => item.labelKey),
      ]),
    ];
    for (const key of keys) {
      assert.notEqual(t(key), key, `${locale} 缺词条：${key}`);
    }
  }
  assert.equal(createMyDevicesTexts('zh')('myDevices.summary', 3, 1), '共 3 台设备，在线 1 台');
  assert.equal(createMyDevicesTexts('en')('myDevices.capability.count', 4), '4 capability(ies)');
  assert.equal(createMyDevicesTexts('zh')('myDevices.not-such-key'), 'myDevices.not-such-key');
});

test('纯函数：locale=en 时直出字段为英文，view.locale 如实回报', () => {
  const v = build({
    locale: 'en',
    localNodeId: PREFIX_B,
    nodes: [row({ id: ID_B, status: 'offline' })],
  });
  assert.equal(v.locale, 'en');
  assert.equal(v.devices[0].label, 'This computer');
  assert.equal(v.devices[0].profileLabel, 'Personal workstation');
  const unknownLocale = build({ locale: 'fr', nodes: [row()] });
  assert.equal(unknownLocale.locale, 'zh', '非法 locale 落 zh');
});

// ── ② loader：组件模块（stub React / UI / lucide / i18n） ────────────────────
function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
  };
}
const react = { __esModule: true, createElement, Fragment: Symbol.for('mydevices.fragment') };
react.default = react;

const uiStub = createUiStub(createElement);
const card = loadTsModule(
  resolve(here, 'components', 'MyDevicesCard.tsx'),
  {
    react,
    '../../i18n': {
      getRendererLocale: () => 'zh',
      formatLocaleDateTime: (value) => new Date(value).toISOString().slice(0, 16).replace('T', ' '),
    },
    '../../ui': uiStub,
    'lucide-react': createLucideStub(createElement),
    '../my-devices-view': view,
  },
  true,
);
const {
  loadMyDevices,
  shouldLoadDevices,
  readBridgeLoader,
  MyDevicesCardBody,
  DeviceCapabilityCell,
  DeviceInterpretersCell,
  DeviceDeadLetterCell,
} = card;

function collectNodes(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out;
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, out);
    return out;
  }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.children) collectNodes(node.children, out);
  return out;
}

function visibleText(node) {
  if (node === null || node === undefined || node === false || node === true) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(visibleText).join(' ');
  if (typeof node === 'object') return visibleText(node.children ?? []);
  return '';
}

function findByTestId(tree, testId) {
  return collectNodes(tree).filter((node) => node.props?.['data-testid'] === testId);
}

// ── ② loader：门禁与桥 ──────────────────────────────────────────────────────
test('loader：active 门禁（未激活 / 显式未登录都不发请求）', () => {
  assert.equal(shouldLoadDevices({ active: false }), false);
  assert.equal(shouldLoadDevices({ active: false, authenticated: true }), false);
  assert.equal(shouldLoadDevices({ active: true, authenticated: false }), false);
  assert.equal(shouldLoadDevices({ active: true }), true, 'authenticated 缺省视为已登录');
  assert.equal(shouldLoadDevices({ active: true, authenticated: true }), true);
});

test('loader：缺桥 → unavailable（不崩、不显示成 0 台）', async () => {
  for (const loader of [null, undefined, {}, { getLocalStatus: async () => ({ ok: true, data: null }) }]) {
    const result = await loadMyDevices(loader, { now: () => NOW });
    assert.equal(result.state, 'unavailable');
    assert.equal(result.view, null);
    assert.equal(result.error, null);
    assert.equal(result.loadedAt, null);
  }
});

test('loader：readBridgeLoader 在无 window / 缺桥时返回 null', () => {
  assert.equal(readBridgeLoader(), null, 'node 里没有 window');
  const saved = globalThis.window;
  try {
    globalThis.window = {};
    assert.equal(readBridgeLoader(), null);
    globalThis.window = { electronAPI: {} };
    assert.equal(readBridgeLoader(), null);
    globalThis.window = { electronAPI: { acfConsole: {}, personalNode: {} } };
    assert.equal(readBridgeLoader(), null, '方法不是函数 ⇒ 视为无通道');
    globalThis.window = { electronAPI: { acfConsole: { listMyNodes: 'nope' }, personalNode: { getStatus: 42 } } };
    assert.equal(readBridgeLoader(), null);
  } finally {
    if (saved === undefined) delete globalThis.window;
    else globalThis.window = saved;
  }
});

test('loader：readBridgeLoader 只包住真实存在的方法，调用时动态取桥', async () => {
  const saved = globalThis.window;
  try {
    globalThis.window = { electronAPI: { acfConsole: { listMyNodes: () => ({ ok: true, data: [] }) } } };
    const onlyList = readBridgeLoader();
    assert.ok(onlyList);
    assert.equal(typeof onlyList.listNodes, 'function');
    assert.equal(onlyList.getLocalStatus, undefined, '缺 getStatus 时不得伪造');
    const result = await loadMyDevices(onlyList, { now: () => NOW });
    assert.equal(result.state, 'ready');
    assert.equal(result.view.state, 'empty');

    globalThis.window = { electronAPI: { personalNode: { getStatus: () => ({ ok: true, data: null }) } } };
    const onlyStatus = readBridgeLoader();
    assert.ok(onlyStatus);
    assert.equal(onlyStatus.listNodes, undefined);
    const unavailable = await loadMyDevices(onlyStatus, { now: () => NOW });
    assert.equal(unavailable.state, 'unavailable', '只有本机状态桥不足以读列表');
  } finally {
    if (saved === undefined) delete globalThis.window;
    else globalThis.window = saved;
  }
});

test('loader：readBridgeLoader 包住 listMyExecutors（不是函数即视为无通道）', async () => {
  const saved = globalThis.window;
  try {
    globalThis.window = { electronAPI: { acfConsole: { listMyExecutors: () => ({ ok: true, data: [] }) } } };
    const onlyExecutors = readBridgeLoader();
    assert.ok(onlyExecutors, '有 executors 桥就不算「没有通道」');
    assert.equal(onlyExecutors.listNodes, undefined, '缺 listMyNodes 不得伪造');
    assert.equal(onlyExecutors.getLocalStatus, undefined);
    assert.equal(typeof onlyExecutors.listExecutors, 'function');
    const result = await loadMyDevices(onlyExecutors, { now: () => NOW });
    assert.equal(result.state, 'unavailable', '只有能力旁路不足以读设备列表');

    globalThis.window = {
      electronAPI: {
        acfConsole: { listMyNodes: () => ({ ok: true, data: [] }), listMyExecutors: 42 },
      },
    };
    const notAFunction = readBridgeLoader();
    assert.equal(notAFunction.listExecutors, undefined, '方法不是函数 ⇒ 视为无通道');
  } finally {
    if (saved === undefined) delete globalThis.window;
    else globalThis.window = saved;
  }
});

test('loader：桥抛错 / ok:false → error（原文透出，不崩）', async () => {
  const thrown = await loadMyDevices(
    { listNodes: async () => { throw new Error('bridge exploded'); } },
    { now: () => NOW },
  );
  assert.equal(thrown.state, 'error');
  assert.equal(thrown.error, 'bridge exploded');
  assert.equal(thrown.view, null);

  const denied = await loadMyDevices(
    { listNodes: async () => ({ ok: false, error: '未登录', status: 401 }) },
    { now: () => NOW },
  );
  assert.equal(denied.state, 'error');
  assert.equal(denied.error, '未登录');
  assert.equal(denied.view, null);

  const blankError = await loadMyDevices({ listNodes: async () => ({ ok: false, error: '   ' }) }, { now: () => NOW });
  assert.equal(blankError.state, 'error');
  assert.equal(blankError.error, null);

  const thrownString = await loadMyDevices(
    { listNodes: async () => { throw 'plain-string'; } },
    { now: () => NOW },
  );
  assert.equal(thrownString.state, 'error');
  assert.equal(typeof thrownString.error, 'string');
});

test('loader：坏信封 / 坏 data → malformed（不给坏数据编状态）', async () => {
  for (const response of ['nope', 42, null, [], {}, { ok: 'yes' }, { data: [] }]) {
    const result = await loadMyDevices({ listNodes: async () => response }, { now: () => NOW });
    assert.equal(result.state, 'malformed', `response=${JSON.stringify(response)}`);
    assert.equal(result.view, null);
  }
  for (const data of [undefined, null, 'x', 42, {}, { data: 'x' }]) {
    const result = await loadMyDevices({ listNodes: async () => ({ ok: true, data }) }, { now: () => NOW });
    assert.equal(result.state, 'malformed', `data=${JSON.stringify(data)}`);
    assert.equal(result.view, null);
  }
});

test('loader：ready 视图 + 本机前缀（本机状态失败不影响列表）', async () => {
  const rows = [row({ id: ID_A, status: 'online' }), row({ id: ID_B, status: 'offline' })];
  const ok = await loadMyDevices(
    {
      listNodes: async () => ({ ok: true, data: rows }),
      getLocalStatus: async () => ({ ok: true, data: { nodeId: PREFIX_B, state: 'online' } }),
    },
    { now: () => NOW },
  );
  assert.equal(ok.state, 'ready');
  assert.equal(ok.view.state, 'ready');
  assert.equal(ok.view.localDeviceId, ID_B);
  assert.equal(ok.view.devices.find((d) => d.isLocal).id, ID_B);
  assert.equal(ok.loadedAt, NOW.toISOString());
  assert.equal(ok.error, null);

  const statusThrows = await loadMyDevices(
    {
      listNodes: async () => ({ ok: true, data: rows }),
      getLocalStatus: async () => { throw new Error('status down'); },
    },
    { now: () => NOW },
  );
  assert.equal(statusThrows.state, 'ready', '本机状态失败不得中断列表');
  assert.equal(statusThrows.view.localDeviceId, null);
  assert.equal(statusThrows.view.noticeKey, 'myDevices.notice.localMissing');
  assert.equal(statusThrows.error, null);

  for (const status of [{ ok: false, error: 'x' }, { ok: true, data: null }, { ok: true, data: {} }, null, 'nope']) {
    const result = await loadMyDevices(
      { listNodes: async () => ({ ok: true, data: rows }), getLocalStatus: async () => status },
      { now: () => NOW },
    );
    assert.equal(result.state, 'ready');
    assert.equal(result.view.localDeviceId, null, `status=${JSON.stringify(status)}`);
  }
});

test('loader：locale 透传给纯函数，loadedAt 用注入时钟', async () => {
  const result = await loadMyDevices(
    { listNodes: async () => ({ ok: true, data: [row()] }) },
    { now: () => NOW, locale: 'en' },
  );
  assert.equal(result.view.locale, 'en');
  assert.equal(result.view.generatedAt, NOW.toISOString());
});

test('loader：并行拉 executors/mine，能力按 executorId join 进视图', async () => {
  const calls = [];
  const result = await loadMyDevices(
    {
      listNodes: async () => {
        calls.push('nodes');
        return { ok: true, data: [row({ id: ID_A, executorId: EXEC_A, status: 'online' })] };
      },
      listExecutors: async () => {
        calls.push('executors');
        return { ok: true, data: [{ id: EXEC_A, capabilities: ['execute', 'sandbox:bwrap'] }] };
      },
      getLocalStatus: async () => ({ ok: true, data: { nodeId: ID_A.slice(0, 8) } }),
    },
    { now: () => NOW },
  );
  assert.equal(result.state, 'ready');
  assert.equal(result.error, null);
  assert.deepEqual(calls.slice().sort(), ['executors', 'nodes'], '两个读请求都发出（旁路并行）');
  assert.equal(result.view.localDeviceId, ID_A);
  assert.equal(result.view.devices[0].capabilitiesSource, 'executor');
  assert.deepEqual(result.view.devices[0].capabilities.rawKeys, ['execute', 'sandbox:bwrap']);
  assert.equal(result.view.devices[0].capabilityCount, 2);
});

test('loader：listExecutors 抛错 / ok:false / 坏形状都不影响设备列表', async () => {
  const nodes = async () => ({ ok: true, data: [row({ id: ID_A, executorId: EXEC_A, status: 'online' })] });
  for (const listExecutors of [
    async () => {
      throw new Error('executors down');
    },
    () => {
      throw new Error('sync throw');
    },
    async () => ({ ok: false, error: '未登录', status: 401 }),
    async () => null,
    async () => 'nope',
    async () => ({ ok: true, data: null }),
    async () => ({ ok: true, data: {} }),
  ]) {
    const result = await loadMyDevices({ listNodes: nodes, listExecutors }, { now: () => NOW });
    assert.equal(result.state, 'ready', '能力旁路失败不得把整卡变成 error');
    assert.equal(result.error, null);
    assert.equal(result.view.state, 'ready');
    assert.equal(result.view.devices[0].status.online, true, '在线判定仍只看 node/mine');
    assert.equal(result.view.devices[0].capabilities.snapshot, 'missing');
    assert.equal(result.view.devices[0].capabilitiesSource, 'none');
  }
});

test('loader：缺 listExecutors 时列表照常，node 自带能力不受影响', async () => {
  const bare = await loadMyDevices(
    { listNodes: async () => ({ ok: true, data: [row({ executorId: EXEC_A })] }) },
    { now: () => NOW },
  );
  assert.equal(bare.state, 'ready');
  assert.equal(bare.view.devices[0].capabilities.snapshot, 'missing', '没有旁路数据 ⇒ 未回传');
  assert.equal(bare.view.devices[0].capabilitiesSource, 'none');

  const ownCaps = await loadMyDevices(
    { listNodes: async () => ({ ok: true, data: [row({ capabilities: ['execute'] })] }) },
    { now: () => NOW },
  );
  assert.equal(ownCaps.view.devices[0].capabilitiesSource, 'node');
  assert.deepEqual(ownCaps.view.devices[0].capabilities.rawKeys, ['execute']);
});

// ── ③ 组件：只读渲染护栏 ────────────────────────────────────────────────────
function readyResult(rowsInput, extra = {}) {
  return {
    view: build({ nodes: rowsInput, ...extra }),
    state: 'ready',
    error: null,
    loadedAt: NOW.toISOString(),
  };
}

test('组件：卡片外壳 testid / 只读徽标 / 不带注入时不出现任何按钮', () => {
  const tree = MyDevicesCardBody({ result: readyResult([row({ id: ID_A })]) });
  assert.equal(tree.props['data-testid'], 'my-devices-card');
  assert.equal(tree.props['aria-busy'], false);
  const nodes = collectNodes(tree);
  assert.ok(!nodes.some((node) => node.type === 'Button' || node.type === 'button'), '只读视图不得有按钮');
  assert.ok(
    !nodes.some((node) => node.props && ('onClick' in node.props || 'onChange' in node.props || 'onSubmit' in node.props)),
    '只读视图不得绑事件',
  );
  assert.match(visibleText(tree), /我的设备/);
  assert.match(visibleText(tree), /只读/);
});

test('组件：刷新按钮只出现在失败态（ready 列表零按钮零事件）', () => {
  const ready = MyDevicesCardBody({ result: readyResult([row({ id: ID_A })]), onRetry: () => {} });
  assert.equal(
    collectNodes(ready).filter((node) => node.type === 'Button' || node.type === 'button').length,
    0,
    '正常列表不得有按钮（只看不改）',
  );
  assert.equal(collectNodes(ready).filter((node) => node.props && 'onClick' in node.props).length, 0);

  for (const state of ['error', 'malformed']) {
    const tree = MyDevicesCardBody({
      result: { view: null, state, error: state === 'error' ? 'boom' : null, loadedAt: null },
      onRetry: () => {},
    });
    const buttons = collectNodes(tree).filter((node) => node.type === 'Button' || node.type === 'button');
    assert.equal(buttons.length, 1, `${state} 态只允许一个「重新读取」按钮`);
    assert.equal(buttons[0].props['data-testid'], 'my-devices-retry');
    assert.equal(typeof buttons[0].props.onClick, 'function');
    assert.equal(
      collectNodes(tree).filter((node) => node.props && 'onClick' in node.props).length,
      1,
      `${state} 态不得有第二个可点控件`,
    );

    const noRetry = MyDevicesCardBody({
      result: { view: null, state, error: state === 'error' ? 'boom' : null, loadedAt: null },
    });
    assert.equal(
      collectNodes(noRetry).filter((node) => node.type === 'Button' || node.type === 'button').length,
      0,
      '未注入 onRetry 时不出按钮',
    );
  }
});

test('组件：多设备全部列出，本机标记只落在唯一命中行', () => {
  const tree = MyDevicesCardBody({
    result: readyResult([
      row({ id: ID_A, status: 'online' }),
      row({ id: ID_B, status: 'offline' }),
      row({ id: ID_C, status: 'revoked' }),
    ], { localNodeId: PREFIX_B }),
  });
  const rows = findByTestId(tree, 'my-device-row');
  assert.equal(rows.length, 3, '多设备必须全部列出');
  assert.deepEqual(rows.map((r) => r.props['data-device-id']), [ID_A, ID_B, ID_C]);
  assert.deepEqual(rows.map((r) => r.props['data-local']), ['false', 'true', 'false']);
  assert.equal(findByTestId(tree, 'my-device-local').length, 1, '本机徽标只出现一次');
  assert.match(visibleText(tree), /共 3 台设备，在线 1 台/);
});

test('组件：离线/孤立/吊销不得渲染成「在线」', () => {
  for (const status of ['offline', 'orphaned', 'revoked', 'unknown']) {
    const tree = MyDevicesCardBody({ result: readyResult([row({ status })]) });
    const rowNode = findByTestId(tree, 'my-device-row')[0];
    assert.equal(rowNode.props['data-status'], status);
    const statusNode = findByTestId(tree, 'my-device-status')[0];
    assert.equal(statusNode.props['data-state'], status);
    const text = visibleText(tree);
    assert.match(text, /共 1 台设备，在线 0 台/);
    // 摘掉汇总句（本身含「在线 0 台」）后，正文不得再出现「在线」。
    const withoutSummary = text.split('共 1 台设备，在线 0 台').join('');
    assert.ok(!withoutSummary.includes('在线'), `${status} 行不得渲染成在线：${text}`);
  }
  const offlineTree = MyDevicesCardBody({ result: readyResult([row({ status: 'offline' })]) });
  assert.match(visibleText(offlineTree), /离线/);
  const orphanTree = MyDevicesCardBody({ result: readyResult([row({ status: 'orphaned' })]) });
  assert.match(visibleText(orphanTree), /已孤立/);
  const revokedTree = MyDevicesCardBody({ result: readyResult([row({ status: 'revoked' })]) });
  assert.match(visibleText(revokedTree), /已吊销/);
  const unknownTree = MyDevicesCardBody({ result: readyResult([row({ status: 'weird' })]) });
  assert.match(visibleText(unknownTree), /状态未知/);
});

test('组件：能力列人话 + 原始键；无数据时写「未回传」而不是 0', () => {
  const withCaps = readyResult([
    row({ id: ID_A, capabilities: ['execute', 'sandbox:bwrap', 'mystery:key'] }),
  ]);
  const cell = DeviceCapabilityCell({ device: withCaps.view.devices[0] });
  const cellText = visibleText(cell);
  assert.match(cellText, /3 项能力/);
  assert.match(cellText, /执行任务/);
  assert.match(cellText, /沙箱隔离/);
  assert.match(cellText, /其他未归类能力|未归类/);
  assert.match(cellText, /execute, sandbox:bwrap, mystery:key/, '原始键保留供排障');
  assert.equal(cell.props['data-state'], 'ready');
  const rawKeys = findByTestId(cell, 'my-device-raw-keys');
  assert.equal(rawKeys.length, 1);

  const noCaps = readyResult([row({ id: ID_A })]);
  const missingCell = DeviceCapabilityCell({ device: noCaps.view.devices[0] });
  assert.equal(missingCell.props['data-state'], 'missing');
  assert.match(visibleText(missingCell), /未回传能力清单/);
  assert.ok(!visibleText(missingCell).includes('0 项能力'), '无数据不得写成 0 项');
  assert.equal(findByTestId(missingCell, 'my-device-raw-keys').length, 0);

  const emptyCaps = readyResult([row({ id: ID_A, capabilities: [] })]);
  assert.match(visibleText(DeviceCapabilityCell({ device: emptyCaps.view.devices[0] })), /未上报任何能力/);
});

test('组件：executor join 的能力按人话渲染，data-source 标出来源', () => {
  const joined = readyResult([row({ id: ID_A, executorId: EXEC_A, status: 'online' })], {
    executors: [{ id: EXEC_A, capabilities: ['execute', 'mystery:key'] }],
  });
  const cell = DeviceCapabilityCell({ device: joined.view.devices[0] });
  assert.equal(cell.props['data-source'], 'executor');
  assert.equal(cell.props['data-state'], 'ready');
  const cellText = visibleText(cell);
  assert.match(cellText, /2 项能力/);
  assert.match(cellText, /执行任务/, 'executor 能力也要人话化');
  assert.match(cellText, /其他未归类能力|未归类/);
  assert.match(cellText, /execute, mystery:key/, '原始键保留供排障');

  const unmatched = readyResult([row({ id: ID_A, executorId: EXEC_A, status: 'online' })], {
    executors: [{ id: EXEC_B, capabilities: ['execute'] }],
  });
  const missingCell = DeviceCapabilityCell({ device: unmatched.view.devices[0] });
  assert.equal(missingCell.props['data-source'], 'none');
  assert.equal(missingCell.props['data-state'], 'missing');
  assert.match(visibleText(missingCell), /未回传能力清单/, '未匹配仍写「未回传」');

  const ownCaps = readyResult([row({ id: ID_A, executorId: EXEC_A, capabilities: ['python'] })], {
    executors: [{ id: EXEC_A, capabilities: ['execute'] }],
  });
  assert.equal(DeviceCapabilityCell({ device: ownCaps.view.devices[0] }).props['data-source'], 'node');

  // 整卡：能力列仍接在表格里（来源随行透传），且不引入任何写按钮。
  const tree = MyDevicesCardBody({ result: joined });
  assert.equal(findByTestId(tree, 'my-device-row').length, 1);
  // DeviceCapabilityCell 是函数组件：树里只看得到传进去的 device（内部 testid 在自身树里）。
  const cardCells = collectNodes(tree).filter((node) => node.type === 'DeviceCapabilityCell');
  assert.equal(cardCells.length, 1, '能力列必须渲染在表格行内');
  assert.equal(cardCells[0].props.device.capabilitiesSource, 'executor');
  assert.equal(cardCells[0].props.device.capabilities.snapshot, 'ready');
  const buttonNodes = collectNodes(tree).filter(
    (node) => node.type === 'Button' || node.type === 'button',
  );
  assert.equal(buttonNodes.length, 0, 'ready 列表零按钮');
});

test('组件：解释器列三态可辨（未上报 ≠ 空池；available:false 标出）', () => {
  const missing = DeviceInterpretersCell({ device: build({ nodes: [row({ executorId: EXEC_A })] }).devices[0] });
  assert.equal(missing.props['data-state'], 'missing');
  assert.match(visibleText(missing), /未回传解释器池/);
  assert.ok(!visibleText(missing).includes('池内没有解释器'), '未上报不得写成空池');
  assert.equal(findByTestId(missing, 'my-device-interpreters-empty').length, 0);

  const empty = readyResult([row({ executorId: EXEC_A })], {
    executors: [{ id: EXEC_A, interpreters: [] }],
  });
  const emptyCell = DeviceInterpretersCell({ device: empty.view.devices[0] });
  assert.equal(emptyCell.props['data-state'], 'empty');
  assert.match(visibleText(emptyCell), /池内没有解释器/);
  assert.equal(findByTestId(emptyCell, 'my-device-interpreters-empty').length, 1);

  const list = readyResult([row({ executorId: EXEC_A })], {
    executors: [
      {
        id: EXEC_A,
        interpreters: [
          { version: '3.12.4', available: true },
          { version: '3.11.9', available: false },
          { version: '3.10.13' },
        ],
      },
    ],
  });
  const cell = DeviceInterpretersCell({ device: list.view.devices[0] });
  assert.equal(cell.props['data-state'], 'list');
  assert.match(visibleText(cell), /3 个版本（1 个不可用）/);
  const lis = collectNodes(cell).filter((node) => node.props?.['data-version']);
  assert.deepEqual(lis.map((node) => node.props['data-available']), ['true', 'false', 'true']);
  const badges = collectNodes(cell).filter((node) => node.type === 'Badge');
  assert.deepEqual(badges.map((node) => node.props.tone), ['neutral', 'warning', 'neutral'], '不可用项转警示色');
  const badgeTexts = badges.map(visibleText);
  assert.ok(/3\.12\.4/.test(badgeTexts[0]));
  assert.ok(/3\.11\.9/.test(badgeTexts[1]) && /不可用/.test(badgeTexts[1]), 'available:false 必须显式标出');
  assert.ok(/3\.10\.13/.test(badgeTexts[2]) && !/不可用/.test(badgeTexts[2]), '缺 available 不得标成不可用');
});

test('组件：解释器列折叠（前 3 个 + 还有 N 个），坏条目给提示', () => {
  const versions = ['3.12.4', '3.11.9', '3.10.13', '3.9.18', '3.8.18'];
  const many = readyResult([row({ executorId: EXEC_A })], {
    executors: [{ id: EXEC_A, interpreters: versions.map((version) => ({ version })) }],
  });
  const manyCell = DeviceInterpretersCell({ device: many.view.devices[0] });
  assert.equal(collectNodes(manyCell).filter((node) => node.props?.['data-version']).length, 3);
  assert.equal(findByTestId(manyCell, 'my-device-interpreters-more').length, 1);
  assert.match(visibleText(manyCell), /还有 2 个/);
  assert.match(visibleText(manyCell), /5 个版本/);

  const dirty = readyResult([row({ executorId: EXEC_A })], {
    executors: [{ id: EXEC_A, interpreters: [{ version: '3.12.4' }, { version: 42 }, null] }],
  });
  const dirtyCell = DeviceInterpretersCell({ device: dirty.view.devices[0] });
  assert.equal(dirtyCell.props['data-state'], 'list');
  assert.equal(findByTestId(dirtyCell, 'my-device-interpreters-dropped').length, 1);
  assert.match(visibleText(dirtyCell), /已忽略 2 条无法识别的上报/);
});

test('组件：死信列缺键不显示 0；>0 才显形，本机与其他设备文案不同', () => {
  const missing = DeviceDeadLetterCell({ device: build({ nodes: [row({ executorId: EXEC_A })] }).devices[0] });
  assert.equal(missing.props['data-state'], 'missing');
  assert.match(visibleText(missing), /未回传死信计数/);
  assert.ok(!/\b0\b/.test(visibleText(missing)), '缺键不得出现 0');

  const zero = readyResult([row({ executorId: EXEC_A })], {
    executors: [{ id: EXEC_A, deadLetterCount: 0 }],
  });
  const zeroCell = DeviceDeadLetterCell({ device: zero.view.devices[0] });
  assert.equal(zeroCell.props['data-state'], 'zero');
  assert.match(visibleText(zeroCell), /无未送达结果/);

  const local = readyResult([row({ id: ID_B, executorId: EXEC_A, status: 'online' })], {
    executors: [{ id: EXEC_A, deadLetterCount: 3 }],
    localNodeId: PREFIX_B,
  });
  const localCell = DeviceDeadLetterCell({ device: local.view.devices[0] });
  assert.equal(localCell.props['data-state'], 'pending');
  assert.match(visibleText(localCell), /本机有 3 条结果未送达/);
  assert.match(visibleText(localCell), /自动对账/);

  const other = readyResult([row({ id: ID_A, executorId: EXEC_A, status: 'online' })], {
    executors: [{ id: EXEC_A, deadLetterCount: 3 }],
    localNodeId: PREFIX_B,
  });
  const otherCell = DeviceDeadLetterCell({ device: other.view.devices[0] });
  assert.equal(otherCell.props['data-state'], 'pending');
  assert.match(visibleText(otherCell), /该设备有 3 条结果未送达/);
  assert.ok(!visibleText(otherCell).includes('本机'), '其他设备的行不得冒充本机');
});

test('组件：卡片行内接入解释器与死信两列，仍零写按钮', () => {
  const result = readyResult([row({ id: ID_B, executorId: EXEC_A, status: 'online' })], {
    executors: [{ id: EXEC_A, interpreters: [{ version: '3.12.4' }], deadLetterCount: 2 }],
    localNodeId: PREFIX_B,
  });
  const tree = MyDevicesCardBody({ result });
  const interpreters = collectNodes(tree).filter((node) => node.type === 'DeviceInterpretersCell');
  const letters = collectNodes(tree).filter((node) => node.type === 'DeviceDeadLetterCell');
  assert.equal(interpreters.length, 1, '解释器列必须渲染在表格行内');
  assert.equal(letters.length, 1, '死信列必须渲染在表格行内');
  assert.equal(interpreters[0].props.device.interpreters.snapshot, 'list');
  assert.equal(letters[0].props.device.deadLetters.count, 2);
  const buttons = collectNodes(tree).filter((node) => node.type === 'Button' || node.type === 'button');
  assert.equal(buttons.length, 0, '两列都是只读，不得引入按钮（无重放/无修复）');
  const text = visibleText(tree);
  assert.match(text, /解释器/);
  assert.match(text, /死信/);
});

test('组件：空态 / 不可用 / 错误 / 坏数据 / 加载 各自可辨', () => {
  const empty = visibleText(MyDevicesCardBody({ result: readyResult([]) }));
  assert.match(empty, /暂无已登记的个人节点/);
  assert.equal(findByTestId(MyDevicesCardBody({ result: readyResult([]) }), 'my-device-row').length, 0);

  const unavailable = MyDevicesCardBody({
    result: { view: null, state: 'unavailable', error: null, loadedAt: null },
  });
  assert.match(visibleText(unavailable), /没有提供「我的设备」只读通道/);
  assert.equal(findByTestId(unavailable, 'my-devices-unavailable').length, 1);

  const error = MyDevicesCardBody({
    result: { view: null, state: 'error', error: 'boom', loadedAt: null },
  });
  assert.match(visibleText(error), /boom/);
  assert.equal(findByTestId(error, 'my-devices-error').length, 1);

  const malformed = MyDevicesCardBody({
    result: { view: null, state: 'malformed', error: null, loadedAt: null },
  });
  assert.match(visibleText(malformed), /无法识别/);
  assert.equal(findByTestId(malformed, 'my-devices-malformed').length, 1);

  const loading = MyDevicesCardBody({ result: null, loading: true });
  assert.match(visibleText(loading), /正在读取设备列表/);
  assert.equal(loading.props['aria-busy'], true);
  assert.equal(findByTestId(MyDevicesCardBody({ result: null }), 'my-devices-loading').length, 1);
});

test('组件：历史状态说明可见，且不因此把行标成在线', () => {
  const tree = MyDevicesCardBody({
    result: readyResult([
      row({ id: ID_A, status: 'online' }),
      row({ id: ID_C, status: 'revoked' }),
    ], { localNodeId: ID_A.slice(0, 8) }),
  });
  assert.equal(findByTestId(tree, 'my-devices-notice').length, 1, '历史状态必须提示');
  assert.match(visibleText(tree), /历史状态/);
  const rows = findByTestId(tree, 'my-device-row');
  assert.deepEqual(rows.map((r) => r.props['data-status']), ['online', 'revoked']);
  assert.equal(rows[1].props['data-local'], 'false');
});

test('组件源码：只读（无写操作 / 无解绑吊销 / 无直接请求）', () => {
  const source = readFileSync(resolve(here, 'components', 'MyDevicesCard.tsx'), 'utf8');
  for (const banned of [
    'unbind',
    'revoke',
    'orphan',
    'DELETE',
    "method: 'POST'",
    'deleteNode',
    'removeNode',
    'fetch(',
    'axios',
  ]) {
    assert.ok(!source.includes(banned), `只读卡片不得出现 ${banned}`);
  }
  const buttonTags = source.match(/<Button/g) ?? [];
  assert.equal(buttonTags.length, 1, '只允许一个「重新读取」按钮');
  assert.ok(source.includes('data-testid="my-devices-retry"'));
  assert.ok(source.includes('data-testid="my-devices-card"'));
  assert.ok(source.includes('shouldLoadDevices({ active, authenticated })'), 'active 门禁必须走统一判定');
});

test('组件源码：解释器/死信只读（无重放入口、无副作用调用）', () => {
  const source = readFileSync(resolve(here, 'components', 'MyDevicesCard.tsx'), 'utf8');
  // 死信的重放语义只在中台对账循环里；客户端出现第二个入口就是错。
  for (const banned of ['replay', 'resend', 'requeue', 'redeliver', 'method: \'PUT\'', 'method: \'PATCH\'']) {
    assert.ok(!source.includes(banned), `只读卡片不得出现 ${banned}`);
  }
  assert.ok(source.includes('export function DeviceInterpretersCell'));
  assert.ok(source.includes('export function DeviceDeadLetterCell'));
  assert.ok(source.includes('data-testid="my-device-interpreters"'));
  assert.ok(source.includes('data-testid="my-device-dead-letters"'));
  assert.ok(
    source.includes("tx('myDevices.interpreters.missing')"),
    '未上报必须走独立文案（不得回落到空池文案）',
  );
  assert.ok(
    source.includes("tx('myDevices.deadLetter.missing')"),
    '缺键必须走独立文案（不得回落到 0 条）',
  );
});

test('视图源码：纯函数（无 React / 无 IO / 无 window）', () => {
  const source = readFileSync(resolve(here, 'my-devices-view.ts'), 'utf8');
  for (const banned of ['from \'react\'', 'window.', 'fetch(', 'electronAPI', 'document.']) {
    assert.ok(!source.includes(banned), `纯视图不得出现 ${banned}`);
  }
  assert.ok(source.includes("from './node-capability-view'"), '能力/状态映射复用 node-capability-view');
});

for (const { name, fn } of cases) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

console.log(`my-devices selftest ok (${passed} cases)`);

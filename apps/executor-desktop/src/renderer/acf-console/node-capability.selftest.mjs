/**
 * C12 本机能力与本地授权状态面板自检（node 直接运行）。
 *
 * 覆盖：纯映射的边界/空值/unknown、能力键人话化、local.file.read 授权与不可用原因、
 * zh/en 文案键位对齐，以及只读组件（无写按钮、无请求）的渲染护栏。
 *
 * 不跑 tsc/vite：与 acf-console.selftest.mjs 同款，用 TypeScript transpileModule
 * 逐文件求值。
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
    throw new Error(`node-capability selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const view = loadTsModule(resolve(here, 'node-capability-view.ts'));
const {
  buildNodeCapabilityView,
  createNodeCapabilityTexts,
  CAPABILITY_LABEL_KEYS,
  NODE_CAPABILITY_TEXTS,
} = view;
const zh = createNodeCapabilityTexts('zh');
const en = createNodeCapabilityTexts('en');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const NODE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';

function row(overrides = {}) {
  return {
    id: NODE_ID,
    deviceFingerprint: 'fingerprint-must-not-leak',
    ownerUserId: 7,
    executorId: 'exec-1',
    capabilityProfile: 'personal',
    assetOwnership: 'personal',
    status: 'online',
    resourceLimits: {},
    clientVersion: '1.2.3',
    lastHeartbeatAt: '2026-12-25T08:00:00.000Z',
    createdAt: '2026-12-25T07:00:00.000Z',
    updatedAt: '2026-12-25T08:00:00.000Z',
    ...overrides,
  };
}

function build(overrides = {}) {
  return buildNodeCapabilityView({
    nodes: [row()],
    nodeId: NODE_ID,
    localCapabilities: ['execute', 'shell'],
    localFileReadGranted: true,
    ...overrides,
  });
}

function collectKeys(value, out = new Set()) {
  if (typeof value === 'string') {
    if (value.startsWith('nodeCapability.')) out.add(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, out);
    return out;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectKeys(item, out);
  }
  return out;
}

function assertKeysExist(sample) {
  for (const key of collectKeys(sample)) {
    assert.ok(NODE_CAPABILITY_TEXTS.zh[key], `zh 缺文案 ${key}`);
    assert.ok(NODE_CAPABILITY_TEXTS.en[key], `en 缺文案 ${key}`);
  }
}

test('zh/en 文案表键位严格一致，且所有引用 key 两侧都有文案', () => {
  assert.deepEqual(
    Object.keys(NODE_CAPABILITY_TEXTS.zh).sort(),
    Object.keys(NODE_CAPABILITY_TEXTS.en).sort(),
  );
  for (const key of Object.keys(NODE_CAPABILITY_TEXTS.zh)) {
    assert.ok(NODE_CAPABILITY_TEXTS.zh[key].trim(), `zh 空文案 ${key}`);
    assert.ok(NODE_CAPABILITY_TEXTS.en[key].trim(), `en 空文案 ${key}`);
  }
  assertKeysExist(build());
  assertKeysExist(build({ nodes: [row({ status: 'orphaned' })] }));
  assertKeysExist(build({ nodes: [row({ status: 'revoked' })] }));
  assertKeysExist(build({ nodes: [row({ status: 'mystery' })] }));
  assertKeysExist(build({ nodes: null, localFileReadGranted: null }));
  assertKeysExist(build({ localCapabilities: ['unknown:key'] }));
});

test('无数据/null/坏形状 → unknown，绝不伪装在线或已授权', () => {
  const inputs = [
    undefined,
    {},
    { nodes: null },
    { nodes: undefined },
    { nodes: 'not-an-array' },
    { nodes: { data: 'not-an-array' } },
    { nodes: [] },
    { nodes: [row()] }, // 没给 nodeId：不猜「列表只有一条」
    { nodes: [row()], nodeId: 'not-this-node' },
  ];
  for (const input of inputs) {
    const sample = buildNodeCapabilityView(input);
    assert.equal(sample.nodeFound, false);
    assert.equal(sample.nodeId, null);
    assert.equal(sample.profile.token, 'unknown');
    assert.equal(sample.status.token, 'unknown');
    assert.equal(sample.status.dispatchable, false);
    assert.equal(sample.localFileRead.authorized, false);
    assert.notEqual(sample.localFileRead.state, 'authorized');
    assert.equal(sample.capabilitySnapshot, 'missing');
    assert.ok(sample.noticeKey, '缺数据必须有说明 key');
  }
  assert.equal(buildNodeCapabilityView().noticeKey, 'nodeCapability.notice.nodesMissing');
  assert.equal(buildNodeCapabilityView({ nodes: null }).noticeKey, 'nodeCapability.notice.nodesMissing');
  assert.equal(buildNodeCapabilityView({ nodes: 'x' }).noticeKey, 'nodeCapability.notice.nodesInvalid');
  assert.equal(buildNodeCapabilityView({ nodes: [] }).noticeKey, 'nodeCapability.notice.nodesEmpty');
  assert.equal(
    buildNodeCapabilityView({ nodes: [row()] }).noticeKey,
    'nodeCapability.notice.nodeIdMissing',
  );
  assert.equal(
    buildNodeCapabilityView({ nodes: [row()], nodeId: OTHER_ID }).noticeKey,
    'nodeCapability.notice.nodeNotFound',
  );
});

test('按本机 nodeId 精确选行（trim/大小写不敏感），并接受 {data: [...]} 包络', () => {
  const other = row({ id: OTHER_ID, capabilityProfile: 'shared', status: 'offline' });
  const selected = buildNodeCapabilityView({
    nodes: [row(), other],
    nodeId: OTHER_ID,
    localCapabilities: ['shell'],
  });
  assert.equal(selected.nodeFound, true);
  assert.equal(selected.nodeId, OTHER_ID);
  assert.equal(selected.profile.token, 'shared');
  assert.equal(selected.status.token, 'offline');
  assert.equal(selected.noticeKey, null);

  const upper = buildNodeCapabilityView({ nodes: [row()], nodeId: `  ${NODE_ID.toUpperCase()}  ` });
  assert.equal(upper.nodeFound, true);
  assert.equal(upper.nodeId, NODE_ID);

  const wrapped = buildNodeCapabilityView({ nodes: { data: [row()] }, nodeId: NODE_ID });
  assert.equal(wrapped.nodeFound, true);
  assert.equal(wrapped.nodeId, NODE_ID);

  assert.ok(!JSON.stringify(selected).includes('fingerprint-must-not-leak'), '指纹不进视图');
  assert.ok(!('deviceFingerprint' in selected), '视图不得带指纹字段');
});

test('status=orphaned/revoked/unknown 明确显示，profile 不落裸 key', () => {
  for (const token of ['online', 'offline', 'orphaned', 'revoked']) {
    const sample = build({ nodes: [row({ status: token })] });
    assert.equal(sample.status.token, token);
    assert.equal(sample.status.dispatchable, token === 'online');
    assert.notEqual(zh(sample.status.labelKey), sample.status.labelKey);
    assert.notEqual(en(sample.status.labelKey), sample.status.labelKey);
    assert.notEqual(zh(sample.status.hintKey), sample.status.hintKey);
  }
  const unknown = build({ nodes: [row({ status: 'paused' })] });
  assert.equal(unknown.status.token, 'unknown');
  assert.equal(unknown.status.dispatchable, false);
  assert.equal(unknown.status.labelKey, 'nodeCapability.status.unknown');
  assert.match(zh(unknown.status.labelKey), /未知/);
  assert.equal(build({ nodes: [row({ status: undefined })] }).status.token, 'unknown');
  assert.match(zh('nodeCapability.status.orphaned'), /孤立/);
  assert.match(zh('nodeCapability.status.revoked'), /吊销/);

  assert.equal(build().profile.token, 'personal');
  assert.equal(build({ nodes: [row({ capabilityProfile: 'shared' })] }).profile.token, 'shared');
  assert.equal(build({ nodes: [row({ capabilityProfile: 'team' })] }).profile.token, 'unknown');
  assert.equal(build({ nodes: [row({ capabilityProfile: undefined })] }).profile.token, 'unknown');
  for (const token of ['personal', 'shared', 'unknown']) {
    const label = zh(`nodeCapability.profile.${token}`);
    assert.ok(label && label !== token, `profile 标签不得是裸 key：${token}`);
  }
});

test('executor capabilities 人话化：已知键有标签、未知键聚合、去重、空/缺失可分', () => {
  const sample = build({
    localCapabilities: [
      'execute',
      'control:config-reload',
      'shell',
      'weird:key',
      'another:unknown',
      'execute',
      '  shell  ',
      7,
      '',
    ],
  });
  assert.equal(sample.capabilitySnapshot, 'ready');
  assert.equal(sample.capabilities.filter((item) => item.key === 'execute').length, 1);
  const unknown = sample.capabilities.find((item) => !item.recognized);
  assert.ok(unknown);
  assert.equal(unknown.labelKey, 'nodeCapability.capability.unknown');
  assert.equal(unknown.count, 2);
  assert.ok(!JSON.stringify(sample.capabilities).includes('weird:key'), '未知裸 key 不进视图');
  assert.ok(!JSON.stringify(sample.capabilities).includes('another:unknown'));

  for (const item of sample.capabilities) {
    assert.notEqual(zh(item.labelKey), item.key, '界面文案不得直接是裸 key');
    assert.notEqual(zh(item.labelKey), item.labelKey, 'labelKey 必须能取到文案');
  }

  for (const [key, labelKey] of Object.entries(CAPABILITY_LABEL_KEYS)) {
    const one = build({ localCapabilities: [key] });
    const item = one.capabilities[0];
    assert.ok(item && item.recognized, `未映射能力 ${key}`);
    assert.equal(item.labelKey, labelKey);
    assert.ok(zh(labelKey) && zh(labelKey) !== key, `${key} 缺人话标签`);
    assert.ok(en(labelKey) && en(labelKey) !== key, `${key} 缺英文标签`);
  }

  assert.equal(build({ localCapabilities: null }).capabilitySnapshot, 'missing');
  assert.equal(build({ localCapabilities: undefined }).capabilitySnapshot, 'missing');
  assert.equal(build({ localCapabilities: {} }).capabilitySnapshot, 'missing');
  assert.equal(build({ localCapabilities: ['', '  ', 7, null] }).capabilitySnapshot, 'missing');
  assert.equal(build({ localCapabilities: [] }).capabilitySnapshot, 'empty');
  assert.equal(build({ localCapabilities: [] }).capabilities.length, 0);
});

test('local.file.read：授权 / 未授权 / 未知 / 节点原因不可用，缺省绝不授权', () => {
  const authorized = build({ localFileReadGranted: true });
  assert.equal(authorized.localFileRead.state, 'authorized');
  assert.equal(authorized.localFileRead.authorized, true);
  assert.equal(authorized.localFileRead.reasonKey, null);
  assert.equal(authorized.localFileRead.tone, 'success');

  const denied = build({ localFileReadGranted: false });
  assert.equal(denied.localFileRead.state, 'not-authorized');
  assert.equal(denied.localFileRead.authorized, false);
  assert.equal(denied.localFileRead.reasonKey, 'nodeCapability.localFile.reason.notGranted');

  const missing = build({ localFileReadGranted: undefined });
  assert.equal(missing.localFileRead.state, 'unknown');
  assert.equal(missing.localFileRead.authorized, false);
  assert.equal(missing.localFileRead.reasonKey, 'nodeCapability.localFile.reason.noEvidence');

  const statuses = [
    ['offline', 'nodeOffline'],
    ['orphaned', 'nodeOrphaned'],
    ['revoked', 'nodeRevoked'],
  ];
  for (const [status, reason] of statuses) {
    const sample = build({ nodes: [row({ status })], localFileReadGranted: true });
    assert.equal(sample.localFileRead.state, 'unavailable');
    assert.equal(sample.localFileRead.authorized, false);
    assert.equal(sample.localFileRead.reasonKey, `nodeCapability.localFile.reason.${reason}`);
    assert.equal(sample.localFileRead.tone, 'danger');
  }

  const unknownStatus = build({ nodes: [row({ status: 'mystery' })], localFileReadGranted: true });
  assert.equal(unknownStatus.localFileRead.state, 'unknown');
  assert.equal(unknownStatus.localFileRead.reasonKey, 'nodeCapability.localFile.reason.nodeUnknown');

  const noNode = build({ nodes: null, localFileReadGranted: true });
  assert.equal(noNode.localFileRead.state, 'unknown');
  assert.equal(noNode.localFileRead.authorized, false);
  assert.equal(noNode.localFileRead.reasonKey, 'nodeCapability.localFile.reason.noNode');
});

// ── 组件渲染（stub React / UI / lucide） ──────────────────────────────
function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
  };
}
const react = { __esModule: true, createElement, Fragment: Symbol.for('nodecap.fragment') };
react.default = react;

const component = loadTsModule(
  resolve(here, 'components', 'NodeCapabilityCard.tsx'),
  {
    react,
    '../../i18n': { getRendererLocale: () => 'zh' },
    '../../ui': createUiStub(createElement),
    'lucide-react': createLucideStub(createElement),
    '../node-capability-view': view,
  },
  true,
);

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

function localFileState(tree) {
  const node = collectNodes(tree).find(
    (item) => item.props?.['data-testid'] === 'node-capability-local-file',
  );
  return node?.props?.['data-state'] ?? null;
}

test('组件：只读渲染展示形态/状态/能力/授权；无 button、无事件、无请求', () => {
  const tree = component.NodeCapabilityCard({ view: build() });
  assert.equal(tree.props['data-testid'], 'node-capability-card');
  const nodes = collectNodes(tree);
  assert.ok(!nodes.some((node) => node.type === 'Button' || node.type === 'button'), '不得有按钮');
  assert.ok(
    !nodes.some((node) => node.props && ('onClick' in node.props || 'onChange' in node.props || 'onSubmit' in node.props)),
    '不得有交互事件',
  );
  const text = visibleText(tree);
  assert.match(text, /个人专用工位/);
  assert.match(text, /在线/);
  assert.match(text, /已授权/);
  assert.match(text, /执行任务/);
  assert.match(text, /Shell 命令/);
  assert.ok(!text.includes('control:config-reload'), '不得显示裸能力 key');
  assert.ok(!text.includes('fingerprint-must-not-leak'), '不得显示指纹');
  assert.equal(localFileState(tree), 'authorized');

  const source = readFileSync(resolve(here, 'components', 'NodeCapabilityCard.tsx'), 'utf8');
  for (const banned of ['<Button', 'onClick', 'onChange', 'onSubmit', 'useState', 'useEffect', 'api.', 'fetch(', "from '../api'"]) {
    assert.ok(!source.includes(banned), `只读组件源码不得出现 ${banned}`);
  }
  assert.ok(source.includes('data-testid="node-capability-card"'));
});

test('组件：orphaned / 空 view / loading / error / unknown 都明确，不显示可用', () => {
  const orphan = build({ nodes: [row({ status: 'orphaned' })], localFileReadGranted: true });
  const orphanTree = component.NodeCapabilityCard({ view: orphan });
  const orphanText = visibleText(orphanTree);
  assert.match(orphanText, /已孤立/);
  assert.match(orphanText, /当前不可用/);
  assert.match(orphanText, /节点已孤立并停止派发/);
  assert.equal(localFileState(orphanTree), 'unavailable');

  const emptyText = visibleText(component.NodeCapabilityCard({ view: null }));
  assert.match(emptyText, /暂无本机能力数据/);
  assert.ok(!emptyText.includes('已授权'));

  assert.match(visibleText(component.NodeCapabilityCard({ view: null, loading: true })), /正在读取本机能力/);
  assert.match(visibleText(component.NodeCapabilityCard({ view: null, error: 'boom' })), /boom/);

  const unknownTree = component.NodeCapabilityCard({ view: buildNodeCapabilityView({}) });
  const unknownText = visibleText(unknownTree);
  assert.match(unknownText, /状态未知/);
  assert.match(unknownText, /授权状态未知/);
  assert.equal(localFileState(unknownTree), 'unknown');
});

console.log(`node-capability selftest ok (${passed} cases)`);

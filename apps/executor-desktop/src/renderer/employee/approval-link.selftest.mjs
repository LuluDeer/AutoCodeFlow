/**
 * C6 工具调用 ↔ 审批单关联展示（渲染层纯函数）自检 —— 裸 Node，无 Electron / 无真网。
 *
 * 运行：node src/renderer/employee/approval-link.selftest.mjs
 *
 * 判据（每条都能红）：
 *  ① 文案：zh/en 键位严格一致；「未关联」与「跳到…」都在位；
 *  ② 三态矩阵：有键且命中待审批 → pending、命中历史 → history、**有键却查不到** →
 *    missing、根本无键 → none；
 *  ③ 只有能跳的两态给 `anchorId`；`none` / `missing` 恒 null（**绝不渲染死链**）；
 *  ④ 同一张单同时在两处时**优先跳待审批**（更可能是他想要的）；
 *  ⑤ 短键只做展示：`apr-<uuid>-<16hex>` → `apr-…<末 6 位>`，跳转仍用原键；
 *  ⑥ 索引只收非空白字符串键（坏行不制造幽灵锚点）；
 *  ⑦ 接线（静态）：模型层把 `approvalId` 原样带出；工具调用行用 `call.approvalId`
 *    查表（**不按 toolName 猜**）；待审批卡/历史行各自挂锚点 id；SessionPane 把两处
 *    键集传下来。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const SOURCE_PATH = resolve(here, 'approval-link.ts');

function loadMod(locale) {
  const js = ts.transpileModule(readFileSync(SOURCE_PATH, 'utf8'), {
    fileName: SOURCE_PATH,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (spec === '../i18n') return { resolveRendererLocale: () => locale };
    throw new Error(`approval-link selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const zh = loadMod('zh');
const en = loadMod('en');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const KEY = 'apr-11111111-1111-4111-8111-111111111111-0123456789abcdef';
const KEY2 = 'apr-22222222-2222-4222-8222-222222222222-fedcba9876543210';

function idx({ pending = [], history = [] } = {}) {
  return zh.buildApprovalLinkIndex({ pendingKeys: pending, historyKeys: history });
}

function link(approvalId, index) {
  return zh.describeToolCallApprovalLink({ approvalId, index });
}

// ── ① 文案 ─────────────────────────────────────────────────────────────────

test('zh/en 文案键位严格一致', () => {
  assert.deepEqual(
    Object.keys(en.APPROVAL_LINK_TEXTS.en).sort(),
    Object.keys(zh.APPROVAL_LINK_TEXTS.zh).sort(),
  );
});

test('「未关联」与跳转提示两种语义都有文案', () => {
  assert.equal(zh.tApprovalLink('employee.approvalLink.none'), '未关联');
  assert.ok(zh.tApprovalLink('employee.approvalLink.missing').startsWith('未关联'));
  assert.ok(zh.tApprovalLink('employee.approvalLink.jumpPending').includes('待审批'));
  assert.ok(zh.tApprovalLink('employee.approvalLink.jumpHistory').includes('历史'));
});

test('英文侧同样区分「没键」与「查不到」', () => {
  assert.equal(en.tApprovalLink('employee.approvalLink.none'), 'Not linked');
  assert.notEqual(
    en.tApprovalLink('employee.approvalLink.missing'),
    en.tApprovalLink('employee.approvalLink.none'),
  );
});

// ── ② 三态矩阵 ──────────────────────────────────────────────────────────────

test('none：没有 approvalId（null/undefined/空白）⇒ 未关联，且无锚点', () => {
  for (const approvalId of [null, undefined, '', '   ']) {
    const view = link(approvalId, idx({ pending: [KEY] }));
    assert.equal(view.state, 'none', String(approvalId));
    assert.equal(view.label, '未关联');
    assert.equal(view.anchorId, null);
    assert.equal(view.approvalId, null);
    assert.equal(view.jumpTitle, null);
  }
});

test('pending：命中待审批单 ⇒ 可跳到该卡', () => {
  const view = link(KEY, idx({ pending: [KEY] }));
  assert.equal(view.state, 'pending');
  assert.equal(view.anchorId, zh.approvalPendingAnchorId(KEY));
  assert.equal(view.anchorId, `approval-pending-${KEY}`);
  assert.equal(view.approvalId, KEY, '跳转用原键，不用短键');
  assert.equal(view.jumpTitle, '跳到待审批单');
  assert.ok(view.label.includes(zh.shortApprovalKey(KEY)), view.label);
});

test('history：命中已决行 ⇒ 可跳到历史行', () => {
  const view = link(KEY, idx({ history: [KEY] }));
  assert.equal(view.state, 'history');
  assert.equal(view.anchorId, `approval-history-${KEY}`);
  assert.equal(view.jumpTitle, '跳到审批历史');
});

test('missing：有键但两处都查不到 ⇒ 未关联（审批单不在本会话），无死链', () => {
  const view = link(KEY, idx({ pending: [KEY2], history: [] }));
  assert.equal(view.state, 'missing');
  assert.equal(view.anchorId, null, '查不到就不给可点目标');
  assert.equal(view.jumpTitle, null);
  assert.ok(view.label.includes('审批单不在本会话'), view.label);
  assert.equal(view.approvalId, KEY, '键本身仍如实保留（事实不丢）');
});

// ── ④ 优先级 ───────────────────────────────────────────────────────────────

test('同一张单同时在两处 ⇒ 优先跳待审批', () => {
  const view = link(KEY, idx({ pending: [KEY], history: [KEY] }));
  assert.equal(view.state, 'pending');
});

// ── ⑤ 短键 ─────────────────────────────────────────────────────────────────

test('短键：长键保留前 4 与末 6，短键原样', () => {
  assert.equal(zh.shortApprovalKey(KEY), `apr-…${KEY.slice(-6)}`);
  assert.equal(zh.shortApprovalKey('apr-1'), 'apr-1');
  assert.equal(zh.shortApprovalKey('  apr-1  '), 'apr-1', '先 trim');
});

// ── ⑥ 索引 ─────────────────────────────────────────────────────────────────

test('索引只收非空白字符串键，缺省输入为空集', () => {
  const empty = zh.buildApprovalLinkIndex({});
  assert.equal(empty.pending.size, 0);
  assert.equal(empty.history.size, 0);

  const dirty = zh.buildApprovalLinkIndex({
    pendingKeys: [KEY, '', '   ', null, undefined, 42],
    historyKeys: null,
  });
  assert.deepEqual([...dirty.pending], [KEY]);
  assert.equal(dirty.history.size, 0);
});

test('锚点前缀不同 ⇒ 同一键不会产出重复 id', () => {
  assert.notEqual(zh.approvalPendingAnchorId(KEY), zh.approvalHistoryAnchorId(KEY));
});

// ── ⑦ 接线（静态）──────────────────────────────────────────────────────────

function read(file) {
  return readFileSync(resolve(here, file), 'utf8');
}

test('模型层：approvalId 原样带出（null 不兜底成猜）', () => {
  const model = read('model.ts');
  assert.ok(model.includes('approvalId?: string | null'), 'SessionToolCallView 声明该列');
  assert.ok(model.includes('approvalId: str(row.approvalId)'), '归一逐列原样取');
});

test('工具调用行：按 call.approvalId 查表，并给可点的跳转按钮', () => {
  const src = read('SessionPaneParts.tsx');
  assert.ok(src.includes('describeToolCallApprovalLink({'), '调用纯函数');
  assert.ok(src.includes('approvalId: call.approvalId'), '键来自 approvalId');
  assert.ok(src.includes('jumpToAnchor(approvalLink.anchorId)'), '点了才滚');
  assert.ok(src.includes('data-approval-link={approvalLink.state}'), '状态可断言');
  // 不猜配对：不得出现按工具名找审批的写法。
  assert.equal(src.includes('toolName === item.toolName'), false);
});

test('两处锚点：待审批卡与历史行各自挂 id', () => {
  assert.ok(read('SessionPaneParts.tsx').includes('id={approvalPendingAnchorId(item.approvalKey)}'));
  assert.ok(read('SessionApprovalHistory.tsx').includes('id={approvalHistoryAnchorId(row.approvalKey)}'));
});

test('SessionPane：把两处键集传给工具调用列表', () => {
  const pane = read('SessionPane.tsx');
  assert.ok(pane.includes('approvalPendingKeys={approvalPendingKeys}'));
  assert.ok(pane.includes('approvalHistoryKeys={approvalHistoryKeys}'));
  assert.ok(pane.includes('approvals.map((row) => row.approvalKey)'));
  assert.ok(pane.includes('approvalHistory.map((row) => row.approvalKey)'));
});

console.log(`\n${passed} ok`);

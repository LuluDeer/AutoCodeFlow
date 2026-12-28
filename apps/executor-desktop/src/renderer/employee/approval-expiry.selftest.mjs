/**
 * C8 审批时效展示口径（渲染层纯函数）自检 —— 裸 Node，无 Electron / 无浏览器 / 无真网。
 *
 * 运行：node src/renderer/employee/approval-expiry.selftest.mjs
 *
 * 判据（每条都能红）：
 *  ① 文案：zh/en 键位严格一致；四类结论都在位（还有 N 天 / 今天到期 / 系统已关闭 /
 *    未提供时效）；
 *  ② 三态矩阵：`now < expiresAt - 24h` → normal、24h 内 → dueSoon、已到期 → expired、
 *    缺字段/坏值 → unknown；
 *  ③ 边界逐点：剩 24h 整 → dueSoon、剩 24h+1ms → normal、剩 0ms → expired；
 *  ④ 「已到期」与「系统已关闭」分开说：只有 `status='expired'` 才敢说被关掉并给
 *    `closedAt`；granted 但过了有效期只能说「已过有效期」（`closedAt` 恒 null）；
 *  ⑤ 天数向上取整（剩 2.5 天 → 还有 3 天；剩 25 小时 → 还有 2 天）；
 *  ⑥ **客户端不硬编码 TTL**：本模块源码里不得出现 7 天/604800000 这类字面量
 *    （口径只在服务端，客户端只用服务端给的 `expiresAt`）；
 *  ⑦ 语气映射：expired→danger、dueSoon→warning、其余→muted（未知不冒充正常）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const SOURCE_PATH = resolve(here, 'approval-expiry.ts');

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
    throw new Error(`approval-expiry selftest: 未注入依赖 ${spec}`);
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

const NOW = Date.parse('2026-12-01T00:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function iso(ms) {
  return new Date(ms).toISOString();
}

function describe_(over = {}) {
  return zh.describeApprovalExpiry({ expiresAt: iso(NOW + 3 * DAY), now: NOW, ...over });
}

// ── ① 文案 ─────────────────────────────────────────────────────────────────

test('zh/en 文案键位严格一致', () => {
  assert.deepEqual(
    Object.keys(en.APPROVAL_EXPIRY_TEXTS.en).sort(),
    Object.keys(zh.APPROVAL_EXPIRY_TEXTS.zh).sort(),
  );
});

test('四类结论文案都在位（中文原文）', () => {
  assert.equal(zh.tApprovalExpiry('employee.approvalExpiry.days', 5), '还有 5 天');
  assert.equal(zh.tApprovalExpiry('employee.approvalExpiry.today'), '今天到期');
  assert.equal(zh.tApprovalExpiry('employee.approvalExpiry.closed'), '系统已关闭（超时）');
  assert.equal(zh.tApprovalExpiry('employee.approvalExpiry.unknown'), '未提供时效');
});

test('英文单复数分开说（1 day / 2 days）', () => {
  assert.equal(en.tApprovalExpiry('employee.approvalExpiry.days', 1), '1 day left');
  assert.equal(en.tApprovalExpiry('employee.approvalExpiry.days', 2), '2 days left');
});

// ── ② 三态矩阵 ──────────────────────────────────────────────────────────────

test('normal：now < expiresAt - 24h ⇒ 还有 N 天', () => {
  const view = describe_({ expiresAt: iso(NOW + 3 * DAY) });
  assert.equal(view.state, 'normal');
  assert.equal(view.label, '还有 3 天');
  assert.equal(view.remainingMs, 3 * DAY);
  assert.equal(view.closedAt, null);
});

test('dueSoon：24h 内 ⇒ 今天到期', () => {
  const view = describe_({ expiresAt: iso(NOW + 5 * HOUR) });
  assert.equal(view.state, 'dueSoon');
  assert.equal(view.label, '今天到期');
});

test('expired：已过期且系统收口 ⇒ 系统已关闭（超时）+ 关闭时刻', () => {
  const closedAt = iso(NOW - 1000);
  const view = describe_({
    expiresAt: iso(NOW - 1000),
    status: 'expired',
    expiredAt: closedAt,
  });
  assert.equal(view.state, 'expired');
  assert.equal(view.label, '系统已关闭（超时）');
  assert.equal(view.closedAt, closedAt);
  assert.ok(view.remainingMs <= 0);
});

test('expired 但没被系统关掉（granted 过有效期）⇒ 只说已过有效期，不给关闭时刻', () => {
  const view = describe_({
    expiresAt: iso(NOW - 1000),
    status: 'granted',
    expiredAt: iso(NOW - 500),
  });
  assert.equal(view.state, 'expired');
  assert.equal(view.label, '已过有效期');
  assert.equal(view.closedAt, null, 'status 不是 expired 时不得冒充系统关闭');
});

test('unknown：缺字段/空串/坏值一律未提供时效（不拿 createdAt 猜）', () => {
  for (const expiresAt of [null, undefined, '', '   ', 'not-a-date']) {
    const view = describe_({ expiresAt });
    assert.equal(view.state, 'unknown', `expiresAt=${JSON.stringify(expiresAt)}`);
    assert.equal(view.label, '未提供时效');
    assert.equal(view.remainingMs, null);
    assert.equal(view.closedAt, null);
  }
});

test('now 传 Date 与传毫秒等价', () => {
  const a = describe_({ now: NOW });
  const b = describe_({ now: new Date(NOW) });
  assert.equal(a.state, b.state);
  assert.equal(a.remainingMs, b.remainingMs);
});

// ── ③ 边界 ─────────────────────────────────────────────────────────────────

test('边界：剩 24h 整 ⇒ dueSoon（阈值含等号）', () => {
  assert.equal(describe_({ expiresAt: iso(NOW + DAY) }).state, 'dueSoon');
});

test('边界：剩 24h+1ms ⇒ normal', () => {
  assert.equal(describe_({ expiresAt: iso(NOW + DAY + 1) }).state, 'normal');
});

test('边界：剩 0ms ⇒ expired（到点即到期）', () => {
  const view = describe_({ expiresAt: iso(NOW) });
  assert.equal(view.state, 'expired');
  assert.equal(view.remainingMs, 0);
});

// ── ⑤ 天数取整 ─────────────────────────────────────────────────────────────

test('天数向上取整：剩 2.5 天 ⇒ 还有 3 天（不说得更近）', () => {
  assert.equal(describe_({ expiresAt: iso(NOW + 2.5 * DAY) }).label, '还有 3 天');
});

test('天数向上取整：剩 25 小时 ⇒ 还有 2 天', () => {
  assert.equal(describe_({ expiresAt: iso(NOW + 25 * HOUR) }).label, '还有 2 天');
});

// ── ⑥ 客户端不硬编码 TTL ────────────────────────────────────────────────────

test('源码不含 7 天/604800000 这类 TTL 字面量（口径只在服务端）', () => {
  const src = readFileSync(SOURCE_PATH, 'utf8');
  for (const banned of ['604800000', '7 * 24', '7 * 86400']) {
    assert.equal(src.includes(banned), false, `不得出现 ${banned}`);
  }
  // 唯一的展示阈值是 24h，且被显式标注「不是 TTL」。
  assert.ok(src.includes('APPROVAL_DUE_SOON_MS'));
  assert.ok(src.includes('这不是审批 TTL'));
});

// ── ⑦ 语气 ─────────────────────────────────────────────────────────────────

test('语气映射：expired→danger、dueSoon→warning、normal/unknown→muted', () => {
  assert.equal(zh.approvalExpiryTone('expired'), 'danger');
  assert.equal(zh.approvalExpiryTone('dueSoon'), 'warning');
  assert.equal(zh.approvalExpiryTone('normal'), 'muted');
  assert.equal(zh.approvalExpiryTone('unknown'), 'muted');
});

console.log(`\n${passed} ok`);

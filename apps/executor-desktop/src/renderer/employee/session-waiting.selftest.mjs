/**
 * R68-C2（Wave 32）等待原因三态 / 自动续跑倒计时 渲染层自检（裸 Node + ts.transpileModule）。
 *
 * 运行：node src/renderer/employee/session-waiting.selftest.mjs
 *
 * 覆盖：
 *  ① `normalizeWaitingKind`：只认服务端封闭值域，其余 null（**不猜**）；
 *  ② `resolveAutoResumeCountdown`：窗口内向上取整 / 到点即消失 / 不可解析不编造 /
 *     超窗收敛到 60s / 第 N 次的 N 归一；
 *  ③ `resolveWaitingBanner` 三态表格 + 「服务端没给 kind 时**绝不**本地猜前缀」；
 *  ④ `showsNeedsMeBadge` 只认布尔 true；
 *  ⑤ 文案：zh/en 成对、参数插值正确、不含 approvalKey 之类技术术语；
 *  ⑥ 源码护栏：接线点存在（model 透出、SessionPane 渲染、旧的原样打印已删除）。
 *
 * 说明：本自检**不**渲染 SessionPane 组件（它依赖 api/stream/ui 一大串替身）。
 * 组件层的证据是第⑥项源码护栏 + typecheck，不是真实渲染 —— 见回报的覆盖边界。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`session-waiting selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const waiting = loadTsModule(resolve(here, 'session-waiting.ts'));
const model = loadTsModule(resolve(here, 'model.ts'));
const texts = loadTsModule(resolve(here, 'texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});

const passed = [];
function test(name, fn) {
  fn();
  passed.push(name);
  console.log(`ok - ${name}`);
}

const NOW = Date.parse('2026-12-26T03:00:00.000Z');
const iso = (offsetMs) => new Date(NOW + offsetMs).toISOString();

// ── ① 值域校验 ────────────────────────────────────────────────────────────
test('normalizeWaitingKind：三态原样，其余一律 null（不猜成 approval）', () => {
  assert.equal(waiting.normalizeWaitingKind('approval'), 'approval');
  assert.equal(waiting.normalizeWaitingKind('auto_resume'), 'auto_resume');
  assert.equal(waiting.normalizeWaitingKind('other'), 'other');
  for (const bad of [
    null,
    undefined,
    '',
    'APPROVAL',
    'Approval',
    'auto-resume',
    'auto_resume ',
    'approval_x',
    0,
    [],
    {},
    true,
  ]) {
    assert.equal(waiting.normalizeWaitingKind(bad), null, `${String(bad)} 应归 null`);
  }
});

// ── ② 倒计时 ──────────────────────────────────────────────────────────────
test('倒计时：窗口内向上取整（37.4s ⇒ 38 秒）', () => {
  const cd = waiting.resolveAutoResumeCountdown({
    resumeAt: iso(37_400),
    autoResumeCount: 1,
    now: NOW,
  });
  assert.equal(cd.remainingSec, 38);
  assert.equal(cd.attempt, 1);
  assert.equal(cd.remainingMs, 37_400);
});

test('倒计时：整 60 秒给 60，59.001 秒也给 60（不四舍五入成 59）', () => {
  assert.equal(
    waiting.resolveAutoResumeCountdown({ resumeAt: iso(60_000), now: NOW }).remainingSec,
    60,
  );
  assert.equal(
    waiting.resolveAutoResumeCountdown({ resumeAt: iso(59_001), now: NOW }).remainingSec,
    60,
  );
});

test('倒计时：到点/过期 ⇒ null（绝不留「0 秒后」）', () => {
  for (const offset of [0, -1, -60_000]) {
    assert.equal(
      waiting.resolveAutoResumeCountdown({ resumeAt: iso(offset), now: NOW }),
      null,
      `offset=${offset} 应消失`,
    );
  }
});

test('倒计时：resumeAt 缺失/不可解析 ⇒ null（不编时刻）', () => {
  for (const bad of [null, undefined, '', '   ', 'not-a-date', new Date('Invalid'), 42]) {
    assert.equal(
      waiting.resolveAutoResumeCountdown({ resumeAt: bad, now: NOW }),
      null,
      `${String(bad)} 应 null`,
    );
  }
  // now 本身非法也不编
  assert.equal(
    waiting.resolveAutoResumeCountdown({ resumeAt: iso(30_000), now: Number.NaN }),
    null,
  );
});

test('倒计时：明显超前（陈旧投影/时钟偏差）收敛到 60 秒，不显示荒唐数字', () => {
  const cd = waiting.resolveAutoResumeCountdown({ resumeAt: iso(180_000), now: NOW });
  assert.equal(cd.remainingSec, 60);
  assert.equal(cd.remainingMs, 60_000);
});

test('倒计时：第 N 次的 N 归一到 >=1（0/缺席/负数都算第 1 次）', () => {
  assert.equal(waiting.normalizeAttempt(0), 1);
  assert.equal(waiting.normalizeAttempt(-3), 1);
  assert.equal(waiting.normalizeAttempt(undefined), 1);
  assert.equal(waiting.normalizeAttempt('2'), 1);
  assert.equal(waiting.normalizeAttempt(2), 2);
  assert.equal(waiting.normalizeAttempt(2.9), 2);
});

// ── ③ 三态文案模型 ────────────────────────────────────────────────────────
test('banner：approval ⇒ 一句「等你批准」，无参数、不打印 approvalKey', () => {
  const b = waiting.resolveWaitingBanner({
    waitingKind: 'approval',
    waitingFor: '等待审批 apr-x',
    resumeAt: null,
    now: NOW,
  });
  assert.deepEqual(b, {
    key: 'employee.session.waitingApproval',
    args: [],
    tone: 'warning',
  });
  assert.ok(!JSON.stringify(b).includes('apr-x'));
});

test('banner：auto_resume 窗口内 ⇒ 倒计时（秒 + 第 N 次）', () => {
  const b = waiting.resolveWaitingBanner({
    waitingKind: 'auto_resume',
    waitingFor: 'auto_resume',
    resumeAt: iso(42_000),
    autoResumeCount: 1,
    now: NOW,
  });
  assert.deepEqual(b, {
    key: 'employee.session.autoResumeCountdown',
    args: [42, 1],
    tone: 'info',
  });
});

test('banner：auto_resume 已到点/无 resumeAt ⇒ 静态「系统会自动重试」，不显示 0 秒', () => {
  for (const resumeAt of [null, iso(-1)]) {
    const b = waiting.resolveWaitingBanner({
      waitingKind: 'auto_resume',
      waitingFor: 'auto_resume',
      resumeAt,
      autoResumeCount: 1,
      now: NOW,
    });
    assert.deepEqual(b, {
      key: 'employee.session.autoResumePending',
      args: [],
      tone: 'info',
    });
  }
});

test('banner：other 有原文 ⇒ 如实显示「等待：<原文>」；空值 ⇒ null（不留空行）', () => {
  const b = waiting.resolveWaitingBanner({
    waitingKind: 'other',
    waitingFor: '等待执行器 asg-1 澄清回复',
    now: NOW,
  });
  assert.deepEqual(b, {
    key: 'employee.session.waitingFor',
    args: ['等待执行器 asg-1 澄清回复'],
    tone: 'warning',
  });
  for (const empty of [null, undefined, '', '   ']) {
    assert.equal(
      waiting.resolveWaitingBanner({ waitingKind: 'other', waitingFor: empty, now: NOW }),
      null,
    );
    assert.equal(waiting.resolveWaitingBanner({ waitingFor: empty, now: NOW }), null);
  }
});

test('banner：服务端没给 kind 时**绝不**本地猜前缀（auto_resume 仍按原文显示）', () => {
  // 关键反例：旧中台/缓存缺 waitingKind，若渲染层偷偷按字符串分类，
  // 这里就会变成 autoResumePending —— 那正是本轮要消灭的「客户端再写一份事实源」。
  const b = waiting.resolveWaitingBanner({
    waitingKind: null,
    waitingFor: 'auto_resume',
    resumeAt: iso(30_000),
    now: NOW,
  });
  assert.deepEqual(b, {
    key: 'employee.session.waitingFor',
    args: ['auto_resume'],
    tone: 'warning',
  });
  // 非法 kind 与缺席同族处理
  assert.equal(
    waiting.resolveWaitingBanner({ waitingKind: 'bogus', waitingFor: 'x', now: NOW }).key,
    'employee.session.waitingFor',
  );
});

test('banner：完整会话缺 waitingFor（终态恢复）⇒ null', () => {
  assert.equal(
    waiting.resolveWaitingBanner({
      waitingKind: null,
      waitingFor: null,
      resumeAt: null,
      autoResumeCount: 1,
      now: NOW,
    }),
    null,
  );
});

test('showsNeedsMeBadge：只认布尔 true', () => {
  assert.equal(waiting.showsNeedsMeBadge(true), true);
  for (const bad of [false, 'true', 1, 'yes', null, undefined, {}]) {
    assert.equal(waiting.showsNeedsMeBadge(bad), false, `${String(bad)} 不得标「在等我」`);
  }
});

// ── ④ model 归一接线 ──────────────────────────────────────────────────────
test('model：detail 透出 waitingKind/resumeAt/autoResumeCount，坏形状回落 null', () => {
  const ok = model.normalizeSessionDetail({
    session: {
      id: 's-1',
      status: 'waiting_input',
      waitingFor: 'auto_resume',
      waitingKind: 'auto_resume',
      resumeAt: '2026-12-26T03:01:00.000Z',
      autoResumeCount: 1,
    },
    steps: [],
    toolCalls: [],
  });
  assert.equal(ok.session.waitingKind, 'auto_resume');
  assert.equal(ok.session.resumeAt, '2026-12-26T03:01:00.000Z');
  assert.equal(ok.session.autoResumeCount, 1);

  const bad = model.normalizeSessionDetail({
    session: { id: 's-2', waitingKind: 42, resumeAt: 7, autoResumeCount: 'x' },
  });
  assert.equal(bad.session.waitingKind, null);
  assert.equal(bad.session.resumeAt, null);
  assert.equal(bad.session.autoResumeCount, null);
});

test('model：列表行只在 needsMe === true 时带该键（缺键不猜）', () => {
  const withFlag = model.normalizeSessionItem({
    sessionId: 's-1',
    status: 'waiting_input',
    needsMe: true,
  });
  assert.equal(withFlag.needsMe, true);

  for (const row of [
    { sessionId: 's-2', status: 'waiting_input' },
    { sessionId: 's-3', status: 'waiting_input', needsMe: false },
    { sessionId: 's-4', status: 'waiting_input', needsMe: 'true' },
  ]) {
    assert.ok(!('needsMe' in model.normalizeSessionItem(row)), '不得凭空加 needsMe');
  }
});

// ── ⑤ 文案 ────────────────────────────────────────────────────────────────
test('文案：zh/en 成对且插值正确', () => {
  const zh = texts.EMPLOYEE_TEXTS.zh;
  const en = texts.EMPLOYEE_TEXTS.en;
  for (const key of [
    'employee.session.waitingApproval',
    'employee.session.autoResumeCountdown',
    'employee.session.autoResumePending',
    'employee.session.needsMe',
  ]) {
    assert.ok(key in zh, `zh 缺 ${key}`);
    assert.ok(key in en, `en 缺 ${key}`);
  }
  assert.equal(zh['employee.session.autoResumeCountdown'](42, 1), '42 秒后自动重试（第 1 次）');
  assert.equal(en['employee.session.autoResumeCountdown'](42, 1), 'Retrying automatically in 42s (attempt 1)');
  assert.equal(typeof zh['employee.session.waitingApproval'], 'string');
  assert.equal(typeof en['employee.session.waitingApproval'], 'string');
});

test('文案：不把 approvalKey / 机器码暴露给业务用户', () => {
  const zh = texts.EMPLOYEE_TEXTS.zh;
  const en = texts.EMPLOYEE_TEXTS.en;
  for (const key of [
    'employee.session.waitingApproval',
    'employee.session.autoResumePending',
    'employee.session.needsMe',
  ]) {
    assert.ok(!/approval/i.test(zh[key]), `zh ${key} 不该出现 approval 字样`);
    assert.ok(!/auto_resume/.test(zh[key]), `zh ${key} 不该直出机器码`);
    assert.ok(!/auto_resume/.test(en[key]), `en ${key} 不该直出机器码`);
  }
});

// ── ⑥ 源码护栏 ────────────────────────────────────────────────────────────
test('源码：SessionPane 走 resolveWaitingBanner，且旧的原样打印已删除', () => {
  const pane = readFileSync(resolve(here, 'SessionPane.tsx'), 'utf8');
  assert.ok(pane.includes("from './session-waiting'"), 'SessionPane 需 import session-waiting');
  assert.ok(pane.includes('resolveWaitingBanner('), 'SessionPane 需调 resolveWaitingBanner');
  assert.ok(
    pane.includes('data-testid="employee-session-waiting"'),
    '等待行需带稳定 testid 供 e2e 断言',
  );
  assert.ok(
    !pane.includes("tEmployee('employee.session.waitingFor', detail.session.waitingFor)"),
    '旧的「原样打印 waitingFor」必须已删除',
  );
  assert.ok(pane.includes('useWaitingClock('), '倒计时需要 1s 秒针');
  assert.ok(
    pane.includes("detail?.session.waitingKind === 'auto_resume'"),
    '秒针只在 auto_resume 时挂',
  );
});

/** 去掉块注释与行注释：源码护栏只该看**代码**，不该被注释里的示例字面量绊倒。 */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

test('源码：model 只归一形状，不做三态分类（不在渲染层复制事实源）', () => {
  const src = readFileSync(resolve(here, 'model.ts'), 'utf8');
  assert.ok(src.includes('waitingKind: str(s.waitingKind)'), 'model 需透出 waitingKind');
  assert.ok(src.includes('resumeAt: str(s.resumeAt)'), 'model 需透出 resumeAt');
  assert.ok(src.includes('autoResumeCount: num(s.autoResumeCount)'), 'model 需透出 autoResumeCount');
  const code = stripComments(src);
  assert.ok(!code.includes('auto_resume'), 'model 代码里不得出现 auto_resume 字面量（不猜）');
  assert.ok(!code.includes('等待审批'), 'model 代码里不得出现审批前缀（前缀只在中台）');
});

console.log(`\nsession-waiting selftest: ${passed.length} passed`);

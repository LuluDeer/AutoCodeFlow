/**
 * C12（Wave 29）员工会话独立窗口（pop-out）渲染层自检（裸 Node，无 DOM）。
 *
 * 运行：node src/renderer/employee/employee-popout.selftest.mjs
 * 覆盖：
 *  ① 归一：UUID 形状、大小写、trim、长度上限、employeeId 类型不对要拒绝（不得静默当缺省）、
 *    未知键（token/path/url）不进 detail；
 *  ② 桥判定：无 window / 无 electronAPI / 缺方法 / 有方法；
 *  ③ 请求开窗：非法入参零副作用（桥不调用）、只传白名单两枚键、桥抛错 → false；
 *  ④ 深链消费：入队 → 单次消费派发 acf:employee-popout-open（detail 精确相等）、
 *    重复入队只留最后一次、二次 drain 不再派发；
 *  ⑤ 无 window 环境（服务端渲染/单测）不抛错。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const SESSION_ID = '11111111-2222-4333-8444-555555555555';
const OTHER_SESSION_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const EMPLOYEE_ID = '99999999-8888-4777-8666-555555555555';

/** 单文件转译求值：本模块零 import，直接给 CommonJS 外壳即可。 */
function loadTsModule(file) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
    fileName: file,
  }).outputText;
  const module = { exports: {} };
  const requireStub = () => {
    throw new Error('employee-popout 不得 require 任何模块');
  };
  new Function('exports', 'module', 'require', js)(module.exports, module, requireStub);
  return module.exports;
}

const mod = loadTsModule(resolve(here, 'employee-popout.ts'));
const deeplinkMod = loadTsModule(resolve(here, '../../main/deeplink.ts'));
const {
  EMPLOYEE_POPOUT_ID_RE,
  EMPLOYEE_POPOUT_OPEN_EVENT,
  drainPendingEmployeePopoutOpen,
  isEmployeePopoutSupported,
  normalizeEmployeePopoutTarget,
  queueEmployeePopoutOpen,
  requestEmployeePopout,
  resetEmployeePopoutStateForTest,
} = mod;

let cases = 0;
function check(name, fn) {
  fn();
  cases += 1;
  console.log(`  ok  ${name}`);
}

/** 假 window：记录 dispatchEvent 的事件，electronAPI 由用例传入。 */
function fakeWindow(api) {
  const events = [];
  const host = {
    events,
    dispatchEvent(event) {
      events.push(event);
      return true;
    },
  };
  if (api !== undefined) host.electronAPI = api;
  return host;
}

function withWindow(host, fn) {
  const previous = globalThis.window;
  globalThis.window = host;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
}

// ── ① 归一 ──────────────────────────────────────────────────────────────────
check('归一：合法两枚 id 精确相等，未知键不进 detail', () => {
  const target = normalizeEmployeePopoutTarget({
    sessionId: ` ${SESSION_ID} `,
    employeeId: EMPLOYEE_ID,
    token: 'secret',
    path: '/etc/passwd',
    url: 'acf://employee?session=1',
  });
  assert.deepEqual(target, { sessionId: SESSION_ID, employeeId: EMPLOYEE_ID });
  assert.deepEqual(Object.keys(target).sort(), ['employeeId', 'sessionId']);
});

check('归一：employeeId 缺省时只有 sessionId 一枚键', () => {
  const target = normalizeEmployeePopoutTarget({ sessionId: SESSION_ID });
  assert.deepEqual(target, { sessionId: SESSION_ID });
  assert.equal('employeeId' in target, false);
});

check('归一：非法形态一律 null（含 employeeId 类型不对/空串/坏形状）', () => {
  const bad = [
    undefined,
    null,
    'x',
    42,
    [],
    {},
    { sessionId: '' },
    { sessionId: 'not-a-uuid' },
    { sessionId: `${SESSION_ID}0` },
    { sessionId: SESSION_ID, employeeId: 123 },
    { sessionId: SESSION_ID, employeeId: '' },
    { sessionId: SESSION_ID, employeeId: 'nope' },
    { sessionId: `${'a'.repeat(80)}-1111-4111-8111-111111111111` },
  ];
  for (const input of bad) {
    assert.equal(normalizeEmployeePopoutTarget(input), null, `应拒绝: ${JSON.stringify(input)}`);
  }
});

check('归一：大小写不敏感（UUID 十六进制）', () => {
  assert.deepEqual(
    normalizeEmployeePopoutTarget({ sessionId: SESSION_ID.toUpperCase() }),
    { sessionId: SESSION_ID.toUpperCase() },
  );
});

// ── ② 桥判定 ────────────────────────────────────────────────────────────────
check('桥判定：无 window / 无 electronAPI / 缺方法 → 不支持', () => {
  const previous = globalThis.window;
  delete globalThis.window;
  assert.equal(isEmployeePopoutSupported(), false, '无 window');
  if (previous !== undefined) globalThis.window = previous;
  assert.equal(isEmployeePopoutSupported(fakeWindow(undefined)), false, '无 electronAPI');
  assert.equal(isEmployeePopoutSupported(fakeWindow({})), false, '缺方法');
  assert.equal(isEmployeePopoutSupported(fakeWindow({ employeeSessionPopout: 'x' })), false, '方法不是函数');
});

check('桥判定：有方法 → 支持（从 window.electronAPI 自动读取）', () => {
  const host = fakeWindow({ employeeSessionPopout: () => undefined });
  withWindow(host, () => {
    assert.equal(isEmployeePopoutSupported(), true);
  });
});

// ── ③ 请求开窗 ──────────────────────────────────────────────────────────────
check('请求开窗：只投白名单两枚键，返回 true', () => {
  const calls = [];
  const host = fakeWindow({ employeeSessionPopout: (target) => calls.push(target) });
  withWindow(host, () => {
    const ok = requestEmployeePopout({ sessionId: SESSION_ID, employeeId: EMPLOYEE_ID, token: 'secret' });
    assert.equal(ok, true);
  });
  assert.equal(calls.length, 1, '只调一次桥');
  assert.deepEqual(calls[0], { sessionId: SESSION_ID, employeeId: EMPLOYEE_ID });
  assert.deepEqual(Object.keys(calls[0]).sort(), ['employeeId', 'sessionId']);
});

check('请求开窗：非法入参零副作用（桥一次都不调用）', () => {
  const calls = [];
  const host = fakeWindow({ employeeSessionPopout: (target) => calls.push(target) });
  withWindow(host, () => {
    assert.equal(requestEmployeePopout({ sessionId: 'nope' }), false);
    assert.equal(requestEmployeePopout(null), false);
    assert.equal(requestEmployeePopout({ sessionId: SESSION_ID, employeeId: 7 }), false);
  });
  assert.equal(calls.length, 0);
});

check('请求开窗：缺桥 / 桥抛错 → false（不抛给 UI）', () => {
  assert.equal(requestEmployeePopout({ sessionId: SESSION_ID }, fakeWindow(undefined)), false);
  const throwing = fakeWindow({
    employeeSessionPopout: () => {
      throw new Error('ipc down');
    },
  });
  assert.equal(requestEmployeePopout({ sessionId: SESSION_ID }, throwing), false);
});

// ── ④ 深链消费 ──────────────────────────────────────────────────────────────
check('深链消费：入队 → 单次 drain 派发同一事件与白名单 detail', () => {
  resetEmployeePopoutStateForTest();
  const host = fakeWindow({});
  withWindow(host, () => {
    assert.equal(queueEmployeePopoutOpen({ sessionId: SESSION_ID, employeeId: EMPLOYEE_ID }), true);
    assert.equal(drainPendingEmployeePopoutOpen(), true);
    assert.equal(host.events.length, 1);
    assert.equal(host.events[0].type, EMPLOYEE_POPOUT_OPEN_EVENT);
    assert.deepEqual(host.events[0].detail, { sessionId: SESSION_ID, employeeId: EMPLOYEE_ID });
    assert.equal(drainPendingEmployeePopoutOpen(), false, '单次消费：第二次不再派发');
    assert.equal(host.events.length, 1);
  });
});

check('深链消费：重复入队只留最后一次（不把用户带回旧会话）', () => {
  resetEmployeePopoutStateForTest();
  const host = fakeWindow({});
  withWindow(host, () => {
    queueEmployeePopoutOpen({ sessionId: SESSION_ID, employeeId: EMPLOYEE_ID });
    queueEmployeePopoutOpen({ sessionId: OTHER_SESSION_ID, employeeId: EMPLOYEE_ID });
    assert.equal(drainPendingEmployeePopoutOpen(), true);
    assert.deepEqual(host.events[0].detail, { sessionId: OTHER_SESSION_ID, employeeId: EMPLOYEE_ID });
  });
});

check('深链消费：非法入参不入队，drain 返回 false', () => {
  resetEmployeePopoutStateForTest();
  const host = fakeWindow({});
  withWindow(host, () => {
    assert.equal(queueEmployeePopoutOpen({ sessionId: 'nope' }), false);
    assert.equal(queueEmployeePopoutOpen(undefined), false);
    assert.equal(drainPendingEmployeePopoutOpen(), false);
    assert.equal(host.events.length, 0);
  });
});

// ── ⑤ 无 window 环境 ────────────────────────────────────────────────────────
check('无 window：请求/消费一律安全返回 false，不抛错', () => {
  resetEmployeePopoutStateForTest();
  const previous = globalThis.window;
  delete globalThis.window;
  try {
    assert.equal(isEmployeePopoutSupported(), false);
    assert.equal(requestEmployeePopout({ sessionId: SESSION_ID }), false);
    assert.equal(queueEmployeePopoutOpen({ sessionId: SESSION_ID }), true, '入队本身纯内存');
    assert.equal(drainPendingEmployeePopoutOpen(), false, '没有 window 就不派发');
  } finally {
    if (previous !== undefined) globalThis.window = previous;
    resetEmployeePopoutStateForTest();
  }
});

check('事件名与主进程深链口径一致（字面量守卫）', () => {
  assert.equal(EMPLOYEE_POPOUT_OPEN_EVENT, 'acf:employee-popout-open');
});

// ── ⑥ BUG-PLAT-10：与主进程 deeplink.ts ID 校验契约端到端对齐 ────────────────
check('BUG-PLAT-10：deeplink.ts 与 employee-popout.ts 使用完全一致的 UUID 形状正则', () => {
  assert.equal(
    deeplinkMod.EMPLOYEE_SESSION_ID_RE.source,
    EMPLOYEE_POPOUT_ID_RE.source,
    '两侧员工会话/员工 ID 正则必须逐字符一致，避免深链放行后渲染层静默丢弃',
  );
});

check('BUG-PLAT-10：deeplink.ts 放行的合法 sessionId 永不被 employee-popout.ts 丢弃，非法 ?employee= 仅丢该字段', () => {
  const validUrls = [
    `autocodeflow://employee-session/${SESSION_ID}`,
    `autocodeflow://employee-session/${SESSION_ID.toUpperCase()}`,
    `autocodeflow://employee-session/${SESSION_ID}?employee=${EMPLOYEE_ID}`,
    `autocodeflow://employee-session/${SESSION_ID}?employee=not-a-uuid`,
    `autocodeflow://employee-session/${SESSION_ID}?employee=emp_01`,
    `acf://employee?session=${SESSION_ID}&employee=bad_emp`,
  ];
  for (const url of validUrls) {
    resetEmployeePopoutStateForTest();
    const parsed = deeplinkMod.parseDeepLink(url);
    assert.ok(parsed && parsed.tab === 'employee' && parsed.employeeSessionId, `应解析成功: ${url}`);
    const host = fakeWindow({});
    withWindow(host, () => {
      const queued = queueEmployeePopoutOpen({
        sessionId: parsed.employeeSessionId,
        employeeId: parsed.employeeId,
      });
      assert.equal(queued, true, `deeplink 放行的载荷不得被 employee-popout 静默丢弃: ${url}`);
      assert.equal(drainPendingEmployeePopoutOpen(), true);
      assert.equal(host.events.length, 1);
      assert.equal(host.events[0].detail.sessionId, parsed.employeeSessionId);
      assert.equal(host.events[0].detail.employeeId, parsed.employeeId);
    });
  }
  assert.equal(
    deeplinkMod.parseDeepLink('autocodeflow://employee-session/sess_01-A'),
    null,
    '非 UUID sessionId 必须在 deeplink.ts 阶段 fail-closed',
  );
  assert.equal(
    normalizeEmployeePopoutTarget({ sessionId: 'sess_01-A' }),
    null,
    '非 UUID sessionId 在 employee-popout.ts 同样拒绝',
  );
});

console.log(`\nemployee-popout.selftest: ${cases} cases passed`);

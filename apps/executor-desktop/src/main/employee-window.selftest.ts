/**
 * employee-window.selftest.ts — C12（Wave 29）员工会话独立窗口（pop-out）自检。
 *
 * 无 electron / 无真窗：用**假句柄**直驱 employee-window.ts 的真实分支。断言：
 *   ① 入参白名单：非对象 / 数组 / 非 UUID / employeeId 形状坏 / 未知键 → rejected 且
 *      **零副作用**（create 未被调用、单例仍为空、无深链投递）；
 *   ② 深链形态：`{ tab:'employee', employeeSessionId, employeeId? }`，did-finish-load
 *      **之前**不投递，且载荷只有白名单两枚键（token/path 之类不进）；
 *   ③ 单例：第二次 open → focused（create 不增），并立即补发一次深链；
 *   ④ 生命周期：closed 清引用（getEmployeeSessionWindow() === null）→ 再开是新窗；
 *      已销毁但未回调 closed 的句柄视同不存在；旧窗口迟到的 closed 不清新窗口；
 *   ⑤ 失败路径：create 返回 null → rejected('create-failed')，无残留单例；
 *      加载完成前窗口已销毁 → 不投递。
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/employee-window.selftest.js
 */
import assert from 'node:assert/strict';
import {
  getEmployeeSessionWindow,
  isEmployeeSessionIdShape,
  normalizeEmployeeSessionTarget,
  openEmployeeSessionWindow,
  resetEmployeeSessionWindowForTest,
  toEmployeeSessionDeepLink,
  type EmployeeSessionDeepLink,
  type EmployeeSessionTarget,
  type EmployeeSessionWindowHandle,
  type EmployeeSessionWindowResult,
} from './employee-window';

const SESSION_ID = '11111111-2222-4333-8444-555555555555';
const OTHER_SESSION_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const EMPLOYEE_ID = '99999999-8888-4777-8666-555555555555';

let cases = 0;
function check(name: string, fn: () => void): void {
  fn();
  cases += 1;
  console.log(`  ok  ${name}`);
}

/** 假 BrowserWindow：只实现 employee-window.ts 用到的那几件事。 */
interface FakeHandle extends EmployeeSessionWindowHandle {
  deepLinks: EmployeeSessionDeepLink[];
  shown: number;
  focused: number;
  destroyed: boolean;
  loadedCount: number;
  closedCount: number;
  loadCallbacks: Array<() => void>;
  closedCallbacks: Array<() => void>;
  load(): void;
  close(): void;
  destroyWithoutNotice(): void;
}

function fakeHandle(): FakeHandle {
  const handle: FakeHandle = {
    deepLinks: [],
    shown: 0,
    focused: 0,
    destroyed: false,
    loadedCount: 0,
    closedCount: 0,
    loadCallbacks: [],
    closedCallbacks: [],
    isDestroyed: () => handle.destroyed,
    show: () => {
      handle.shown += 1;
    },
    focus: () => {
      handle.focused += 1;
    },
    onLoaded: (callback) => {
      handle.loadedCount += 1;
      handle.loadCallbacks.push(callback);
    },
    onClosed: (callback) => {
      handle.closedCount += 1;
      handle.closedCallbacks.push(callback);
    },
    sendDeepLink: (payload) => {
      handle.deepLinks.push(payload);
    },
    load: () => {
      for (const callback of handle.loadCallbacks.splice(0)) callback();
    },
    close: () => {
      handle.destroyed = true;
      for (const callback of handle.closedCallbacks.splice(0)) callback();
    },
    /** 真机可能的形态：进程内已销毁但 closed 回调还没排到。 */
    destroyWithoutNotice: () => {
      handle.destroyed = true;
    },
  };
  return handle;
}

interface Harness {
  created: EmployeeSessionTarget[];
  handles: FakeHandle[];
  messages: string[];
  create: (target: EmployeeSessionTarget) => EmployeeSessionWindowHandle | null;
}

/** 每次都造一个新的假窗口；`failCreate` 让 create 返回 null。 */
function harness(options?: { failCreate?: boolean }): Harness {
  // 显式标注：create 的闭包引用 state 自身，不标注会触发「隐式 any（自引用初始化）」。
  const state: Harness = {
    created: [] as EmployeeSessionTarget[],
    handles: [] as FakeHandle[],
    messages: [] as string[],
    create: (target: EmployeeSessionTarget): EmployeeSessionWindowHandle | null => {
      state.created.push(target);
      if (options?.failCreate) return null;
      const handle = fakeHandle();
      state.handles.push(handle);
      return handle;
    },
  };
  return state;
}

function run(state: Harness, input: unknown): EmployeeSessionWindowResult {
  return openEmployeeSessionWindow(
    {
      create: state.create,
      log: {
        info: (message) => state.messages.push(message),
        warn: (message) => state.messages.push(message),
      },
    },
    input,
  );
}

// ── ① 入参白名单：非法一律 rejected 且零副作用 ──────────────────────────────
check('非法入参一律 rejected 且不建窗、不聚焦、不投递', () => {
  resetEmployeeSessionWindowForTest();
  const state = harness();
  const bad: unknown[] = [
    null,
    undefined,
    'session',
    42,
    [],
    {},
    { sessionId: '' },
    { sessionId: '   ' },
    { sessionId: 'not-a-uuid' },
    `${SESSION_ID}x`,
    { sessionId: `${SESSION_ID}x` },
    { sessionId: SESSION_ID, employeeId: 'nope' },
    { sessionId: SESSION_ID, employeeId: 123 },
    { sessionId: SESSION_ID, employeeId: '' },
    { sessionId: `${'a'.repeat(80)}-1111-4111-8111-111111111111` },
  ];
  for (const input of bad) {
    const result = run(state, input);
    assert.equal(result.action, 'rejected', `应拒绝: ${JSON.stringify(input)}`);
    assert.equal(result.reason, 'invalid-target');
  }
  assert.equal(state.created.length, 0, '非法入参不得调用 create');
  assert.equal(getEmployeeSessionWindow(), null, '非法入参不得留下单例');
  assert.equal(state.messages.length, bad.length, '每次拒绝各留一条 warn');
});

check('UUID 形状判定：大小写不敏感、长度有界、非字符串为假', () => {
  assert.equal(isEmployeeSessionIdShape(SESSION_ID), true);
  assert.equal(isEmployeeSessionIdShape(SESSION_ID.toUpperCase()), true);
  assert.equal(isEmployeeSessionIdShape(`${SESSION_ID}0`), false);
  assert.equal(isEmployeeSessionIdShape('11111111-2222-4333-8444-55555555555'), false);
  assert.equal(isEmployeeSessionIdShape(undefined), false);
  assert.equal(isEmployeeSessionIdShape({}), false);
});

check('归一：只取白名单两枚键，未知键（token/path/url）不进结果', () => {
  const target = normalizeEmployeeSessionTarget({
    sessionId: ` ${SESSION_ID} `,
    employeeId: ` ${EMPLOYEE_ID} `,
    token: 'secret',
    path: '/etc/passwd',
    url: 'acf://employee?session=1',
  });
  assert.deepEqual(target, { sessionId: SESSION_ID, employeeId: EMPLOYEE_ID });
  assert.deepEqual(Object.keys(target ?? {}).sort(), ['employeeId', 'sessionId']);
});

// ── ② 深链形态与投递时机 ────────────────────────────────────────────────────
check('新建：create 一次，深链等 did-finish-load 之后才发，载荷只含白名单键', () => {
  resetEmployeeSessionWindowForTest();
  const state = harness();
  const result = run(state, {
    sessionId: SESSION_ID,
    employeeId: EMPLOYEE_ID,
    token: 'secret',
    path: '/tmp/x',
  });
  assert.equal(result.action, 'created');
  assert.equal(state.created.length, 1);
  assert.deepEqual(state.created[0], { sessionId: SESSION_ID, employeeId: EMPLOYEE_ID }, 'create 只拿到白名单目标');

  const handle = state.handles[0];
  assert.equal(handle.deepLinks.length, 0, 'did-finish-load 之前不得投递（React 尚未订阅）');
  assert.equal(handle.loadedCount, 1, '恰好挂一次 did-finish-load');
  assert.equal(handle.closedCount, 1, '恰好挂一次 closed');

  handle.load();
  assert.deepEqual(handle.deepLinks, [
    { tab: 'employee', employeeSessionId: SESSION_ID, employeeId: EMPLOYEE_ID },
  ]);
  assert.deepEqual(Object.keys(handle.deepLinks[0]).sort(), ['employeeId', 'employeeSessionId', 'tab']);
  assert.equal(getEmployeeSessionWindow(), handle, '单例指向新窗');
});

check('employeeId 可选：缺省时载荷里没有该键', () => {
  resetEmployeeSessionWindowForTest();
  const state = harness();
  const result = run(state, { sessionId: SESSION_ID });
  assert.equal(result.action, 'created');
  state.handles[0].load();
  const payload = state.handles[0].deepLinks[0];
  assert.equal('employeeId' in payload, false, 'optional 字段不得写成 undefined 键');
  assert.deepEqual(payload, { tab: 'employee', employeeSessionId: SESSION_ID });
});

check('深链载荷构造是纯函数：不修改入参', () => {
  const target: EmployeeSessionTarget = { sessionId: SESSION_ID, employeeId: EMPLOYEE_ID };
  const payload = toEmployeeSessionDeepLink(target);
  payload.employeeSessionId = OTHER_SESSION_ID;
  assert.equal(target.sessionId, SESSION_ID, 'toEmployeeSessionDeepLink 不得回写入参');
});

// ── ③ 单例复用 ──────────────────────────────────────────────────────────────
check('单例：再次 open 只聚焦 + 立即补发深链，不新建窗口', () => {
  resetEmployeeSessionWindowForTest();
  const state = harness();
  run(state, { sessionId: SESSION_ID, employeeId: EMPLOYEE_ID });
  const handle = state.handles[0];
  handle.load();
  assert.equal(handle.deepLinks.length, 1);

  const second = run(state, { sessionId: OTHER_SESSION_ID, employeeId: EMPLOYEE_ID });
  assert.equal(second.action, 'focused');
  assert.equal(state.created.length, 1, '不得再调 create');
  assert.equal(handle.shown, 1, '复用路径要 show');
  assert.equal(handle.focused, 1, '复用路径要 focus');
  assert.equal(handle.deepLinks.length, 2);
  assert.deepEqual(handle.deepLinks[1], {
    tab: 'employee',
    employeeSessionId: OTHER_SESSION_ID,
    employeeId: EMPLOYEE_ID,
  }, '复用路径立即补发（窗口早已加载完成）');
});

// ── ④ 生命周期与清理 ────────────────────────────────────────────────────────
check('closed 清引用：关闭后可再开，且是全新窗口', () => {
  resetEmployeeSessionWindowForTest();
  const state = harness();
  run(state, { sessionId: SESSION_ID });
  const first = state.handles[0];
  first.close();
  assert.equal(getEmployeeSessionWindow(), null, 'closed 必须清掉单例');

  const again = run(state, { sessionId: SESSION_ID });
  assert.equal(again.action, 'created');
  assert.equal(state.created.length, 2);
  assert.notEqual(state.handles[1], first);
});

check('已销毁但 closed 未回调的句柄视同不存在（不聚焦垂死窗口）', () => {
  resetEmployeeSessionWindowForTest();
  const state = harness();
  run(state, { sessionId: SESSION_ID });
  const first = state.handles[0];
  first.destroyWithoutNotice();
  assert.equal(getEmployeeSessionWindow(), null, 'getEmployeeSessionWindow 必须顺手清掉已销毁引用');

  const again = run(state, { sessionId: OTHER_SESSION_ID });
  assert.equal(again.action, 'created');
  assert.equal(first.shown, 0, '不得对已销毁窗口 show');
  assert.equal(first.focused, 0, '不得对已销毁窗口 focus');
  assert.equal(first.deepLinks.length, 0, '不得对已销毁窗口投递');
});

check('加载完成前窗口已销毁：深链不投递', () => {
  resetEmployeeSessionWindowForTest();
  const state = harness();
  run(state, { sessionId: SESSION_ID });
  const handle = state.handles[0];
  handle.destroyWithoutNotice();
  handle.load(); // 迟到的 did-finish-load
  assert.equal(handle.deepLinks.length, 0);
});

check('旧窗口迟到的 closed 不清掉新窗口', () => {
  resetEmployeeSessionWindowForTest();
  const state = harness();
  run(state, { sessionId: SESSION_ID });
  const first = state.handles[0];
  first.destroyWithoutNotice();
  run(state, { sessionId: OTHER_SESSION_ID });
  const second = state.handles[1];
  assert.equal(getEmployeeSessionWindow(), second);
  for (const callback of first.closedCallbacks.splice(0)) callback();
  assert.equal(getEmployeeSessionWindow(), second, 'closed 必须只清自己那份引用');
});

// ── ⑤ 失败路径 ──────────────────────────────────────────────────────────────
check('建窗失败：rejected(create-failed)，且不留单例', () => {
  resetEmployeeSessionWindowForTest();
  const state = harness({ failCreate: true });
  const result = run(state, { sessionId: SESSION_ID });
  assert.equal(result.action, 'rejected');
  assert.equal(result.reason, 'create-failed');
  assert.equal(state.created.length, 1, '确实尝试过一次');
  assert.equal(getEmployeeSessionWindow(), null);
});

check('失败后仍可正常开窗（不残留「已失败」状态）', () => {
  resetEmployeeSessionWindowForTest();
  const failing = harness({ failCreate: true });
  run(failing, { sessionId: SESSION_ID });
  const ok = harness();
  const result = run(ok, { sessionId: SESSION_ID });
  assert.equal(result.action, 'created');
  assert.equal(ok.handles.length, 1);
});

console.log(`\nemployee-window.selftest: ${cases} cases passed`);

/**
 * employee-window-ipc.selftest.ts — C12（Wave 29）独立窗口 IPC 注册段自检。
 *
 * 无 electron：`GuardedIpcMain` 用假替身（与 acf-console 既有 selftest 同一形态）。
 * 断言：
 *   ① channel 是**单个字面量**且逐字对上（`acfConsole:employeeSessionPopout`）；
 *   ② handler 把入参原样交给窗口层（不解析、不猜），返回值原样透出；
 *   ③ 非法入参经**真实** employee-window 归一后 rejected 且零副作用（create 不调用）；
 *   ④ 注册面只有这一次 handle —— 不存在第二个人口。
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-window-ipc.selftest.js
 */
import assert from 'node:assert/strict';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  getEmployeeSessionWindow,
  openEmployeeSessionWindow,
  resetEmployeeSessionWindowForTest,
  type EmployeeSessionDeepLink,
  type EmployeeSessionTarget,
  type EmployeeSessionWindowHandle,
  type EmployeeSessionWindowResult,
} from '../employee-window';
import {
  EMPLOYEE_SESSION_POPOUT_CHANNEL,
  registerEmployeeWindowIpcHandlers,
} from './employee-window-ipc';

const SESSION_ID = '11111111-2222-4333-8444-555555555555';
const EMPLOYEE_ID = '99999999-8888-4777-8666-555555555555';

let cases = 0;
function check(name: string, fn: () => void): void {
  fn();
  cases += 1;
  console.log(`  ok  ${name}`);
}

type Handler = (event: unknown, ...args: unknown[]) => unknown;

interface FakeIpc {
  handlers: Map<string, Handler>;
  ipc: GuardedIpcMain;
}

function fakeIpc(): FakeIpc {
  const handlers = new Map<string, Handler>();
  const ipc: GuardedIpcMain = {
    handle: (channel: string, listener: Handler) => {
      handlers.set(channel, listener);
    },
    on: (channel: string, listener: Handler) => {
      handlers.set(channel, listener);
      return undefined;
    },
  };
  return { handlers, ipc };
}

/** 窗口层替身：记录 create 调用，返回可驱动的假句柄。 */
interface WindowHarness {
  created: EmployeeSessionTarget[];
  deepLinks: EmployeeSessionDeepLink[];
  open: (input: unknown) => EmployeeSessionWindowResult;
}

function windowHarness(): WindowHarness {
  const state: WindowHarness = {
    created: [] as EmployeeSessionTarget[],
    deepLinks: [] as EmployeeSessionDeepLink[],
    open: (input: unknown) => {
      const handle: EmployeeSessionWindowHandle = {
        isDestroyed: () => false,
        show: () => undefined,
        focus: () => undefined,
        onLoaded: () => undefined,
        onClosed: () => undefined,
        sendDeepLink: (payload) => {
          state.deepLinks.push(payload);
        },
      };
      return openEmployeeSessionWindow(
        {
          create: (target) => {
            state.created.push(target);
            return handle;
          },
        },
        input,
      );
    },
  };
  return state;
}

check('channel 是单个字面量，名字逐字对上', () => {
  assert.equal(EMPLOYEE_SESSION_POPOUT_CHANNEL, 'acfConsole:employeeSessionPopout');
});

check('注册面只有一次 handle，且是同一个 channel', () => {
  resetEmployeeSessionWindowForTest();
  const { handlers, ipc } = fakeIpc();
  const windows = windowHarness();
  registerEmployeeWindowIpcHandlers(ipc, { openEmployeeSessionWindow: windows.open });
  assert.equal(handlers.size, 1, '只注册一个 channel');
  assert.ok(handlers.has(EMPLOYEE_SESSION_POPOUT_CHANNEL));
});

check('合法入参：透传到窗口层并回 created（载荷只含白名单键）', () => {
  resetEmployeeSessionWindowForTest();
  const { handlers, ipc } = fakeIpc();
  const windows = windowHarness();
  registerEmployeeWindowIpcHandlers(ipc, { openEmployeeSessionWindow: windows.open });
  const handler = handlers.get(EMPLOYEE_SESSION_POPOUT_CHANNEL);
  assert.ok(handler);

  const result = handler({}, { sessionId: SESSION_ID, employeeId: EMPLOYEE_ID, token: 'x' });
  assert.deepEqual(result, { action: 'created' });
  assert.deepEqual(windows.created, [{ sessionId: SESSION_ID, employeeId: EMPLOYEE_ID }]);
  assert.notEqual(getEmployeeSessionWindow(), null);
  assert.equal(windows.deepLinks.length, 0, '深链等 did-finish-load，handler 不自作主张投递');
});

check('非法入参：rejected 且窗口层零副作用（不建窗、不留单例）', () => {
  resetEmployeeSessionWindowForTest();
  const { handlers, ipc } = fakeIpc();
  const windows = windowHarness();
  registerEmployeeWindowIpcHandlers(ipc, { openEmployeeSessionWindow: windows.open });
  const handler = handlers.get(EMPLOYEE_SESSION_POPOUT_CHANNEL);
  assert.ok(handler);

  const bad: unknown[] = [undefined, null, 'x', {}, { sessionId: 'nope' }, { sessionId: SESSION_ID, employeeId: 7 }];
  for (const input of bad) {
    assert.deepEqual(handler({}, input), { action: 'rejected', reason: 'invalid-target' });
  }
  assert.equal(windows.created.length, 0, '非法入参不得建窗');
  assert.equal(getEmployeeSessionWindow(), null);
});

console.log(`\nemployee-window-ipc.selftest: ${cases} cases passed`);

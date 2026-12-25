/**
 * C12（Wave 29）：员工会话独立窗口的 IPC 注册段。
 *
 * 纪律与 acf-console/employee-ipc.ts 完全一致，且本段**只做一件事**：
 *
 *  1. 注册面是调用方传入的 **guarded** ipcMain —— sender 的 URL/主 frame 闸由
 *     ipc.ts 的 createGuardedIpcMain 包好，本文件不自建 ipcMain、不碰 token、
 *     不读配置、不做任何网络请求；
 *  2. channel 名是**字面量**（局域常量，不接受通用「转发任意 channel」的入口）；
 *  3. 入参不在本层解析：白名单与 UUID 形状校验在 employee-window.ts 的
 *     normalizeEmployeeSessionTarget —— 渲染层传来的任何东西都不会变成 URL、
 *     路径、窗口参数或 URL query；非法入参**零副作用**（不建窗、不聚焦、不投递），
 *     只回 { action: 'rejected', reason }。
 *
 * 返回值是窗口层的原样结果（`{ action, reason? }`），不额外包一层 ok 包络：
 * 这不是中台调用，没有「网络失败」这一层语义，只有「窗口建了/聚焦了/没动」。
 */
import type { GuardedIpcMain } from '../ipc-sender-guard';
import type { EmployeeSessionWindowResult } from '../employee-window';

/** 唯一 channel：渲染层请求把当前员工会话开到独立窗口。 */
export const EMPLOYEE_SESSION_POPOUT_CHANNEL = 'acfConsole:employeeSessionPopout';

export interface EmployeeWindowIpcDeps {
  /** 窗口层入口（生产：`windowManager.openEmployeeSessionWindow`）。契约：不抛错。 */
  openEmployeeSessionWindow: (input: unknown) => EmployeeSessionWindowResult;
}

export function registerEmployeeWindowIpcHandlers(
  acfIpc: GuardedIpcMain,
  deps: EmployeeWindowIpcDeps,
): void {
  acfIpc.handle(EMPLOYEE_SESSION_POPOUT_CHANNEL, (_event, input: unknown) =>
    deps.openEmployeeSessionWindow(input),
  );
}

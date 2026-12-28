/**
 * C1（Wave 22）：员工 attention 的 main 进程接线层。
 *
 * 与 employee-attention.ts 的分工：那边是纯函数 + 可注入依赖的 service（无
 * electron），这边是唯一触碰 electron / acfRequest 的地方：
 *  - 单例 service + 本地员工会话目录；
 *  - 把 service 的视图变化广播给所有窗口（`acfConsole:employeeAttentionChanged`）；
 *  - 把字面量 channel 注册到 acfConsole 的 GuardedIpcMain（sender guard 同源）。
 *
 * lead 接法（各一行）：
 *  1) `main/acf-console/ipc.ts`：在 `registerEmployeeIpcHandlers(acfIpc, ...)` 之后
 *       import { registerEmployeeAttentionIpcHandlers } from './employee-attention-wiring';
 *       registerEmployeeAttentionIpcHandlers(acfIpc);
 *  2) `main/index.ts`：在 notifier 的开关 / 静默时段注入之后
 *       import { startEmployeeAttentionPolling } from './acf-console/employee-attention-wiring';
 *       startEmployeeAttentionPolling({
 *         notify: (notice) => notifier.notifyEmployeeAttention(notice),
 *         isNotificationAllowed: () => !notifier.isSuppressed(),
 *       });
 *       notifier.onOpenEmployeeCallback = () => windowManager.openEmployeeTab();
 *  3) preload：把 employeeAttention 的三个方法挂到 acfConsole 命名空间（见
 *     renderer/components/shell/employee-attention.ts 的桥接口约定）。
 *
 * 未调用 startEmployeeAttentionPolling 时 IPC get 返回 null 视图（角标隐藏），
 * 不会伪造 0。
 */
import { BrowserWindow } from 'electron';
import log from '../logger';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import { acfRequest } from './operations';
import {
  EmployeeAttentionService,
  EmployeeSessionDirectory,
  registerEmployeeAttentionIpcHandlers as registerHandlers,
  type EmployeeAttentionNotice,
  type EmployeeAttentionView,
} from './employee-attention';

/** 渲染层 remember 进来的「员工会话 id → 员工名」本地缓存。 */
export const employeeSessionDirectory = new EmployeeSessionDirectory();

let notifySink: ((notice: EmployeeAttentionNotice) => void) | null = null;
let allowedSink: (() => boolean) | null = null;
let unsubscribeBroadcast: (() => void) | null = null;

/** main 进程单例（index.ts 的 startEmployeeAttentionPolling 会启动它的定时器）。 */
export const employeeAttentionService = new EmployeeAttentionService({
  request: (path) => acfRequest<unknown>(path),
  directory: () => employeeSessionDirectory.view(),
  notify: (notice) => {
    notifySink?.(notice);
  },
  isNotificationAllowed: () => (allowedSink ? allowedSink() : true),
  log,
});

function broadcastEmployeeAttention(view: EmployeeAttentionView): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send('acfConsole:employeeAttentionChanged', view);
    } catch {
      /* 窗口销毁竞态：忽略 */
    }
  }
}

/**
 * 启动员工 attention 轮询（幂等）。notify 通常接 `notifier.notifyEmployeeAttention`；
 * isNotificationAllowed 接 `() => !notifier.isSuppressed()`。
 */
export function startEmployeeAttentionPolling(options: {
  notify: (notice: EmployeeAttentionNotice) => void;
  isNotificationAllowed?: () => boolean;
}): EmployeeAttentionService {
  notifySink = options.notify;
  allowedSink = options.isNotificationAllowed ?? null;
  if (unsubscribeBroadcast === null) {
    unsubscribeBroadcast = employeeAttentionService.subscribe(broadcastEmployeeAttention);
  }
  employeeAttentionService.start();
  return employeeAttentionService;
}

export function stopEmployeeAttentionPolling(): void {
  employeeAttentionService.stop();
}

/** 注册字面量 channel 到 acfConsole 的 sender-guarded ipcMain。 */
export function registerEmployeeAttentionIpcHandlers(acfIpc: GuardedIpcMain): void {
  registerHandlers(acfIpc, {
    service: employeeAttentionService,
    directory: employeeSessionDirectory,
  });
}

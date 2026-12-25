/**
 * C8（Wave 30）通知已读水位 —— main 侧 IPC 接线段（2 条请求 channel + 1 条广播）。
 *
 * 分工：`employee-notification-seen.ts` 是纯逻辑 + 可注入 IO 的存储（无 electron）；
 * 本文件是唯一触碰 electron 的地方：
 *  1. 把字面量 channel 注册到 acfConsole 的 **GuardedIpcMain**（sender 闸由
 *     `ipc.ts` 的 createGuardedIpcMain 包好，本文件不自建 ipcMain、不碰 token、
 *     不做任何网络请求）；
 *  2. 写成功后向**所有窗口**广播一条投影（主窗与「员工会话独立窗口」同水位）。
 *
 * ## channel 契约
 * ```
 * acfConsole:employeeNotificationSeenGet
 *   入参 { employeeId }
 *   → { ok:true, data: { employeeId, keys, seenAt, updatedAt, revision, source:'main' } }
 *   | { ok:false, error }
 *   （没有水位也是成功：keys 为空、revision 0 —— 主进程的空即真值，不是「读失败」）
 *
 * acfConsole:employeeNotificationSeenSet
 *   入参 { employeeId, keys?: string[] | seenBefore?: ISO }   （至少给一项）
 *   → { ok:true, data: { projection, added, dropped } }
 *   | { ok:false, error, reason? }
 *   语义：keys 与既有水位**并集**（跨窗口并发写不会互相覆盖）；seenBefore 只记录
 *   时间戳水位（本轮无判定逻辑读它）。只有 `keys` 时走 `store.markAll`（「全部已读」
 *   批量入口），带 `seenBefore` 时走 `store.set`。写成功**才**广播。
 *
 * acfConsole:employeeNotificationSeenChanged   （main → renderer 广播）
 *   载荷 = 投影本身 { employeeId, keys, seenAt, updatedAt, revision, source:'main' }
 *   渲染层据此把另一窗口的「全部已读」实时并进本窗角标；revision 单调，乱序广播
 *   被丢弃（不会把水位倒退）。
 * ```
 *
 * 入参校验（本层 fail-closed，非法入参**零写盘、零广播**）：
 *  - employeeId：非空 ≤120 + 只允许 `[A-Za-z0-9._-]`（见存储模块）；
 *  - keys：必须是数组，逐项走存储模块的可打印/≤240 校验（非数组 ⇒ 直接拒绝）；
 *  - seenBefore：必须是 `Date.parse` 可解析的 ISO 串。
 *
 * 降级：写失败只回 `{ok:false, reason:'write_failed'}`，不抛、不广播；
 * 渲染层据此退回「仅本机」水位并显式标注，而不是把磁盘错误糊到通知列表上。
 *
 * lead 接线（各一行，见回报片段）：
 *  1) `main/acf-console/ipc.ts`：`registerEmployeeNotificationSeenIpcHandlers(acfIpc);`
 *  2) preload：把 get / set / onChanged 挂到 `acfConsole` 命名空间
 *     （`employeeNotificationSeenGet` / `employeeNotificationSeenSet` /
 *       `onEmployeeNotificationSeenChanged`），并补 electron-api.d.ts 的声明。
 */
import { app, BrowserWindow } from 'electron';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  createEmployeeNotificationSeenStore,
  fallbackEmployeeNotificationSeenDir,
  isIsoInstant,
  isRecord,
  parseEmployeeNotificationSeenId,
  type EmployeeNotificationSeenDeps,
  type EmployeeNotificationSeenProjection,
  type EmployeeNotificationSeenStore,
} from './employee-notification-seen';

/** 三条 channel 名保持字面量（禁通用 call 转发）；preload 同名方法一一对应。 */
export const EMPLOYEE_NOTIFICATION_SEEN_CHANNELS = {
  get: 'acfConsole:employeeNotificationSeenGet',
  set: 'acfConsole:employeeNotificationSeenSet',
  changed: 'acfConsole:employeeNotificationSeenChanged',
} as const;

/** 广播 channel（渲染层订阅面；独立导出便于静态护栏断言）。 */
export const EMPLOYEE_NOTIFICATION_SEEN_CHANGED_CHANNEL =
  EMPLOYEE_NOTIFICATION_SEEN_CHANNELS.changed;

/** 水位文件所在目录：生产 = Electron userData；裸 Node = 私有临时目录。 */
export function employeeNotificationSeenDefaultDir(): string {
  try {
    if (app && typeof app.getPath === 'function') return app.getPath('userData');
  } catch {
    // 非 Electron 环境：忽略，走临时目录（进程内自用，权限仍 0600）。
  }
  return fallbackEmployeeNotificationSeenDir();
}

/** 广播面（selftest 注入假实现捕获载荷）。契约：不抛。 */
export type EmployeeNotificationSeenBroadcast = (
  projection: EmployeeNotificationSeenProjection,
) => void;

interface ElectronWindowLike {
  isDestroyed?: () => boolean;
  webContents?: { send?: (channel: string, payload: unknown) => void };
}

/** 向所有窗口投递投影。裸 Node / electron 缺失 / 窗口销毁竞态一律静默跳过。 */
function broadcastToAllWindows(projection: EmployeeNotificationSeenProjection): void {
  let windows: ElectronWindowLike[] = [];
  try {
    const cls = BrowserWindow as unknown as
      | { getAllWindows?: () => ElectronWindowLike[] }
      | undefined;
    if (cls && typeof cls.getAllWindows === 'function') windows = cls.getAllWindows();
  } catch {
    return;
  }
  for (const win of windows) {
    try {
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) continue;
      win.webContents?.send?.(EMPLOYEE_NOTIFICATION_SEEN_CHANGED_CHANNEL, projection);
    } catch {
      /* 窗口销毁竞态：忽略（另一窗口的同步不因一个坏窗口失败）。 */
    }
  }
}

export interface EmployeeNotificationSeenIpcDeps {
  /** 注入 store（selftest 用临时目录 + 假 io）；缺省按 userData 建。 */
  store?: EmployeeNotificationSeenStore;
  /** 注入广播（selftest 捕获载荷）；缺省向所有 BrowserWindow 发送。 */
  broadcast?: EmployeeNotificationSeenBroadcast;
  /** 建默认 store 时的存储依赖（dirPath / io / now / 上限）。 */
  storeDeps?: EmployeeNotificationSeenDeps;
  /**
   * 日志面。默认 `console.warn`——**刻意不 import `../logger`**（electron-log 在裸
   * Node selftest 里会去打 `app.getPath` 并抛「Unhandled electron-log error」）。
   * 与 `employee-session-cache.ts` 的注入式日志同源纪律。
   */
  log?: { warn: (message: string) => void };
}

/** 默认日志面：console.warn，且日志自身异常不得影响已读写入结果。 */
const defaultWarnSink = {
  warn(message: string): void {
    try {
      console.warn(message);
    } catch {
      /* 日志面异常一律忽略。 */
    }
  },
};

interface SeenIpcError {
  ok: false;
  error: string;
  reason?: string;
}

function errorText(err: unknown): string {
  if (err instanceof Error && err.message.trim() !== '') return err.message.slice(0, 200);
  return 'seen store failed';
}

/**
 * 注册 3 条 channel（复用 `ipc.ts` 里已包好 sender 闸的 acfIpc）。
 * 调用点：`registerAcfConsoleIpcHandlers()` 末尾加 `registerEmployeeNotificationSeenIpcHandlers(acfIpc);`
 */
export function registerEmployeeNotificationSeenIpcHandlers(
  acfIpc: GuardedIpcMain,
  deps: EmployeeNotificationSeenIpcDeps = {},
): void {
  const warnSink = deps.log ?? defaultWarnSink;
  const store =
    deps.store ??
    createEmployeeNotificationSeenStore({
      dirPath: employeeNotificationSeenDefaultDir,
      log: warnSink,
      ...deps.storeDeps,
    });
  const broadcast = deps.broadcast ?? broadcastToAllWindows;

  const safeBroadcast = (projection: EmployeeNotificationSeenProjection): void => {
    try {
      broadcast(projection);
    } catch (err) {
      try {
        warnSink.warn?.(`[employee-notification-seen] 广播失败（已忽略）: ${errorText(err)}`);
      } catch {
        /* 日志面异常不影响已读写入结果。 */
      }
    }
  };

  acfIpc.handle(EMPLOYEE_NOTIFICATION_SEEN_CHANNELS.get, async (_event, input: unknown) => {
    const employeeId = parseEmployeeNotificationSeenId(input);
    if (employeeId === null) return { ok: false, error: 'invalid employee id' } satisfies SeenIpcError;
    try {
      const result = await store.get({ employeeId });
      return result.ok ? { ok: true, data: result.data } : { ok: false, error: result.error };
    } catch (err) {
      // 读异常不冒充「没有水位」：回 ok:false，渲染层据此退回本机水位并标注。
      try {
        warnSink.warn?.(`[employee-notification-seen] get 异常: ${errorText(err)}`);
      } catch {
        /* 日志面异常不影响返回形状。 */
      }
      return { ok: false, error: 'seen store read failed', reason: 'read_failed' } satisfies SeenIpcError;
    }
  });

  acfIpc.handle(EMPLOYEE_NOTIFICATION_SEEN_CHANNELS.set, async (_event, input: unknown) => {
    if (!isRecord(input)) return { ok: false, error: 'invalid seen payload' } satisfies SeenIpcError;
    const employeeId = parseEmployeeNotificationSeenId(input);
    if (employeeId === null) return { ok: false, error: 'invalid employee id' } satisfies SeenIpcError;
    const hasKeys = input.keys !== undefined;
    const hasSeenBefore = input.seenBefore !== undefined && input.seenBefore !== null;
    if (hasKeys && !Array.isArray(input.keys)) {
      return { ok: false, error: 'invalid seen keys' } satisfies SeenIpcError;
    }
    if (hasSeenBefore && !isIsoInstant(input.seenBefore)) {
      return { ok: false, error: 'invalid seen before' } satisfies SeenIpcError;
    }
    if (!hasKeys && !hasSeenBefore) {
      return { ok: false, error: 'nothing to write' } satisfies SeenIpcError;
    }

    try {
      // 只带 keys ⇒ 「全部已读」批量入口（markAll）；带 seenBefore ⇒ 增量 set。
      const result =
        hasKeys && !hasSeenBefore
          ? await store.markAll({ employeeId }, input.keys)
          : await store.set(input);
      if (!result.ok) {
        return {
          ok: false,
          error: result.error,
          ...(result.reason === undefined ? {} : { reason: result.reason }),
        };
      }
      // 写成功才广播：两个 renderer 看到同一份水位（含 revision）。
      safeBroadcast(result.data.projection);
      return { ok: true, data: result.data };
    } catch {
      return {
        ok: false,
        error: 'seen store write failed',
        reason: 'write_failed',
      } satisfies SeenIpcError;
    }
  });
}

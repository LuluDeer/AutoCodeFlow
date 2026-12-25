/**
 * C4（Wave 22）：员工会话 SSE 的字面量 IPC 注册段。
 *
 * 独立成文件的原因：employee-ipc.ts 在本轮由其它切片独占；本段与其它
 * acfConsole:* 共用同一个 sender-guarded acfIpc（在 ipc.ts 中传入）。
 * channel：
 *  - acfConsole:employeeStreamStart（invoke）{sessionId, fromSeq?}
 *  - acfConsole:employeeStreamStop （invoke）{sessionId}
 *  - acfConsole:employeeStreamFrame（main → renderer push）{sessionId, frame}
 */
import { BrowserWindow } from 'electron';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  startEmployeeStreamSubscription,
  stopEmployeeStreamSubscription,
  type EmployeeStreamFrame,
} from './employee-stream';

function boundedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function registerEmployeeStreamIpcHandlers(acfIpc: GuardedIpcMain): void {
  acfIpc.handle('acfConsole:employeeStreamStart', async (_event, input: unknown) => {
    const value =
      input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
    const sessionId = boundedText(value.sessionId, 120);
    if (!sessionId) return { ok: false, error: 'invalid session id' };
    const raw = value.fromSeq;
    const fromSeq =
      typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : undefined;
    return startEmployeeStreamSubscription(sessionId, fromSeq, (frame: EmployeeStreamFrame) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) continue;
        try {
          win.webContents.send('acfConsole:employeeStreamFrame', { sessionId, frame });
        } catch {
          /* 窗口销毁竞态：忽略 */
        }
      }
    });
  });

  acfIpc.handle('acfConsole:employeeStreamStop', async (_event, input: unknown) => {
    const value =
      input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
    const sessionId = boundedText(value.sessionId, 120);
    if (!sessionId) return { ok: false, error: 'invalid session id' };
    stopEmployeeStreamSubscription(sessionId);
    return { ok: true, data: null };
  });
}

/**
 * C1（R361）：`personalNode:*` IPC 注册段。
 *
 * 独立成文件的理由与 `acf-console/ipc.ts` 相同：`ipc-handlers.ts` 是 size-caps
 * 棘轮文件，新增 handler 不塞进去。接线只在 `registerIpcHandlers()` 末尾加一行。
 *
 * 安全纪律：
 *  1. 两条通道都过 `createGuardedIpcMain` 的 sender URL 闸（与四页同源策略）；
 *  2. 只读 / 重连两类动作，没有「写 token」「改指纹」「指定 nodeId」的通道；
 *  3. 返回形状固定为 `{ok,data}` / `{ok,error}`，`PersonalNodeStatus` 已在
 *     生命周期里做过指纹截断与错误脱敏。
 */
import { ipcMain } from 'electron';
import { createGuardedIpcMain } from '../ipc-sender-guard';
import { sanitizeIpcError } from '../ipc-error-sanitize';
import { resolveRendererIndex } from '../window-manager';
import log from '../logger';
import { getPersonalNodeManager } from './manager';
import type { PersonalNodeStatus } from './lifecycle';

type StatusEnvelope =
  | { ok: true; data: PersonalNodeStatus }
  | { ok: false; error: string };

function unavailable(): StatusEnvelope {
  return { ok: false, error: '本机节点生命周期未安装' };
}

export function registerPersonalNodeIpcHandlers(): void {
  const guarded = createGuardedIpcMain(ipcMain, {
    policy: () => ({
      devServerUrl: process.env.VITE_DEV_SERVER_URL ?? null,
      rendererIndexPath: resolveRendererIndex(),
    }),
    log,
  });

  guarded.handle('personalNode:getStatus', (): StatusEnvelope => {
    const manager = getPersonalNodeManager();
    if (!manager) return unavailable();
    return { ok: true, data: manager.getStatus() };
  });

  guarded.handle('personalNode:reconnect', async (): Promise<StatusEnvelope> => {
    const manager = getPersonalNodeManager();
    if (!manager) return unavailable();
    try {
      const status = await manager.reconnect();
      return { ok: true, data: status };
    } catch (err: unknown) {
      // R399 SEC-03：原始 Error.message 可能带绝对路径/用户目录，先脱敏再回渲染层。
      return { ok: false, error: sanitizeIpcError(err, '重连失败') };
    }
  });
}

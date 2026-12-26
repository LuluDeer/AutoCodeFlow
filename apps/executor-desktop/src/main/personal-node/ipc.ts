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
import * as http from 'node:http';
import { ipcMain } from 'electron';
import { createGuardedIpcMain } from '../ipc-sender-guard';
import { sanitizeIpcError } from '../ipc-error-sanitize';
import { resolveRendererIndex } from '../window-manager';
import { isValidExecutionId } from '../path-domain';
import { normalizeAssignmentId } from '../ipc-input-guards';
import { cancelAgentHostAssignment, configStore } from '../index';
import log from '../logger';
import { getPersonalNodeManager } from './manager';
import type { PersonalNodeStatus } from './lifecycle';

type StatusEnvelope =
  | { ok: true; data: PersonalNodeStatus }
  | { ok: false; error: string };

type ActionEnvelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

const LOCAL_ABORT_TIMEOUT_MS = 5_000;

function abortLocalExecution(executionId: string): Promise<ActionEnvelope<{ aborted: boolean }>> {
  return new Promise((resolve) => {
    const port = configStore.get('executorPort') as number | undefined;
    if (!port || !Number.isFinite(port)) {
      resolve({ ok: false, error: '未配置本机执行器端口' });
      return;
    }
    let token = '';
    try {
      token = configStore.getDecryptedToken();
    } catch {
      token = '';
    }
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: `/api/executions/${encodeURIComponent(executionId)}/kill`,
        method: 'POST',
        timeout: LOCAL_ABORT_TIMEOUT_MS,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': '2',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          if (raw.length < 16 * 1024) raw += chunk;
        });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          if (status >= 200 && status < 300) {
            resolve({ ok: true, data: { aborted: true } });
            return;
          }
          resolve({ ok: false, error: `中止请求被拒 (HTTP ${status})` });
        });
      },
    );
    req.on('error', (err) => {
      resolve({ ok: false, error: sanitizeIpcError(err, '无法连接本机执行器') });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: '中止请求超时' });
    });
    req.write('{}');
    req.end();
  });
}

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

  // UX-F8：本机个人节点活动浮条一键中止正在运行的云端派发执行（本地回环 POST /kill）。
  guarded.handle(
    'personalNode:abortExecution',
    async (_event, input: unknown): Promise<ActionEnvelope<{ aborted: boolean }>> => {
      const raw = typeof input === 'string'
        ? input
        : input && typeof input === 'object' && !Array.isArray(input)
          ? (input as { executionId?: unknown }).executionId
          : '';
      if (typeof raw !== 'string' || !isValidExecutionId(raw.trim())) {
        return { ok: false, error: '非法的执行 ID' };
      }
      return abortLocalExecution(raw.trim());
    },
  );

  // UX-F8：本机个人节点活动浮条一键中止正在运行的云端 Agent 指派。
  guarded.handle(
    'personalNode:cancelAssignment',
    (_event, input?: unknown): ActionEnvelope<{ cancelled: boolean }> => {
      const raw = input && typeof input === 'object' && !Array.isArray(input)
        ? (input as { assignmentId?: unknown }).assignmentId
        : input;
      const verdict = normalizeAssignmentId(raw);
      if (!verdict.ok) {
        return { ok: false, error: '非法的任务指派 ID' };
      }
      try {
        return { ok: true, data: { cancelled: cancelAgentHostAssignment(verdict.value) } };
      } catch (err: unknown) {
        return { ok: false, error: sanitizeIpcError(err, '中止任务失败') };
      }
    },
  );
}

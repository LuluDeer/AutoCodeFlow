/**
 * C1（R361）：personal 节点三个管理面请求（注册 / 心跳 / 下线）。
 *
 * 复用 A-CORE 的既有能力，不另造 HTTP 栈：
 *  - token 只从 `getActiveContext()` 取（main 内存态），本模块不落盘、不跨 IPC；
 *  - 401 走 `refreshAccessToken` 单飞刷新重试一次（与 operations.ts 同口径）；
 *  - 错误串由 `acfFetch` 统一脱敏（Bearer / JWT 原文不会进日志或 UI）。
 *
 * 返回 `status` 是给生命周期判别分支用的（409 = 设备已属他人；422 = 节点
 * 不可用/不存在；401 = 会话失效），错误文案不参与状态判定。
 */
import { refreshAccessToken } from '../acf-console/auth';
import { acfFetch } from '../acf-console/client';
import { getAcfFetchImpl } from '../acf-console/deps';
import { getActiveContext } from '../acf-console/auth';

/** 服务端节点读面的最小形状（只取生命周期要用的字段）。 */
export interface NodeRecord {
  id: string;
  deviceFingerprint: string;
  status: string;
  lastHeartbeatAt?: string | null;
  clientVersion?: string | null;
}

export interface NodeApiResult {
  ok: boolean;
  status: number;
  data?: NodeRecord;
  error?: string;
  unauthorized?: boolean;
}

/** 管理面请求失败时给 UI 的稳定文案（不透出服务端原始 message 的结构）。 */
function fail(status: number, error?: string, unauthorized?: boolean): NodeApiResult {
  return { ok: false, status, ...(error ? { error } : {}), ...(unauthorized ? { unauthorized } : {}) };
}

async function call(
  path: string,
  method: 'POST',
  body: unknown,
): Promise<NodeApiResult> {
  const ctx = getActiveContext();
  if (!ctx) return fail(401, '未登录或会话已失效', true);
  try {
    const res = await acfFetch<NodeRecord>(ctx.baseUrl, path, {
      method,
      body,
      token: ctx.accessToken,
      fetchImpl: getAcfFetchImpl(),
      onUnauthorized: () => refreshAccessToken(ctx),
    });
    if (res.ok && res.data) return { ok: true, status: res.status || 200, data: res.data };
    return fail(res.status || 0, res.error, res.unauthorized);
  } catch (err: unknown) {
    return fail(0, err instanceof Error ? err.message : String(err));
  }
}

/** POST /api/nodes/register —— 指纹幂等；同 owner 复用并轮换令牌。 */
export function registerPersonalNode(input: {
  deviceFingerprint: string;
  machineToken: string;
  clientVersion?: string;
}): Promise<NodeApiResult> {
  const body: Record<string, string> = {
    deviceFingerprint: input.deviceFingerprint,
    machineToken: input.machineToken,
  };
  if (input.clientVersion) body.clientVersion = input.clientVersion;
  return call('/api/nodes/register', 'POST', body);
}

/** POST /api/nodes/:id/heartbeat —— 仅 owner、仅 online/offline 可续命。 */
export function heartbeatNode(input: {
  nodeId: string;
  clientVersion?: string;
}): Promise<NodeApiResult> {
  const id = encodeURIComponent(input.nodeId);
  const body: Record<string, string> = {};
  if (input.clientVersion) body.clientVersion = input.clientVersion;
  return call(`/api/nodes/${id}/heartbeat`, 'POST', body);
}

/** POST /api/nodes/:id/offline —— 幂等主动下线（锁屏 / 退出登录 / 退出应用）。 */
export function offlineNode(input: { nodeId: string }): Promise<NodeApiResult> {
  const id = encodeURIComponent(input.nodeId);
  return call(`/api/nodes/${id}/offline`, 'POST', {});
}

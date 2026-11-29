/**
 * checkpoint 回退的 renderer 侧桥门禁与返回归一。
 *
 * 刻意不碰 electron-api.d.ts / api.ts / types.ts：这里用局部类型断言访问
 * window.electronAPI.rewindToCheckpoint，typeof 守卫，旧构建缺方法时只降级不发 IPC。
 * 服务层契约：入参 { id, targetStepId, scope }，返回 { ok, ... }，失败带 failed[]/error。
 */
export type RewindScope = 'conversation' | 'workspace' | 'both';

export const REWIND_SCOPES: readonly RewindScope[] = ['workspace', 'both', 'conversation'];

export interface RewindRequest {
  id: string;
  targetStepId: string;
  scope: RewindScope;
}

export interface RewindFailure {
  stepId?: string;
  seq?: number;
  path?: string;
  reason?: string;
  message?: string;
}

export interface RewindResult {
  ok: boolean;
  scope: RewindScope;
  /** 仅文件回退成功的改动数；服务层缺字段时为 0，绝不猜。 */
  restored: number;
  /** 对话参与回退时新建会话的 id；缺字段时不宣称已切换。 */
  sessionId?: string;
  failed: RewindFailure[];
  error?: string;
}

interface RewindBridge {
  rewindToCheckpoint?: (input: RewindRequest) => Promise<unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function firstNumber(...values: unknown[]): number {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.floor(value);
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      return Math.floor(Number(value));
    }
  }
  return 0;
}

/** 局部类型断言访问新通道；不修改任何全局桥类型声明。 */
export function getRewindBridge(): RewindBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { electronAPI?: RewindBridge }).electronAPI ?? null;
}

export function hasRewindBridge(): boolean {
  return typeof getRewindBridge()?.rewindToCheckpoint === 'function';
}

function normalizeFailure(raw: unknown): RewindFailure {
  if (!isRecord(raw)) return { reason: 'invalid_input' };
  const nested = isRecord(raw.error) ? raw.error : null;
  const reason = firstString(raw.reason, raw.code, nested?.reason, nested?.code,
    typeof raw.error === 'string' ? raw.error : undefined) ?? 'invalid_input';
  const message = firstString(raw.message, raw.detail, nested?.message,
    typeof raw.error === 'string' && raw.error === reason ? undefined : raw.error);
  const seq = firstNumber(raw.seq, raw.stepSeq);
  return {
    ...(firstString(raw.stepId, raw.targetStepId) ? { stepId: firstString(raw.stepId, raw.targetStepId) } : {}),
    ...(seq > 0 ? { seq } : {}),
    ...(firstString(raw.path, raw.file) ? { path: firstString(raw.path, raw.file) } : {}),
    reason,
    ...(message ? { message } : {}),
  };
}

/**
 * 归一化 IPC 返回：兼容裸结果 { ok, ... } 与信封 { ok:true, data:{ ok, ... } }。
 * ok 非 true 一律失败；畸形返回不吞成成功。
 */
export function normalizeRewindReply(raw: unknown, scope: RewindScope): RewindResult {
  let obj = isRecord(raw) ? raw : {};
  if (obj.ok === true && isRecord(obj.data)) {
    const data = obj.data;
    obj = 'ok' in data ? data : { ...obj, ...data };
  }
  const ok = obj.ok === true;
  const failed = Array.isArray(obj.failed) ? obj.failed.map(normalizeFailure) : [];
  const sessionObj = isRecord(obj.session) ? obj.session : null;
  const sessionId = firstString(obj.sessionId, obj.newSessionId, sessionObj?.id);
  const error = firstString(
    typeof obj.error === 'string' ? obj.error : undefined,
    obj.message,
    failed[0]?.reason,
    ok ? undefined : 'invalid_input',
  );
  return {
    ok,
    scope,
    restored: ok ? firstNumber(obj.restored, obj.restoredCount, obj.changedCount, obj.applied) : 0,
    ...(sessionId ? { sessionId } : {}),
    failed,
    ...(error ? { error } : {}),
  };
}

function throwMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  const text = typeof err === 'string' ? err : '';
  return text || 'bridge_unavailable';
}

/** 发起回退：桥缺失/参数非法时本地失败，不发 IPC；返回稳定 RewindResult。 */
export async function callRewindToCheckpoint(input: RewindRequest): Promise<RewindResult> {
  const scope: RewindScope = REWIND_SCOPES.includes(input?.scope) ? input.scope : 'workspace';
  const fail = (error: string): RewindResult => ({ ok: false, scope, restored: 0, failed: [], error });
  const id = firstString(input?.id);
  const targetStepId = firstString(input?.targetStepId);
  if (!id || !targetStepId) return fail('invalid_input');
  const bridge = getRewindBridge();
  if (typeof bridge?.rewindToCheckpoint !== 'function') return fail('bridge_unavailable');
  try {
    const raw = await bridge.rewindToCheckpoint({ id, targetStepId, scope });
    return normalizeRewindReply(raw, scope);
  } catch (err) {
    return fail(throwMessage(err));
  }
}

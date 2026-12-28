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

type ShadowBridgeMethod = (input: { sessionId: string; ref?: string; force?: boolean }) => Promise<unknown>;

interface RewindBridge {
  rewindToCheckpoint?: (input: RewindRequest) => Promise<unknown>;
  /** W42 DESK-2 影子 git 检查点：preload 投影后的三通道（lead 接线后可用）。 */
  listGitCheckpoints?: ShadowBridgeMethod;
  diffGitCheckpoint?: ShadowBridgeMethod;
  restoreGitCheckpoint?: ShadowBridgeMethod;
  /** 通道同名别名容错（若 preload 直接按 localAgent:* 后段命名）。 */
  listCheckpoints?: ShadowBridgeMethod;
  diffCheckpoint?: ShadowBridgeMethod;
  restoreCheckpoint?: ShadowBridgeMethod;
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

/* ──────────────────────────────────────────────────────────────────────────
 * W42 DESK-2：影子 git 检查点（shadow-git checkpoint）renderer 侧桥门禁。
 * 刻意零 runtime import（本文件被 selftest 以空依赖注入加载），只通过
 * window.electronAPI 的 typeof 守卫访问；缺方法时只降级不发 IPC。
 * 统一信封：{ ok:true, data } | { ok:false, error }；也兼容裸结果。
 * ────────────────────────────────────────────────────────────────────── */

export interface GitCheckpointEntry {
  ref: string;
  stepId: string;
  label: string;
  createdAt: string;
  fileCount: number;
}

export interface GitCheckpointDiffFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  unifiedDiff: string;
  binary?: boolean;
  truncated?: boolean;
}

export interface GitCheckpointDiff {
  files: GitCheckpointDiffFile[];
  truncated?: boolean;
  error?: string;
}

export interface GitCheckpointListReply {
  ok: boolean;
  checkpoints: GitCheckpointEntry[];
  error?: string;
}

export type GitCheckpointRestoreResult =
  | { ok: true; ref: string; restoredFiles: number; deletedFiles: number; safetyRef: string }
  | { ok: false; conflicts: string[]; error?: string };

const MAX_SHADOW_DIFF_FILES = 200;
const MAX_SHADOW_DIFF_CHARS = 60_000;
const SHADOW_REF_RE = /^[0-9a-fA-F]{7,64}$/;

function shadowBridgeMethod(names: readonly string[]): ShadowBridgeMethod | null {
  const bridge = getRewindBridge() as (RewindBridge & Record<string, unknown>) | null;
  if (!bridge) return null;
  for (const name of names) {
    const fn = bridge[name];
    if (typeof fn === 'function') return (fn as ShadowBridgeMethod).bind(bridge);
  }
  return null;
}

/** 影子 git 桥是否可用（list 方法存在即视为可用）。 */
export function hasShadowCheckpointBridge(): boolean {
  return shadowBridgeMethod(['listGitCheckpoints', 'listCheckpoints']) !== null;
}

function shadowErrorText(raw: Record<string, unknown>): string {
  const nested = isRecord(raw.error) ? raw.error : null;
  return firstString(
    typeof raw.error === 'string' ? raw.error : undefined,
    raw.message,
    raw.code,
    nested?.message,
    nested?.code,
  ) ?? 'invalid_input';
}

function normalizeCheckpointEntry(raw: unknown): GitCheckpointEntry | null {
  if (!isRecord(raw)) return null;
  const ref = firstString(raw.ref, raw.commit, raw.sha);
  if (!ref || !SHADOW_REF_RE.test(ref)) return null;
  return {
    ref,
    stepId: firstString(raw.stepId, raw.step) ?? '',
    label: typeof raw.label === 'string' ? raw.label : '',
    createdAt: firstString(raw.createdAt, raw.created) ?? '',
    fileCount: firstNumber(raw.fileCount, raw.changedFiles, raw.files),
  };
}

function normalizeCheckpointDiffFile(raw: unknown): GitCheckpointDiffFile | null {
  if (!isRecord(raw)) return null;
  const rel = firstString(raw.path, raw.file);
  if (!rel) return null;
  const status = firstString(raw.status, raw.kind) ?? 'unknown';
  const rawDiff = typeof raw.unifiedDiff === 'string' ? raw.unifiedDiff : '';
  const truncated = raw.truncated === true || rawDiff.length > MAX_SHADOW_DIFF_CHARS;
  const file: GitCheckpointDiffFile = {
    path: rel,
    status,
    additions: firstNumber(raw.additions, raw.added),
    deletions: firstNumber(raw.deletions, raw.deleted),
    unifiedDiff: rawDiff.length > MAX_SHADOW_DIFF_CHARS ? rawDiff.slice(0, MAX_SHADOW_DIFF_CHARS) : rawDiff,
  };
  if (raw.binary === true) file.binary = true;
  if (truncated) file.truncated = true;
  return file;
}

/** 列出影子 git 检查点：桥缺失/参数非法本地失败，不发 IPC。 */
export async function callListGitCheckpoints(sessionId: string): Promise<GitCheckpointListReply> {
  const id = firstString(sessionId);
  if (!id) return { ok: false, checkpoints: [], error: 'invalid_input' };
  const method = shadowBridgeMethod(['listGitCheckpoints', 'listCheckpoints']);
  if (!method) return { ok: false, checkpoints: [], error: 'bridge_unavailable' };
  try {
    const raw = await method({ sessionId: id });
    const obj = isRecord(raw) ? raw : {};
    const unwrapped = obj.ok === true && 'data' in obj ? obj.data : obj;
    const listRaw = Array.isArray(unwrapped)
      ? unwrapped
      : (isRecord(unwrapped) && Array.isArray(unwrapped.checkpoints)
        ? unwrapped.checkpoints
        : (Array.isArray(obj.checkpoints) ? obj.checkpoints : null));
    if (obj.ok === false || listRaw === null) {
      return { ok: false, checkpoints: [], error: shadowErrorText(obj) };
    }
    const checkpoints = listRaw
      .map(normalizeCheckpointEntry)
      .filter((entry): entry is GitCheckpointEntry => entry !== null);
    return { ok: true, checkpoints };
  } catch (err) {
    return { ok: false, checkpoints: [], error: throwMessage(err) };
  }
}

/** 预览「恢复将撤销的改动」：目标检查点 → 当前工作区的 unified diff。 */
export async function callDiffGitCheckpoint(sessionId: string, ref: string): Promise<GitCheckpointDiff> {
  const id = firstString(sessionId);
  const targetRef = firstString(ref);
  if (!id || !targetRef || !SHADOW_REF_RE.test(targetRef)) {
    return { files: [], error: 'invalid_input' };
  }
  const method = shadowBridgeMethod(['diffGitCheckpoint', 'diffCheckpoint']);
  if (!method) return { files: [], error: 'bridge_unavailable' };
  try {
    const raw = await method({ sessionId: id, ref: targetRef });
    return normalizeGitCheckpointDiffReply(raw);
  } catch (err) {
    return { files: [], error: throwMessage(err) };
  }
}

/** 归一 diff 返回：裸 {files} / 信封 {ok:true,data:{files}} / 错误信封 三类。 */
export function normalizeGitCheckpointDiffReply(raw: unknown): GitCheckpointDiff {
  const obj = isRecord(raw) ? raw : {};
  if (obj.ok === false) return { files: [], error: shadowErrorText(obj) };
  const unwrapped = obj.ok === true && 'data' in obj ? obj.data : obj;
  const data = isRecord(unwrapped) ? unwrapped : {};
  const filesRaw = Array.isArray(data.files) ? data.files : (Array.isArray(obj.files) ? obj.files : null);
  if (!filesRaw) return { files: [], error: shadowErrorText(obj) };
  if (data.error !== undefined) return { files: [], error: shadowErrorText(data) };
  const files = filesRaw
    .slice(0, MAX_SHADOW_DIFF_FILES)
    .map(normalizeCheckpointDiffFile)
    .filter((file): file is GitCheckpointDiffFile => file !== null);
  const truncated = data.truncated === true || filesRaw.length > MAX_SHADOW_DIFF_FILES;
  return truncated ? { files, truncated: true } : { files }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
}

/** 恢复影子检查点：force=false 遇冲突返回 { ok:false, conflicts[] }，不覆盖手工修改。 */
export async function callRestoreGitCheckpoint(
  sessionId: string,
  ref: string,
  opts?: { force?: boolean },
): Promise<GitCheckpointRestoreResult> {
  const id = firstString(sessionId);
  const targetRef = firstString(ref);
  const force = opts?.force === true;
  const fail = (error: string, conflicts: string[] = []): GitCheckpointRestoreResult => (
    { ok: false, conflicts, error }
  );
  if (!id || !targetRef || !SHADOW_REF_RE.test(targetRef)) return fail('invalid_input');
  const method = shadowBridgeMethod(['restoreGitCheckpoint', 'restoreCheckpoint']);
  if (!method) return fail('bridge_unavailable');
  try {
    const raw = await method({ sessionId: id, ref: targetRef, force });
    return normalizeGitCheckpointRestoreReply(raw, targetRef);
  } catch (err) {
    return fail(throwMessage(err));
  }
}

/** 归一恢复返回：冲突清单逐项保留，畸形返回不吞成成功。 */
export function normalizeGitCheckpointRestoreReply(
  raw: unknown,
  fallbackRef = '',
): GitCheckpointRestoreResult {
  let obj = isRecord(raw) ? raw : {};
  if (obj.ok === true && isRecord(obj.data)) {
    obj = 'ok' in obj.data ? obj.data : { ...obj, ...obj.data };
  }
  const rawConflicts = Array.isArray(obj.conflicts) ? obj.conflicts : [];
  const conflicts = Array.from(new Set(
    rawConflicts
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean),
  ));
  if (obj.ok === true) {
    return {
      ok: true,
      ref: firstString(obj.ref, fallbackRef) ?? fallbackRef,
      restoredFiles: firstNumber(obj.restoredFiles, obj.restored, obj.restoredCount),
      deletedFiles: firstNumber(obj.deletedFiles, obj.deleted),
      safetyRef: firstString(obj.safetyRef, obj.safety) ?? '',
    };
  }
  if (conflicts.length > 0) return { ok: false, conflicts };
  return { ok: false, conflicts: [], error: shadowErrorText(obj) };
}

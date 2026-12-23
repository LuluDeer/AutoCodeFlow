/**
 * 本地工作台「撤销这次改动」的落盘门禁（纯逻辑，不接 IPC）。
 *
 * 契约：调用方（main/ipc.ts）先从 session-store 拿 step(seq).toolPart.change
 * 与 session.workspaceRoot（绝对路径），再调本模块的 revertFile。
 * renderer 绝不回传展示值——那条链路上的 before/after 已脱敏，不是真实字节。
 *
 * 安全纪律（与 main/local-agent/workspace.ts 同源）：
 *   1. workspaceRoot 必须是已存在的绝对目录；
 *   2. path 必须相对，拒绝盘符 / 绝对路径 / `..` / `.` / 空段；
 *   3. 逐段 lstat，任何符号链接直接拒（含中间目录）；
 *   4. realpath 后再做一次 containment（root 自身含 symlink 父目录时也以真实根为准）；
 *   5. before/after 含 [redacted]/[path] 标记时拒——展示值非真实原文；
 *   6. 当前文件内容必须等于 after（等价归一化：CRLF/LF）才写回 before，
 *      任何不匹配一律 fail-closed（changed_since_diff），绝不覆盖用户后续编辑。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LocalSession } from './types';

/** 稳定错误码——与 renderer/local-agent/texts-revert.ts、preload/d.ts 三处同形。 */
export type RevertReason =
  | 'changed_since_diff'
  | 'redacted'
  | 'path_outside_workspace'
  | 'file_missing'
  | 'read_failed'
  | 'write_failed'
  | 'invalid_input';

export interface RevertFileInput {
  workspaceRoot: string;
  path: string;
  before: string;
  after: string;
}

export type RevertResult = { ok: true } | { ok: false; reason: RevertReason };

/** 与 view-model.formatDiff 的 redacted 判据一致，忽略大小写更保守。 */
const REDACTED_MARKER_RE = /\[redacted\]|\[path\]/i;
/** session-store 把 change 截到 2KB；留一道硬上限防超大载荷。 */
const MAX_REVERT_CONTENT_BYTES = 256 * 1024;

function isENOENT(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'ENOENT';
}

/** 换行符等价：Windows 写盘与 POSIX 落盘的同一段文本应可互相撤销。 */
export function normalizeForCompare(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

function resolveRoot(root: unknown): string | null {
  if (typeof root !== 'string' || !root.trim() || root.length > 4096) return null;
  if (!path.isAbsolute(root.trim())) return null;
  const resolved = path.resolve(root.trim());
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return null;
  }
  return stat.isDirectory() ? resolved : null;
}

/** 与 workspace.ts:normalizeRelative 同口径：相对、无盘符、无穿越、无空段。 */
function normalizeRelative(rel: unknown): string | null {
  if (typeof rel !== 'string' || !rel.trim() || rel.length > 4096) return null;
  const raw = rel.trim().replace(/\\/g, '/');
  if (raw.startsWith('/') || raw.startsWith('//') || path.isAbsolute(raw) || path.win32.isAbsolute(raw)) return null;
  const segments = raw.split('/').filter((s) => s.length > 0);
  if (segments.length === 0 || segments.some((s) => s === '..' || s === '.')) return null;
  // 控制字符没有合法用途，也是注入链的起点。
  if (/[\u0000-\u001f\u007f-\u009f]/.test(raw)) return null;
  return segments.join('/');
}

type TargetResult = { ok: true; path: string } | { ok: false; reason: RevertReason };

/** 逐段 lstat + realpath 双重 containment；返回实际 I/O 用的绝对路径。 */
function resolveTarget(root: string, rel: string): TargetResult {
  const segments = rel.split('/');
  let cursor = root;
  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(cursor);
    } catch (err) {
      return { ok: false, reason: isENOENT(err) ? 'file_missing' : 'read_failed' };
    }
    if (stat.isSymbolicLink()) return { ok: false, reason: 'path_outside_workspace' };
    if (stat.isDirectory() && segment === segments[segments.length - 1]) {
      return { ok: false, reason: 'invalid_input' };
    }
  }
  const target = path.resolve(root, ...segments);
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = fs.realpathSync(root);
    realTarget = fs.realpathSync(target);
  } catch (err) {
    return { ok: false, reason: isENOENT(err) ? 'file_missing' : 'read_failed' };
  }
  const left = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
  const right = process.platform === 'win32' ? realTarget.toLowerCase() : realTarget;
  if (right !== left && !right.startsWith(left + path.sep.toLowerCase())) {
    return { ok: false, reason: 'path_outside_workspace' };
  }
  return { ok: true, path: target };
}

/** 输入形状与脱敏门禁；任一条不过即在碰文件之前 fail-closed。 */
function guard(
  input: RevertFileInput,
): { ok: true; root: string; rel: string } | { ok: false; reason: RevertReason } {
  if (!input || typeof input !== 'object') return { ok: false, reason: 'invalid_input' };
  const root = resolveRoot(input.workspaceRoot);
  if (!root) return { ok: false, reason: 'invalid_input' };
  const rel = normalizeRelative(input.path);
  if (!rel) return { ok: false, reason: 'path_outside_workspace' };
  if (typeof input.before !== 'string' || typeof input.after !== 'string') {
    return { ok: false, reason: 'invalid_input' };
  }
  if (REDACTED_MARKER_RE.test(input.before) || REDACTED_MARKER_RE.test(input.after)
    || REDACTED_MARKER_RE.test(input.path)) {
    return { ok: false, reason: 'redacted' };
  }
  if (Buffer.byteLength(input.before, 'utf8') > MAX_REVERT_CONTENT_BYTES
    || Buffer.byteLength(input.after, 'utf8') > MAX_REVERT_CONTENT_BYTES) {
    return { ok: false, reason: 'invalid_input' };
  }
  return { ok: true, root, rel };
}

/**
 * 严格整文件语义：当前文件 == after（CRLF/LF 归一）才写回 before。
 * 这是任务书定义的默认路径；不匹配即 changed_since_diff，不覆盖用户后续编辑。
 */
export function revertFile(input: RevertFileInput): RevertResult {
  const g = guard(input);
  if (!g.ok) return { ok: false, reason: g.reason };
  const target = resolveTarget(g.root, g.rel);
  if (!target.ok) return { ok: false, reason: target.reason };
  let current: string;
  try {
    const stat = fs.statSync(target.path);
    if (!stat.isFile()) return { ok: false, reason: 'invalid_input' };
    if (stat.size > MAX_REVERT_CONTENT_BYTES) return { ok: false, reason: 'invalid_input' };
    current = fs.readFileSync(target.path, 'utf8');
  } catch (err) {
    return { ok: false, reason: isENOENT(err) ? 'file_missing' : 'read_failed' };
  }
  if (normalizeForCompare(current) !== normalizeForCompare(input.after)) {
    return { ok: false, reason: 'changed_since_diff' };
  }
  try {
    fs.writeFileSync(target.path, input.before, 'utf8');
    return { ok: true };
  } catch {
    return { ok: false, reason: 'write_failed' };
  }
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let at = 0;
  while ((at = text.indexOf(needle, at)) !== -1) {
    count += 1;
    at += needle.length;
  }
  return count;
}

/**
 * 替换片段语义（供 IPC 接线按真实 change 形状选用）：
 * change.before/after 是 edit 的唯一替换片段，不是整文件。
 * 只有 after 在当前文件中恰好出现 1 次才把那一处换回 before；
 * 出现 0 次 / 多次一律 changed_since_diff——用户其余编辑逐字保留。
 * 门禁、越界、脱敏判定与 revertFile 完全相同。
 */
type FragmentCheck = { ok: true; targetPath: string } | { ok: false; reason: RevertReason };

/**
 * 只读预检：门禁/越界/脱敏/文件大小/after 恰好一次，全部通过才返回可写路径。
 * 零写入——previewRewind 与 applyRewind 的全量预检共用这一条判据。
 */
export function checkChangeFragment(input: RevertFileInput): FragmentCheck {
  const g = guard(input);
  if (!g.ok) return g;
  if (input.after.length === 0) return { ok: false, reason: 'invalid_input' };
  const target = resolveTarget(g.root, g.rel);
  if (!target.ok) return target;
  let current: string;
  try {
    const stat = fs.statSync(target.path);
    if (!stat.isFile()) return { ok: false, reason: 'invalid_input' };
    if (stat.size > MAX_REVERT_CONTENT_BYTES) return { ok: false, reason: 'invalid_input' };
    current = fs.readFileSync(target.path, 'utf8');
  } catch (err) {
    return { ok: false, reason: isENOENT(err) ? 'file_missing' : 'read_failed' };
  }
  if (countOccurrences(current, input.after) !== 1) {
    return { ok: false, reason: 'changed_since_diff' };
  }
  return { ok: true, targetPath: target.path };
}

export function revertChangeFragment(input: RevertFileInput): RevertResult {
  const checked = checkChangeFragment(input);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  let current: string;
  try {
    current = fs.readFileSync(checked.targetPath, 'utf8');
  } catch {
    return { ok: false, reason: 'read_failed' };
  }
  try {
    fs.writeFileSync(checked.targetPath, current.replace(input.after, input.before), 'utf8');
    return { ok: true };
  } catch {
    return { ok: false, reason: 'write_failed' };
  }
}

/* ──────────────────────────────────────────────────────────────────────────
 * checkpoint 回退：预览（零写入）→ 全量预检 → 倒序写文件 → 失败反向补偿。
 * 对话截断层由 service.rewindToCheckpoint 调 forkSession 完成。
 * ────────────────────────────────────────────────────────────────────── */

export type RewindScope = 'conversation' | 'workspace' | 'both';
export type RewindStrategy = 'fork' | 'revert' | 'fork+revert';
/** 沿用 RevertReason，新增目标定位与并发冲突两个码。 */
export type RewindReason = RevertReason | 'target_not_found' | 'concurrent';

export interface RewindFailure {
  seq?: number;
  stepId?: string;
  path?: string;
  reason: RewindReason;
}
export interface RewindItem {
  seq: number;
  stepId?: string;
  path: string;
  before: string;
  after: string;
  safe: boolean;
  reason?: RewindReason;
}
export interface RewindRestored {
  seq: number;
  stepId?: string;
  path: string;
}
export interface RewindPreview {
  ok: boolean;
  targetStepId: string;
  scope: RewindScope;
  items: RewindItem[];
  failed: RewindFailure[];
}
export interface ApplyRewindInput {
  workspaceRoot: string;
  items: readonly RewindItem[];
}
export type ApplyRewindResult =
  | { ok: true; restored: RewindRestored[] }
  | { ok: false; failed: RewindFailure[] };
export interface RewindInput {
  id: string;
  targetStepId: string;
  scope: RewindScope;
  /**
   * R34：仅 IPC 层传入——必须是 resolveIpcWorkspaceRoot 可信闸的返回值。
   * service 二次读 session 后必须与此 root 解析一致，否则 invalid_input 零写入；
   * 缺省（直接 service 调用 / 旧调用）沿用 session.workspaceRoot。
   */
  workspaceRoot?: string;
}
export type RewindReply =
  | { ok: true; strategy: RewindStrategy; scope: RewindScope; sessionId: string; restored: RewindRestored[]; restoredCount: number }
  | { ok: false; failed: RewindFailure[] };

/**
 * R34：IPC 入口闸的 root 与 service 二次读的 session.workspaceRoot 必须同根。
 * 仅当两者都是可接受的绝对目录（与 resolveRoot 同口径）且 path.resolve 后相等
 * （Windows 忽略大小写）才返回已核验 root；缺省时返回 sessionRoot 保持旧行为；
 * 不一致或非法返回 null，由调用方按 invalid_input fail-closed（零写入）。
 */
export function verifyRewindWorkspaceRoot(sessionRoot: unknown, verifiedRoot: unknown): string | null {
  if (verifiedRoot === undefined) return typeof sessionRoot === 'string' ? sessionRoot : null;
  const a = resolveRoot(sessionRoot);
  const b = resolveRoot(verifiedRoot);
  if (!a || !b) return null;
  const same = process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  return same ? b : null;
}

function rewindFailure(item: RewindItem, reason: RewindReason): RewindFailure {
  return {
    seq: item.seq,
    ...(item.stepId ? { stepId: item.stepId } : {}),
    path: item.path,
    reason,
  };
}

/** 目标定位：旧会话（全部 step 无 stepId）一律 invalid_input，其余缺失码为 target_not_found。 */
export function resolveRewindTarget(
  session: LocalSession,
  targetStepId: string,
): { ok: true; index: number } | { ok: false; reason: RewindReason } {
  if (!session || !Array.isArray(session.steps) || typeof targetStepId !== 'string' || !targetStepId.trim()) {
    return { ok: false, reason: 'invalid_input' };
  }
  const target = targetStepId.trim();
  const index = session.steps.findIndex((s) => s.stepId === target);
  if (index >= 0) return { ok: true, index };
  if (session.steps.length > 0 && session.steps.every((s) => !s.stepId)) {
    return { ok: false, reason: 'invalid_input' };
  }
  return { ok: false, reason: 'target_not_found' };
}

/**
 * 预览 [target..末] 内所有 toolPart.change，逐条判 safe/unsafe；零写入。
 * conversation 范围不做文件门禁（不碰文件），但仍列出全部 change 供 UI 展示。
 */
export function previewRewind(
  session: LocalSession,
  targetStepId: string,
  scope: RewindScope,
): RewindPreview {
  const target = typeof targetStepId === 'string' ? targetStepId.trim() : '';
  if (scope !== 'conversation' && scope !== 'workspace' && scope !== 'both') {
    return { ok: false, targetStepId: target, scope, items: [], failed: [{ reason: 'invalid_input' }] };
  }
  const located = resolveRewindTarget(session, targetStepId);
  if (!located.ok) {
    return { ok: false, targetStepId: target, scope, items: [], failed: [{ reason: located.reason }] };
  }
  const items: RewindItem[] = [];
  const failed: RewindFailure[] = [];
  for (const step of session.steps.slice(located.index)) {
    const change = step?.toolPart?.change;
    if (!change) continue;
    const base = {
      seq: step.seq,
      ...(step.stepId ? { stepId: step.stepId } : {}),
      path: change.path,
      before: change.before,
      after: change.after,
    };
    const checked = checkChangeFragment({
      workspaceRoot: session.workspaceRoot,
      path: change.path,
      before: change.before,
      after: change.after,
    });
    if (checked.ok) {
      items.push({ ...base, safe: true });
    } else {
      items.push({ ...base, safe: false, reason: checked.reason });
      failed.push(rewindFailure({ ...base, safe: false, reason: checked.reason }, checked.reason));
    }
  }
  const ok = scope === 'conversation' || failed.length === 0;
  return { ok, targetStepId: target, scope, items, failed: ok ? [] : failed };
}

/** 对已写入项按应用的逆序做 before/after 反向补偿；尽力全做，不被单项失败打断。 */
export function compensateRewind(input: ApplyRewindInput): void {
  const items = Array.isArray(input?.items) ? input.items : [];
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    try {
      revertChangeFragment({
        workspaceRoot: input.workspaceRoot,
        path: item.path,
        before: item.after,
        after: item.before,
      });
    } catch {
      /* 反向补偿最强努力：单项失败也要继续补剩余项 */
    }
  }
}

/**
 * 原子文件回退：先全量预检（任一 unsafe ⇒ 零写入），再倒序调用 revertChangeFragment。
 * 预检通过后若写入前状态变了，判 concurrent 并补偿已写项，不留半改。
 */
export function applyRewind(input: ApplyRewindInput): ApplyRewindResult {
  const root = input?.workspaceRoot;
  const items = Array.isArray(input?.items) ? input.items : [];
  const failed: RewindFailure[] = [];
  for (const item of items) {
    const checked = checkChangeFragment({
      workspaceRoot: root,
      path: item.path,
      before: item.before,
      after: item.after,
    });
    if (!checked.ok) failed.push(rewindFailure(item, item.safe ? 'concurrent' : checked.reason));
  }
  if (failed.length > 0) return { ok: false, failed };

  const applied: RewindItem[] = [];
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    const result = revertChangeFragment({
      workspaceRoot: root,
      path: item.path,
      before: item.before,
      after: item.after,
    });
    if (!result.ok) {
      failed.push(rewindFailure(item, 'concurrent'));
      compensateRewind({ workspaceRoot: root, items: applied });
      return { ok: false, failed };
    }
    applied.push(item);
  }
  return {
    ok: true,
    restored: items.map((item) => ({
      seq: item.seq,
      ...(item.stepId ? { stepId: item.stepId } : {}),
      path: item.path,
    })),
  };
}

// ── R33：IPC 入口（root 先过主进程可信闸，renderer 不传路径/内容）──────────

export interface RevertFileIpcDeps {
  /** 生产固定为 (sessionId) => resolveIpcWorkspaceRoot({ sessionId })：只接受可信 root。 */
  resolveWorkspaceRoot: (sessionId: string) => Promise<string> | string;
  /** 真实会话记录（change 原文只从主进程取，绝不信任 renderer 回传）。 */
  getSession: (id: string) => Promise<LocalSession | null>;
}

export type RevertFileIpcResult = RevertResult | { ok: false; error: 'invalid_input' };

/**
 * `localAgent:revertFile` 主进程真源：先过可信 root 闸（不再直接读
 * session.workspaceRoot 就撤销），再按 sessionId + seq 从会话记录取未脱敏 change。
 */
export async function revertFileFromIpc(
  input: { sessionId: string; seq: unknown },
  deps: RevertFileIpcDeps,
): Promise<RevertFileIpcResult> {
  const seq = Number(input.seq);
  if (!Number.isInteger(seq)) return { ok: false, error: 'invalid_input' };
  let workspaceRoot: string;
  try {
    workspaceRoot = await deps.resolveWorkspaceRoot(input.sessionId);
  } catch {
    return { ok: false, error: 'invalid_input' };
  }
  const session = await deps.getSession(input.sessionId);
  if (!session) return { ok: false, error: 'invalid_input' };
  const change = session.steps.find((step) => step.seq === seq)?.toolPart?.change;
  if (!change) return { ok: false, error: 'invalid_input' };
  return revertChangeFragment({ workspaceRoot, ...change });
}

export interface RewindCheckpointIpcDeps {
  /** 生产固定为 (sessionId) => resolveIpcWorkspaceRoot({ sessionId })：只接受可信 root。 */
  resolveWorkspaceRoot: (sessionId: string) => Promise<string> | string;
  /** 生产固定为 localAgentService.rewindToCheckpoint：全量预检 + 倒序回放 + 补偿。 */
  rewind: (input: RewindInput) => Promise<RewindReply>;
}

/**
 * `localAgent:rewindToCheckpoint` 主进程真源：先过可信 root 闸，再把定位符
 * 交给 service。已核验 root 随 payload 下传，由 service 与二次读的
 * session.workspaceRoot 比对一致后才写盘（不一致 fail-closed）。
 */
export async function rewindToCheckpointFromIpc(
  input: { id: string; targetStepId: string; scope: RewindScope },
  deps: RewindCheckpointIpcDeps,
): Promise<RewindReply> {
  const id = input.id.trim();
  const targetStepId = input.targetStepId.trim();
  if (!id || !targetStepId) return { ok: false, failed: [{ reason: 'invalid_input' }] };
  let workspaceRoot: unknown;
  try {
    workspaceRoot = await deps.resolveWorkspaceRoot(id);
  } catch {
    return { ok: false, failed: [{ reason: 'invalid_input' }] };
  }
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) {
    return { ok: false, failed: [{ reason: 'invalid_input' }] };
  }
  return deps.rewind({ id, targetStepId, scope: input.scope, workspaceRoot: workspaceRoot.trim() });
}

/**
 * R115-C3 · 周期取消检查点与协同级联取消纯函数/可控时钟模型（不接生产、不设定时器）。
 *
 * 借 R11 PeriodicCancellationChecker 的节流 check(force) 与 TaskCancelEvent
 * (taskId/subtaskIds/cancelledBy/reason) 协同取消口径，以及监督者 monitor 必须在
 * 取消后停派新 run 的不变量；全部状态深冻结，时钟由调用方注入。
 */

export const CANCELLATION_DEFAULTS = {
  /** 周期取消检查点间隔（5 秒，与参考实现一致） */
  intervalMs: 5_000,
  /** 取消原因归一后的最大长度 */
  maxReasonLength: 200,
} as const;

export type CancellationNodeKind = 'root' | 'subtask' | 'worker' | 'monitor';
export type CancellationNodeStatus = 'active' | 'cancelling' | 'cancelled' | 'terminal';

export interface CancellationNodeSpec {
  readonly id: string;
  readonly kind: CancellationNodeKind;
  readonly parentId?: string | null;
  readonly status?: CancellationNodeStatus;
}

export interface CancellationNode extends CancellationNodeSpec {
  readonly parentId: string | null;
  readonly status: CancellationNodeStatus;
  readonly cancelledAtMs: number | null;
  readonly cancelReason: string | null;
}

export interface CancellationEvent {
  readonly eventId: string;
  readonly taskId: string;
  readonly subtaskIds: readonly string[];
  readonly monitorId: string | null;
  readonly cancelledBy: string;
  readonly reason: string;
  readonly atMs: number;
}

export interface CancellationGraphState {
  readonly taskId: string;
  readonly intervalMs: number;
  readonly cancelRequested: boolean;
  readonly cancelEvent: CancellationEvent | null;
  /** 最近一次实际执行检查点的时间；null 表示尚未检查 */
  readonly lastCheckAtMs: number | null;
  /** 级联取消已应用的时间；非 null 表示幂等完成，不再重复传播 */
  readonly cancelAppliedAtMs: number | null;
  readonly checkCount: number;
  readonly nodes: readonly CancellationNode[];
}

export interface CancellationCheckpointResult {
  readonly state: CancellationGraphState;
  /** 本次是否到达检查点（节流通过且尚未应用） */
  readonly due: boolean;
  /** 本次是否真的执行了检查 */
  readonly checked: boolean;
  /** 本次由级联传播新置为 cancelled 的节点 id */
  readonly propagatedIds: readonly string[];
  /** 监督者 monitor 是否已停止派生新 run */
  readonly spawnBlocked: boolean;
}

const VALID_KINDS: readonly CancellationNodeKind[] = ['root', 'subtask', 'worker', 'monitor'];
const VALID_STATUSES: readonly CancellationNodeStatus[] = ['active', 'cancelling', 'cancelled', 'terminal'];

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isNonEmptySafeString(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && !hasControlChar(trimmed) && trimmed !== '__proto__';
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** 归一取消原因：控制字符替换为空格、压空白、限长，非法返回空串。 */
export function normalizeCancellationReason(
  raw: unknown,
  maxLength: number = CANCELLATION_DEFAULTS.maxReasonLength,
): string {
  if (typeof raw !== 'string') return '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    cleaned += code <= 0x1f || code === 0x7f ? ' ' : raw[i];
  }
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const cap = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : CANCELLATION_DEFAULTS.maxReasonLength;
  return cleaned.length > cap ? cleaned.slice(0, cap) : cleaned;
}

/** 非法/非正有限间隔一律返回 null（fail-closed，不猜默认值）。 */
export function sanitizeCheckpointIntervalMs(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** 校验节点谱系无重复 id、无循环依赖、恰一个 root；非法返回 null。 */
export function createCancellationGraph(input: {
  readonly taskId: unknown;
  readonly nodeSpecs: readonly CancellationNodeSpec[];
  readonly intervalMs?: unknown;
}): CancellationGraphState | null {
  if (!isNonEmptySafeString(input.taskId)) return null;
  if (!Array.isArray(input.nodeSpecs) || input.nodeSpecs.length === 0) return null;
  const intervalMs = input.intervalMs === undefined
    ? CANCELLATION_DEFAULTS.intervalMs
    : sanitizeCheckpointIntervalMs(input.intervalMs);
  if (intervalMs === null) return null;

  const byId = new Map<string, CancellationNode>();
  let rootCount = 0;
  for (const spec of input.nodeSpecs) {
    if (!spec || !isNonEmptySafeString(spec.id) || byId.has(spec.id)) return null;
    if (!VALID_KINDS.includes(spec.kind)) return null;
    const status = spec.status ?? 'active';
    if (!VALID_STATUSES.includes(status)) return null;
    const parentId = spec.parentId ?? null;
    if (parentId !== null && !isNonEmptySafeString(parentId)) return null;
    if (spec.kind === 'root') {
      if (parentId !== null) return null;
      rootCount += 1;
    }
    byId.set(spec.id, Object.freeze({
      id: spec.id,
      kind: spec.kind,
      parentId,
      status,
      cancelledAtMs: status === 'cancelled' ? 0 : null,
      cancelReason: status === 'cancelled' ? '' : null,
    }));
  }
  if (rootCount !== 1) return null;
  for (const node of byId.values()) {
    if (node.parentId !== null && !byId.has(node.parentId)) return null;
    // 从每个节点沿 parentId 上溯，检测循环依赖与自引用
    const seen = new Set<string>([node.id]);
    let cursor: string | null = node.parentId;
    while (cursor !== null) {
      if (seen.has(cursor)) return null;
      seen.add(cursor);
      cursor = byId.get(cursor)?.parentId ?? null;
    }
  }
  return Object.freeze({
    taskId: input.taskId,
    intervalMs,
    cancelRequested: false,
    cancelEvent: null,
    lastCheckAtMs: null,
    cancelAppliedAtMs: null,
    checkCount: 0,
    nodes: Object.freeze(Array.from(byId.values())),
  });
}

export function getCancellationNode(state: CancellationGraphState, id: string): CancellationNode | null {
  return state.nodes.find(node => node.id === id) ?? null;
}

export function cancelledNodeIds(state: CancellationGraphState): readonly string[] {
  return Object.freeze(state.nodes.filter(node => node.status === 'cancelled').map(node => node.id));
}

/** 取消后监督者 monitor / 新子任务不得再派生新 run（fail-closed）。 */
export function canSpawnAfterCancellation(
  state: CancellationGraphState,
  kind: CancellationNodeKind,
): boolean {
  if (!state.cancelRequested) return true;
  return kind === 'root';
}

/** 幂等发布取消事件：重复调用原样返回同一状态引用，不复活、不重算。 */
export function requestCancellation(
  state: CancellationGraphState,
  event: {
    readonly eventId: unknown;
    readonly atMs: unknown;
    readonly cancelledBy?: unknown;
    readonly reason?: unknown;
    readonly subtaskIds?: readonly string[];
    readonly monitorId?: unknown;
  },
): CancellationGraphState | null {
  if (!isNonEmptySafeString(event.eventId) || !isFiniteNonNegative(event.atMs)) return null;
  if (state.cancelRequested) return state;
  const subtaskIds: string[] = [];
  if (event.subtaskIds !== undefined) {
    if (!Array.isArray(event.subtaskIds)) return null;
    for (const id of event.subtaskIds) {
      if (!isNonEmptySafeString(id) || !getCancellationNode(state, id)) return null;
      if (!subtaskIds.includes(id)) subtaskIds.push(id);
    }
  }
  let monitorId: string | null = null;
  if (event.monitorId !== undefined && event.monitorId !== null) {
    if (!isNonEmptySafeString(event.monitorId)) return null;
    const node = getCancellationNode(state, event.monitorId);
    if (!node || node.kind !== 'monitor') return null;
    monitorId = event.monitorId;
  }
  const cancelledBy = isNonEmptySafeString(event.cancelledBy) ? event.cancelledBy.trim() : 'user';
  const reason = normalizeCancellationReason(event.reason);
  return Object.freeze({
    ...state,
    cancelRequested: true,
    lastCheckAtMs: event.atMs,
    cancelEvent: Object.freeze({
      eventId: event.eventId,
      taskId: state.taskId,
      subtaskIds: Object.freeze(subtaskIds),
      monitorId,
      cancelledBy,
      reason,
      atMs: event.atMs,
    }),
  });
}

/** 周期检查点节流判据：force 或距上次检查 >= intervalMs 才到期；已应用则不再重复。 */
export function shouldRunCancellationCheck(
  state: CancellationGraphState,
  atMs: number,
  force = false,
): boolean {
  if (!isFiniteNonNegative(atMs) || state.cancelAppliedAtMs !== null) return false;
  if (!state.cancelRequested) return false;
  if (force) return true;
  return state.lastCheckAtMs === null || atMs - state.lastCheckAtMs >= state.intervalMs;
}

/** 可控时钟下的下一次检查等待毫秒（无 setTimeout，无 busy loop）。 */
export function nextCancellationCheckDelayMs(state: CancellationGraphState, nowMs: number): number {
  if (!isFiniteNonNegative(nowMs) || state.cancelAppliedAtMs !== null) return 0;
  if (!state.cancelRequested) return state.intervalMs;
  if (state.lastCheckAtMs === null) return 0;
  return Math.max(0, state.intervalMs - (nowMs - state.lastCheckAtMs));
}

function collectCascadeTargets(
  state: CancellationGraphState,
  event: CancellationEvent,
): Set<string> {
  const children = new Map<string | null, string[]>();
  for (const node of state.nodes) {
    const list = children.get(node.parentId) ?? [];
    list.push(node.id);
    children.set(node.parentId, list);
  }
  const seeds = state.nodes.filter(node => node.kind === 'root').map(node => node.id);
  for (const id of event.subtaskIds) seeds.push(id);
  if (event.monitorId) seeds.push(event.monitorId);
  const queue = [...new Set(seeds)];
  const targets = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (targets.has(current)) continue;
    targets.add(current);
    for (const child of children.get(current) ?? []) {
      if (!targets.has(child)) queue.push(child);
    }
  }
  return targets;
}

/** 在检查点执行协同级联取消：终态不回退、级联到子任务与监督者 monitor、重复事件幂等。 */
export function runCancellationCheckpoint(
  state: CancellationGraphState,
  atMs: number,
  force = false,
): CancellationCheckpointResult {
  const due = shouldRunCancellationCheck(state, atMs, force);
  if (!due || state.cancelEvent === null) {
    return Object.freeze({
      state,
      due: false,
      checked: false,
      propagatedIds: Object.freeze([]),
      spawnBlocked: !canSpawnAfterCancellation(state, 'monitor'),
    });
  }
  const event = state.cancelEvent;
  const targets = collectCascadeTargets(state, event);
  const propagatedIds: string[] = [];
  const nextNodes = state.nodes.map(node => {
    if (!targets.has(node.id) || node.status === 'terminal') return node;
    if (node.status === 'cancelled') return node;
    propagatedIds.push(node.id);
    return Object.freeze({
      ...node,
      status: 'cancelled' as const,
      cancelledAtMs: atMs,
      cancelReason: event.reason,
    });
  });
  const monitorStopped = nextNodes.some(node => node.kind === 'monitor' && node.status === 'cancelled');
  const nextState = Object.freeze({
    ...state,
    lastCheckAtMs: atMs,
    cancelAppliedAtMs: atMs,
    checkCount: state.checkCount + 1,
    nodes: Object.freeze(nextNodes),
  });
  return Object.freeze({
    state: nextState,
    due: true,
    checked: true,
    propagatedIds: Object.freeze(propagatedIds),
    spawnBlocked: monitorStopped || !canSpawnAfterCancellation(nextState, 'monitor'),
  });
}
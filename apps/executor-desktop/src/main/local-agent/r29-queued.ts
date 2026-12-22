/**
 * R29 queued 收敛支撑：queued 认领状态、每会话串行闸、起跑 arm + 最新 SOP 构建、追发分流。
 * 纯内存/纯函数，无 Electron/IO 副作用；service.ts 只做接线以守住体量上限。
 */
import type { LlmClient } from '../agent/runtime';
import type { LocalSession, LocalSessionStatus } from './types';
import type { LocalSessionStore } from './session-store';
import {
  buildLocalSop,
  startLocalRun,
  type LocalApprovalGate,
  type LocalRunHandle,
  type LocalRunnerEventType,
} from './runner';

/** queued 会话在本进程内的认领状态 + 每会话串行闸 + 起跑前待消费上下文。 */
export class QueuedRunState {
  private readonly owned = new Set<string>();
  private readonly pendingInjected = new Map<string, string[]>();
  private readonly locks = new Map<string, Promise<void>>();

  markOwned(id: string): void { this.owned.add(id); }
  isOwned(id: string): boolean { return this.owned.has(id); }
  clearPending(id: string): void { this.pendingInjected.delete(id); }

  /** 同会话状态迁移串行化；无论前序任务成败都释放，异常不会卡死后续发送/起跑。 */
  async withLock<T>(id: string, task: () => Promise<T> | T): Promise<T> {
    const previous = this.locks.get(id) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => gate, () => gate);
    this.locks.set(id, tail);
    await previous.catch(() => undefined);
    try {
      return await task();
    } finally {
      release();
      if (this.locks.get(id) === tail) this.locks.delete(id);
    }
  }

  /** 起跑中会话的追加上下文：按内容去重，重复调用不重复注入。 */
  appendPending(id: string, messages: string[]): void {
    if (messages.length === 0) return;
    const pending = this.pendingInjected.get(id) ?? [];
    for (const message of messages) if (!pending.includes(message)) pending.push(message);
    this.pendingInjected.set(id, pending);
  }

  consumePending(id: string, initial: string[]): string[] {
    const pending = this.pendingInjected.get(id);
    this.pendingInjected.delete(id);
    if (!pending || pending.length === 0) return initial;
    const out = [...initial];
    for (const message of pending) if (!out.includes(message)) out.push(message);
    return out;
  }

  /** startRun 早退分支：绝不二次入队；只并入额外上下文（去重），不重复注入已落盘的 message。 */
  absorbExtras(
    id: string,
    extras: string[],
    queue: ReadonlyArray<{ id: string; injectedMessages: string[] }>,
    starting: boolean,
  ): void {
    if (extras.length === 0) return;
    const queued = queue.find((item) => item.id === id);
    if (queued) {
      for (const extra of extras) if (!queued.injectedMessages.includes(extra)) queued.injectedMessages.push(extra);
    } else if (starting) {
      this.appendPending(id, extras);
    }
  }

  /** queued 追发消息：落盘后把本轮目标分流（已起跑注入 / 起跑中挂 pending / 仍排队并入队列项）。 */
  routeFollowUp(args: {
    id: string; message: string; extras: string[]; live: boolean;
    handle?: { injectMessage(message: string): void };
    queue: Array<{ id: string; injectedMessages: string[] }>;
    handles: Map<string, { injectMessage(message: string): void }>;
    activeRunSlots: Set<string>;
  }): boolean {
    const inject = (handle: { injectMessage(message: string): void } | undefined): void => {
      if (!handle) return;
      handle.injectMessage(args.message);
      for (const extra of args.extras) handle.injectMessage(extra);
    };
    if (args.handle && args.live) { inject(args.handle); return true; }
    const handleNow = args.handles.get(args.id);
    if (args.activeRunSlots.has(args.id) && !handleNow) { this.appendPending(args.id, args.extras); return true; }
    const queued = args.queue.find((item) => item.id === args.id);
    if (queued) { for (const extra of args.extras) queued.injectedMessages.push(extra); return true; }
    if (handleNow && args.live) { inject(handleNow); return true; }
    return false;
  }
}

export interface SendTarget { live: boolean; awaitOld: boolean; }

/** 追发消息前判定目标：live=本轮已认领（queued/running/waiting_approval）；awaitOld=等旧 run 收尾。 */
export function classifySendTarget(
  status: LocalSessionStatus,
  hasHandle: boolean,
  starting: boolean,
  runActive: boolean,
): SendTarget {
  const active = status === 'running' || status === 'waiting_approval';
  const live = active || status === 'queued';
  const inject = live && (runActive || hasHandle);
  return { live, awaitOld: !inject && active && !starting };
}

/** 重启遗留 queued 的候选选择：先活跃态，再按上次排队序号续接的 queued；已认领的排除。 */
export function selectRecoveryCandidates(
  all: LocalSession[],
  isOwned: (id: string) => boolean,
): Array<{ session: LocalSession; interrupted: boolean }> {
  const leftoverQueued = all
    .filter((session) => session.status === 'queued' && !isOwned(session.id))
    .sort((a, b) => {
      const pa = a.resumeQueuePosition ?? Number.MAX_SAFE_INTEGER;
      const pb = b.resumeQueuePosition ?? Number.MAX_SAFE_INTEGER;
      return pa - pb || b.updatedAt.localeCompare(a.updatedAt);
    });
  return [
    ...all.filter((session) => session.status === 'running' || session.status === 'waiting_approval')
      .map((session) => ({ session, interrupted: true })),
    ...leftoverQueued.map((session) => ({ session, interrupted: false })),
  ].filter(({ session }) => !isOwned(session.id));
}

/** 构造待 CAS 的收敛副本：活跃态追加可续跑 system step；遗留 queued 只做副本不改 steps。 */
export function prepareRecoveredSession(
  session: LocalSession,
  interrupted: boolean,
  timestamp: string,
  summary: string,
  detail: string,
): LocalSession {
  const working: LocalSession = {
    ...session,
    steps: session.steps.map((step) => ({ ...step })),
    approvals: session.approvals.map((approval) => ({ ...approval })),
  };
  if (!interrupted) return working;
  working.status = 'queued';
  // 审批单原样保留：冷恢复续跑会复用它们，标 denied 会让审批丢失。
  const seq = working.steps.reduce((max, s) => Math.max(max, s.seq), 0) + 1;
  working.steps.push({ seq, kind: 'system', summary, detail, timestamp });
  return working;
}

/** save 前重读校验：时间戳变了或状态已被别人收敛/离开 queued 则放弃本次收敛。 */
export function stillRecoverable(
  fresh: LocalSession | null,
  previousUpdatedAt: string,
  interrupted: boolean,
): fresh is LocalSession {
  if (!fresh || fresh.updatedAt !== previousUpdatedAt) return false;
  return interrupted ? fresh.status !== 'queued' : fresh.status === 'queued';
}

/** 排队元数据只写给仍留在 resumeQueue 且未起跑/未终态的会话。 */
export function applyQueueMetadata(
  session: LocalSession,
  position: number,
  total: number,
  stillQueued: boolean,
): void {
  if (!stillQueued) return;
  if (session.status === 'succeeded' || session.status === 'failed' || session.status === 'cancelled'
    || session.status === 'running' || session.status === 'waiting_approval') return;
  session.status = 'queued';
  session.resumeState = 'queued';
  session.resumeQueuePosition = position;
  session.resumeQueueTotal = total;
}

export interface ArmStartDeps {
  id: string;
  llm: LlmClient;
  signal: AbortSignal;
  store: LocalSessionStore;
  gate: LocalApprovalGate;
  approvalRequired: boolean;
  permissionProfile?: string;
  injectedMessages: string[];
  queued: QueuedRunState;
  persist: (
    id: string,
    mutate: (s: LocalSession) => void,
    type: LocalRunnerEventType,
    expectedEpoch?: number,
  ) => Promise<LocalSession>;
  onEvent: (type: LocalRunnerEventType, session: LocalSession) => void;
  onHandle: (handle: LocalRunHandle) => void;
}

/** 拿到槽位后 arm epoch 并用最新落盘会话构建 SOP（排队期追发的 user step 必须进入本轮 prompt）。 */
export async function armAndStartRun(deps: ArmStartDeps): Promise<
  { handle: LocalRunHandle; runEpoch: number } | { early: LocalSession; runEpoch: number }
> {
  const { id } = deps;
  return deps.queued.withLock(id, async () => {
    const base = await deps.store.get(id);
    if (!base) throw new Error('会话不存在');
    const previousEpoch = base.runEpoch ?? 0;
    const runEpoch = previousEpoch + 1;
    const armed = await deps.persist(id, (s) => {
      s.runEpoch = runEpoch;
      // 拿到槽位即脱离待恢复队列，UI 不再显示排队序号。
      delete s.resumeState;
      delete s.resumeQueuePosition;
      delete s.resumeQueueTotal;
    }, 'status', previousEpoch);
    if (armed.runEpoch !== runEpoch) return { early: armed, runEpoch };
    const extras = deps.queued.consumePending(id, deps.injectedMessages);
    const handle = startLocalRun(id, {
      store: deps.store,
      llm: deps.llm,
      signal: deps.signal,
      gate: deps.gate,
      approvalRequired: deps.approvalRequired,
      runEpoch,
      sop: buildLocalSop(armed, extras),
      permissionProfile: deps.permissionProfile,
      hooks: { onEvent: deps.onEvent },
    });
    deps.onHandle(handle);
    return { handle, runEpoch };
  });
}

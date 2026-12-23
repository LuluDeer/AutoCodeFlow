/**
 * R29 queued 收敛支撑：queued 认领状态、每会话串行闸、起跑 arm + 最新 SOP 构建、追发分流。
 * 纯内存/纯函数，无 Electron/IO 副作用；service.ts 只做接线以守住体量上限。
 */
import { randomUUID } from 'node:crypto';
import type { LlmClient } from '../agent/runtime';
import type { LocalSession, LocalSessionStatus, LocalStep } from './types';
import type { LocalSessionRecord, LocalSessionStore } from './session-store';
import {
  buildLocalSop,
  classifyLocalFailure,
  startLocalRun,
  type LocalApprovalGate,
  type LocalRunHandle,
  type LocalRunnerEventType,
} from './runner';

/** queued 会话在本进程内的认领状态 + 每会话串行闸 + 起跑前待消费上下文。 */
export class QueuedRunState {
  private readonly owned = new Set<string>();
  private readonly pendingInjected = new Map<string, string[]>();
  /** 等待审批期间追发的会话：run 收尾后必须由续跑入口开新一轮消费。 */
  private readonly deferredFollowUps = new Set<string>();
  private readonly locks = new Map<string, Promise<void>>();

  markOwned(id: string): void { this.owned.add(id); }
  isOwned(id: string): boolean { return this.owned.has(id); }

  /** 取消/软删兜底：待消费上下文与续跑标记一起清掉，run 收尾后不得起死回生。 */
  clearFollowUp(id: string): void {
    this.pendingInjected.delete(id);
    this.deferredFollowUps.delete(id);
  }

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
    // 任一 run 真正起跑即视为这批挂起上下文已被消费：清掉续跑标记，
    // 否则同一批追加上下文可能在本轮收尾后再次触发新一轮（重复起跑）。
    this.deferredFollowUps.delete(id);
    if (!pending || pending.length === 0) return initial;
    const out = [...initial];
    for (const message of pending) if (!out.includes(message)) out.push(message);
    return out;
  }

  /** 等待审批时追发：不注入当前 run（它可能获批后直接收尾），只挂 pending + 续跑标记。 */
  deferFollowUp(id: string, extras: string[]): void {
    this.appendPending(id, extras);
    this.deferredFollowUps.add(id);
  }

  hasDeferredFollowUp(id: string): boolean {
    return this.deferredFollowUps.has(id);
  }

  /** 取走续跑标记：只有第一个调用者能启动续跑，重复收尾不得重复起跑。 */
  consumeDeferredFollowUp(id: string): boolean {
    return this.deferredFollowUps.delete(id);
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
    id: string; message: string; extras: string[]; live: boolean; defer: boolean;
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
    // 等待审批：当前 run 恢复后可能直接试跑+验收收尾，不会再有 plan 消费注入。
    // 挂 pending（正文已随 user step 落盘），由 run 收尾后的续跑入口统一消费。
    if (args.defer) { this.deferFollowUp(args.id, args.extras); return true; }
    if (args.handle && args.live) { inject(args.handle); return true; }
    const handleNow = args.handles.get(args.id);
    if (args.activeRunSlots.has(args.id) && !handleNow) { this.appendPending(args.id, args.extras); return true; }
    const queued = args.queue.find((item) => item.id === args.id);
    if (queued) { for (const extra of args.extras) queued.injectedMessages.push(extra); return true; }
    if (handleNow && args.live) { inject(handleNow); return true; }
    return false;
  }
}

export interface SendTarget { live: boolean; awaitOld: boolean; defer: boolean; }

/**
 * 追发消息前判定目标：live=本轮已认领、可直接注入；awaitOld=等旧 run 收尾后再开新轮；
 * defer=等待审批中，当前 run 可能没有下一轮 plan，改为挂 pending 并登记续跑。
 */
export function classifySendTarget(
  status: LocalSessionStatus,
  hasHandle: boolean,
  starting: boolean,
  runActive: boolean,
): SendTarget {
  // waiting_approval 且本轮确实在飞：绝不能再往 handle 里注入。批准后 trial+verify
  // 通过即 delivered，flushInjected 没有下一次 plan 可挂，注入内容会静默丢失。
  if (status === 'waiting_approval' && (hasHandle || starting || runActive)) {
    return { live: false, awaitOld: false, defer: true };
  }
  const active = status === 'running' || status === 'waiting_approval';
  const live = active || status === 'queued';
  const inject = live && (runActive || hasHandle);
  return { live, awaitOld: !inject && active && !starting, defer: false };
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

/** 追发 user step 的落盘形状；放这里而不是 service.ts，守住 service 体量上限。 */
export function appendUserStep(session: LocalSession, message: string, timestamp: string): void {
  const seq = session.steps.reduce((max, s) => Math.max(max, s.seq), 0) + 1;
  const step: LocalStep = {
    seq,
    stepId: randomUUID(),
    kind: 'user',
    summary: message.slice(0, 300),
    detail: message,
    timestamp,
  };
  session.steps.push(step);
}

/** service 的列表摘要投影（steps/approvals 清空）；放这里守住 service 体量上限。 */
export function summary(session: LocalSession): LocalSession {
  return { ...session, steps: [], approvals: [] };
}

/** service 的默认时间源；放这里守住 service 体量上限。 */
export function nowIso(): string {
  return new Date().toISOString();
}

export interface ContinueDeferredDeps {
  id: string;
  queued: QueuedRunState;
  /** 已有 run/排队项会经 consumePending 消费 pending；再起一轮就是重复起跑。 */
  isBusy: () => boolean;
  load: () => Promise<LocalSession | null>;
  /** 取模型客户端；抛错表示 provider 不可用。 */
  llmFor: (session: LocalSession) => LlmClient;
  persist: (
    id: string,
    mutate: (s: LocalSession) => void,
    type: LocalRunnerEventType,
    expectedEpoch?: number,
  ) => Promise<LocalSession>;
  /** 起新一轮；调用方无需 await，失败由 runner/service 各自收敛。 */
  start: (session: LocalSession, llm: LlmClient) => void;
}

/**
 * 等待审批追发续跑入口：当前 run 收尾后，用 pending 注入 + 已落盘 user step 开新一轮。
 * 取消/软删/已有 run/排队中不动手；续跑标记只取一次，多轮收尾不会重复起跑。
 */
export async function continueDeferredFollowUp(deps: ContinueDeferredDeps): Promise<void> {
  const { id, queued } = deps;
  if (!queued.hasDeferredFollowUp(id)) return;
  await queued.withLock(id, async () => {
    if (!queued.hasDeferredFollowUp(id)) return;
    if (deps.isBusy()) return;
    const current = await deps.load();
    if (!current || (current as LocalSessionRecord).deletedAt || current.status === 'cancelled') {
      queued.clearFollowUp(id);
      return;
    }
    // 只给本轮真正收尾的会话续跑；仍处活跃态说明别的入口已接管，交给它消费 pending。
    if (current.status !== 'succeeded' && current.status !== 'failed') return;
    if (!queued.consumeDeferredFollowUp(id)) return;
    let llm: LlmClient;
    try {
      llm = deps.llmFor(current);
    } catch (err) {
      // 没有可用 provider 时如实落失败，不把「已落盘的用户消息」静默吞掉。
      const epoch = current.runEpoch ?? 0;
      await deps.persist(id, (s) => {
        s.status = 'failed';
        s.error = err instanceof Error ? err.message : String(err);
        s.lastFailure = classifyLocalFailure(err, { steps: s.steps });
        s.runEpoch = epoch + 1;
      }, 'error', epoch);
      return;
    }
    deps.start(current, llm);
  });
}

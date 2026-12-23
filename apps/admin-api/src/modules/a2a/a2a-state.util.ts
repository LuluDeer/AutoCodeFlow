import type { WorkItemState } from "../employee/objects/entities/work-item.entity";
import type { AgentSessionStatus } from "../agent/entities/agent-session.entity";

/**
 * A2A 任务句柄的对外状态词表与**派生规则**（纯函数，无 IO）。
 *
 * ## 为什么状态词表直接抄 `work_item` 的八个状态
 *
 * `docs/plan/r38/gap-a2a-collab.md` §5.3 明确：**不要**压扁成
 * `pending/running/done` 三态。`blocked`（在等依赖/等人）与 `escalated`
 * （升级给人批）是必须被外部看见的两种「停住了但不是失败」的语义，压扁等于
 * 丢掉「别重试，正在等人」这条信息，调用方只能当超时 → 重复派工。
 *
 * ## 为什么是「派生」而不是「再写一张状态表」
 *
 * 句柄状态不是第四份事实：`work_item.state`（冻结状态机）+ `agent_session.status`
 * （既有执行状态）已经能唯一确定对外状态。再加一张会写的状态列，就多了一处
 * 与既有两处不一致的可能——那正是 ADR-050 要禁的第二套引擎。故本文件只做映射：
 * **读时派生，写时只走既有状态机的合法迁移**。
 */
export type A2aTaskState = WorkItemState;

/** 全部对外状态（顺序 = 卡片与文档里的展示顺序）。 */
export const A2A_TASK_STATES: readonly A2aTaskState[] = [
  "created",
  "assigned",
  "running",
  "blocked",
  "escalated",
  "done",
  "failed",
  "cancelled",
];

/**
 * **对外**终态集合：`done` / `failed` / `cancelled`。
 *
 * 注意与 `work-item-state-machine.ts` 的差别：内部机把 `failed` 视为「可重新
 * 派工」（failed → assigned），所以它不是内部终态。但对**外部调用方**而言，
 * 本实例不会自愈重试——重试必须由调用方以新任务发起。若把 failed 报成非终态，
 * 外部只能无限轮询去等一个不会发生的状态变化，与「稳定终态语义」相反。
 */
const TERMINAL_STATES: readonly A2aTaskState[] = [
  "done",
  "failed",
  "cancelled",
];

/**
 * `work_item.state` 里**由工作项自身做主**的状态。
 *
 * 这些状态下 `agent_session.status` 不得覆盖结论：
 *   · `done` / `cancelled` —— 终态，会话迟到的 running 帧不能把它翻回去；
 *   · `failed` —— 工作项已判失败（例如派发失败），会话状态不足以推翻；
 *   · `blocked` / `escalated` —— 工作项侧登记的「在等」，比会话的 waiting/running
 *     更权威（会话 waiting_input 只是其中一种成因）。
 */
const WORK_ITEM_AUTHORITATIVE: readonly A2aTaskState[] = [
  "done",
  "cancelled",
  "failed",
  "blocked",
  "escalated",
];

/**
 * `agent_session.status` → 对外状态。
 *
 * `waiting_input` → `escalated` 是这里唯一一处「看起来像猜」的映射，理由是它
 * **确实同一件事**：会话 waiting_input 的成因就是「等人工审批 / 等外部澄清」，
 * 而那正是 `escalated`（升级给人）的定义。外部据此停下轮询并提示人工，而不是
 * 当成超时重试——这是我们红档必须人批（ADR-051 §4/§6）的对外形态。
 *
 * `budget_exceeded` → `failed`：预算耗尽不会自愈，重试只会再烧一次钱。
 */
const SESSION_STATE_MAP: Readonly<Record<AgentSessionStatus, A2aTaskState>> = {
  pending: "assigned",
  running: "running",
  waiting_input: "escalated",
  succeeded: "done",
  failed: "failed",
  aborted: "cancelled",
  budget_exceeded: "failed",
};

/** 会话状态是否被本模块认可（未知值一律视为「还没跑」）。 */
export function isKnownSessionStatus(
  status: string | null | undefined,
): status is AgentSessionStatus {
  return typeof status === "string" && status in SESSION_STATE_MAP;
}

/** 状态是否终态（终态后不再有迁移，调用方可以停止轮询）。 */
export function isTerminalA2aState(state: A2aTaskState): boolean {
  return TERMINAL_STATES.includes(state);
}

/** 派生输入的**事实**来源（两个 id 让调用方与日志都能追到内部行）。 */
export interface A2aStateFacts {
  workItemState: WorkItemState;
  /** 未派发（还没建会话）时为 null。 */
  sessionStatus: string | null;
  /** 派发阶段已失败时的事实（命中即 `failed` + 原因）。 */
  failureCode?: string | null;
}

/** 派生结果：状态 + 机器可读原因 + 是否终态。 */
export interface A2aStateView {
  state: A2aTaskState;
  stateReason: string | null;
  terminal: boolean;
}

/**
 * 对外状态派生（唯一入口）。
 *
 * 判定顺序（先事实、后会话，且**先失败后覆盖**）：
 *   1. 有 `failureCode` ⇒ `failed`（派发都没成功，会话不存在或不可信）；
 *   2. `work_item` 处于自己做主的状态 ⇒ 原样返回；
 *   3. 有会话 ⇒ 按会话状态映射；
 *   4. 无会话 ⇒ 保持 `work_item` 状态（正常就是 `created`/`assigned`）。
 */
export function deriveA2aState(facts: A2aStateFacts): A2aStateView {
  const failure = facts.failureCode ?? null;
  if (failure) {
    return {
      state: "failed",
      stateReason: failure,
      terminal: isTerminalA2aState("failed"),
    };
  }
  if (WORK_ITEM_AUTHORITATIVE.includes(facts.workItemState)) {
    return {
      state: facts.workItemState,
      stateReason: reasonOf(facts.workItemState, null),
      terminal: isTerminalA2aState(facts.workItemState),
    };
  }
  const sessionStatus = facts.sessionStatus;
  if (!isKnownSessionStatus(sessionStatus)) {
    return {
      state: facts.workItemState,
      stateReason: reasonOf(facts.workItemState, null),
      terminal: isTerminalA2aState(facts.workItemState),
    };
  }
  const state = SESSION_STATE_MAP[sessionStatus];
  return {
    state,
    stateReason: reasonOf(state, sessionStatus),
    terminal: isTerminalA2aState(state),
  };
}

/**
 * 机器可读原因（对外稳定词，不是中文文案）。
 *
 * `escalated` 必须能区分「等人批」与「等依赖」以外的含义，故只在会话侧给出
 * `waiting_human_approval`；工作项侧登记的升降级不给原因（由审计与内部看板回答）。
 */
function reasonOf(
  state: A2aTaskState,
  sessionStatus: AgentSessionStatus | null,
): string | null {
  if (sessionStatus === "waiting_input" && state === "escalated") {
    return "waiting_human_approval";
  }
  if (sessionStatus === "budget_exceeded") return "budget_exceeded";
  if (state === "cancelled") return "cancelled";
  return null;
}

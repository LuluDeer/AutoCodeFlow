/**
 * 委派·员工侧入口：`delegate_to_employee` 工具（spec + 执行体）。
 *
 * ## 为什么需要一个**工具**（而不是复用 REST 的 `POST /employee-delegations`）
 *
 * 在它之前，「把活派给同事」只有人类操作台能发起：员工会话里模型能读、能请示、
 * 能派活给自己（`dispatch_to_my_node`），却没有任何办法把一件事交给另一个员工。
 * 结果是「主管让 A 去做，A 发现该由 B 做」这种最常见的协作动作必须退回到人手上，
 * 数字员工之间根本没有横向协作面。
 *
 * ## 三条硬约束（都在这一层收口，不靠模型自觉）
 *
 *  1. **发起方只取会话快照**：`fromEmployeeId` 不是参数。模型即使自己拼一个
 *     `fromEmployeeId` 字段进来也不会被读（`additionalProperties: false` 已经先
 *     拒），因为「谁在派」必须由服务端从 `session.contextJson.employeeId` 得到。
 *     这与 `dispatch_to_my_node` / `resolve_subordinate_decision` 同一条口径：
 *     **工具体不可自证身份**。
 *  2. **不新增授权通道**：执行体走 `EmployeeDelegationService.proposeAsEmployee`，
 *     内部复用 `propose` 的同一条路径（含 `assertCanPropose` 的 grant 判据、
 *     `MAX_DELEGATION_DEPTH` 链深、链内 `(from,to)` 回环、归档员工禁用）。
 *     本文件不复制任何一条校验——两份口径必然漂移。
 *  3. **只到 `pending`**：委派是**双人**动作，接收方必须 `accept` 才会生成工作项、
 *     才会真正开始执行。所以本工具是「把球发出去」，不是「让对方开始干」。
 *
 * ## 为什么 `effectBound: "persisted"`
 *
 * `handoffNote` / `expectedOutcome` 会被 `dispatch` 阶段写进编排的 `contextSnapshot`
 * （2KB 截断），成为**接收方无人值守执行时的指令依据**。这是一份「写出后会被无门
 * 执行」的产物，按 C1 的定义就是 `persisted`，不能声明成 `call`。
 *
 * ## 为什么不挂 `approvalRequired`
 *
 * 逐工具审批在这里是**错的闸门位置**：委派的效果本来就悬在接收方的 `accept` 上，
 * 提前让发起人点一次头既不改变任何既有对象，也挡不住真正该挡的东西。真正的闸是
 * 下游的「接收方同意」+ 上游的 `delegation.propose` 能力求值（`employee_chat` 门禁
 * 按 `CAPABILITY_TO_TOOLS` 求，未授予即 fail-closed，投影侧同一条映射还会把工具
 * 从模型眼前裁掉）。登记口径见 `gate-inventory.ts`（`create-only`）。
 */

import type { AgentToolSpec } from "./tool-registry";

/** 工具的稳定名字（白名单 / 门禁 / 投影 / 登记册四处都按它对齐）。 */
export const DELEGATE_TOOL_NAME = "delegate_to_employee";

/** 与 `CreateDelegationDto` 同口径的长度上限（本地复制：agent 模块不 import 委派 DTO）。 */
export const DELEGATE_TITLE_MAX_CHARS = 200;
export const DELEGATE_HANDOFF_MAX_CHARS = 4000;
export const DELEGATE_OUTCOME_MAX_CHARS = 2000;

/** 无会话员工主体时的稳定文案：不是「模型参数错」，是装配/上下文缺失。 */
export const DELEGATE_NO_SUBJECT_NOTE =
  "delegate_to_employee: 当前会话没有员工主体（contextJson.employeeId），" +
  "无法确定「谁在委派」，未发起委派";

/**
 * 工具规格。
 *
 * 参数里**刻意没有** `fromEmployeeId`：发起方来自会话快照，模型不可控。
 */
export const DELEGATE_TOOL_SPEC: AgentToolSpec = {
  name: DELEGATE_TOOL_NAME,
  description:
    "Delegate a piece of work to another employee. The sender is taken from the " +
    "server-side session snapshot (never a parameter). Creates a PENDING " +
    "delegation only: the receiver must accept it before any work item exists or " +
    "any execution starts, so the turn is NOT suspended and nothing runs yet. " +
    "Subject to the delegation chain rules (max depth, no repeated hop inside " +
    "the same chain).",
  parameters: {
    type: "object",
    properties: {
      toEmployeeId: {
        type: "string",
        minLength: 36,
        maxLength: 36,
        description: "Receiving employee id (uuid)",
      },
      title: {
        type: "string",
        minLength: 1,
        maxLength: DELEGATE_TITLE_MAX_CHARS,
        description: "One-line delegation title",
      },
      handoffNote: {
        type: "string",
        minLength: 1,
        maxLength: DELEGATE_HANDOFF_MAX_CHARS,
        description:
          "Handover context: background, what was already tried, why the " +
          "receiver is the right owner",
      },
      expectedOutcome: {
        type: "string",
        maxLength: DELEGATE_OUTCOME_MAX_CHARS,
        description: "What a finished delegation should look like (optional)",
      },
      dueAt: {
        type: "string",
        description: "ISO-8601 due time (optional)",
      },
      parentDelegationId: {
        type: "string",
        description:
          "Parent delegation id (uuid, optional): continues that chain " +
          "(inherits the chain root, depth + 1). Omit to start a new chain.",
      },
    },
    required: ["toEmployeeId", "title", "handoffNote"],
    additionalProperties: false,
  },
  freeTextFields: ["title", "handoffNote", "expectedOutcome"],
  tier: "write",
  effectBound: "persisted",
  resourceKind: "none",
};

/** 执行体接受的参数形状（模型可控，全部由服务层重新校验）。 */
export interface DelegateToolArgs {
  toEmployeeId?: unknown;
  title?: unknown;
  handoffNote?: unknown;
  expectedOutcome?: unknown;
  dueAt?: unknown;
  parentDelegationId?: unknown;
}

/** per-call 上下文：会话 id 由执行器注入，模型不可控。 */
export interface DelegateToolContext {
  readonly sessionId?: string | null;
}

/** 交出去的委派参数（已规范化；`fromEmployeeId` 由 deps 侧补）。 */
export interface DelegateProposalInput {
  toEmployeeId: string;
  title: string;
  handoffNote: string;
  expectedOutcome: string | null;
  dueAt: string | null;
  parentDelegationId: string | null;
}

/** 落库结果里本工具要读的字段（`DelegationDetailDto` 的子集）。 */
export interface DelegateProposalResult {
  id: string;
  status: string;
  fromEmployeeId: string;
  toEmployeeId: string;
  rootId: string | null;
  depth: number;
}

/**
 * 会话主体：员工（「谁在派」）+ 发起人主键（审计与撤回的归属）。
 *
 * 两者必须来自**同一次会话读取**：分两次读会让「员工 A 的会话、用户 B 的
 * createdBy」这种半真半假的主体有机会落库。
 */
export interface DelegateSessionSubject {
  employeeId: string;
  actorUserId: number;
}

/**
 * 装配口：只注入两件事（本文件不碰 DI、不 import 服务）。
 *
 * `loadSessionSubject` 必须由装配方从**会话快照**读，禁止回落到参数；
 * 返回 null 表示该会话没有可信主体（执行体据此 fail-closed）。
 */
export interface DelegateToolDeps {
  loadSessionSubject(sessionId: string): Promise<DelegateSessionSubject | null>;
  proposeAsEmployee(
    input: DelegateProposalInput,
    subject: DelegateSessionSubject,
  ): Promise<DelegateProposalResult>;
}

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireUuid(value: unknown, field: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!UUID_SHAPE.test(text)) {
    throw new Error(`delegate_to_employee: ${field} 必须是 uuid，未发起委派`);
  }
  return text;
}

function requireText(value: unknown, field: string, maxChars: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) {
    throw new Error(`delegate_to_employee: ${field} 不能为空，未发起委派`);
  }
  if (text.length > maxChars) {
    throw new Error(
      `delegate_to_employee: ${field} 超长（${text.length} > ${maxChars}），未发起委派`,
    );
  }
  return text;
}

function optionalText(
  value: unknown,
  field: string,
  maxChars: number,
): string | null {
  if (value === undefined || value === null || value === "") return null;
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return null;
  if (text.length > maxChars) {
    throw new Error(
      `delegate_to_employee: ${field} 超长（${text.length} > ${maxChars}），未发起委派`,
    );
  }
  return text;
}

/**
 * 执行体（纯编排，不碰 DI）。
 *
 * 失败语义：一律抛普通 `Error`（执行器翻成 `invalid_params` / `tool_error`），
 * 且**零写入**——参数校验在落库之前完成，服务层的链判据也是先判后写。
 * 文案里带稳定原因，让模型能改参数重试，而不是把失败读成「已经派出去了」。
 */
export async function executeDelegateToEmployee(
  args: DelegateToolArgs | null | undefined,
  ctx: DelegateToolContext | null | undefined,
  deps: DelegateToolDeps,
): Promise<Record<string, unknown>> {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("delegate_to_employee: 参数必须是 JSON object");
  }
  const sessionId =
    typeof ctx?.sessionId === "string" ? ctx.sessionId.trim() : "";
  if (!sessionId) {
    throw new Error(
      "delegate_to_employee: 缺少服务端会话上下文（sessionId），未发起委派",
    );
  }
  // 发起方只从会话快照取：params 里即使带了 fromEmployeeId 也不会被读。
  const subject = await deps.loadSessionSubject(sessionId);
  if (
    !subject ||
    !subject.employeeId ||
    !Number.isSafeInteger(subject.actorUserId) ||
    subject.actorUserId <= 0
  ) {
    throw new Error(DELEGATE_NO_SUBJECT_NOTE);
  }
  const input: DelegateProposalInput = {
    toEmployeeId: requireUuid(args.toEmployeeId, "toEmployeeId"),
    title: requireText(args.title, "title", DELEGATE_TITLE_MAX_CHARS),
    handoffNote: requireText(
      args.handoffNote,
      "handoffNote",
      DELEGATE_HANDOFF_MAX_CHARS,
    ),
    expectedOutcome: optionalText(
      args.expectedOutcome,
      "expectedOutcome",
      DELEGATE_OUTCOME_MAX_CHARS,
    ),
    dueAt: optionalText(args.dueAt, "dueAt", 64),
    parentDelegationId:
      args.parentDelegationId === undefined || args.parentDelegationId === null
        ? null
        : requireUuid(args.parentDelegationId, "parentDelegationId"),
  };

  const saved = await deps.proposeAsEmployee(input, subject);
  return {
    ok: true,
    // 非阻塞：委派不等回执、不挂起回合——但「球已经发出去、还没人接」必须说清。
    blocking: false,
    pendingHint:
      "委派已登记为 pending，接收方 / 对方主管尚未受理（accept）。" +
      "受理之前不会建工作项、不会开始执行；请在你的结论里把它列为「已交办、待受理」。",
    delegationId: saved.id,
    status: saved.status,
    fromEmployeeId: saved.fromEmployeeId,
    toEmployeeId: saved.toEmployeeId,
    chain: {
      rootId: saved.rootId,
      depth: saved.depth,
    },
    awaiting: {
      step: "accept",
      byEmployeeId: saved.toEmployeeId,
    },
  };
}

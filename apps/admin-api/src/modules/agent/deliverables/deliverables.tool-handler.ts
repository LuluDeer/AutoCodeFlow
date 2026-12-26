/**
 * Wave 38（W38-1 · r74 P0-1）：`present` 工具的执行体。
 *
 * ## 为什么单独成文件（而不是写进 `tool-binder.service.ts` 的 bind 方法）
 *
 * ① **可独立单测**：本文件零 Nest / 零 TypeORM 运行期依赖（只 `import type`），
 *    执行体是「参数闸 → 轮次回查 → 服务调用」三步纯编排，单测用普通对象替身就能
 *    覆盖全部分支；
 * ② **binder 已有 1600+ 非注释行、且是体量棘轮里的既有条目**：把判据搬出 binder，
 *    接线只留一行 register + 三个闭包，避免继续把写面逻辑塞进那个文件；
 * ③ **与 `deliverables.service.ts` 的分工不变**：路径规范化 / 去重 / 200 文件上限 /
 *    归属校验全部仍由服务层做（本文件**不**实现第二套规范化，否则两套口径必然漂移）。
 *
 * ## 会话身份与轮次号：都不许从工具参数来
 *
 * · `sessionId` 只来自执行器注入的 `ToolInvokeContext.sessionId`（模型可控参数里
 *   出现 sessionId 就是跨会话写漏洞）——参数里带任何非 `files` 的键一律硬拒绝。
 * · `turnSeq` **不自造、不硬编码 0**：它取自台账的真事实源——
 *   `ctx.idempotencyKey`（执行器恒为 `<sessionId>:<toolCallId>`）→
 *   `agent_tool_calls(stepId)` → `agent_steps(seq)`。
 *   这正是运行时「当前轮次」的既有口径：上下文折叠账本也把
 *   `usage.steps + 1`（= 本轮 assistant 步的 seq）记作 `turnSeq`
 *   （`agent-runtime.service.ts` 的 `recordContextFold`），读面 DTO 同口径
 *   （「与 agent_steps 的步骤序号同一起点」）。
 *   · 审批重放路径同样成立：重放时 `execute` 的 `stepId` 取自**原** awaiting_approval
 *     行的 `row.stepId`，而 `writeInFlightLedger` 的就地更新**不覆盖** `stepId`；
 *     ⇒ 重放调用的台账行仍指向发起它的那一步。
 *   · 台账行缺失 / `stepId` 为空（无归属步的恢复路径）/ step 已被清理 ⇒ 返回 `null`，
 *     handler **不写库**并给出可读错误（fail-closed；绝不编一个 0 造出「第 0 轮」）。
 */

import type { Repository } from "typeorm";

import type { AgentStep } from "../entities/agent-step.entity";
import type { AgentToolCall } from "../entities/agent-tool-call.entity";
import type {
  AgentDeliverablesService,
  DeclaredDeliverableFileInput,
  RecordDeliverablesResult,
} from "./deliverables.service";

/** 工具名（注册表、binder 与测试共用同一常量，避免三处字符串漂移）。 */
export const PRESENT_TOOL_NAME = "present";

/** 交付物服务在 handler 侧只需这一个方法（端口化，便于单测替身）。 */
export type PresentDeliverablesPort = Pick<
  AgentDeliverablesService,
  "recordDeclared"
>;

/** `present` 执行体的依赖（全部由 binder 装配；本文件不解析任何 Nest provider）。 */
export interface PresentToolDeps {
  /** 执行器注入的会话身份（模型不可控）。 */
  readonly sessionId: string;
  /**
   * 执行器注入的确定性幂等键 `<sessionId>:<toolCallId>`
   * （`tool-executor.service.ts` 的 `api.invoke` 实参）。缺它就无法回查轮次。
   */
  readonly idempotencyKey?: string;
  /** 由 toolCallId 回查本轮 seq（缺行/坏值返回 `null`，不抛）。 */
  readonly lookupTurnSeq: (toolCallId: string) => Promise<number | null>;
  /**
   * 惰性解析交付物服务。
   *
   * 为什么是闭包而不是直接传实例：`AgentDeliverablesModule` **import 了
   * AgentModule**（消费 AgentSessionService），反向直注会造模块环；binder 只能经
   * `ModuleRef.get(..., { strict: false })` 惰性解析。惰性还有第二个好处——参数
   * 闸先跑，参数错时不必碰 DI 解析（单测/局部装配下也能给出「参数错」而不是
   * 「服务未注册」的混判错误）。
   */
  readonly resolveDeliverables: () => PresentDeliverablesPort;
}

/** `present` 参数里唯一允许的键。 */
const PRESENT_ALLOWED_ARG_KEYS = new Set(["files"]);

/** 统一的工具错误（`AgentApiClient.invoke` 会把它变成 `isError` + 可读文案）。 */
function presentToolError(detail: string): Error {
  return new Error(`present: ${detail}`);
}

/** 非空字符串判定（`sessionId` 这类身份字段的形态闸）。 */
function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * 从执行器的幂等键里取出 toolCallId（纯函数）。
 *
 * 只认 `${sessionId}:` 前缀：幂等键的构造点在 `tool-executor.service.ts`，格式漂移
 * 时这里返回 `null`（fail-closed），**不**按最后一个冒号或 `split(":").pop()` 猜——
 * toolCallId 本身可能含冒号，猜法会把另一半拼错，写进一个不存在的轮次。
 */
export function toolCallIdFromIdempotencyKey(
  sessionId: string,
  idempotencyKey: unknown,
): string | null {
  if (!nonEmptyString(sessionId) || typeof idempotencyKey !== "string") {
    return null;
  }
  const prefix = `${sessionId.trim()}:`;
  if (!idempotencyKey.startsWith(prefix)) return null;
  const toolCallId = idempotencyKey.slice(prefix.length).trim();
  return toolCallId === "" ? null : toolCallId;
}

/** 台账回查的窄端口（仓储只需要 `findOne`；单测可直接用对象替身）。 */
export type PresentToolCallRepo = Pick<Repository<AgentToolCall>, "findOne">;
export type PresentStepRepo = Pick<Repository<AgentStep>, "findOne">;

/**
 * 台账 → 轮次的唯一回查路径：`agent_tool_calls(sessionId, toolCallId).stepId`
 * → `agent_steps(seq)`。
 *
 * 任何一环缺失都返回 `null`（调用方据此拒绝写库）。**不**用
 * `session.totalSteps`、不读折叠账本、不自增任何计数器：前者在清理/重放后可能与
 * 真实 seq 漂移，后者是「发明一个没有生产者的事实」（本仓反复踩过的形态）。
 *
 * 只 select 需要的两列：`agent_tool_calls` 的 `argsJson` / `resultJson` 是宽列，
 * 一次 draft 声明不该把它们从库里拖出来。
 */
export async function lookupPresentTurnSeq(
  toolCalls: PresentToolCallRepo,
  steps: PresentStepRepo,
  sessionId: string,
  toolCallId: string,
): Promise<number | null> {
  if (!nonEmptyString(sessionId) || !nonEmptyString(toolCallId)) return null;
  const row = await toolCalls.findOne({
    where: { sessionId, toolCallId },
    select: { id: true, stepId: true },
  });
  const stepId = row?.stepId;
  if (!nonEmptyString(stepId)) return null;
  const step = await steps.findOne({
    where: { id: stepId, sessionId },
    select: { id: true, seq: true },
  });
  const seq = step?.seq;
  // 负 seq / 小数 / 非数是坏值（读面 `assertTurnSeq` 的口径）⇒ 当作「拿不到」。
  return typeof seq === "number" && Number.isInteger(seq) && seq >= 0
    ? seq
    : null;
}

/**
 * 参数闸：只允许 `files`，且必须是**非空数组**。
 *
 * 为什么空数组要在 handler 拒绝而不是让服务层「写 0 行、返回 recorded=0」：
 * 后者会让模型以为「声明成功」，但这一轮实际没有任何交付物事实落地——静默成功
 * 比明确失败更难发现（r74 的整张表之所以空着，正是长期静默无写者的结果）。
 *
 * 逐条目形态（对象 / path 非空 / 路径逃逸）**不在这里复检**：服务层
 * `prepareDeclaredFiles` 是唯一口径，重复实现两套校验必然漂移。
 */
function parsePresentArgs(
  args: Record<string, unknown> | null | undefined,
): readonly DeclaredDeliverableFileInput[] {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw presentToolError("参数必须是对象");
  }
  const unknownKeys = Object.keys(args).filter(
    (key) => !PRESENT_ALLOWED_ARG_KEYS.has(key),
  );
  if (unknownKeys.length > 0) {
    throw presentToolError(
      `不接受参数 ${unknownKeys.join(", ")}（会话身份只来自执行上下文，` +
        `参数里不得带 sessionId；本轮交付文件请用 files）`,
    );
  }
  const files = (args as { files?: unknown }).files;
  if (!Array.isArray(files)) {
    throw presentToolError(
      "files 必须是数组（每项 { path, display? }，本轮交付的全部文件一次给出）",
    );
  }
  if (files.length === 0) {
    throw presentToolError(
      "files 不能为空：本轮没有交付文件时不要调用 present",
    );
  }
  return files as readonly DeclaredDeliverableFileInput[];
}

/**
 * 执行 `present`：参数闸 → 轮次回查 → `AgentDeliverablesService.recordDeclared`。
 *
 * 失败语义：全部抛 `Error`（`AgentApiClient.invoke` 转成 `isError: true`），
 * **任何一条失败都不写库**。归属校验（会话存在性 / viewer 可见性）仍由服务层
 * `assertSessionAccess` 做；这里不传 viewer（`undefined` = 内部可信调用，
 * 与 `agent-session-ownership.ts` 的口径一致），**绝不**伪造一个 AuthUser。
 */
export async function executePresentTool(
  args: Record<string, unknown> | null | undefined,
  deps: PresentToolDeps,
): Promise<RecordDeliverablesResult> {
  if (!nonEmptyString(deps.sessionId)) {
    throw presentToolError(
      "工具执行上下文缺少 sessionId（内部装配错误），未写入任何交付物",
    );
  }
  const files = parsePresentArgs(args);

  const toolCallId = toolCallIdFromIdempotencyKey(
    deps.sessionId,
    deps.idempotencyKey,
  );
  if (toolCallId === null) {
    throw presentToolError(
      "无法确定本次调用的 toolCallId（执行上下文未提供幂等键），" +
        "本轮交付物未写入；请勿重试，改为在答复里列出本轮交付文件",
    );
  }

  const turnSeq = await deps.lookupTurnSeq(toolCallId);
  if (turnSeq === null) {
    throw presentToolError(
      "无法确定本轮轮次号（本次调用的台账行缺少 step，或该 step 已不在），" +
        "本轮交付物未写入；请勿重试，改为在答复里列出本轮交付文件",
    );
  }

  const deliverables = deps.resolveDeliverables();
  return deliverables.recordDeclared(deps.sessionId, turnSeq, files);
}

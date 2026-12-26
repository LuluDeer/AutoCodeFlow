/**
 * W40-6 / X-23：`agent_steps` 上「成本 / 提示版本」两列的**写入口径**。
 *
 * 为什么单独一个文件：两列的判据（什么时候记、什么算「未记录」、非法值怎么收敛）
 * 与它们被谁调用无关，而被两个文件共用——`agent-runtime.service.ts` 只负责
 * 「把当次事实带下来」，`agent-session.service.ts` 只负责「原样落库」。
 * 判据留在写法附近才不会两边漂移（例如一边把 NaN 当 0、另一边当 NULL）。
 */

/**
 * `agent_steps."promptVersion"` 的「未版本化」占位值。
 *
 * 与 NULL 的区别是本轮刻意保留的两种事实：
 *   · `NULL`          = **没记录**（迁移 1790000000373 之前的存量行，未回填）；
 *   · `unversioned`   = **记了，但当时拿不到版本标识**（仓内尚无 prompt 版本
 *     概念：`agent-prompt-registry.ts` 只按会话 kind 分派文本，不带版本号）。
 *
 * 后续怎么接（留给下一次改动，列宽与列形状都不用再动）：
 *   ① 注册表给每份 `SYSTEM_PROMPTS` 加 `version` 字段，由 `systemPromptForKind`
 *      一并带回，写入点把它原样塞进 `AppendStepInput.promptVersion`；
 *   ② 在还没有人工版本号之前，也可以用**内容摘要**（例如 `h:<sha256 前 12 位>`）
 *      当版本标识 —— 同样满足「改了 prompt 就能在时间轴上切开」。
 * 两条路的共同前提：值必须是**当次**提示词的标识，绝不事后按当前注册表重算。
 */
export const AGENT_STEP_PROMPT_VERSION_UNVERSIONED = "unversioned";

/** `promptVersion` 列宽（迁移 1790000000373 的 varchar(64)，逐字一致）。 */
export const AGENT_STEP_PROMPT_VERSION_MAX = 64;

/** 写入口径：当次路由 + 当次用量（查价口的全部输入）。 */
export interface AgentStepCostInput {
  /** 本次响应实际路由到的 provider（响应优先，缺字段才回落活动路由）。 */
  provider: string | null;
  /** 本次响应实际路由到的 model。 */
  model: string | null;
  tokensIn: number;
  tokensOut: number;
}

/**
 * 查价口（`AgentRuntimeService.stepCostResolver` 的类型）。
 *
 * 返回**微美元整数**；`null` = 算不出来（无单价 / 查价失败 / 缺 provider+model）。
 * 契约：**永不抛出**——记账失败不得把已经发生的模型调用弄成一次失败的会话。
 */
export type AgentStepCostResolver = (
  input: AgentStepCostInput,
) => Promise<number | null>;

/**
 * 成本列归一化：只接受**有限非负整数**，其余一律 NULL。
 *
 * 为什么必须收敛而不是原样落库：列是 `bigint`（transformer 里走 `BigInt()`），
 * 传进 NaN / 负数 / 小数会在 INSERT 阶段抛错，把「记账」变成「步骤写不进去」——
 * 而步骤是会话可重入的唯一数据源。宁可 NULL（读面显示「未记录」），
 * 也不要为一笔算不清的账毁掉主链。
 */
export function normalizeCostMicroUsd(
  value: number | null | undefined,
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.trunc(value);
}

/**
 * 提示版本归一化：trim 后空串 ⇒ NULL，超长按列宽截断（不做哈希、不改写内容）。
 *
 * 截断而不是拒绝：版本串是来路受控的标识（见本文件头注），截断只会让它变短；
 * 反之若让它以 22001 逃出去，代价是整步写不进去。
 */
export function normalizePromptVersion(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, AGENT_STEP_PROMPT_VERSION_MAX);
}

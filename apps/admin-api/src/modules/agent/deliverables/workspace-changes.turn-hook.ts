/**
 * W39-5（W38 遗留 B）：`recordWorkspaceChanges` 的**轮末挂点**。
 *
 * ## 为什么单独成文件
 *
 * ① `agent-runtime.service.ts` 已在体量基线上（W38 交接 §5.3 逐字记着「文件又在基线上」），
 *    本切片的判据一律搬到这里，运行期只留「端口 + setter + 一行调用」；
 * ② 本文件**零 Nest 运行期依赖**（只 `import type`，唯一例外是 Logger 这个日志口），
 *    单测用普通对象替身就能覆盖全部分支；
 * ③ 路径规范化 / 去重 / 200 文件上限 / 归属校验**仍只由服务层**（`prepareChangedFiles`）做
 *    ——本文件不实现第二套校验（两套口径必然漂移，W38-1 同款纪律）。
 *
 * ## 事实源（不许发明文件系统扫描）
 *
 * 只认**台账已有的结构化事实**：`agent_tool_calls.resultJson.writtenFiles`——即
 * 「本次工具调用真正写过哪些文件」的服务器侧陈述。三条硬判据：
 *
 *   · **只认 `status === "ok"` 的调用**：denied / awaiting_approval / in_flight /
 *     timeout / error / circuit_open 的写入**没有发生**，记成「变更」就是造假；
 *   · **字段缺席 = 零写**：当前 admin-api 工具面没有承载该字段的写工具（控制面工具
 *     只有 task/application/sop 这类动作，不碰工作区文件），所以今天绝大多数轮次
 *     会走 `no_changes` 分支——**宁可零写也不造假**，等真实生产者（执行器回执 /
 *     写文件工具）落地后由它填这一个字段即可，挂点不变；
 *   · **条目字段交给服务层**：本文件只做「取数组 → 规范化路径 → 去重 → 截断」，
 *     `added/deleted/binary/beforeHash/afterHash/display` 一律原样透传，由
 *     `prepareChangedFiles` 唯一校验。
 *
 * ## 轮次号（同一口径，不硬编码 0）
 *
 * `turnSeq` 取 `agent_steps.seq`——与 `present` 工具链
 * （`deliverables.tool-handler.ts` 的 `ctx.idempotencyKey → agent_tool_calls.stepId →
 * agent_steps.seq`）**同一个事实**：轮末我们手上就有本轮 assistant 步的 `seq`，
 * 不需要再绕台账回查一次。取不到（`undefined` / 负数 / 小数 / 非数）⇒ **跳过**，
 * 绝不用 0 或步数计数兜底（那会造出一个「第 0 轮」的假交付物行）。
 *
 * ## 失败语义
 *
 * 本文件的两个导出（`recordTurnChanges` / `TurnWorkspaceChangesRecorder`）
 * **永不抛**：任何异常都收敛为 `{ skipped: "error" }` + 一条 warn。轮末回写交付物
 * 摘要属于旁路事实，**不得影响回合结束**（会话终态、通知、后续轮次都不该被它拖住）。
 */
import { Logger } from "@nestjs/common";

import type { AgentSessionService } from "../runtime/agent-session.service";
import type {
  AgentDeliverablesService,
  WorkspaceChangeFileInput,
} from "./deliverables.service";
import {
  DELIVERABLES_MAX_FILES,
  normalizeDeliverablePath,
} from "./deliverables.util";

/**
 * 结构化「本次调用写过的文件」字段名。
 *
 * 与仓内既有步骤模型的同名约定保持一致（桌面执行器 `structuredWrittenFiles`
 * 读的就是 `writtenFiles`）：**同一个概念全仓一个字段名**，否则事实源会漂移成
 * 两份互不兼容的投影。
 */
export const WORKSPACE_CHANGE_FACT_FIELD = "writtenFiles";

/** 台账事实的窄形状：只要这三列（单测可直接给对象字面量，不必造实体）。 */
export interface TurnToolCallFact {
  readonly stepId?: string | null;
  readonly status?: string | null;
  readonly resultJson?: Record<string, unknown> | null;
}

/** 一次工具调用要算「变更」必须满足的状态（其余状态代表写入没发生）。 */
const COMMITTED_TOOL_CALL_STATUS = "ok";

const defaultWarn = (message: string): void => {
  new Logger("WorkspaceChangesTurnHook").warn(message);
};

/** 轮次号合法性：非负整数（与读面 `assertTurnSeq` 同一口径）。 */
export function isTurnSeq(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 2_147_483_647
  );
}

/**
 * 单条事实 → 交付物入参（纯函数）。
 *
 * 只认两种形态：字符串路径，或带 `path` 的对象。**绝不**从 `diff` 文本猜路径、
 * 也不从 tool 参数里猜「可能写过什么」——参数是意图，结果才是事实。
 */
function toChangeFile(entry: unknown): WorkspaceChangeFileInput | null {
  if (typeof entry === "string") {
    const path = normalizeDeliverablePath(entry);
    return path ? { path } : null;
  }
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return null;
  }
  const record = entry as Record<string, unknown>;
  const path = normalizeDeliverablePath(record.path);
  if (!path) return null;
  // 其余字段原样透传：added/deleted/binary/beforeHash/afterHash/display 的
  // 合法性由服务层 `prepareChangedFiles` 判定（这里做就等于第二套口径）。
  return { ...(record as Omit<WorkspaceChangeFileInput, "path">), path };
}

/**
 * 台账事实 → 本轮变更文件清单（纯函数；无事实返回空数组）。
 *
 * 去重按**规范化后的路径**（`a/./b.ts` 与 `a/b.ts` 是同一个文件），上限沿用
 * 表级的 `DELIVERABLES_MAX_FILES`（200）——超出的部分服务层也会判 truncated，
 * 这里先切一次只是少传一批必然被丢的条目。
 */
export function collectWorkspaceChangeFiles(
  toolCalls: readonly TurnToolCallFact[] | null | undefined,
): WorkspaceChangeFileInput[] {
  const out: WorkspaceChangeFileInput[] = [];
  const seen = new Set<string>();
  for (const call of Array.isArray(toolCalls) ? toolCalls : []) {
    if (call?.status !== COMMITTED_TOOL_CALL_STATUS) continue;
    const raw = call.resultJson?.[WORKSPACE_CHANGE_FACT_FIELD];
    if (!Array.isArray(raw)) continue;
    for (const entry of raw) {
      const file = toChangeFile(entry);
      if (!file || seen.has(file.path)) continue;
      seen.add(file.path);
      out.push(file);
      if (out.length >= DELIVERABLES_MAX_FILES) return out;
    }
  }
  return out;
}

/** 回写结果：`skipped` 为 null 表示真的写了（`recorded` 行）。 */
export type TurnWorkspaceChangesOutcome =
  | { readonly recorded: number; readonly skipped: null }
  | {
      readonly recorded: 0;
      readonly skipped: "invalid_turn" | "no_changes" | "error";
    };

/** 轮末回写的依赖（全部由装配点提供；本文件不解析任何 Nest provider）。 */
export interface TurnWorkspaceChangesDeps {
  readonly sessionId: string;
  /** 本轮 assistant 步的 `agent_steps.seq`（取不到就传 null/undefined，不许补 0）。 */
  readonly turnSeq: number | null | undefined;
  /**
   * 惰性取本轮变更事实。
   *
   * 为什么是闭包：轮次号不合法时**一次台账读都不该发生**（省一次全量读，
   * 也让「没有轮次就不查事实」这条顺序可被单测断言）。
   */
  readonly resolveChangedFiles: () => Promise<
    readonly WorkspaceChangeFileInput[] | null | undefined
  >;
  /** 服务层（只取回写一法，便于替身）。 */
  readonly record: Pick<AgentDeliverablesService, "recordWorkspaceChanges">;
  /** 日志口（默认 Nest Logger；单测可换成数组收集）。 */
  readonly warn?: (message: string) => void;
}

/**
 * 轮末回写一次本轮工作区变更。
 *
 * 判定顺序（每一步都对应一条单测）：
 *   ① `sessionId` 为空 ⇒ 装配异常，warn + 跳过（不写）；
 *   ② `turnSeq` 取不到 ⇒ warn + 跳过（**不硬编码 0**）；
 *   ③ 事实为空 ⇒ 静默跳过（`no_changes`；正常轮次本来就没有文件变更，不该刷 warn）；
 *   ④ 服务层抛错 ⇒ warn + 吞掉（`error`；回合结束不受影响）。
 */
export async function recordTurnWorkspaceChanges(
  deps: TurnWorkspaceChangesDeps,
): Promise<TurnWorkspaceChangesOutcome> {
  const warn = deps.warn ?? defaultWarn;
  const sessionId =
    typeof deps.sessionId === "string" ? deps.sessionId.trim() : "";
  if (sessionId === "") {
    warn("工作区变更回写跳过：会话 id 为空（内部装配异常），本轮零写入");
    return { recorded: 0, skipped: "invalid_turn" };
  }
  if (!isTurnSeq(deps.turnSeq)) {
    warn(
      `工作区变更回写跳过：无法确定本轮轮次号（turnSeq=${String(deps.turnSeq)}，` +
        `session=${sessionId}），本轮零写入——不补 0、不按步数猜`,
    );
    return { recorded: 0, skipped: "invalid_turn" };
  }
  const turnSeq = deps.turnSeq;
  try {
    const resolved = await deps.resolveChangedFiles();
    const files = Array.isArray(resolved) ? resolved : [];
    if (files.length === 0) return { recorded: 0, skipped: "no_changes" };
    const result = await deps.record.recordWorkspaceChanges(
      sessionId,
      turnSeq,
      files,
    );
    return { recorded: result?.recorded ?? 0, skipped: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    warn(
      `工作区变更回写失败（不影响回合结束）：session=${sessionId} ` +
        `turnSeq=${turnSeq} — ${message}`,
    );
    return { recorded: 0, skipped: "error" };
  }
}

/**
 * 运行时侧的装配端口（`AgentRuntimeService` 只持有它，不持有服务实例）。
 *
 * 只收两个形参：轮末调用点因此只有一行 `await`，运行期文件不必再长。
 */
export interface TurnWorkspaceChangesPort {
  /**
   * 回合收尾时调用一次：把本轮工作区变更写进 `agent_turn_deliverables`。
   * 契约：**永不抛**（异常只在内部 warn）。
   */
  recordTurnChanges(
    sessionId: string,
    step?: { readonly id?: string | null; readonly seq?: number | null } | null,
  ): Promise<void>;
}

export interface TurnWorkspaceChangesRecorderDeps {
  readonly deliverables: Pick<
    AgentDeliverablesService,
    "recordWorkspaceChanges"
  >;
  readonly sessions: Pick<AgentSessionService, "listToolCalls">;
  readonly warn?: (message: string) => void;
}

/**
 * 端口的默认实现：`agent_tool_calls`（本会话台账）→ 本轮步的调用 → 结构化事实。
 *
 * ⚠ **读面粒度**：`AgentSessionService` 公开的口径只有「按会话列全部调用」
 * （`listToolCalls`），所以这里在内存里按 `stepId` 过滤。真实会话的台账行数
 * 上限是保留期内的工具调用总数，不是全表；若将来出现「按步查」的仓储口径，
 * 换掉这个适配器即可（上层判据不变）。
 */
export class TurnWorkspaceChangesRecorder implements TurnWorkspaceChangesPort {
  constructor(private readonly deps: TurnWorkspaceChangesRecorderDeps) {}

  async recordTurnChanges(
    sessionId: string,
    step?: { readonly id?: string | null; readonly seq?: number | null } | null,
  ): Promise<void> {
    const stepId =
      typeof step?.id === "string" && step.id.trim() !== ""
        ? step.id.trim()
        : null;
    await recordTurnWorkspaceChanges({
      sessionId,
      turnSeq: step?.seq,
      resolveChangedFiles: async () => {
        // 没有 step id 就没有归属行：直接零事实（不查库，也不猜「最后一行」）。
        if (stepId === null) return [];
        const rows = await this.deps.sessions.listToolCalls(sessionId);
        return collectWorkspaceChangeFiles(
          (Array.isArray(rows) ? rows : []).filter(
            (row) => row?.stepId === stepId,
          ),
        );
      },
      record: this.deps.deliverables,
      warn: this.deps.warn,
    });
  }
}

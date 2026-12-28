/**
 * C3（Wave 32）· 运行中**上下文折叠账本**的只读投影 + 端点响应 DTO。
 *
 * ## 缺口（本文件存在的理由）
 * 每轮折叠的派生结果都写回会话行（`agent_sessions.contextFoldStreak` /
 * `contextFoldLedger`，写入点 `runtime/agent-session.service.ts` 的
 * `recordContextFold`），会话因「连续折了仍超窗」收敛为 `failed` 时的唯一成因载体
 * 是 `errorMessage` 的一句中文字符串。而这条数据在 HTTP 面**完全没有出口**：
 * 详情 DTO 没有这两列、openapi 没有、两个客户端 grep `contextFold` = 0。
 * 于是「它怎么忘了前面说的」与「为什么这轮答得比上轮差」永远无解——客户端能看到
 * 的是**未经压缩的原始 steps**（快照行从不改写），即客户端看到的上下文比模型
 * 看到的**多**。
 *
 * ## 三条纪律
 *  ① **白名单投影，不整表出网**：账本行逐列挑选；计算列（`digestHash`）只出
 *     摘要本身，折叠掉的正文一个字都不出。写入侧有界（实体列上限 100 条），
 *     读侧也必须界（默认最近 5 条，`limit` 上限 20，越界一律 `truncated=true`）。
 *  ② **三态如实**（`state`）：`absent` = 该会话从未落过账本（列 NULL，历史行）；
 *     `empty` = 列是空数组；`present` = 有行。客户端**不得**把「读不到/未发生」
 *     渲染成「未压缩」——这是本仓主导缺陷类（缺省即当成零）。
 *  ③ **只认受控失败码，不解析自由文本**：`attribution.code` 取自写入口的**前缀**
 *     白名单常量，`detail` 才是那条 `errorMessage` 的原文。客户端按 `code` 渲染，
 *     **不许**对 `detail` 做正则。
 *
 * ## 与 W19 那条压缩账本的区别（不要混）
 * `/agent/sessions/:id/compactions` 是**人工/接口触发**的模型摘要式压缩，有独立表
 * 与账本；本文件是**每轮自动**的确定性折叠派生记录，落在会话行上。两者互不替代：
 * 前者回答「谁在什么时候把哪段摘要掉了」，后者回答「这一轮模型看到的比 history 少了多少」。
 */
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { CONTEXT_FOLD_STREAK_LIMIT } from "../runtime/agent-runtime.service";

/** 只读端点默认返回的最近条数（与桌面小节一致）。 */
export const CONTEXT_FOLD_DEFAULT_LIMIT = 5;
/** 单次读的条数上限（账本写入侧上限 100，读侧再收一遍，避免一次拖出几千字节）。 */
export const CONTEXT_FOLD_MAX_LIMIT = 20;
/** 单行的 `foldedToolCallIds` 投影上限（一行里几百个 id 只会撑爆响应体）。 */
export const CONTEXT_FOLD_TOOL_CALL_IDS_MAX = 50;
/** 单个 toolCallId / digestHash 的字符上限（防坏值撑爆响应）。 */
export const CONTEXT_FOLD_ID_MAX_CHARS = 128;

/**
 * `errorMessage` 前缀的白名单（**写入口**逐字使用同一组字符串）。
 *
 * 为什么是前缀而不是「包含」判定：`errorMessage` 是自由文本，按「包含」匹配会把
 * 用户/模型写进正文里的同一串字误判成系统归因。只认**行首**前缀，且由
 * `__tests__/agent-context-folds-endpoint.spec.ts` 反向断言写入口里确实存在这两个
 * 字面量（漂移会在测试里红）。
 */
export const CONTEXT_FOLD_FAILURE_CODES = [
  "context_not_converging",
  "context_unrecoverable",
] as const;

export type ContextFoldFailureCode =
  (typeof CONTEXT_FOLD_FAILURE_CODES)[number];

/** 账本列的三态（`absent` 与 `empty` 必须可分辨，见文件头纪律②）。 */
export type ContextFoldLedgerState = "absent" | "empty" | "present";

/** 折叠账本一行（白名单投影后的形状）。 */
export class AgentContextFoldEntryDto {
  @ApiProperty({
    description: "折叠发生的轮次（= 本轮追加的 assistant 步 seq）",
  })
  turnSeq: number;

  @ApiPropertyOptional({
    nullable: true,
    description: "折叠前估算 token；缺失或坏值 ⇒ null（绝不填 0 冒充实测）",
  })
  tokensBefore: number | null;

  @ApiPropertyOptional({ nullable: true, description: "折叠后估算 token" })
  tokensAfter: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "本轮被折掉的消息条数（0 = 折叠没生效，仍是超窗）",
  })
  foldedMessages: number | null;

  @ApiProperty({
    type: [String],
    description: "被折掉那批工具调用的 id（可回读核对，不含正文）",
  })
  foldedToolCallIds: string[];

  @ApiPropertyOptional({
    nullable: true,
    description:
      "被折内容的摘要指纹（sha256 前若干字节；只出摘要，不出正文）；坏值 ⇒ null",
  })
  digestHash: string | null;

  @ApiPropertyOptional({ nullable: true, description: "本轮判据用的窗口上限" })
  maxTokens: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "这一行落库后会话的连续不收敛计数（收敛证据本身）",
  })
  streakAfter: number | null;
}

/** 成因归因（只出受控码 + 原文，客户端只读码）。 */
export class AgentContextFoldAttributionDto {
  @ApiProperty({
    enum: CONTEXT_FOLD_FAILURE_CODES as unknown as string[],
    description: "受控失败码（取自写入口的 errorMessage 前缀白名单）",
  })
  code: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "该前缀之后的原文（人读的成因说明；客户端不许对它做正则解析）",
  })
  detail: string | null;
}

/** `GET /agent/sessions/:id/context-folds` 的响应体。 */
export class AgentContextFoldResponseDto {
  @ApiProperty({
    enum: ["absent", "empty", "present"],
    description:
      "账本列三态：absent = 从未落过（列 NULL）/ empty = 空数组 / present = 有行",
  })
  state: ContextFoldLedgerState;

  @ApiProperty({
    description: "会话当前的连续不收敛计数（0 = 无历史或已清零）",
  })
  streak: number;

  @ApiProperty({
    description: "连续几轮不收敛即收敛为终态（阈值取自运行时熔断常量）",
  })
  streakLimit: number;

  @ApiProperty({
    description:
      "会话是否已因「折叠不收敛」收敛为终态（读 failed + context_not_converging 前缀）",
  })
  converged: boolean;

  @ApiPropertyOptional({
    type: AgentContextFoldAttributionDto,
    nullable: true,
    description: "上下文类失败的成因归因；会话不是上下文失败时为 null",
  })
  attribution: AgentContextFoldAttributionDto | null;

  @ApiProperty({
    type: [AgentContextFoldEntryDto],
    description: "最近 N 行（按落库顺序，最新在末尾；N 见 limit）",
  })
  entries: AgentContextFoldEntryDto[];

  @ApiProperty({ description: "账本列里的原始行数（含被投影丢弃的坏行）" })
  total: number;

  @ApiProperty({ description: "本次实际生效的条数上限（默认 5，最大 20）" })
  limit: number;

  @ApiProperty({
    description:
      "是否因 limit 只返回了最近 N 行（total > entries.length + dropped）",
  })
  truncated: boolean;

  @ApiProperty({
    description:
      "因形状坏/缺 turnSeq 被丢弃的行数（> 0 说明账本里有不可投影的行）",
  })
  dropped: number;
}

/** 投影输入：只要求账本相关列（会话实体整行可直接喂进来）。 */
export interface ContextFoldProjectionSource {
  contextFoldLedger?: unknown;
  contextFoldStreak?: unknown;
  status?: unknown;
  errorMessage?: unknown;
}

/** 有限计数（坏值 ⇒ null，绝不填 0）。 */
function readCount(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  const i = Math.trunc(n);
  return i >= 0 ? i : null;
}

/** 正整数轮次（`turnSeq` 是这一步的 identity，坏值只能整行丢弃）。 */
function readTurnSeq(v: unknown): number | null {
  const i = readCount(v);
  return i !== null && i >= 1 ? i : null;
}

/** 有界文本（超长截断、非字符串 ⇒ null）；`digestHash` 与 toolCallId 共用。 */
function readText(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s === "") return null;
  return s.length > CONTEXT_FOLD_ID_MAX_CHARS
    ? s.slice(0, CONTEXT_FOLD_ID_MAX_CHARS)
    : s;
}

/** toolCallId 列表：逐项收敛为有界非空串，保序，超量截断（不静默补默认值）。 */
function readToolCallIds(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const raw of v) {
    const id = readText(raw);
    if (id) out.push(id);
    if (out.length >= CONTEXT_FOLD_TOOL_CALL_IDS_MAX) break;
  }
  return out;
}

/**
 * `limit` 归一：非数/负数/零 ⇒ 默认；超过上限 ⇒ 上限（**不 400**）。
 *
 * 与 `clampPagination` 同款契约：非法深链参数安全回落，绝不因为一个坏 query 让
 * 整页 500。上限存在是为了「读侧也必须界」——写入侧的账本有界是单行体积的保护，
 * 不是读面的带宽保护。
 */
export function normalizeContextFoldLimit(raw: unknown): number {
  const n = typeof raw === "string" ? Number(raw) : raw;
  if (typeof n !== "number" || !Number.isFinite(n)) {
    return CONTEXT_FOLD_DEFAULT_LIMIT;
  }
  const i = Math.trunc(n);
  if (i < 1) return CONTEXT_FOLD_DEFAULT_LIMIT;
  return Math.min(i, CONTEXT_FOLD_MAX_LIMIT);
}

/** 行首前缀 → 受控失败码（只认白名单，且只看行首）。 */
export function readContextFoldFailureCode(
  errorMessage: unknown,
): ContextFoldFailureCode | null {
  if (typeof errorMessage !== "string") return null;
  const text = errorMessage.trimStart();
  for (const code of CONTEXT_FOLD_FAILURE_CODES) {
    if (text.startsWith(`${code}:`) || text.startsWith(`${code}：`)) {
      return code;
    }
  }
  return null;
}

/** 把一条账本行投影成白名单形状；`turnSeq` 坏 ⇒ `null`（整行丢弃并计数）。 */
export function projectContextFoldEntry(
  row: unknown,
): AgentContextFoldEntryDto | null {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const rec = row as Record<string, unknown>;
  const turnSeq = readTurnSeq(rec.turnSeq);
  if (turnSeq === null) return null;
  return {
    turnSeq,
    tokensBefore: readCount(rec.tokensBefore),
    tokensAfter: readCount(rec.tokensAfter),
    foldedMessages: readCount(rec.foldedMessages),
    foldedToolCallIds: readToolCallIds(rec.foldedToolCallIds),
    digestHash: readText(rec.digestHash),
    maxTokens: readCount(rec.maxTokens),
    streakAfter: readCount(rec.streakAfter),
  };
}

/**
 * 会话行 → 端点响应（**纯函数**，无 IO；控制器只做归属校验后调它）。
 *
 * @param source 会话实体（整行即可；只读本文件声明的那四列）
 * @param rawLimit 查询串原值（`undefined` = 默认 5）
 */
export function projectContextFolds(
  source: ContextFoldProjectionSource,
  rawLimit?: unknown,
): AgentContextFoldResponseDto {
  const limit = normalizeContextFoldLimit(rawLimit);
  const ledgerRaw = source.contextFoldLedger;
  const state: ContextFoldLedgerState = Array.isArray(ledgerRaw)
    ? ledgerRaw.length > 0
      ? "present"
      : "empty"
    : "absent";

  const rows = Array.isArray(ledgerRaw) ? ledgerRaw : [];
  const projected: AgentContextFoldEntryDto[] = [];
  let dropped = 0;
  for (const row of rows) {
    const entry = projectContextFoldEntry(row);
    if (entry) projected.push(entry);
    else dropped += 1;
  }
  // 只留**最近** N 条：账本按落库顺序排列，最新在末尾（与写入侧 `slice(-MAX)` 同向）。
  const entries =
    projected.length > limit
      ? projected.slice(projected.length - limit)
      : projected;
  const streak = readCount(source.contextFoldStreak) ?? 0;
  const code = readContextFoldFailureCode(source.errorMessage);
  const failed =
    typeof source.status === "string" && source.status === "failed";
  const detailText =
    typeof source.errorMessage === "string" ? source.errorMessage : null;
  const attribution: AgentContextFoldAttributionDto | null =
    code === null
      ? null
      : {
          code,
          detail: detailText === null ? null : detailText.trim(),
        };

  return {
    state,
    streak,
    streakLimit: CONTEXT_FOLD_STREAK_LIMIT,
    // `converged` 只认「折叠不收敛」这一条终局：`context_unrecoverable` 是「折不动」
    // （折叠压根没生效），把它也算进收敛会让「已收敛」这个判据失去含义。
    converged: failed && code === "context_not_converging",
    attribution,
    entries,
    total: rows.length,
    limit,
    truncated: rows.length > entries.length + dropped, // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
    dropped,
  };
}

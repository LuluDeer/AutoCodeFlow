/**
 * R16：Agent 会话事件流的双游标（generation + baseSequence）判据。
 *
 * 主仓 SSE 原先只有单游标 `seq`：客户端重连带 `fromSeq`，服务端按 `seq > fromSeq`
 * 重放。它回答不了两件事：
 *   ① 这个游标属于哪一条事件日志 / 哪一段可回放窗口——跨会话或窗口被保留期
 *      清理后，fromSeq 可能落在已不存在的区间里，静默漏事件；
 *   ② 客户端记忆的窗口起点是否已经过期。
 * 这里用纯函数把两件事做成显式判据（无 IO、无状态；服务只喂数据库查到的窗口起点）：
 *   · `baseSequence` = 可回放窗口的起点（含）：`seq < baseSequence` 已被清理；
 *   · `generation` = 会话 id + 窗口起点的确定性编码：跨会话、窗口变化都会换世代；
 *   · 老客户端不声明 generation/baseSequence ⇒ 不校验（行为逐字不变）。
 */
import type { DataSource } from "typeorm";

export type AgentStreamResyncReason =
  "generation_mismatch" | "base_sequence_out_of_window";

export interface AgentStreamCursor {
  generation: string;
  baseSequence: number;
}

export interface AgentStreamResync extends AgentStreamCursor {
  reason: AgentStreamResyncReason;
}

/** 把数据库返回的窗口起点收敛为正整数；缺失/非法返回 null（调用方按 fail-open 处理）。 */
export function normalizeWindowStart(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 ? Math.trunc(n) : null;
}

export function streamGeneration(
  sessionId: string,
  baseSequence: number,
): string {
  return `${sessionId}:${baseSequence}`;
}

export function resolveStreamCursor(
  sessionId: string,
  windowStart: number,
): AgentStreamCursor {
  const baseSequence = normalizeWindowStart(windowStart) ?? 1;
  return {
    generation: streamGeneration(sessionId, baseSequence),
    baseSequence,
  };
}

/**
 * 客户端声明的游标与当前游标是否失配。
 *
 * 先判 generation（身份/世代不符时 baseSequence 已无意义），再判 baseSequence
 * 是否落后于可回放窗口；都没有声明或都成立 ⇒ null（按原有 fromSeq 重放）。
 */
export function detectStreamResync(input: {
  cursor: AgentStreamCursor;
  declaredGeneration?: string;
  declaredBaseSequence?: number;
}): AgentStreamResync | null {
  const { cursor } = input;
  const generationMismatch =
    typeof input.declaredGeneration === "string" &&
    input.declaredGeneration.length > 0 &&
    input.declaredGeneration !== cursor.generation;
  if (generationMismatch) {
    return { ...cursor, reason: "generation_mismatch" };
  }
  const baseBehindWindow =
    typeof input.declaredBaseSequence === "number" &&
    Number.isFinite(input.declaredBaseSequence) &&
    input.declaredBaseSequence < cursor.baseSequence;
  if (baseBehindWindow) {
    return { ...cursor, reason: "base_sequence_out_of_window" };
  }
  return null;
}

/**
 * 查当前可回放窗口起点（`agent_events` 里该会话剩余事件的最小 seq；空日志为 1）。
 *
 * 查询失败返回 null（fail-open）：调用方按「无游标」继续原有重放，不因元数据
 * 查询把已经在进行的流打断；也不会把失败伪装成窗口起点 1 而误发 resync。
 */
export async function loadStreamCursor(
  dataSource: Pick<DataSource, "query">,
  sessionId: string,
): Promise<AgentStreamCursor | null> {
  try {
    const rows = (await dataSource.query(
      `SELECT COALESCE(MIN("seq"), 1) AS "baseSequence" FROM "agent_events" WHERE "sessionId" = $1::uuid`,
      [sessionId],
    )) as Array<{ baseSequence?: unknown }>;
    const windowStart = normalizeWindowStart(rows?.[0]?.baseSequence);
    return windowStart === null
      ? null
      : resolveStreamCursor(sessionId, windowStart);
  } catch {
    return null;
  }
}

export interface PreparedStreamCursor {
  cursor: AgentStreamCursor | null;
  resync: AgentStreamResync | null;
}

/** 声明了游标的客户端：查当前窗口并判定是否失配（查询失败 ⇒ 两者皆 null，fail-open）。 */
export async function prepareStreamCursor(
  dataSource: Pick<DataSource, "query">,
  sessionId: string,
  declared: { generation?: string; baseSequence?: number },
): Promise<PreparedStreamCursor> {
  const cursor = await loadStreamCursor(dataSource, sessionId);
  const resync =
    cursor === null
      ? null
      : detectStreamResync({
          cursor,
          declaredGeneration: declared.generation,
          declaredBaseSequence: declared.baseSequence,
        });
  return { cursor, resync };
}

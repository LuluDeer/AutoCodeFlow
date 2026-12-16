import type { Logger } from "@nestjs/common";
import type { AgentSessionService } from "./agent-session.service";

/**
 * pre-loop 失败在会话行上的**稳定分类**。
 *
 * 为什么不能直接写 `err.message`：TypeORM 的 `QueryFailedError` 会把 SQL 与
 * 绑定参数（可能含用户数据）拼进 message，而 `agent_sessions` 是永久保留、
 * 且会进通知正文的表。完整原文只允许留在服务端日志（含 stack），会话正文
 * 只写「哪一类失败 + 驱动错误码」。
 *
 * SQL 形态兜底：不是所有驱动错误都带 `name=QueryFailedError`（例如测试替身、
 * 包装层或连接级错误），所以消息里出现典型 SQL 片段时也按数据库失败处理。
 */
const SQL_TEXT_RE =
  /\b(?:SELECT[\s\S]+FROM|INSERT\s+INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM|ALTER\s+TABLE|CREATE\s+(?:TABLE|INDEX)|DROP\s+TABLE)\b/i;

/** 沿 TypeORM 的 `driverError` / `cause` 链取驱动错误码（PG SQLSTATE）。 */
function readErrorCode(err: unknown): string | null {
  let current: unknown = err;
  const seen = new Set<unknown>();
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const record = current as {
      code?: unknown;
      driverError?: unknown;
      cause?: unknown;
    };
    if (typeof record.code === "string" && record.code.trim() !== "") {
      return record.code.trim();
    }
    current = record.driverError ?? record.cause;
  }
  return null;
}

function isDatabaseFailure(err: unknown, code: string | null): boolean {
  if (err instanceof Error && err.name === "QueryFailedError") return true;
  if (code !== null && /^[0-9A-Z]{5}$/.test(code)) return true;
  const raw = err instanceof Error ? err.message : String(err);
  return SQL_TEXT_RE.test(raw);
}

/**
 * 把任意 runtime 异常收敛成**可读且不含内部 SQL**的一句会话文案。
 *
 * pre-loop 兜底与主循环外层 catch **共用同一条口径**：两条路径都会把错误
 * 写进永久保留的 `agent_sessions.errorMessage` 并进入通知正文，任何一条
 * 单独放宽都会造成泄漏。非数据库异常保留原始 message（压缩空白、截断
 * 300 字）：那是运行时/装配层的可读错误（例如 TypeError），不会带出 SQL；
 * `finish()` 还会再做一次凭据脱敏。数据库异常只暴露驱动码。
 */
export function describePreLoopFailure(err: unknown): string {
  const code = readErrorCode(err);
  if (isDatabaseFailure(err, code)) {
    return `数据库读写失败${code ? `（${code}）` : ""}，详见服务端日志`;
  }
  const name = err instanceof Error ? err.name : "";
  const raw = err instanceof Error ? err.message : String(err);
  const compact = raw.replace(/\s+/g, " ").trim();
  const prefix = name && name !== "Error" ? `${name}: ` : "";
  const text = `${prefix}${compact}`;
  return text.length > 300 ? `${text.slice(0, 300)}…` : text || "未知错误";
}

/** pre-loop 失败收敛的返回值（与 RunOutcome 的 failed 分支结构一致）。 */
export interface PreLoopFailureOutcome {
  status: "failed";
  steps: number;
  reason: string;
}

/**
 * run() 的 pre-loop 兜底：捕获 replayApprovedToolCalls / rebuildMessages 的
 * 异常后，把已经 markRunning 的会话收敛到既有终态 `failed`。
 *
 * 为什么复用 `AgentSessionService.finish` 而不是新造状态机：
 *   · `finish` 是**唯一的会话级通知收敛点**（条件写命中才通知，天然防重复）；
 *   · 它自带正文脱敏、终态幂等（并发 abort / 清扫谁先写谁赢）；
 *   · failed 在 controller 的 resume 语义里仍是「可恢复的失败」（需显式
 *     reopenForResume），与循环内异常兜底完全同一条出口。
 *
 * 原始异常（含 stack）只写 logger.error；会话正文只写 `describePreLoopFailure`
 * 的稳定分类。步数读取失败不阻断收敛——DB 不可用时「先落终态」优先。
 */
export async function convergePreLoopFailure(
  sessionService: Pick<AgentSessionService, "requireById" | "finish">,
  logger: Pick<Logger, "error">,
  sessionId: string,
  err: unknown,
): Promise<PreLoopFailureOutcome> {
  const detail = err instanceof Error ? err.message : String(err);
  logger.error(
    `Agent pre-loop initialization failed: session=${sessionId} — ${detail}`,
    err instanceof Error ? err.stack : undefined,
  );

  let steps = 0;
  try {
    steps = (await sessionService.requireById(sessionId)).totalSteps;
  } catch {
    // DB 不可用时连步数都读不到——收敛本身优先（与循环兜底同姿态）。
  }

  const reason = describePreLoopFailure(err);
  await sessionService
    .finish(sessionId, "failed", {
      errorMessage: `pre-loop 初始化失败：${reason}`,
      summary:
        "运行时在进入推理循环前初始化失败，已收敛为 failed（未进入 LLM 循环）",
    })
    .catch((): undefined => undefined);

  return { status: "failed", steps, reason };
}

import { ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import type { AgentSessionService } from "../runtime/agent-session.service";

/** 拒绝审批时附带给 Agent 的指导反馈最大字符数。 */
export const AGENT_APPROVAL_FEEDBACK_MAX_LENGTH = 4096;

/** 附在被拒 tool_result 错误正文末尾的 steering 引导头。 */
export const DENY_FEEDBACK_HEADER =
  "\nTo tell you how to proceed, the user said:\n";

/**
 * 审批拒绝反馈归一化（写端唯一入口）：
 * 非字符串 / 纯空白 ⇒ `undefined`；否则 trim → `sanitizeSecrets`（按 4096 截断）→ 再 trim。
 */
export function normalizeApprovalFeedback(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  const scrubbed = sanitizeSecrets(trimmed, {
    maxLength: AGENT_APPROVAL_FEEDBACK_MAX_LENGTH,
  }).trim();
  return scrubbed.length > 0 ? scrubbed : undefined;
}

/** 构造人工拒绝写入台账/事件层的 errorMessage（有反馈时追加 steering 段落，无反馈时逐字保持旧文案）。 */
export function buildDeniedToolErrorMessage(
  decidedBy: string,
  approvalKey: string,
  feedback?: string,
): string {
  const base = `已被 ${decidedBy} 人工拒绝（审批单 ${approvalKey}）——不得重试同一调用`;
  const normalized = normalizeApprovalFeedback(feedback);
  return normalized ? `${base}${DENY_FEEDBACK_HEADER}${normalized}` : base;
}

/**
 * 若回读到的 denied 台账行尚缺本次 feedback 后缀（例如测试替身未就地写回 errorMessage），
 * 在不重复拼接的前提下补上同一份 steering 段落，保证事件正文与台账一致。
 */
export function applyDenyFeedbackToSettledRows<
  T extends {
    approvalId?: string | null;
    status?: string | null;
    errorMessage?: string | null;
  },
>(rows: T[], approvalKey: string, feedback?: string): T[] {
  const normalized = normalizeApprovalFeedback(feedback);
  if (!normalized) return rows;
  const suffix = `${DENY_FEEDBACK_HEADER}${normalized}`;
  return rows.map((row) => {
    if (row.approvalId !== approvalKey || row.status !== "denied") return row;
    const current = row.errorMessage ?? "";
    if (current.includes(DENY_FEEDBACK_HEADER)) return row;
    return { ...row, errorMessage: `${current}${suffix}` };
  });
}

type SettledEventSessionPort = Pick<
  AgentSessionService,
  "findEventSeqByRef" | "listToolCalls" | "tryAppendEvent"
>;

/** 为 `appendToolCallStatusChangedEvent` 包装带 deny feedback 的读口（无 feedback 原样透传）。 */
export function withDenyFeedbackSessionPort(
  sessions: SettledEventSessionPort,
  approvalKey: string,
  feedback?: string,
): SettledEventSessionPort {
  const normalized = normalizeApprovalFeedback(feedback);
  if (!normalized) return sessions;
  return {
    findEventSeqByRef: (...args) => sessions.findEventSeqByRef(...args),
    tryAppendEvent: (...args) => sessions.tryAppendEvent(...args),
    listToolCalls: async (sessionId: string) =>
      applyDenyFeedbackToSettledRows(
        await sessions.listToolCalls(sessionId),
        approvalKey,
        normalized,
      ),
  };
}

/**
 * R295：审批处置（批准 / 拒绝）可选请求体。
 *
 * 仅接受白名单字段 `scope`（仅 grant 生效）与 `feedback`（仅 deny 生效，grant 忽略）。
 * `decidedBy` / `policyFingerprint` 等**一律不进 body**（处置人取 `@CurrentUser`，
 * 指纹由服务端按当前策略快照重算）；全局 ValidationPipe 的
 * `whitelist + forbidNonWhitelisted` 会把自报字段直接 400。
 *
 * 默认行为不变：无 body / body 缺 `scope` 时 grant 等价于 `"session"`，
 * deny 无 `feedback` 时错误文案与既有完全一致。
 */
export class AgentApprovalGrantDto {
  @ApiPropertyOptional({
    description:
      "once=仅本次（不派生会话级同参免审）；session=本会话同参免审（默认）。缺省按 session 处理。",
    enum: ["once", "session"],
    example: "session",
  })
  @IsOptional()
  @IsIn(["once", "session"])
  scope?: "once" | "session";

  @ApiPropertyOptional({
    description:
      "拒绝审批时附带给 Agent 的指导反馈（仅 deny 生效，grant 忽略；trim 后最多 4096 字符）。",
    maxLength: AGENT_APPROVAL_FEEDBACK_MAX_LENGTH,
    example: "Use staging DB, not prod",
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim() : value,
  )
  @IsString()
  @MaxLength(AGENT_APPROVAL_FEEDBACK_MAX_LENGTH)
  feedback?: string;

  static formatDeniedError = buildDeniedToolErrorMessage;
  static wrapSettledPort = withDenyFeedbackSessionPort;
}

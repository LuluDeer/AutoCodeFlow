import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";

/**
 * R307-A：单行撤销会话级免审授权的**可选请求体**。
 *
 * 命名避让说明：同目录 `agent-session-grant-revoke.dto.ts` 里的
 * `AgentSessionGrantRevokeResponseDto` 是**响应**类（形状保持不变）；本类是请求体，
 * 单独成文件是为了避开同名前缀的命名冲突，响应类的名字与字段一律不改。
 *
 * 旧请求兼容：body 可省略、可为空对象、可仅含 `reason`。`reason` 是撤销原因，
 * 只进 append-only `audit_logs.detail.reason`；**不**写 `agent_approvals`，
 * **不**在撤销响应里回显。trim 后空串视为未填；长度 >200 由全局 ValidationPipe
 * 拒为 400，不静默截断。
 */
export class AgentSessionGrantRevokeDto {
  @ApiPropertyOptional({
    description:
      "Optional reason for revoking the session-scoped grant (1..200 chars after trim); omitted or blank means no reason recorded",
    maxLength: 200,
    example: "Policy changed; re-approval required",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

/**
 * R307-A：批量撤销 stale 会话级免审授权的**可选请求体**。
 *
 * 与 `AgentSessionGrantRevokeDto` 同口径：`reason` 只随每一行被撤授权落进
 * `audit_logs.detail.reason`，不进 `agent_approvals`，不回显在批量响应里。
 */
export class AgentSessionGrantRevokeStaleRequestDto {
  @ApiPropertyOptional({
    description:
      "Optional reason recorded for every grant revoked in this batch (1..200 chars after trim); omitted or blank means no reason recorded",
    maxLength: 200,
    example: "Policy changed; re-approval required",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

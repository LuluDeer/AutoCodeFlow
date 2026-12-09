import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/**
 * R298-A：撤销会话级免审授权的响应元素（被收回的那张 `aprs-` 派生行快照）。
 *
 * 投影只取撤销闭环核对所需字段；不含 `preview` / `argsDigest` /
 * `policyFingerprint` / 原始参数（与 `AgentSessionGrantDto` 同一条脱敏纪律）。
 * 日期在 JSON 面序列化为 ISO 8601 字符串。
 */
export class AgentSessionGrantRevokedDto {
  @ApiProperty({ description: "被撤销的会话级授权业务键（前缀 aprs-）" })
  approvalKey: string;

  @ApiProperty({
    description: "撤销后的授权状态（恒为 revoked）",
    enum: ["revoked"],
  })
  status: string;

  @ApiProperty({ description: "执行本次撤销的管理员用户名" })
  revokedBy: string;

  @ApiProperty({
    format: "date-time",
    description: "撤销时刻（ISO 8601）",
  })
  revokedAt: Date;
}

/**
 * R298-A：POST /agent/sessions/:id/grants/:approvalKey/revoke 的响应。
 *
 * `ok` 为本次撤销是否成功落库；`grant` 回传被收回的派生行快照（撤销人 / 时刻）。
 * R300-A：`auditRecorded` 表示撤销动作是否已写入通用 `audit_logs`；`false` 时
 * 撤销仍已生效（审计是 best-effort，缺席或写失败都不回滚撤销）。
 */
export class AgentSessionGrantRevokeResponseDto {
  @ApiProperty({
    description: "撤销是否成功落库（true = 该会话级授权已被收回）",
  })
  ok: boolean;

  @ApiPropertyOptional({
    type: AgentSessionGrantRevokedDto,
    description: "被撤销的会话级授权快照；成功时返回",
  })
  grant?: AgentSessionGrantRevokedDto;

  @ApiProperty({
    description:
      "Whether the revoke action was written to the general audit log; false still means the revoke took effect (audit is best-effort)",
  })
  auditRecorded: boolean;
}

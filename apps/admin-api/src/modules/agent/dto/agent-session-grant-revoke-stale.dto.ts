import { ApiProperty } from "@nestjs/swagger";

/**
 * R303：批量撤销会话内「策略已失效（stale）」免审授权的响应元素。
 *
 * 投影只取撤销闭环核对所需字段；不含 `preview` / `argsDigest` /
 * `policyFingerprint` / 原始参数（与 `AgentSessionGrantDto` /
 * `AgentSessionGrantRevokedDto` 同一条脱敏纪律）。日期在 JSON 面序列化为 ISO 8601。
 */
export class AgentSessionGrantRevokeStaleRowDto {
  @ApiProperty({
    description:
      "Business key of the revoked session-scoped grant (aprs- prefix)",
  })
  approvalKey: string;

  @ApiProperty({ description: "Name of the tool this grant applied to" })
  toolName: string;

  @ApiProperty({
    description: "Username of the admin who performed the revoke",
  })
  revokedBy: string;

  @ApiProperty({
    format: "date-time",
    description: "Revoke timestamp (ISO 8601)",
  })
  revokedAt: Date;
}

/**
 * R303：POST /agent/sessions/:id/grants/revoke-stale 的响应。
 *
 * `revokedCount` / `skippedCount` 是本次批量操作的归集计数；`revoked` 回传被收回的
 * 派生行快照，`skipped` 列出未撤销的授权键（并发输家 / 已不可撤 / 回读不存在）。
 *
 * `auditRecorded` 表示撤销动作是否全部写入通用 `audit_logs`；`false` 时撤销仍已生效
 * （审计 best-effort，缺席或写失败都不回滚撤销），失败的键列在 `auditFailures`。
 */
export class AgentSessionGrantRevokeStaleResponseDto {
  @ApiProperty({
    description: "Number of grants successfully revoked in this batch",
  })
  revokedCount: number;

  @ApiProperty({ description: "Number of grants skipped in this batch" })
  skippedCount: number;

  @ApiProperty({
    type: [AgentSessionGrantRevokeStaleRowDto],
    description: "Snapshot list of the grants revoked in this batch",
  })
  revoked: AgentSessionGrantRevokeStaleRowDto[];

  @ApiProperty({
    type: [String],
    description:
      "Business keys of the grants that were not revoked (concurrent loser / non-revocable / missing on read-back)",
  })
  skipped: string[];

  @ApiProperty({
    description:
      "Whether all revokes were written to the general audit log; false still means the revokes took effect (audit is best-effort)",
  })
  auditRecorded: boolean;

  @ApiProperty({
    type: [String],
    description: "Business keys of the grants whose audit write failed",
  })
  auditFailures: string[];
}

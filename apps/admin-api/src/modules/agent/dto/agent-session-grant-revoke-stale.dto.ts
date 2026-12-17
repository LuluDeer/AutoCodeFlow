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
    description: "被撤销的会话级授权业务键（aprs- 前缀）",
  })
  approvalKey: string;

  @ApiProperty({ description: "该授权所适用的工具名" })
  toolName: string;

  @ApiProperty({
    description: "执行本次撤销的管理员用户名",
  })
  revokedBy: string;

  @ApiProperty({
    format: "date-time",
    description: "撤销时间戳（ISO 8601）",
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
    description: "本次批量成功撤销的授权数",
  })
  revokedCount: number;

  @ApiProperty({ description: "本次批量跳过的授权数" })
  skippedCount: number;

  @ApiProperty({
    type: [AgentSessionGrantRevokeStaleRowDto],
    description: "本次批量被撤销授权的快照列表",
  })
  revoked: AgentSessionGrantRevokeStaleRowDto[];

  @ApiProperty({
    type: [String],
    description: "未撤销授权的业务键（并发输家 / 不可撤销 / 回读缺失）",
  })
  skipped: string[];

  @ApiProperty({
    description:
      "全部撤销是否已写入通用审计日志；false 仍表示撤销已生效（审计为尽力而为）",
  })
  auditRecorded: boolean;

  @ApiProperty({
    type: [String],
    description: "审计写入失败的授权业务键",
  })
  auditFailures: string[];

  @ApiProperty({
    description:
      "true 表示本次扫描达到有界上限，可能仍有未检查授权；HTTP 仍返回 200，但结果不代表全部 stale 授权均已撤销",
  })
  truncated: boolean;
}

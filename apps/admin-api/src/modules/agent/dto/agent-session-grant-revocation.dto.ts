import { ApiProperty } from "@nestjs/swagger";

/**
 * R302：会话内「撤销会话级免审授权」历史记录的响应元素（审计留痕快照）。
 *
 * 事实源是 append-only 的 `audit_logs`（不依赖 `agent_approvals` 行保留期）。
 * 投影是**严格白名单**逐字段取，**不出域**：`sessionId`（本端点已按会话定位，
 * 回传无增量）、`username`（除 `revokedBy` 语义外的操作人账号）、`ip`、
 * `preview`（源单预览串，可能带原始参数摘要）、`argsDigest`、`policyFingerprint`、
 * 原始参数、`detail` 整体。日期在 JSON 面序列化为 ISO 8601 字符串。
 */
export class AgentSessionGrantRevocationDto {
  @ApiProperty({ description: "审计行 ID（audit_logs 主键）" })
  auditId: number;

  @ApiProperty({ description: "被撤销的会话级授权业务键（前缀 aprs-）" })
  approvalKey: string;

  @ApiProperty({
    nullable: true,
    description: "被授权调用的工具名；NULL = 历史旧单未记录工具",
  })
  toolName: string | null;

  @ApiProperty({
    nullable: true,
    description: "原批准人（用户名）；NULL = 未知",
  })
  originalDecidedBy: string | null;

  @ApiProperty({
    nullable: true,
    description: "执行本次撤销的管理员用户名；NULL = 系统或未记录",
  })
  revokedBy: string | null;

  @ApiProperty({
    nullable: true,
    format: "date-time",
    description: "撤销时刻（ISO 8601）；NULL = 未记录",
  })
  revokedAt: string | null;

  @ApiProperty({
    format: "date-time",
    description: "审计留痕落库时刻（ISO 8601）",
  })
  recordedAt: string;

  @ApiProperty({
    nullable: true,
    description:
      "Optional reason recorded at revoke time; null when the legacy audit row does not record one",
  })
  reason: string | null;
}

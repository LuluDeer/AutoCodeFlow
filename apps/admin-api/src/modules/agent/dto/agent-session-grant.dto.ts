import { ApiProperty } from "@nestjs/swagger";

/**
 * R296-A：会话内生效的免审授权（只读）响应元素。
 *
 * 投影只取核对所需字段；**不含** `preview`（源单预览串，可能带原始参数摘要）、
 * `policyFingerprint`（策略指纹）、原始参数、`status` / `scope`（新端点语义已隐含）。
 * 字段与 `AgentApproval` 实体逐一对齐，日期在 JSON 面序列化为 ISO 8601 字符串。
 */
export class AgentSessionGrantDto {
  @ApiProperty({ description: "会话级授权业务键（前缀 aprs-）" })
  approvalKey: string;

  @ApiProperty({ description: "被授权调用的工具名" })
  toolName: string;

  @ApiProperty({
    nullable: true,
    description: "参数摘要（sha256 完整 64 位 hex）；NULL = 历史旧单无摘要",
  })
  argsDigest: string | null;

  @ApiProperty({
    nullable: true,
    description: "批准人（用户名）；NULL = 未知",
  })
  decidedBy: string | null;

  @ApiProperty({
    nullable: true,
    format: "date-time",
    description: "处置时刻（ISO 8601）；NULL = 尚未处置",
  })
  decidedAt: Date | null;

  @ApiProperty({
    nullable: true,
    format: "date-time",
    description: "授权失效时刻（ISO 8601）；NULL = 无有效期",
  })
  expiresAt: Date | null;

  @ApiProperty({
    format: "date-time",
    description: "派生行创建时刻（ISO 8601）",
  })
  createdAt: Date;

  @ApiProperty({ description: "授权理由（服务端生成的派生说明）" })
  reason: string;
}

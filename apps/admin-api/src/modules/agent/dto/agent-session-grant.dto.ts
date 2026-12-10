import { ApiProperty } from "@nestjs/swagger";
import type { GrantPolicyState } from "../runtime/agent-approvals.service";

/**
 * R296-A：会话内生效的免审授权（只读）响应元素。
 *
 * 投影只取核对所需字段；**不含** `preview`（源单预览串，可能带原始参数摘要）、
 * `policyFingerprint`（策略指纹，原始指纹不出域；只透出 R299-A 派生的
 * `policyState` / `usable`）、原始参数、`status` / `scope`（新端点语义已隐含）。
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

  /**
   * R299-A：授权行在当前策略下的派生一致性状态。
   *
   *   · `current` —— 行指纹与当前策略一致（可用）；
   *   · `stale` —— 策略快照可用，但行指纹与当前不一致（**含历史行指纹为 NULL**）：
   *     下一次同参命中会在 consume 处被 `policy_changed` 拒，需重新审批；
   *   · `unknown` —— 策略快照服务缺席/不可用，**无法判断**：不代表 stale，
   *     也不代表可用。
   */
  @ApiProperty({
    enum: ["current", "stale", "unknown"],
    description:
      "派生一致性状态：current=行指纹与当前策略一致（可用）；stale=快照可用但行指纹与当前不一致（含历史行指纹为 NULL），下一次同参命中会在 consume 处被 policy_changed 拒，需重新审批；unknown=策略快照服务缺席/不可用，无法判断（不代表 stale，也不代表可用）",
  })
  policyState: GrantPolicyState;

  /**
   * R299-A：派生可用性。`true` 仅当 `policyState=current`；`false` 仅当 `stale`；
   * `null` 当 `unknown`——**不得把 unknown 渲染成 false**。
   */
  @ApiProperty({
    type: Boolean,
    nullable: true,
    description:
      "派生可用性：true 仅当 policyState=current；false 仅当 stale；null 当 unknown（unknown 不得当作 false 渲染）",
  })
  usable: boolean | null;
}

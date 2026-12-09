import { ApiProperty } from "@nestjs/swagger";

/**
 * R292 · GET /agent/policy/snapshot 响应契约。
 *
 * 只透出**布尔开关、枚举与指纹**：不回传任何原始 DB 行值、密钥或配置原文。
 * `fingerprint` 与 boundary / tool-executor / inbox 日志用同一份
 * `computeApprovalPolicyFingerprint` 计算，可直接与日志里的策略指纹对照。
 */

/** 审批策略三枚布尔开关（与 `ApprovalPolicy` 同形）。 */
export class AgentPolicySnapshotPolicyDto {
  @ApiProperty({
    type: Boolean,
    description:
      "write 类调用是否需要人工审批（默认 false：收敛性写操作默认放行）",
  })
  writeRequiresApproval: boolean;

  @ApiProperty({
    type: Boolean,
    description: "dangerous 类调用是否需要人工审批（默认 true）",
  })
  dangerousRequiresApproval: boolean;

  @ApiProperty({
    type: Boolean,
    description: "是否允许 dangerous 类工具（false = 直接拒，不给审批机会）",
  })
  allowDangerous: boolean;
}

/** GET /agent/policy/snapshot 响应（同步快照只读面）。 */
export class AgentPolicySnapshotResponseDto {
  @ApiProperty({ type: AgentPolicySnapshotPolicyDto })
  policy: AgentPolicySnapshotPolicyDto;

  @ApiProperty({
    type: Boolean,
    description: "可执行源闸：是否校验命令/脚本来源（executableSourceGate）",
  })
  executableSourceGate: boolean;

  @ApiProperty({
    enum: ["db", "env"],
    description:
      "快照来源：db=四个开关全部来自 DB system_configs；env=任一缺行/异常回落 env/default。" +
      "source=env 表示未能从 DB 取齐，不可误判为策略已关闭",
  })
  source: "db" | "env";

  @ApiProperty({
    description: "快照最近一次刷新时间（ISO-8601 字符串）",
  })
  refreshedAt: string;

  @ApiProperty({
    description:
      "策略指纹（sha256 十六进制）：与 boundary / tool-executor / inbox 日志同源计算，" +
      "可按它对照日志确认闸门当前生效的策略版本",
  })
  fingerprint: string;

  @ApiProperty({
    type: [String],
    description: "本次快照覆盖的四个受治理 DB 开关键名（agent.policy.*）",
  })
  keys: string[];
}

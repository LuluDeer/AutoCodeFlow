/**
 * Wave 32（C16）：每轮交付物**列表读面**的响应 DTO。
 *
 * 只有响应形状（无请求体）；两处索引/聚合逻辑在
 * `deliverables-turns.util.ts`（纯函数）与 `deliverables.service.ts`（SQL）。
 *
 * 与纯函数层用 `implements` 绑定：字段口径一漂移，`tsc --noEmit` 立刻红——
 * 这类「接口一份、DTO 另一份」的双写是本仓反复出现的腐化点。
 *
 * **不回全量文件清单**：这里没有任何 path / display / 哈希字段，明细仍走
 * `GET agent/session-deliverables/:sessionId/turns/:turnSeq`。
 */
import { ApiProperty } from "@nestjs/swagger";

import type {
  AgentSessionDeliverableTurn,
  AgentSessionDeliverableTurnsView,
} from "../deliverables-turns.util";
import { DELIVERABLES_SUMMARY_MAX_TURNS } from "../deliverables-turns.util";

/** 一轮的交付物摘要（`(sessionId, turnSeq)` 聚合后的一行）。 */
export class AgentSessionDeliverableTurnDto implements AgentSessionDeliverableTurn {
  @ApiProperty({
    description:
      "轮次序号（会话内从 1 开始，与 agent_steps 的步骤序号同一起点）",
  })
  turnSeq: number;

  @ApiProperty({
    description: "该轮 `present` 工具声明过的交付文件条数（去重后的行数）",
  })
  declaredCount: number;

  @ApiProperty({
    description: "该轮被判定的工作区变更文件条数（去重后的行数）",
  })
  changedCount: number;

  @ApiProperty({
    nullable: true,
    type: Number,
    description:
      "该轮 changed 记录的增行合计；**该轮没有任何 changed 记录时为 null**（「没有变更记录」不等于「变更了 0 行」）",
  })
  added: number | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    description: "同上，删行合计；该轮没有任何 changed 记录时为 null",
  })
  deleted: number | null;

  @ApiProperty({
    nullable: true,
    description: "该轮最后一次落库时间（RFC3339）；不可解析时为 null",
  })
  recordedAt: string | null;
}

/** `GET agent/session-deliverables/:sessionId` 的响应体。 */
export class AgentSessionDeliverableTurnsViewDto implements AgentSessionDeliverableTurnsView {
  @ApiProperty({
    type: [AgentSessionDeliverableTurnDto],
    description: `按 turnSeq 升序的轮次摘要（最多 ${DELIVERABLES_SUMMARY_MAX_TURNS} 轮）；**没有任何交付物记录时为空数组**，不代表零产出`,
  })
  turns: AgentSessionDeliverableTurnDto[];

  @ApiProperty({
    description: "更早的轮次被切掉了（不是「只有这些轮」）；空态恒为 false",
  })
  truncated: boolean;
}

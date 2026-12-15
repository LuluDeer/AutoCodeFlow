import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type { GateApprovalDecideResult } from "./transport/human-approval-transport.adapter";
import type { WaitEventDeliverResult } from "./transport/wait-event-transport.adapter";

/**
 * P4-D · 闸门节点 HTTP 面的出参 DTO。
 *
 * 为什么单独一份而不是直接在 controller 上写内联 schema：响应 schema 守卫
 * （`check-openapi-response-schema`）只认 `@ApiResponse({ type })` 指向的类，
 * 内联对象既进不了生成类型、也挡不住「新增端点偷偷没有 schema」。这里用
 * `implements` 把三条出参与适配器返回类型**编译期钉住**：适配器改了字段，
 * 这份 DTO 不跟着改就过不了 `tsc`，文档不会悄悄漂移。
 */

/** 人工处置（allow / deny）的出参：处置动作 + 落定后的节点态 + 资源收口事实。 */
export class GateApprovalDecideResponseDto implements GateApprovalDecideResult {
  @ApiProperty({
    enum: ["succeeded", "failed", "idempotent_terminal"],
    description:
      "处置动作：succeeded=允许并落 succeeded / failed=拒绝并落 failed / idempotent_terminal=重复同向处置（幂等，未再写库）",
  })
  action: GateApprovalDecideResult["action"];

  @ApiProperty() nodeRunId: string;

  @ApiProperty() attempt: number;

  @ApiProperty({ description: "处置后的节点状态" }) nodeState: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "落定的 employee_decision 单据 id（幂等命中时为原单）",
  })
  decisionId: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "本次收口写入的 await_approval 检查点 seq",
  })
  checkpointSeq: number | null;

  @ApiPropertyOptional({
    enum: ["settle", "release"],
    nullable: true,
    description: "预算动作：settle=满额结算 / release=退回预留 / null=未动预算",
  })
  budgetOp: "settle" | "release" | null;

  @ApiProperty({ description: "是否已释放本节点持的租约" })
  leaseReleased: boolean;
}

/** 事件上报的出参：命中登记的 eventKey 后落定 succeeded 并收口资源。 */
export class WaitEventDeliverResponseDto implements WaitEventDeliverResult {
  @ApiProperty({
    enum: ["succeeded", "idempotent_terminal"],
    description:
      "投递动作：succeeded=命中登记键并落 succeeded / idempotent_terminal=重复同键事件（幂等，未再写库）",
  })
  action: WaitEventDeliverResult["action"];

  @ApiProperty() nodeRunId: string;

  @ApiProperty() attempt: number;

  @ApiProperty({ description: "投递后的节点状态" }) nodeState: string;

  @ApiProperty({ description: "本次命中（或幂等重放）的事件键" })
  eventKey: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "本次收口写入的 await_approval 检查点 seq",
  })
  checkpointSeq: number | null;

  @ApiPropertyOptional({
    enum: ["settle", "release"],
    nullable: true,
    description: "预算动作：settle=满额结算 / release=退回预留 / null=未动预算",
  })
  budgetOp: "settle" | "release" | null;

  @ApiProperty({ description: "是否已释放本节点持的租约" })
  leaseReleased: boolean;
}

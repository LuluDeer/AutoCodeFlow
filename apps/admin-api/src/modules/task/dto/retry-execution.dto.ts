import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsUUID } from "class-validator";

/**
 * W40-8（r76 X-8）：`POST /tasks/:id/executions/:execId/retry` 的请求体。
 *
 * 语义：「**本次**改派，不改任务」——把**这一行执行**重新派往指定执行器，
 * `tasks.executorId`（持久 pin）一个字都不动。不传 `executorId` 时沿用任务当前
 * pin（= 单纯重派；pin 指向的那台仍离线就仍会失败，这是用户明确选择的结果）。
 *
 * 为什么只有这一个可选字段：批量改派、改 pin、改派到「任意在线机器」都是另外的
 * 产品决策（前者是任务配置写面，后者是调度策略），本端点刻意只做「一次性点名单台」。
 *
 * Swagger description 用英文：本仓 API-i18n 契约要求每条**中文** description 在
 * `scripts/api-i18n/data/openapi-en-map.json` 有英文映射（映射表由主会话统一维护），
 * 英文描述不触发该映射——与 `TaskExecutionResponseDto.synthetic` 的既有取舍同款。
 * 中文推理留在上面这段 JSDoc 里（JSDoc 不进 openapi）。
 */
export class RetryExecutionDto {
  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description:
      "本次执行的执行器（可选）：只改这一次派往哪台，任务的持久 pin 一字不动。" +
      "省略即沿用任务当前 pin。目标执行器必须存在且在线，否则 409。",
  })
  @IsOptional()
  @IsUUID("all")
  executorId?: string | null;
}

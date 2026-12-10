import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional } from "class-validator";

/**
 * R295：批准审批单时的**作用域选择权**请求体。
 *
 * 只有一个字段：`scope`。`decidedBy` / `policyFingerprint` 等**一律不进 body**
 * （处置人取 `@CurrentUser`，指纹由服务端按当前策略快照重算）；全局
 * ValidationPipe 的 `whitelist + forbidNonWhitelisted` 会把自报字段直接 400。
 *
 * 默认行为不变：无 body / body 缺 `scope` 时等价于 `"session"`——与改造前
 * 「批准后自动派生本会话同参免审」逐字等价。
 */
export class AgentApprovalGrantDto {
  @ApiPropertyOptional({
    description:
      "once=仅本次（不派生会话级同参免审）；session=本会话同参免审（默认）。缺省按 session 处理。",
    enum: ["once", "session"],
    example: "session",
  })
  @IsOptional()
  @IsIn(["once", "session"])
  scope?: "once" | "session";
}

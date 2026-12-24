import { IsBoolean } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

/** 启停个人自动化规则请求体（`POST /personal-automations/:id/toggle`）。 */
export class TogglePersonalAutomationDto {
  @ApiProperty({ description: "目标启用状态" })
  @IsBoolean()
  enabled: boolean;
}

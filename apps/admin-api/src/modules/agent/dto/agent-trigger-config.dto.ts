import { ApiProperty } from "@nestjs/swagger";
import { IsBoolean } from "class-validator";

/** PUT /agent/trigger-config 请求体。 */
export class AgentTriggerConfigDto {
  @ApiProperty({ description: "定时环境巡检开关" })
  @IsBoolean()
  cronEnabled: boolean;
}

/** GET /agent/trigger-config 响应（含来源，供前端标注「中台/环境」）。 */
export class AgentTriggerConfigResponseDto {
  @ApiProperty({ description: "当前生效的巡检开关" })
  cronEnabled: boolean;

  @ApiProperty({
    enum: ["database", "environment"],
    description: "database=中台系统配置覆盖；environment=回落 .env",
  })
  source: "database" | "environment";

  @ApiProperty({ description: "巡检 cron 表达式" })
  cron: string;
}

/** PUT /agent/trigger-config 响应。 */
export class AgentTriggerConfigUpdateResponseDto {
  @ApiProperty()
  ok: true;

  @ApiProperty({ description: "已持久化的巡检开关" })
  cronEnabled: boolean;
}

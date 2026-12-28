import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsBoolean, IsOptional } from "class-validator";

/** POST `/me/todo/credential-reminders/run` 请求体。 */
export class RunCredentialRemindersDto {
  @ApiPropertyOptional({
    description: "只计算命中清单，不插账本、不发通知",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

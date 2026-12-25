import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsBoolean, IsOptional, IsString, MaxLength } from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";

/** POST /memory-provenance/forget 的请求体。 */
export class ForgetBySessionDto {
  @ApiProperty({ format: "uuid", description: "按来源会话遗忘的会话 id" })
  @IsUuidShape()
  sessionId: string;

  @ApiPropertyOptional({ description: "只预览不写库（缺省 false）" })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({ description: "遗忘原因（≤500 字）" })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

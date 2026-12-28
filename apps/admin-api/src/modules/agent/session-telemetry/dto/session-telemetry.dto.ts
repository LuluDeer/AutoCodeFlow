import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsDateString,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  SESSION_TELEMETRY_KINDS,
  TELEMETRY_SHARING_VALUES,
} from "../session-telemetry.util";

/** POST /agent/session-telemetry/record 的请求体。 */
export class RecordSessionTelemetryDto {
  @ApiProperty({ description: "所属会话编号" })
  @IsUuidShape()
  sessionId: string;

  @ApiProperty({
    description: "事件类型（服务端白名单内的取值）",
    enum: [...SESSION_TELEMETRY_KINDS],
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  kind: string;

  @ApiPropertyOptional({
    description: "事件载荷（服务端写入前按脱敏瀑布处理）",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  payload?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "事件发生时间（可空；留空时按入库时间排序）",
    type: String,
  })
  @IsOptional()
  @IsDateString()
  occurredAt?: string;
}

/** PUT /agent/session-telemetry/sharing 的请求体。 */
export class SetSessionTelemetrySharingDto {
  @ApiProperty({
    description: "共享级别：完全共享、仅反馈或停用",
    enum: [...TELEMETRY_SHARING_VALUES],
  })
  @IsString()
  @IsNotEmpty()
  sharing: string;
}

export class SessionTelemetryRecordResponseDto {
  @ApiProperty({ description: "是否已接受并写入该条记录" })
  accepted: boolean;

  @ApiPropertyOptional({
    description: "写入成功时的事件编号",
    type: String,
    nullable: true,
  })
  id: string | null;

  @ApiPropertyOptional({
    description: "未接受时的丢弃原因",
    type: String,
    nullable: true,
  })
  reason: string | null;
}

export class SessionTelemetrySettingsDto {
  @ApiProperty({ description: "当前共享级别" })
  sharing: string;

  @ApiProperty({
    description: "当前共享级别下允许上报的事件类型",
    type: [String],
  })
  allowedKinds: string[];

  @ApiProperty({ description: "单条事件载荷的字节上限" })
  maxBytes: number;

  @ApiProperty({
    description: "共享级别的来源：运行时设置、环境变量或缺省值",
  })
  source: string;
}

export class SessionTelemetryPreviewItemDto {
  @ApiProperty({ description: "事件编号" })
  id: string;

  @ApiProperty({ description: "事件类型" })
  kind: string;

  @ApiPropertyOptional({
    description: "事件发生时间（可为空）",
    type: String,
    nullable: true,
  })
  occurredAt: string | null;

  @ApiPropertyOptional({
    description: "入库时间",
    type: String,
    nullable: true,
  })
  createdAt: string | null;

  @ApiProperty({ description: "脱敏后载荷的字节数" })
  sizeBytes: number;

  @ApiProperty({ description: "脱敏后的载荷预览", type: Object })
  payload: unknown;
}

export class SessionTelemetryPreviewDto {
  @ApiProperty({ description: "会话编号" })
  sessionId: string;

  @ApiProperty({ description: "当前共享级别" })
  sharing: string;

  @ApiProperty({ description: "预览条数" })
  total: number;

  @ApiProperty({
    description: "脱敏后的遥测事件预览",
    type: [SessionTelemetryPreviewItemDto],
  })
  items: SessionTelemetryPreviewItemDto[];
}

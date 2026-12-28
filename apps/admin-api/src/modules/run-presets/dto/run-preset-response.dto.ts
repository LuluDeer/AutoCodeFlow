import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class PresetParamFieldDto {
  @ApiProperty()
  name: string;

  @ApiProperty()
  label: string;

  @ApiProperty({ enum: ["text", "number", "boolean", "select", "textarea"] })
  type: string;

  @ApiPropertyOptional()
  required?: boolean;

  @ApiPropertyOptional({ type: [String] })
  options?: string[];

  @ApiPropertyOptional()
  pattern?: string;

  @ApiPropertyOptional()
  min?: number;

  @ApiPropertyOptional()
  max?: number;

  @ApiPropertyOptional()
  maxLength?: number;
}

export class RunPresetResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ type: String, nullable: true })
  description: string | null;

  @ApiProperty({ enum: ["sop", "task_template"] })
  targetKind: string;

  @ApiProperty()
  targetId: string;

  @ApiProperty({ type: [PresetParamFieldDto] })
  paramsSchema: PresetParamFieldDto[];

  @ApiProperty({ type: Object, additionalProperties: true })
  values: Record<string, unknown>;

  @ApiProperty({ enum: ["private", "team"] })
  visibility: string;

  @ApiProperty()
  ownerUserId: number;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class RunPresetListResponseDto {
  @ApiProperty({ type: [RunPresetResponseDto] })
  items: RunPresetResponseDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

export class RunPresetSchemaTemplateResponseDto {
  @ApiProperty({ enum: ["sop", "task_template"] })
  targetKind: string;

  @ApiProperty()
  targetId: string;

  @ApiProperty()
  targetName: string;

  @ApiProperty({ type: [PresetParamFieldDto] })
  paramsSchema: PresetParamFieldDto[];
}

export class RunPresetRunResponseDto {
  @ApiProperty({ enum: ["sop_assignment", "task"] })
  kind: string;

  @ApiProperty()
  id: string;
}

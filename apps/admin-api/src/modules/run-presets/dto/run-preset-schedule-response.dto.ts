import { ApiProperty } from "@nestjs/swagger";

export class RunPresetScheduleResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ format: "uuid" })
  presetId: string;

  @ApiProperty()
  cronExpression: string;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({ type: String, nullable: true })
  nextRunAt: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastRunAt: string | null;

  @ApiProperty({ enum: ["triggered", "failed", "skipped"], nullable: true })
  lastStatus: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastError: string | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class RunPresetScheduleListResponseDto {
  @ApiProperty({ type: [RunPresetScheduleResponseDto] })
  items: RunPresetScheduleResponseDto[];

  @ApiProperty()
  total: number;
}

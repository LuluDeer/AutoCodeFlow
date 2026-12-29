import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  CLOSURE_KINDS,
  CLOSURE_STATES,
  CLOSURE_SUBJECT_TYPES,
  type ClosureKind,
  type ClosureState,
  type ClosureSubjectType,
  type ClosureSummary,
} from "../closure-checkpoint";

/** 检查点单步视图。 */
export class ClosureStepViewDto {
  @ApiProperty()
  done!: boolean;

  @ApiPropertyOptional()
  at?: string;

  @ApiPropertyOptional({ type: Object })
  counts?: Record<string, number>;

  @ApiPropertyOptional()
  error?: string;
}

/** 检查点整体视图（steps + 最近错误）。 */
export class ClosureCheckpointsViewDto {
  @ApiProperty({ type: Object })
  steps!: Record<string, ClosureStepViewDto>;

  @ApiPropertyOptional()
  lastError?: string;
}

/** 完成摘要视图。 */
export class ClosureSummaryViewDto implements ClosureSummary {
  @ApiProperty({ enum: ["deleted", "exported"] })
  action!: "deleted" | "exported";

  @ApiProperty({ type: Object })
  counts!: Record<string, number>;

  @ApiProperty({ type: [String] })
  retainedItems!: string[];

  @ApiProperty({ type: Object })
  snapshot!: Record<string, number>;
}

/** 受控数据导出/销毁操作视图。 */
export class ClosureOperationViewDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: [...CLOSURE_KINDS] })
  kind!: ClosureKind;

  @ApiProperty({ enum: [...CLOSURE_SUBJECT_TYPES] })
  subjectType!: ClosureSubjectType;

  @ApiProperty()
  subjectKey!: string;

  @ApiProperty({ enum: [...CLOSURE_STATES] })
  state!: ClosureState;

  @ApiProperty()
  generation!: number;

  @ApiProperty({ type: [String] })
  steps!: string[];

  @ApiPropertyOptional({ nullable: true })
  nextStep!: string | null;

  @ApiPropertyOptional({ nullable: true })
  backupRef!: string | null;

  @ApiProperty({ type: ClosureCheckpointsViewDto })
  checkpoints!: ClosureCheckpointsViewDto;

  @ApiPropertyOptional({ type: ClosureSummaryViewDto, nullable: true })
  summary!: ClosureSummaryViewDto | null;

  @ApiProperty({ type: [String] })
  retainedItems!: string[];

  @ApiPropertyOptional({ nullable: true })
  doneAt!: Date | null;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty()
  updatedAt!: Date;
}

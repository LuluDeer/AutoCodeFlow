import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type { OnboardingRunStatus } from "../onboarding.constants";

/** 模板清单项视图。 */
export class OnboardingTemplateItemViewDto {
  @ApiProperty()
  key: string;

  @ApiProperty()
  title: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiPropertyOptional({ nullable: true })
  ownerRole: string | null;

  @ApiPropertyOptional({ nullable: true })
  dueOffsetDays: number | null;
}

/** 入职模板视图。 */
export class OnboardingTemplateViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiPropertyOptional({ nullable: true })
  department: string | null;

  @ApiPropertyOptional({ nullable: true })
  roleKey: string | null;

  @ApiProperty({ type: [OnboardingTemplateItemViewDto] })
  items: OnboardingTemplateItemViewDto[];

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  createdByUserId: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 模板列表信封。 */
export class OnboardingTemplateListDto {
  @ApiProperty({ type: [OnboardingTemplateViewDto] })
  items: OnboardingTemplateViewDto[];
}

/** 实例清单项视图（模板项 + 进度字段）。 */
export class OnboardingRunItemViewDto {
  @ApiProperty()
  key: string;

  @ApiProperty()
  title: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiPropertyOptional({ nullable: true })
  ownerRole: string | null;

  @ApiPropertyOptional({ nullable: true })
  dueOffsetDays: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "绝对截止时间（ISO8601）；模板项无偏移时为 null",
  })
  dueAt: string | null;

  @ApiProperty()
  done: boolean;

  @ApiPropertyOptional({ nullable: true })
  doneAt: string | null;

  @ApiPropertyOptional({ nullable: true })
  note: string | null;
}

/** 入职清单实例视图。 */
export class OnboardingRunViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  templateId: string;

  @ApiProperty()
  employeeUserId: string;

  @ApiPropertyOptional({ nullable: true })
  managerUserId: string | null;

  @ApiProperty({ enum: ["active", "completed", "cancelled"] })
  status: OnboardingRunStatus;

  @ApiProperty()
  startedAt: Date;

  @ApiPropertyOptional({ nullable: true })
  dueAt: Date | null;

  @ApiProperty({ type: [OnboardingRunItemViewDto] })
  items: OnboardingRunItemViewDto[];

  @ApiPropertyOptional({ nullable: true })
  completedAt: Date | null;

  @ApiProperty()
  createdByUserId: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 实例列表信封。 */
export class OnboardingRunListDto {
  @ApiProperty({ type: [OnboardingRunViewDto] })
  items: OnboardingRunViewDto[];
}

/** 实例进度视图（GET /onboarding/runs/:id/progress）。 */
export class OnboardingRunProgressDto {
  @ApiProperty()
  runId: string;

  @ApiProperty({ enum: ["active", "completed", "cancelled"] })
  status: OnboardingRunStatus;

  @ApiProperty({ description: "清单项总数" })
  total: number;

  @ApiProperty({ description: "已完成项数" })
  done: number;

  @ApiProperty({ description: "逾期未完成项数（仅 active 实例统计）" })
  overdue: number;

  @ApiProperty({ description: "完成百分比（0-100，四舍五入）" })
  percent: number;
}

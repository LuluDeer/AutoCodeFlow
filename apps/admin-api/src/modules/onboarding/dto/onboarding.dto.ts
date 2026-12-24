import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  ONBOARDING_DEPARTMENT_MAX,
  ONBOARDING_DESCRIPTION_MAX,
  ONBOARDING_DUE_OFFSET_MAX,
  ONBOARDING_DUE_OFFSET_MIN,
  ONBOARDING_ITEM_DESCRIPTION_MAX,
  ONBOARDING_ITEM_KEY_MAX,
  ONBOARDING_ITEM_KEY_PATTERN,
  ONBOARDING_ITEM_TITLE_MAX,
  ONBOARDING_ITEMS_MAX,
  ONBOARDING_NAME_MAX,
  ONBOARDING_NOTE_MAX,
  ONBOARDING_OWNER_ROLE_MAX,
  ONBOARDING_ROLE_KEY_MAX,
  ONBOARDING_RUN_SCOPES,
  ONBOARDING_RUN_STATUSES,
  ONBOARDING_USER_ID_PATTERN,
  type OnboardingRunScope,
  type OnboardingRunStatus,
} from "../onboarding.constants";

/** 模板清单项请求体（新建 / 更新模板时整体提交）。 */
export class OnboardingTemplateItemDto {
  @ApiProperty({
    maxLength: ONBOARDING_ITEM_KEY_MAX,
    description: "清单项稳定标识（模板内唯一，字母数字开头，允许 - 与 _）",
  })
  @IsString()
  @MaxLength(ONBOARDING_ITEM_KEY_MAX)
  @Matches(ONBOARDING_ITEM_KEY_PATTERN)
  key: string;

  @ApiProperty({
    maxLength: ONBOARDING_ITEM_TITLE_MAX,
    description: "清单项标题（如「开通企业邮箱」）",
  })
  @IsString()
  @MaxLength(ONBOARDING_ITEM_TITLE_MAX)
  title: string;

  @ApiPropertyOptional({
    maxLength: ONBOARDING_ITEM_DESCRIPTION_MAX,
    nullable: true,
    description: "清单项说明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(ONBOARDING_ITEM_DESCRIPTION_MAX)
  description?: string | null;

  @ApiPropertyOptional({
    maxLength: ONBOARDING_OWNER_ROLE_MAX,
    nullable: true,
    description:
      "责任角色（`hr` / `manager` / `buddy` / `employee` / `it` 等）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(ONBOARDING_OWNER_ROLE_MAX)
  ownerRole?: string | null;

  @ApiPropertyOptional({
    minimum: ONBOARDING_DUE_OFFSET_MIN,
    maximum: ONBOARDING_DUE_OFFSET_MAX,
    nullable: true,
    description: "自入职起始日起算的截止偏移（自然日）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(ONBOARDING_DUE_OFFSET_MIN)
  @Max(ONBOARDING_DUE_OFFSET_MAX)
  dueOffsetDays?: number | null;
}

/** POST /onboarding/templates：新建入职模板。 */
export class CreateOnboardingTemplateDto {
  @ApiProperty({ maxLength: ONBOARDING_NAME_MAX, description: "模板名称" })
  @IsString()
  @MaxLength(ONBOARDING_NAME_MAX)
  name: string;

  @ApiPropertyOptional({
    maxLength: ONBOARDING_DESCRIPTION_MAX,
    nullable: true,
    description: "模板说明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(ONBOARDING_DESCRIPTION_MAX)
  description?: string | null;

  @ApiPropertyOptional({
    maxLength: ONBOARDING_DEPARTMENT_MAX,
    nullable: true,
    description: "适用部门（缺省 = 通用模板）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(ONBOARDING_DEPARTMENT_MAX)
  department?: string | null;

  @ApiPropertyOptional({
    maxLength: ONBOARDING_ROLE_KEY_MAX,
    nullable: true,
    description: "适用岗位键（缺省 = 不限岗位）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(ONBOARDING_ROLE_KEY_MAX)
  roleKey?: string | null;

  @ApiProperty({
    type: [OnboardingTemplateItemDto],
    description: "清单项（至少 1 项、最多 50 项，key 不得重复）",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ONBOARDING_ITEMS_MAX)
  @ValidateNested({ each: true })
  @Type(() => OnboardingTemplateItemDto)
  items: OnboardingTemplateItemDto[];

  @ApiPropertyOptional({ description: "是否启用，缺省 true" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** PATCH /onboarding/templates/:id：更新入职模板（字段级可选）。 */
export class UpdateOnboardingTemplateDto {
  @ApiPropertyOptional({ maxLength: ONBOARDING_NAME_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(ONBOARDING_NAME_MAX)
  name?: string;

  @ApiPropertyOptional({
    maxLength: ONBOARDING_DESCRIPTION_MAX,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(ONBOARDING_DESCRIPTION_MAX)
  description?: string | null;

  @ApiPropertyOptional({
    maxLength: ONBOARDING_DEPARTMENT_MAX,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(ONBOARDING_DEPARTMENT_MAX)
  department?: string | null;

  @ApiPropertyOptional({ maxLength: ONBOARDING_ROLE_KEY_MAX, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(ONBOARDING_ROLE_KEY_MAX)
  roleKey?: string | null;

  @ApiPropertyOptional({
    type: [OnboardingTemplateItemDto],
    description: "整组替换清单项（key 不得重复）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ONBOARDING_ITEMS_MAX)
  @ValidateNested({ each: true })
  @Type(() => OnboardingTemplateItemDto)
  items?: OnboardingTemplateItemDto[];

  @ApiPropertyOptional({ description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** GET /onboarding/templates：模板列表过滤。 */
export class ListOnboardingTemplatesQueryDto {
  @ApiPropertyOptional({
    maxLength: ONBOARDING_DEPARTMENT_MAX,
    description: "按适用部门过滤",
  })
  @IsOptional()
  @IsString()
  @MaxLength(ONBOARDING_DEPARTMENT_MAX)
  department?: string;

  @ApiPropertyOptional({
    enum: ["true", "false"],
    description: "按启用状态过滤（仅 ADMIN 生效；非管理员恒只看启用模板）",
  })
  @IsOptional()
  @IsIn(["true", "false"])
  enabled?: "true" | "false";
}

/** POST /onboarding/runs：给新员工实例化入职清单。 */
export class CreateOnboardingRunDto {
  @ApiProperty({ format: "uuid", description: "来源模板 id" })
  @IsUuidShape()
  templateId: string;

  @ApiProperty({
    pattern: ONBOARDING_USER_ID_PATTERN.source,
    description: "入职员工的用户 id（users.id，十进制数字串）",
  })
  @IsString()
  @Matches(ONBOARDING_USER_ID_PATTERN)
  employeeUserId: string;

  @ApiPropertyOptional({
    pattern: ONBOARDING_USER_ID_PATTERN.source,
    nullable: true,
    description: "直属主管的用户 id（缺省 = 未指定主管）",
  })
  @IsOptional()
  @IsString()
  @Matches(ONBOARDING_USER_ID_PATTERN)
  managerUserId?: string | null;
}

/** GET /onboarding/runs：实例列表过滤。 */
export class ListOnboardingRunsQueryDto {
  @ApiPropertyOptional({
    enum: [...ONBOARDING_RUN_SCOPES],
    description:
      "视角：employee = 我作为员工入职的；manager = 我作为主管管理的；缺省 = 两者并集（ADMIN 缺省看全量）",
  })
  @IsOptional()
  @IsIn([...ONBOARDING_RUN_SCOPES])
  mine?: OnboardingRunScope;

  @ApiPropertyOptional({
    enum: [...ONBOARDING_RUN_STATUSES],
    description: "按状态过滤",
  })
  @IsOptional()
  @IsIn([...ONBOARDING_RUN_STATUSES])
  status?: OnboardingRunStatus;
}

/** PATCH /onboarding/runs/:id/items/:key：勾选 / 取消勾选与备注。 */
export class PatchOnboardingRunItemDto {
  @ApiPropertyOptional({ description: "是否已完成" })
  @IsOptional()
  @IsBoolean()
  done?: boolean;

  @ApiPropertyOptional({
    maxLength: ONBOARDING_NOTE_MAX,
    nullable: true,
    description: "备注（null / 空串 = 清空）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(ONBOARDING_NOTE_MAX)
  note?: string | null;
}

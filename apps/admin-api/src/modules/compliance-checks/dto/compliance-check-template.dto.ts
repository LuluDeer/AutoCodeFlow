import { Transform, Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  COMPLIANCE_CHECK_CATEGORY_MAX,
  COMPLIANCE_CHECK_DESCRIPTION_MAX,
  COMPLIANCE_CHECK_ITEM_DESCRIPTION_MAX,
  COMPLIANCE_CHECK_ITEM_KEY_MAX,
  COMPLIANCE_CHECK_ITEM_TITLE_MAX,
  COMPLIANCE_CHECK_NAME_MAX,
  COMPLIANCE_CHECK_SEVERITIES,
} from "../compliance-checks.constants";

/**
 * 模板检查项请求体（新建 / 更新模板时整体提交）。
 *
 * severity 的枚举白名单由服务层统一校验（COMPLIANCE_CHECK_INVALID_TEMPLATE），
 * DTO 只做类型与长度守卫；这样非法 severity 也得到本域稳定错误码，而不是
 * 全局 ValidationPipe 的泛化 400。
 */
export class ComplianceCheckTemplateItemDto {
  @ApiProperty({
    maxLength: COMPLIANCE_CHECK_ITEM_KEY_MAX,
    description: "检查项稳定标识（模板内唯一）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(COMPLIANCE_CHECK_ITEM_KEY_MAX)
  key: string;

  @ApiProperty({
    maxLength: COMPLIANCE_CHECK_ITEM_TITLE_MAX,
    description: "检查项标题（如「管理员账号开启 MFA」）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(COMPLIANCE_CHECK_ITEM_TITLE_MAX)
  title: string;

  @ApiPropertyOptional({
    maxLength: COMPLIANCE_CHECK_ITEM_DESCRIPTION_MAX,
    nullable: true,
    description: "检查项说明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(COMPLIANCE_CHECK_ITEM_DESCRIPTION_MAX)
  description?: string | null;

  @ApiProperty({
    enum: [...COMPLIANCE_CHECK_SEVERITIES],
    description: "严重级别：low / medium / high",
  })
  @IsString()
  @MaxLength(16)
  severity: string;
}

/** POST /compliance-checks/templates：新建合规巡检模板。 */
export class CreateComplianceCheckTemplateDto {
  @ApiProperty({
    maxLength: COMPLIANCE_CHECK_NAME_MAX,
    description: "模板名称",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(COMPLIANCE_CHECK_NAME_MAX)
  name: string;

  @ApiPropertyOptional({
    maxLength: COMPLIANCE_CHECK_DESCRIPTION_MAX,
    nullable: true,
    description: "模板说明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(COMPLIANCE_CHECK_DESCRIPTION_MAX)
  description?: string | null;

  @ApiPropertyOptional({
    maxLength: COMPLIANCE_CHECK_CATEGORY_MAX,
    nullable: true,
    description: "模板分类（如 security / ops）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(COMPLIANCE_CHECK_CATEGORY_MAX)
  category?: string | null;

  @ApiProperty({
    type: [ComplianceCheckTemplateItemDto],
    description: "检查项（至少 1 项、最多 100 项，key 不得重复）",
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ComplianceCheckTemplateItemDto)
  items: ComplianceCheckTemplateItemDto[];

  @ApiPropertyOptional({ description: "是否启用，缺省 true" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** PATCH /compliance-checks/templates/:id：更新模板（字段级可选）。 */
export class UpdateComplianceCheckTemplateDto {
  @ApiPropertyOptional({ maxLength: COMPLIANCE_CHECK_NAME_MAX })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(COMPLIANCE_CHECK_NAME_MAX)
  name?: string;

  @ApiPropertyOptional({
    maxLength: COMPLIANCE_CHECK_DESCRIPTION_MAX,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(COMPLIANCE_CHECK_DESCRIPTION_MAX)
  description?: string | null;

  @ApiPropertyOptional({
    maxLength: COMPLIANCE_CHECK_CATEGORY_MAX,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(COMPLIANCE_CHECK_CATEGORY_MAX)
  category?: string | null;

  @ApiPropertyOptional({
    type: [ComplianceCheckTemplateItemDto],
    description: "整组替换检查项（key 不得重复）",
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ComplianceCheckTemplateItemDto)
  items?: ComplianceCheckTemplateItemDto[];

  @ApiPropertyOptional({ description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** GET /compliance-checks/templates：模板列表过滤。 */
export class ListComplianceCheckTemplatesQueryDto {
  @ApiPropertyOptional({
    default: false,
    description: "ADMIN 为 true 时包含已停用模板；非管理员始终只看启用模板",
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === "true" || value === "1")
  @IsBoolean()
  includeDisabled?: boolean;
}

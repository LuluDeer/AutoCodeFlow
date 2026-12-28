import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsObject, IsOptional, ValidateIf } from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import type { EmployeeVersionStatus } from "../../../employee/entities/employee-version.entity";
import {
  EMPLOYEE_INPUT_FIELD_KINDS,
  type EmployeeInputField,
  type EmployeeInputFieldKind,
  type EmployeeInputFieldOption,
  type EmployeeInputSchema,
} from "../ask-user.types";

export class EmployeeInputFieldOptionDto implements EmployeeInputFieldOption {
  @ApiProperty({ description: "枚举值", example: "staging" })
  value: string;

  @ApiProperty({ description: "展示名称", example: "预发环境" })
  label: string;

  @ApiPropertyOptional({ description: "选项说明" })
  description?: string;
}

export class EmployeeInputFieldDto implements EmployeeInputField {
  @ApiProperty({ description: "参数唯一键", example: "env" })
  key: string;

  @ApiProperty({ description: "表单字段标签", example: "目标环境" })
  label: string;

  @ApiProperty({
    description: "字段控件类型",
    enum: EMPLOYEE_INPUT_FIELD_KINDS,
    example: "single_select",
  })
  kind: EmployeeInputFieldKind;

  @ApiPropertyOptional({ description: "字段填写说明" })
  description?: string;

  @ApiPropertyOptional({ description: "输入框占位提示" })
  placeholder?: string;

  @ApiPropertyOptional({ description: "是否必填", default: false })
  required?: boolean;

  @ApiPropertyOptional({ description: "字段默认值" })
  defaultValue?: unknown;

  @ApiPropertyOptional({
    description: "可选项列表（single_select / multi_select 必填）",
    type: [EmployeeInputFieldOptionDto],
  })
  options?: EmployeeInputFieldOptionDto[];

  @ApiPropertyOptional({ description: "数值下限（number 类型适用）" })
  min?: number;

  @ApiPropertyOptional({ description: "数值上限（number 类型适用）" })
  max?: number;

  @ApiPropertyOptional({ description: "正则校验规则（文本类适用）" })
  pattern?: string;
}

export class EmployeeInputSchemaDto implements EmployeeInputSchema {
  @ApiPropertyOptional({ description: "Schema 结构版本号", example: 1 })
  version?: number;

  @ApiPropertyOptional({ description: "启动表单标题", example: "巡检启动参数" })
  title?: string;

  @ApiPropertyOptional({ description: "启动表单引导说明" })
  description?: string;

  @ApiPropertyOptional({ description: "提交按钮文案", example: "开始执行" })
  submitLabel?: string;

  @ApiProperty({
    description: "结构化参数字段列表",
    type: [EmployeeInputFieldDto],
  })
  fields: EmployeeInputFieldDto[];
}

export class GetEmployeeInputSchemaQueryDto {
  @ApiPropertyOptional({
    description: "指定员工版本 ID（UUID）；缺省时自动定位当前生效/最新版本",
    format: "uuid",
  })
  @IsOptional()
  @IsUuidShape()
  versionId?: string;
}

export class UpdateEmployeeInputSchemaDto {
  @ApiPropertyOptional({
    description: "指定要更新的员工版本 ID（UUID）；缺省时更新该员工最新版本",
    format: "uuid",
  })
  @IsOptional()
  @IsUuidShape()
  versionId?: string;

  @ApiPropertyOptional({
    description:
      "结构化启动参数表单 Schema（传 null 表示清空该版本的表单配置）",
    type: EmployeeInputSchemaDto,
    nullable: true,
  })
  @ValidateIf((o: UpdateEmployeeInputSchemaDto) => o.inputSchema !== null)
  @IsObject()
  inputSchema: EmployeeInputSchema | null;
}

export class EmployeeInputSchemaResponseDto {
  @ApiProperty({ description: "数字员工 ID（UUID）" })
  employeeId: string;

  @ApiPropertyOptional({
    description: "命中的员工版本 ID（UUID）",
    nullable: true,
  })
  versionId: string | null;

  @ApiPropertyOptional({ description: "命中的员工版本号", nullable: true })
  version: number | null;

  @ApiPropertyOptional({
    description: "命中的员工版本状态（draft | published | deprecated）",
    nullable: true,
  })
  versionStatus: EmployeeVersionStatus | null;

  @ApiPropertyOptional({
    description: "结构化启动参数表单 Schema（未配置时为 null）",
    type: EmployeeInputSchemaDto,
    nullable: true,
  })
  inputSchema: EmployeeInputSchema | null;
}

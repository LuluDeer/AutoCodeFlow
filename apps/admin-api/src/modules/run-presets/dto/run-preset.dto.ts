import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsArray,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from "class-validator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  PRESET_TARGET_KINDS,
  PRESET_VISIBILITIES,
  type PresetTargetKind,
  type PresetVisibility,
} from "../entities/run-preset.entity";

/** 预设名称长度上限。 */
export const PRESET_NAME_MAX = 128;
/** 预设说明长度上限。 */
export const PRESET_DESCRIPTION_MAX = 500;

/** POST /run-presets：新建运行预设。 */
export class CreateRunPresetDto {
  @ApiProperty({ maxLength: PRESET_NAME_MAX, description: "预设名称" })
  @IsString()
  @MaxLength(PRESET_NAME_MAX)
  name: string;

  @ApiPropertyOptional({
    maxLength: PRESET_DESCRIPTION_MAX,
    description: "预设说明（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(PRESET_DESCRIPTION_MAX)
  description?: string;

  @ApiProperty({ enum: PRESET_TARGET_KINDS, description: "目标类型" })
  @IsIn(PRESET_TARGET_KINDS)
  targetKind: PresetTargetKind;

  @ApiProperty({ format: "uuid", description: "目标 SOP 或任务模板主键" })
  @IsUUID()
  targetId: string;

  @ApiProperty({ description: "参数模式数组（结构合法性服务端二次校验）" })
  @IsArray()
  paramsSchema: unknown[];

  @ApiProperty({ description: "已填默认值（键与参数模式字段名对齐）" })
  @IsObject()
  values: Record<string, unknown>;

  @ApiPropertyOptional({
    enum: PRESET_VISIBILITIES,
    description: "可见性：private 仅属主；team 团队共享，缺省 private",
  })
  @IsOptional()
  @IsIn(PRESET_VISIBILITIES)
  visibility?: PresetVisibility;
}

/** PATCH /run-presets/:id：局部更新（目标类型 / 目标不可改）。 */
export class UpdateRunPresetDto {
  @ApiPropertyOptional({ maxLength: PRESET_NAME_MAX, description: "预设名称" })
  @IsOptional()
  @IsString()
  @MaxLength(PRESET_NAME_MAX)
  name?: string;

  @ApiPropertyOptional({
    maxLength: PRESET_DESCRIPTION_MAX,
    description: "预设说明（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(PRESET_DESCRIPTION_MAX)
  description?: string;

  @ApiPropertyOptional({
    description: "参数模式数组（结构合法性服务端二次校验）",
  })
  @IsOptional()
  @IsArray()
  paramsSchema?: unknown[];

  @ApiPropertyOptional({ description: "已填默认值（键与参数模式字段名对齐）" })
  @IsOptional()
  @IsObject()
  values?: Record<string, unknown>;

  @ApiPropertyOptional({ enum: PRESET_VISIBILITIES, description: "可见性" })
  @IsOptional()
  @IsIn(PRESET_VISIBILITIES)
  visibility?: PresetVisibility;
}

/** GET /run-presets：列表过滤 + 分页。 */
export class ListRunPresetsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: PRESET_TARGET_KINDS,
    description: "按目标类型过滤",
  })
  @IsOptional()
  @IsIn(PRESET_TARGET_KINDS)
  targetKind?: PresetTargetKind;

  @ApiPropertyOptional({ format: "uuid", description: "按目标主键过滤" })
  @IsOptional()
  @IsUUID()
  targetId?: string;

  @ApiPropertyOptional({ description: "按预设名称关键字模糊过滤" })
  @IsOptional()
  @IsString()
  keyword?: string;
}

/** POST /run-presets/:id/run：单次触发（可携带本次覆盖参数）。 */
export class RunPresetRunDto {
  @ApiPropertyOptional({
    description: "本次运行覆盖的参数值（与预设默认值合并）",
  })
  @IsOptional()
  @IsObject()
  values?: Record<string, unknown>;

  @ApiPropertyOptional({
    format: "uuid",
    description: "SOP 指派目标执行器 ID（仅目标类型为 sop 时可选）",
  })
  @IsOptional()
  @IsUUID()
  executorId?: string;

  @ApiPropertyOptional({
    description: "SOP 指派目标执行器地址（executorId 缺省时的替代形态）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  executorAddress?: string;

  @ApiPropertyOptional({
    description: "实例化任务名（任务模板目标可选；缺省用预设名称）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  name?: string;
}

/** GET /run-presets/schema-template：按目标扫描占位符生成初始模式。 */
export class SchemaTemplateQueryDto {
  @ApiProperty({ enum: PRESET_TARGET_KINDS, description: "目标类型" })
  @IsIn(PRESET_TARGET_KINDS)
  targetKind: PresetTargetKind;

  @ApiProperty({ format: "uuid", description: "目标主键" })
  @IsUUID()
  targetId: string;
}

/** 未保存预设的一次性触发载荷（POST /run-presets/run）。 */
export class AdhocRunDto {
  @ApiProperty({ enum: PRESET_TARGET_KINDS, description: "目标类型" })
  @IsIn(PRESET_TARGET_KINDS)
  targetKind: PresetTargetKind;

  @ApiProperty({ format: "uuid", description: "目标主键" })
  @IsUUID()
  targetId: string;

  @ApiProperty({ description: "参数模式数组" })
  @IsArray()
  paramsSchema: unknown[];

  @ApiPropertyOptional({ description: "默认参数值（键与参数模式字段名对齐）" })
  @IsOptional()
  @IsObject()
  values?: Record<string, unknown>;

  @ApiPropertyOptional({
    format: "uuid",
    description: "SOP 指派目标执行器 ID（仅目标类型为 sop 时可选）",
  })
  @IsOptional()
  @IsUUID()
  executorId?: string;

  @ApiPropertyOptional({
    description: "SOP 指派目标执行器地址（executorId 缺省时的替代形态）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  executorAddress?: string;

  @ApiPropertyOptional({
    description: "实例化任务名（任务模板目标可选；缺省用目标名称）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  name?: string;
}

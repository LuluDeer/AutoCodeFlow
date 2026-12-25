import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import { CapabilityViewDto } from "./capability-view.dto";
import { CapabilitySecurityScanFindingDto } from "./capability-security-scan.dto";
import type { SkillScanState } from "../skill-security-scan.util";

/** `yankReason` 的列宽与 service 清洗上限（varchar(200)，见迁移 1790000000253）。 */
export const YANK_REASON_MAX_LENGTH = 200;

/** `changelog` 的请求体上限（库列是 text，这里只是防滥用）。 */
export const VERSION_CHANGELOG_MAX_LENGTH = 2000;

/** 版本号上限（`capability_versions.version` 是 varchar(64)）。 */
export const VERSION_STRING_MAX_LENGTH = 64;

/**
 * R39 / 技能市场 P0-2：发布物版本行的读模型。
 *
 * 字段与前端契约逐字一致（不许改名）：id / capabilityId / version / contentHash /
 * changelog / publishedBy / publishedAt / yankedAt / yankReason。
 *
 * **不回 manifest/scope/source**：一份能力十几条历史，每条都带完整声明会让列表
 * 响应成倍膨胀，而调用方要的是"哪一版、指纹、谁发的、撤没撤"。完整快照只在库里
 * 与回滚的内部路径上用。
 */
export class CapabilityVersionViewDto {
  @ApiProperty({ description: "版本行 UUID", example: "a1b2...uuid" })
  id: string;

  @ApiProperty({ description: "所属能力 UUID（capabilities.id）" })
  capabilityId: string;

  @ApiProperty({
    description: "发布版本号（同能力内唯一；写入口不可覆盖，修订只能发新号）",
    example: "1.2.0",
  })
  version: string;

  @ApiProperty({
    description:
      "冻结时的内容指纹 sha256(stableStringify({manifest, scope, source}))，64 位小写 hex（服务端派生）",
    example: "9f2c4d1e0b7a6c58a1d3e5f708192b3c4d5e6f708192a3b4c5d6e7f8091a2b3c",
  })
  contentHash: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "本次发布的变更说明；NULL = 未填写",
  })
  changelog: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "发布人身份键（user:<id>|<username>）；NULL = 系统写入",
    example: "user:42|alice",
  })
  publishedBy: string | null;

  @ApiProperty({ type: Date, description: "发布时间（ISO 8601）" })
  publishedAt: Date;

  @ApiPropertyOptional({
    type: Date,
    nullable: true,
    description: "撤下时间；NULL = 仍在架上",
  })
  yankedAt: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "撤下原因（单行、<=200 字符）；NULL = 未填写",
  })
  yankReason: string | null;

  @ApiProperty({
    enum: ["clean", "warn", "blocked"],
    description: "内容安全扫描状态：干净、警告或阻断",
  })
  scanState: SkillScanState;

  @ApiProperty({
    type: [CapabilitySecurityScanFindingDto],
    description: "内容安全扫描发现项",
  })
  scanFindings: CapabilitySecurityScanFindingDto[];
}

/**
 * `GET /api/capabilities/:id/versions` 的响应信封。
 *
 * 形状是 `{ items, total }`（不是 `paginate()` 的 list/items/page 双键信封）：
 * 版本历史按能力收窄后行数有限（同能力几十条量级），分页参数是死字段；前端契约
 * 也按这个形状约定，故不套用通用分页信封。
 */
export class CapabilityVersionListDto {
  @ApiProperty({
    type: [CapabilityVersionViewDto],
    description: "版本行（按发布时间倒序）",
  })
  items: CapabilityVersionViewDto[];

  @ApiProperty({
    description: "过滤后的总行数（含被 includeYanked 排除的行不计）",
  })
  total: number;
}

/**
 * `GET /api/capabilities/:id/versions` 的查询参数。
 *
 * `includeYanked` 缺省 false（只看在架版本）：默认视图是"可以装哪些"，撤下的版本
 * 属于审计面，必须显式索取——否则用户会把已撤版本当成还能装的东西。
 */
export class ListCapabilityVersionsQueryDto {
  @ApiPropertyOptional({
    type: Boolean,
    description: "是否包含已撤下的版本（true/1 视为开启；缺省只返回在架版本）",
  })
  @IsOptional()
  @Transform(
    ({ value }) =>
      value === true || value === "true" || value === "1" || value === 1,
  )
  @IsBoolean()
  includeYanked?: boolean;
}

/**
 * `POST /api/capabilities/:id/publish` 的请求体。
 *
 * - `version` 省略 ⇒ 用 `capabilities.version` 的当前值（发布者刚 PATCH 过版本号时
 *   不必再抄一遍）；显式给了就按给的号冻结。
 * - `changelog` 省略 ⇒ NULL。
 *
 * 指纹与 manifest/scope/source **都不在请求体里**：它们由服务端按该能力当前行
 * 现算/现读，客户端传不进来（内容指纹是服务端派生列，P0-3 同款闸）。
 */
export class PublishCapabilityVersionDto {
  @ApiPropertyOptional({
    description: "要冻结的版本号；省略即能力当前版本（capabilities.version）",
    example: "1.2.0",
  })
  @IsOptional()
  @IsString()
  @MaxLength(VERSION_STRING_MAX_LENGTH)
  version?: string;

  @ApiPropertyOptional({
    description: "本次发布的变更说明（服务端清洗为单行，超长截断）",
    example: "修正 browser 能力的作用域声明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(VERSION_CHANGELOG_MAX_LENGTH)
  changelog?: string;
}

/** `POST /api/capabilities/:id/versions/:version/yank` 的请求体。 */
export class YankCapabilityVersionDto {
  @ApiPropertyOptional({
    description: "撤下原因（服务端清洗为单行、<=200 字符）；省略即不填",
    example: "该版本声明的来源已下线",
  })
  @IsOptional()
  @IsString()
  @MaxLength(YANK_REASON_MAX_LENGTH)
  reason?: string;
}

/** `POST /api/capabilities/:id/rollback` 的请求体：`to` = 目标版本号（不是行 id）。 */
export class RollbackCapabilityDto {
  @ApiProperty({
    description: "要回滚到的版本号（历史里的那一版；已撤下的版本不可回滚）",
    example: "1.1.0",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(VERSION_STRING_MAX_LENGTH)
  to: string;
}

/**
 * `POST /api/capabilities/:id/rollback` 的响应：`{ capability, version }`。
 *
 * `capability` 是回滚**之后**从库里重读的当前行（内容已恢复成目标版本那份），
 * `version` 是目标版本行本身（前端据此显示"已回滚到 vX.Y.Z / 指纹 …"）。
 */
export class CapabilityRollbackResultDto {
  @ApiProperty({ type: CapabilityViewDto, description: "回滚后的能力当前行" })
  capability: CapabilityViewDto;

  @ApiProperty({
    type: CapabilityVersionViewDto,
    description: "被回滚到的版本行",
  })
  version: CapabilityVersionViewDto;
}

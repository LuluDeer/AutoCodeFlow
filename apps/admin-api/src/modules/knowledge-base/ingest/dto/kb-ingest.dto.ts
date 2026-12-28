import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import {
  KB_SOURCE_STATUSES,
  type KbSourceStatus,
} from "../entities/kb-source.entity";

/** `kb_sources.url` 列宽 = 请求体上限。 */
const URL_MAX_LENGTH = 2048;
/** `kb_sources.title` / `kb_docs.title` 列宽。 */
const TITLE_MAX_LENGTH = 200;

/** `POST /kb-docs/ingest` 请求体。 */
export class IngestPageDto {
  @ApiProperty({
    maxLength: URL_MAX_LENGTH,
    description:
      "要导入的网页地址。只允许 http/https；内网 / 回环 / 云元数据地址与带凭据的 URL 一律拒绝",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(URL_MAX_LENGTH)
  url: string;

  @ApiPropertyOptional({
    maxLength: TITLE_MAX_LENGTH,
    description: "显示标题；缺省取页面 <title>，再缺省取主机名 + 路径",
  })
  @IsOptional()
  @IsString()
  @MaxLength(TITLE_MAX_LENGTH)
  title?: string;
}

/** `GET /kb-docs/sources` 查询参数。 */
export class ListKbSourcesQueryDto {
  @ApiPropertyOptional({
    enum: [...KB_SOURCE_STATUSES],
    description: "按状态筛选（缺省返回全部）",
  })
  @IsOptional()
  @IsIn([...KB_SOURCE_STATUSES])
  status?: KbSourceStatus;
}

/** `DELETE /kb-docs/sources/:id` 查询参数。 */
export class DeleteKbSourceQueryDto {
  @ApiPropertyOptional({
    default: false,
    description:
      "true 时同时归档由该来源生成的文档（仅 ADMIN；默认只删来源行，文档保留）",
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === "true" || value === "1")
  @IsBoolean()
  purgeDoc?: boolean;
}

/** 网页来源视图（不含 contentHash 以外任何内部字段）。 */
export class KbSourceViewDto {
  @ApiProperty({ description: "来源 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "规范化后的 URL" })
  url: string;

  @ApiPropertyOptional({ nullable: true, description: "显示标题" })
  title: string | null;

  @ApiProperty({ enum: [...KB_SOURCE_STATUSES], description: "同步状态" })
  status: KbSourceStatus;

  @ApiPropertyOptional({
    nullable: true,
    description: "最近一次抓取时间（成功与失败都会写）",
  })
  lastFetchedAt: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "内容指纹（标题 + 正文的 sha256，64 hex）",
  })
  contentHash: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "生成的知识文档 id；未入库为 null",
  })
  docId: string | null;

  @ApiPropertyOptional({ nullable: true, description: "失败原因" })
  errorMessage: string | null;

  @ApiProperty({ description: "创建者用户 id" })
  createdByUserId: string;

  @ApiProperty({ description: "创建时间" })
  createdAt: Date;

  @ApiProperty({ description: "更新时间" })
  updatedAt: Date;
}

/** 来源列表信封。 */
export class KbSourceListDto {
  @ApiProperty({ type: [KbSourceViewDto] })
  items: KbSourceViewDto[];
}

/** 导入 / 重同步结果：来源行 + 文档 id + 内容是否变化。 */
export class KbIngestResultDto {
  @ApiProperty({ type: KbSourceViewDto })
  source: KbSourceViewDto;

  @ApiPropertyOptional({
    nullable: true,
    description: "生成或更新的知识文档 id",
  })
  docId: string | null;

  @ApiProperty({
    description:
      "内容是否发生了变化（false = hash 未变，只更新了 lastFetchedAt）",
  })
  changed: boolean;
}

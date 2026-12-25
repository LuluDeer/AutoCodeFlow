import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";

/** 单次最多显式引用多少步（挡掉「整条轨迹全搬」的请求）。 */
export const SESSION_REFERENCE_MAX_MESSAGE_SEQS = 200;

/**
 * POST /agent/session-references 的请求体。
 *
 * `messageSeqs` 只做「是数组 / 长度上限」的形状校验：**逐项合法性由
 * service 判**（非正整数、源会话里不存在的 seq 一律 400 SESSION_REFERENCE_INVALID）。
 * 放在 service 里是为了让「无效 seq」与「自引用」「无正文」共用同一个错误码，
 * 调用方不必区分「管道 400」与「业务 400」两套文案。
 */
export class CreateSessionReferenceDto {
  @ApiProperty({ format: "uuid", description: "被注入的目标会话 id" })
  @IsUuidShape()
  toSessionId: string;

  @ApiProperty({ format: "uuid", description: "被引用的源会话 id" })
  @IsUuidShape()
  fromSessionId: string;

  @ApiPropertyOptional({
    type: [Number],
    description:
      "要引用的源会话步骤 seq（正整数，乱序/重复会被归一）；缺省 = 最近若干条",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SESSION_REFERENCE_MAX_MESSAGE_SEQS)
  messageSeqs?: number[];

  @ApiPropertyOptional({
    maxLength: 200,
    description: "可选展示标签（写在快照正文首行）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  label?: string;
}

/** GET /agent/session-references?toSessionId= 的查询参数。 */
export class ListSessionReferencesQueryDto {
  @ApiProperty({ format: "uuid", description: "目标会话 id" })
  @IsUuidShape()
  toSessionId: string;
}

/** 单条引用的返回体（含只读快照与注入用的引用块）。 */
export class SessionReferenceDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid", description: "被引用的源会话" })
  fromSessionId: string;

  @ApiProperty({ format: "uuid", description: "被注入的目标会话" })
  toSessionId: string;

  @ApiProperty({ type: [Number], description: "引用的源步骤 seq（升序去重）" })
  messageSeqs: number[];

  @ApiProperty({ description: "冻结的只读快照正文" })
  snapshotText: string;

  @ApiProperty({ description: "快照覆盖到源会话的哪一步" })
  capturedThroughSeq: number;

  @ApiProperty({ description: "快照是否被上限裁剪过" })
  truncated: boolean;

  @ApiProperty({ nullable: true })
  createdBy: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ description: "注入目标会话时使用的固定引用块" })
  block: string;
}

/** DELETE /agent/session-references/:id 的返回体。 */
export class DeleteSessionReferenceDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ description: "删除成功标记（恒为 true）" })
  deleted: true;
}

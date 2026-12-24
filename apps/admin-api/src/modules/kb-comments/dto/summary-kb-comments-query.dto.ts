import { IsNotEmpty, IsString } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";

/** `GET /kb-comments/summary` 查询参数：docId 必填。 */
export class KbCommentSummaryQueryDto {
  @ApiProperty({ format: "uuid", description: "知识库文档 id" })
  @IsString()
  @IsNotEmpty()
  @IsUuidShape()
  docId: string;
}

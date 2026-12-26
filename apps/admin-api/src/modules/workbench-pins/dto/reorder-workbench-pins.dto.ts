import { ApiProperty } from "@nestjs/swagger";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString } from "class-validator";

/** 批量重排请求体：按 `ids` 顺序落 `sortOrder`。 */
export class ReorderWorkbenchPinsDto {
  @ApiProperty({ type: [String], minItems: 1, maxItems: 30, uniqueItems: true })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @IsString({ each: true })
  ids: string[];
}

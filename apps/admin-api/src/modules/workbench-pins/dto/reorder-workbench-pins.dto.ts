import { ArrayMaxSize, ArrayMinSize, IsArray, IsString } from "class-validator";

/** 批量重排请求体：按 `ids` 顺序落 `sortOrder`。 */
export class ReorderWorkbenchPinsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @IsString({ each: true })
  ids: string[];
}

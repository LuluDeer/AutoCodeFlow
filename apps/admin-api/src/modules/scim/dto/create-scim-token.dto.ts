import { IsString, Length } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

/** 创建 SCIM Bearer 令牌（明文仅在创建响应返回一次）。 */
export class CreateScimTokenDto {
  @ApiProperty({ description: "SCIM 令牌名称（用于界面辨认）", maxLength: 120 })
  @IsString()
  @Length(1, 120)
  name: string;
}

import { ApiProperty } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsNotEmpty, IsString, MaxLength } from "class-validator";

/** PATCH /agent/session-title/:sessionId 的请求体。 */
export class SetSessionTitleDto {
  @ApiProperty({
    description: "新的会话标题，去除首尾空白后 1 到 255 个字",
    maxLength: 255,
  })
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;
}

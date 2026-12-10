import { ApiProperty } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from "class-validator";

/** 批量导入的单行（契约 §2.1 A-1）。 */
export class ImportUserRowDto {
  @ApiProperty({ example: "zhang_san", minLength: 3, maxLength: 128 })
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(128)
  username: string;

  @ApiProperty({ example: "zhang_san@example.com" })
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsEmail()
  email: string;
}

/** `POST /api/users/import` 请求体：1..50 行。 */
export class ImportUsersDto {
  @ApiProperty({ type: [ImportUserRowDto], minItems: 1, maxItems: 50 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ImportUserRowDto)
  users: ImportUserRowDto[];
}

/** 导入成功后的单行结果（initialPassword 仅本响应一次性返回）。 */
export class ImportedUserDto {
  @ApiProperty({ example: 42 })
  id: number;

  @ApiProperty({ example: "zhang_san" })
  username: string;

  @ApiProperty({ example: "zhang_san@example.com" })
  email: string;

  @ApiProperty({ example: "Ab3!xY9zQ7mN2pLk" })
  initialPassword: string;
}

export class ImportUsersResponseDto {
  @ApiProperty({ example: 2 })
  count: number;

  @ApiProperty({ type: [ImportedUserDto] })
  users: ImportedUserDto[];
}

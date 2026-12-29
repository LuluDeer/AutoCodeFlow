import {
  IsIn,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
} from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

import {
  CLOSURE_KINDS,
  CLOSURE_SUBJECT_TYPES,
  type ClosureKind,
  type ClosureSubjectType,
} from "../closure-checkpoint";

/** 启动一次受控数据导出/销毁（`POST /api/retention/closures`，仅 ADMIN）。 */
export class StartClosureDto {
  @ApiProperty({
    enum: [...CLOSURE_KINDS],
    description:
      "操作类型：export 导出快照计数；delete 受控销毁（保留固定账本项）",
  })
  @IsIn([...CLOSURE_KINDS])
  kind: ClosureKind;

  @ApiProperty({
    enum: [...CLOSURE_SUBJECT_TYPES],
    description: "主体类型：user（数字 id）/ employee（uuid）/ task（uuid）",
  })
  @IsIn([...CLOSURE_SUBJECT_TYPES])
  subjectType: ClosureSubjectType;

  @ApiProperty({
    maxLength: 128,
    description: "主体标识（user 为数字 id，employee/task 为 uuid）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  @Matches(/\S/, { message: "subjectKey must not be blank" })
  subjectKey: string;

  @ApiProperty({
    maxLength: 128,
    description:
      "调用方幂等键：相同键 + 相同内容返回同一操作；相同键 + 不同内容拒绝（400）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  @Matches(/\S/, { message: "idempotencyKey must not be blank" })
  idempotencyKey: string;
}

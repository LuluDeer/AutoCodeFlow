import {
  IsIn,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
} from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

import {
  LEGAL_HOLD_SUBJECT_TYPES,
  type LegalHoldSubjectType,
} from "../entities/legal-hold.entity";

/** 新建法律保留单（`POST /api/retention/holds`，仅 ADMIN）。 */
export class CreateLegalHoldDto {
  @ApiProperty({
    enum: [...LEGAL_HOLD_SUBJECT_TYPES],
    description: "保全主体类型：data_class 整类冻结，其余按行匹配",
  })
  @IsIn([...LEGAL_HOLD_SUBJECT_TYPES])
  subjectType: LegalHoldSubjectType;

  @ApiProperty({
    maxLength: 128,
    description: "主体标识（dataClass / userId / taskId / employeeId）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  @Matches(/\S/, { message: "subjectId must not be blank" })
  subjectId: string;

  @ApiProperty({ description: "保全事由（留痕，不对外展示数据正文）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  @Matches(/\S/, { message: "reason must not be blank" })
  reason: string;
}

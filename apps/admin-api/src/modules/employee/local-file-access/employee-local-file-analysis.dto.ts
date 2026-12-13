import { ApiProperty } from "@nestjs/swagger";
import { IsString, Length, Matches } from "class-validator";
import { EmployeeLocalFileNodeDto } from "./employee-local-file-access.dto";

export const EMPLOYEE_LOCAL_FILE_MAX_BYTES = 16 * 1024;
export const EMPLOYEE_LOCAL_FILE_QUESTION_MAX = 4_000;
export const EMPLOYEE_LOCAL_FILE_ANSWER_MAX = 8_000;

export class EmployeeLocalFileAnswerDto extends EmployeeLocalFileNodeDto {
  @ApiProperty({ minLength: 1, maxLength: EMPLOYEE_LOCAL_FILE_QUESTION_MAX })
  @IsString()
  @Length(1, EMPLOYEE_LOCAL_FILE_QUESTION_MAX)
  @Matches(/\S/)
  question: string;

  @ApiProperty({ minLength: 1, maxLength: EMPLOYEE_LOCAL_FILE_MAX_BYTES })
  @IsString()
  @Length(1, EMPLOYEE_LOCAL_FILE_MAX_BYTES)
  text: string;
}

export class EmployeeLocalFileAnswerResponseDto {
  @ApiProperty({ maxLength: EMPLOYEE_LOCAL_FILE_ANSWER_MAX })
  answer: string;
}

import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  WORKBENCH_PIN_TARGET_TYPES,
  type WorkbenchPinTargetType,
} from "../entities/workbench-pin.entity";

/** 新增置顶快捷入口请求体。 */
export class CreateWorkbenchPinDto {
  @IsIn([...WORKBENCH_PIN_TARGET_TYPES])
  @ApiProperty({ enum: [...WORKBENCH_PIN_TARGET_TYPES] })
  targetType: WorkbenchPinTargetType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  @ApiProperty()
  targetRef: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  @ApiPropertyOptional({ nullable: true })
  title?: string;
}

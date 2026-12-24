import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type { WorkbenchPinTargetType } from "../entities/workbench-pin.entity";

/** 置顶快捷入口视图对象。 */
export class WorkbenchPinViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  userId: number;

  @ApiProperty()
  targetType: WorkbenchPinTargetType;

  @ApiProperty()
  targetRef: string;

  @ApiPropertyOptional({ nullable: true })
  title: string | null;

  @ApiProperty()
  sortOrder: number;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 置顶快捷入口列表信封。 */
export class WorkbenchPinListDto {
  @ApiProperty({ type: [WorkbenchPinViewDto] })
  items: WorkbenchPinViewDto[];
}

/** 批量重排结果信封（返回重排后的当前用户列表）。 */
export class WorkbenchPinOrderResultDto {
  @ApiProperty({ type: [WorkbenchPinViewDto] })
  items: WorkbenchPinViewDto[];
}

import { ApiProperty } from "@nestjs/swagger";

/**
 * 员工收藏写回执（R353 §2.1 A-2）。
 *
 * PUT / DELETE 两个端点同形：`favorite` 表示本次操作后的状态（PUT 恒 true、
 * DELETE 恒 false）。重复调用幂等，回执不因是否实际写入而变化。
 */
export class EmployeeFavoriteResponseDto {
  @ApiProperty({ description: "员工 ID（uuid）" })
  employeeId: string;

  @ApiProperty({ description: "操作后的收藏状态：true=已收藏 / false=未收藏" })
  favorite: boolean;
}

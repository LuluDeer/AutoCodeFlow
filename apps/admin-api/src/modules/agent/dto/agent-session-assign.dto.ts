import { ApiProperty } from "@nestjs/swagger";
import { IsInt, Min, ValidateIf } from "class-validator";

/** Wave 41（r77 B-1/B-3）：POST /agent/sessions/:id/assign 请求体。 */
export class AssignAgentSessionDto {
  @ApiProperty({
    nullable: true,
    type: Number,
    description:
      "交接接收人用户编号（正整数，须为已启用用户）；传 null 清空交接接收人",
  })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  assignedToUserId: number | null;
}

/** Wave 41（r77 B-1/B-3）：POST /agent/sessions/:id/assign 响应体。 */
export class AssignAgentSessionResponseDto {
  @ApiProperty({ format: "uuid", description: "会话编号" })
  id: string;

  @ApiProperty({
    nullable: true,
    type: Number,
    description: "更新后的交接接收人用户编号；null = 未交接",
  })
  assignedToUserId: number | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    description: "更新前的交接接收人用户编号；null = 原未交接",
  })
  previousAssignedToUserId: number | null;
}

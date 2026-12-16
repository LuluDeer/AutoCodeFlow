import { ApiProperty } from "@nestjs/swagger";

/** 成本事件只追加日志的响应行（POST budget-reserve / budget-settle）。 */
export class EmployeeCostEventDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: ["work_item", "run"] })
  scope: string;

  @ApiProperty({ format: "uuid" })
  scopeId: string;

  @ApiProperty({ format: "uuid", nullable: true, type: String })
  workItemId: string | null;

  @ApiProperty({ type: Number, description: "本次变动额度（RU）" })
  amountRu: number;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: string;
}

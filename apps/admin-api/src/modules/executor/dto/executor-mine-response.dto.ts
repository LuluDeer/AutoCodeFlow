import { ApiProperty } from "@nestjs/swagger";
import { ExecutorResponseDto } from "./executor-response.dto";
import { ExecutorUserBindingMineDto } from "./executor-binding-shared.dto";

/** GET /executors/mine row: executor fields plus name/source/binding. */
export class ExecutorMineResponseDto extends ExecutorResponseDto {
  @ApiProperty()
  name: string;

  @ApiProperty({ enum: ["login", "direct"] })
  source: "login" | "direct";

  @ApiProperty({ type: ExecutorUserBindingMineDto })
  binding: ExecutorUserBindingMineDto;
}

import { IsIn, IsOptional } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  PERSONAL_AUTOMATION_RUN_STATUSES,
  type PersonalAutomationRunStatus,
} from "../entities/personal-automation-run.entity";

/**
 * `GET /personal-automations/runs` 与 `GET /personal-automations/:id/runs`
 * 的运行记录查询参数（分页 + 可选状态过滤）。
 */
export class ListPersonalAutomationRunsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: [...PERSONAL_AUTOMATION_RUN_STATUSES] })
  @IsOptional()
  @IsIn([...PERSONAL_AUTOMATION_RUN_STATUSES])
  status?: PersonalAutomationRunStatus;
}

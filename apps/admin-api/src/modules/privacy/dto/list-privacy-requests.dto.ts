import { IsIn, IsOptional } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  PRIVACY_REQUEST_STATUSES,
  PRIVACY_REQUEST_TYPES,
  type PrivacyRequestStatus,
  type PrivacyRequestType,
} from "../entities/privacy-request.entity";

/**
 * 隐私请求列表查询（分页 + 状态 / 类型过滤）。
 *
 * 只继承 `PageQueryDto`（page / pageSize），不带任务域遗留过滤字段（API-07）。
 */
export class ListPrivacyRequestsQueryDto extends PageQueryDto {
  @IsOptional()
  @IsIn([...PRIVACY_REQUEST_STATUSES])
  @ApiPropertyOptional({ enum: [...PRIVACY_REQUEST_STATUSES] })
  status?: PrivacyRequestStatus;

  @IsOptional()
  @IsIn([...PRIVACY_REQUEST_TYPES])
  @ApiPropertyOptional({ enum: [...PRIVACY_REQUEST_TYPES] })
  type?: PrivacyRequestType;
}

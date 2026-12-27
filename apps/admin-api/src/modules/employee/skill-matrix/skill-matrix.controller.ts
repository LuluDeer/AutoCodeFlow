import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  HandoverPlanRequestDto,
  HandoverPlanResponseDto,
  SkillMatrixQueryDto,
  SkillMatrixResponseDto,
} from "./dto/skill-matrix.dto";
import { EmployeeSkillMatrixService } from "./skill-matrix.service";

/**
 * Digital Employee Capability Matrix, SPOF Overlap Analyzer & Safe Handover Planner Controller.
 *
 * Routes (under global `/api` prefix):
 * - `GET  /api/employees/skill-matrix` (ADMIN sees full fleet; USER scoped to active `employee_grant`)
 * - `POST /api/employees/skill-matrix/:employeeId/handover-plan` (ADMIN-only, HTTP 200 dry-run)
 *
 * Authz hygiene: `@UseGuards(JwtAuthGuard)` + `@Roles(...)` (no `@WriteGuard` coexistence).
 * Routing priority: `EmployeeSkillMatrixModule` MUST be imported BEFORE `EmployeeModule`
 * in `AppModule` so static `GET /employees/skill-matrix` precedes parameterized `GET /employees/:id`.
 */
@ApiTags("EmployeeSkillMatrix")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("employees/skill-matrix")
export class EmployeeSkillMatrixController {
  constructor(
    private readonly skillMatrixService: EmployeeSkillMatrixService,
  ) {}

  @Get()
  @ApiOperation({
    summary: "获取数字员工能力矩阵、单点故障（SPOF）、角色重叠与能力缺口分析",
    description:
      "只读聚合活跃数字员工、版本能力集、受控环境绑定（dev/staging/prod）、定时触发器、事件订阅与多员工编排节点槽位；" +
      "识别 bus factor = 1 单点故障、>=80% Jaccard 重叠合并候选项与零覆盖企业能力缺口。ADMIN 查看全编队，USER 仅查看持有有效授权的员工。",
  })
  @ApiOkResponse({
    type: SkillMatrixResponseDto,
    description: "能力矩阵与编队韧性治理报告",
  })
  @ApiBadRequestResponse({
    description:
      "查询参数不合法（如非法的 environment / projectId / overlapThresholdPct）",
  })
  @ApiUnauthorizedResponse({ description: "未登录或令牌无效" })
  getSkillMatrix(
    @Query() query: SkillMatrixQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<SkillMatrixResponseDto> {
    return this.skillMatrixService.getSkillMatrix(query ?? {}, user);
  }

  @Post(":employeeId/handover-plan")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "生成数字员工安全停用/归档交接干跑清单与接替候选评分（ADMIN，零副作用）",
    description:
      "针对指定数字员工盘点全部生效中的定时触发器、事件订阅、活跃编排槽位、受控环境绑定（零明文）与生效授权，" +
      "按能力覆盖重合度（0..100%）与运行环境匹配度为候补员工排序，并标注无合格接替者的硬阻断项（safeToPause / blockers）。",
  })
  @ApiParam({
    name: "employeeId",
    format: "uuid",
    description: "待评估停用或归档的数字员工 ID（UUID）",
  })
  @ApiOkResponse({
    type: HandoverPlanResponseDto,
    description: "干跑交接清单、接替候补排序与硬阻断评估结论",
  })
  @ApiBadRequestResponse({
    description: "employeeId 非合法 UUID 或请求体参数不合法",
  })
  @ApiUnauthorizedResponse({ description: "未登录或令牌无效" })
  @ApiForbiddenResponse({
    description: "仅管理员（ADMIN）可执行安全交接计划推演",
  })
  @ApiNotFoundResponse({ description: "EMPLOYEE_NOT_FOUND：数字员工不存在" })
  buildHandoverPlan(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() dto: HandoverPlanRequestDto,
  ): Promise<HandoverPlanResponseDto> {
    return this.skillMatrixService.getHandoverPlan(employeeId, dto ?? {});
  }
}

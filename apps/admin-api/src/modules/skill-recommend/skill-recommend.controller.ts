import {
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { UserRole } from "../users/entities/user.entity";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { PageQueryDto } from "../../common/dto/pagination.dto";
import { SkillRecommendService } from "./skill-recommend.service";
import {
  CheckUpgradesResultDto,
  RecommendationListDto,
  UpgradeItemDto,
} from "./dto/skill-recommend.dto";

/**
 * 团队技能推荐 / 升级提醒——`/skill-recommend`。
 *
 * 全部端点只认 JWT 当前用户（`user.id`）；推荐与可升级列表均按当前用户归属过滤。
 */
@ApiTags("SkillRecommend")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("skill-recommend")
export class SkillRecommendController {
  constructor(private readonly service: SkillRecommendService) {}

  @Get("recommendations")
  @ApiOperation({
    summary: "团队技能推荐（同项目成员的高评分 / 高收藏 / 在装技能）",
  })
  @ApiOkResponse({ type: Object })
  async recommendations(
    @CurrentUser() user: AuthUser,
    @Query() query: PageQueryDto,
  ): Promise<RecommendationListDto> {
    return this.service.listRecommendations(
      user.id,
      query.page,
      query.pageSize,
    );
  }

  @Get("upgrades")
  @ApiOperation({ summary: "我已安装但有新版本的技能列表" })
  @ApiOkResponse({ type: [Object] })
  async upgrades(@CurrentUser() user: AuthUser): Promise<UpgradeItemDto[]> {
    return this.service.listUpgradeable(user.id);
  }

  @Post("upgrades/check")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({ summary: "立即检查并向有新版本的订阅者投递升级提醒（去重）" })
  @ApiOkResponse({ type: Object })
  async checkUpgrades(
    @CurrentUser() _user: AuthUser,
  ): Promise<CheckUpgradesResultDto> {
    return this.service.checkAndNotifyUpgrades();
  }
}

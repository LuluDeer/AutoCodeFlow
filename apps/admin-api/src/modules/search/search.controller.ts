import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { SearchService } from "./search.service";
import { SearchQueryDto, SearchSuggestQueryDto } from "./dto/search-query.dto";
import {
  SearchResultDto,
  SearchSuggestResultDto,
} from "./dto/search-result.dto";

/**
 * W6-5 全局搜索 —— `/api/search`。
 *
 * 两个端点都是**读面**：登录即可（@UseGuards(JwtAuthGuard)），不挂 @Roles——搜索
 * 是全员入口；越权收窄发生在服务层（ADMIN 全量，非 ADMIN 按各域归属 / 发布态 /
 * 可见性过滤），调用方无法通过参数越过。
 *
 * 参数语义（校验失败走本域稳定错误码，见 catalog/search-codes.ts）：
 *  - `q` trim 后至少 2 字符，否则 400 SEARCH_QUERY_TOO_SHORT——空 q 全表扫既无
 *    意义又昂贵，且"还没输入完"与"确实没命中"在 UI 上无法区分；
 *  - `types` 只接受白名单，未知值 400 SEARCH_INVALID_TYPE（不静默忽略）；
 *  - `limit` 非法值回落缺省并夹到 [1,50]，不报错。
 */
@ApiTags("Search")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("search")
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get()
  @ApiOperation({
    summary: "全局搜索（任务 / SOP / 员工 / 知识库 / 会话 / 技能 / 项目）",
    description:
      "按类型分组返回，组内按 updatedAt 倒序，每组至多 limit 条；truncated 表示是否有分组被截断。",
  })
  @ApiOkResponse({ type: SearchResultDto })
  find(
    @CurrentUser() user: AuthUser,
    @Query() dto: SearchQueryDto,
  ): Promise<SearchResultDto> {
    return this.search.search(user, dto);
  }

  @Get("suggest")
  @ApiOperation({
    summary: "轻量标题建议（只查任务 / SOP / 员工 / 知识库）",
    description: "供顶栏输入框下拉使用：扁平条目，只带标题与目标路径。",
  })
  @ApiOkResponse({ type: SearchSuggestResultDto })
  suggest(
    @CurrentUser() user: AuthUser,
    @Query() dto: SearchSuggestQueryDto,
  ): Promise<SearchSuggestResultDto> {
    return this.search.suggest(user, dto);
  }
}

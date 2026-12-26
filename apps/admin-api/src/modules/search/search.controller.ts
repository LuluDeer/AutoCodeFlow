import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type {
  AuthUser,
  RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { FacetedSearchService } from "./faceted-search.service";
import { SearchService } from "./search.service";
import {
  FacetedSearchQueryDto,
  FacetedSearchResponseDto,
  SearchFacetsCatalogResponseDto,
} from "./dto/faceted-search.dto";
import { SearchQueryDto, SearchSuggestQueryDto } from "./dto/search-query.dto";
import {
  SearchResultDto,
  SearchSuggestResultDto,
} from "./dto/search-result.dto";

/**
 * W6-5 全局搜索与企业级分面搜索 —— `/api/search`。
 *
 * 所有端点都是**读面**：登录即可（@UseGuards(JwtAuthGuard)），不挂 @Roles——搜索
 * 是全员入口；越权收窄发生在服务层（ADMIN 全量，非 ADMIN 按各域归属 / 发布态 /
 * 可见性 / 项目角色过滤），调用方无法通过参数越过。
 *
 * 参数语义（校验失败走本域稳定错误码，见 catalog/search-codes.ts）：
 *  - `GET /search` & `GET /search/suggest`：`q` trim 后至少 2 字符，否则 400
 *    SEARCH_QUERY_TOO_SHORT；`types` 未知值 400 SEARCH_INVALID_TYPE；
 *  - `GET /search/faceted`：支持内联分面（`kind:` / `after:` / `before:` /
 *    `status:` / `tag:` / `emp:` / `in:`）与自由文本，单源故障降级写入 `degradedKinds`；
 *  - `GET /search/facets`：返回内联分面语法提示目录，供命令面板与搜索框自动补全。
 */
@ApiTags("Search")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("search")
export class SearchController {
  constructor(
    private readonly search: SearchService,
    private readonly facetedSearch: FacetedSearchService,
  ) {}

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

  @Get("faceted")
  @ApiOperation({
    summary:
      "企业级统一分面搜索（会话 / 知识库 / SOP / 任务 / 数字员工 / 产物）",
    description:
      "支持内联分面语法（kind:/after:/before:/status:/tag:/emp:/in:）与自由文本跨源相关性排序，严格按调用方 RBAC / 属主 / 项目隔离，单源异常安全降级。",
  })
  @ApiOkResponse({ type: FacetedSearchResponseDto })
  faceted(
    @CurrentUser() user: RequestUser,
    @Query() dto: FacetedSearchQueryDto,
  ): Promise<FacetedSearchResponseDto> {
    return this.facetedSearch.search(user, dto);
  }

  @Get("facets")
  @ApiOperation({
    summary: "获取分面搜索语法目录（自动补全提示）",
    description: "返回所有受支持的内联分面 token、标签、示例与说明。",
  })
  @ApiOkResponse({ type: SearchFacetsCatalogResponseDto })
  facets(): SearchFacetsCatalogResponseDto {
    return this.facetedSearch.getFacetCatalog();
  }
}

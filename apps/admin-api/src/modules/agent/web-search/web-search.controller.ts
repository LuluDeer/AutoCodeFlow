import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import type { Request } from "express";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  TestWebSearchDto,
  UpdateWebSearchConfigDto,
  WebSearchConfigResponseDto,
  WebSearchTestResponseDto,
} from "./dto/web-search.dto";
import { WebSearchService } from "./web-search.service";

/**
 * W44-13（r78 G9）：企业受控 Web 检索配置与连通性试跑管理面。
 *
 * 鉴权说明：
 *  - 全控制器挂载 `@UseGuards(JwtAuthGuard)` + class 级 `@Roles(UserRole.ADMIN)`，
 *    覆盖全部读/写端点（`GET /config`、`PUT /config`、`POST /test`）。
 *  - 遵循仓库 `write-guard-coverage.spec.ts` 与 `route-authz-matrix.spec.ts`
 *    的「`@Roles` 与 `@WriteGuard` 不共存」静态守卫约束：管理员角色门控路由
 *    仅声明 `@Roles(UserRole.ADMIN)`，不再叠加 `@WriteGuard`。
 */
@ApiTags("Agent Web Search")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("agent/web-search")
export class WebSearchController {
  constructor(private readonly webSearch: WebSearchService) {}

  @Get("config")
  @ApiOperation({
    summary: "读取企业受控 Web 检索配置（API Key 掩码脱敏）",
  })
  @ApiOkResponse({
    description: "脱敏后的 Web 检索配置",
    type: WebSearchConfigResponseDto,
  })
  getConfig(): Promise<WebSearchConfigResponseDto> {
    return this.webSearch.getConfig();
  }

  @Put("config")
  @ApiOperation({
    summary:
      "更新企业受控 Web 检索配置（支持内网 SearXNG / Tavily / Brave / Bing / Custom JSON 与域名白黑名单）",
  })
  @ApiOkResponse({
    description: "保存并脱敏后的最新配置",
    type: WebSearchConfigResponseDto,
  })
  @ApiBadRequestResponse({
    description: "端点未通过 SSRF 出站校验、必填项缺失或域名规则非法",
  })
  updateConfig(
    @Body() dto: UpdateWebSearchConfigDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<WebSearchConfigResponseDto> {
    return this.webSearch.updateConfig(dto, {
      userId: user?.id,
      username: user?.username,
      ipAddress: req?.ip,
    });
  }

  @Post("test")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "实时试跑企业受控 Web 检索并返回结果与耗时（验证检索源连通性）",
  })
  @ApiOkResponse({
    description: "试跑检索结果（含 ok、latencyMs 与标准化来源引用）",
    type: WebSearchTestResponseDto,
  })
  testSearch(@Body() dto: TestWebSearchDto): Promise<WebSearchTestResponseDto> {
    return this.webSearch.testSearch(dto);
  }
}

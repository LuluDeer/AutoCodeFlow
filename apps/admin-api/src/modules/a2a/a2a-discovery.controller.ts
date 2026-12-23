import { Controller, Get } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { Public } from "../../common/decorators/public.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { A2aCardService } from "./a2a-card.service";
import { A2aDiscoveryCardDto } from "./dto/a2a-task.dto";

/**
 * A2A 发现面（R38 · P0-3）：组织级 Agent Card。
 *
 * ## 为什么完全公开
 *
 * 外部集成的第一步是「这家支持什么协议、从哪进、怎么鉴权」。这一屏不含任何
 * 租户数据、员工数据或内部路由——它是常量（`A2aCardService.discoveryCard`）
 * 的序列化，因此公开它不会泄漏任何东西，却能省掉集成方读 OpenAPI + 猜路径的成本
 * （§5.1「外部要靠猜会让集成方成本翻倍」）。**员工级**能力卡仍然要鉴权
 * （`GET /api/a2a/agents/:employeeId/card`）。
 *
 * ## 两个路径，同一 payload
 *
 * · `/api/.well-known/agent-card.json` —— 全局前缀是 `api`，故实际路径带前缀；
 * · `/api/a2a/agent-card.json` —— 显式别名，避免依赖「well-known 在 api 下」这种
 *   非标准位置被集成方忽略。
 * 若要让卡片出现在源站根路径 `/.well-known/agent-card.json`，需在 `main.ts` 的
 * `setGlobalPrefix` 里加 exclude —— 那是共享文件，由 lead 统一改。
 */
@ApiTags("A2A")
@Controller()
export class A2aDiscoveryController {
  constructor(private readonly cards: A2aCardService) {}

  @Public()
  @WriteGuard("a2a-discovery", {
    scope: "public",
    reason:
      "对外的协议发现卡：只含协议版本/端点/认证方案/状态词表的常量内容，无租户与员工数据，外部集成必须先无凭据取到",
  })
  @Get(".well-known/agent-card.json")
  @ApiOperation({ summary: "A2A Agent Card（标准发现端点，无鉴权）" })
  @ApiOkResponse({ type: A2aDiscoveryCardDto })
  discovery(): A2aDiscoveryCardDto {
    return this.cards.discoveryCard();
  }

  @Public()
  @WriteGuard("a2a-discovery", {
    scope: "public",
    reason:
      "与 .well-known/agent-card.json 同一 payload 的显式别名（全局前缀 api 下更直观的路径）",
  })
  @Get("a2a/agent-card.json")
  @ApiOperation({ summary: "A2A Agent Card（别名路径，无鉴权）" })
  @ApiOkResponse({ type: A2aDiscoveryCardDto })
  cardAlias(): A2aDiscoveryCardDto {
    return this.cards.discoveryCard();
  }
}

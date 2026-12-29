import { Body, Controller, Get, Post, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { BuiltinAppBindingService } from "./builtin-app-binding.service";
import {
  BuiltinAppBindingListDto,
  BuiltinAppBindingReceiptDto,
  BuiltinAppManifestDto,
} from "./dto/builtin-app.dto";

/**
 * Wave 60（R16 净室借鉴）：内置 App 清单与绑定控制面（`/builtin-apps`）。
 *
 *  - `GET /manifest`：只读内置清单（origin=builtin、id 不可变、不可卸载）；
 *  - `GET /bindings`：当前用户每个内置 App 的最新生效绑定（含 revision）；
 *  - `POST /bindings`：绑定自己的员工会话 + 逐项能力授权。请求体严格白名单校验，
 *    结果始终以四态回执返回（applied | conflict | missing | invalid），
 *    `operationId` 幂等 + `revision` 乐观并发。
 *
 * 授权口径：JWT 登录即可（无跨用户资源概念——会话归属在服务层经
 * PersonalAutomationEmployeeSessionService 断言，越权与不存在同形 `missing`）。
 */
@ApiTags("Builtin Apps")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("builtin-apps")
export class BuiltinAppBindingController {
  constructor(private readonly bindings: BuiltinAppBindingService) {}

  @Get("manifest")
  @ApiOperation({
    summary: "内置 App 清单（宿主可信、id 不可变、不可卸载）",
    description:
      "清单随宿主版本发布，只暴露公开能力 id；不返回任何内部实现或密钥。",
  })
  @ApiOkResponse({ type: BuiltinAppManifestDto })
  manifest(): BuiltinAppManifestDto {
    return this.bindings.getManifest();
  }

  @Get("bindings")
  @ApiOperation({
    summary:
      "列出当前用户的内置 App 绑定（每个 appId 取最新 applied revision）",
    description: "只返回当前 JWT 用户自己的绑定，不接受调用方传入的用户标识。",
  })
  @ApiOkResponse({ type: BuiltinAppBindingListDto })
  listBindings(
    @CurrentUser() user: AuthUser,
  ): Promise<BuiltinAppBindingListDto> {
    return this.bindings.listBindings(user);
  }

  @Post("bindings")
  @WriteGuard("builtin-apps", { scope: "authenticated" })
  @ApiOperation({
    summary:
      "绑定内置 App 到自己的员工会话（operationId 幂等 + revision 乐观并发）",
    description:
      "请求体只接受 operationId / revision / appId / sessionId / capabilities 五个字段；夹带 owner/agent/session/chat 等未声明字段回 invalid。回执四态：applied / conflict（回吐 currentRevision）/ missing（会话不存在或越权）/ invalid。",
  })
  @ApiOkResponse({ type: BuiltinAppBindingReceiptDto })
  bind(
    @CurrentUser() user: AuthUser,
    @Body() body: Record<string, unknown>,
  ): Promise<BuiltinAppBindingReceiptDto> {
    return this.bindings.applyBinding(user, body);
  }
}

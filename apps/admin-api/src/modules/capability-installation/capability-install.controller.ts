import { Body, Controller, HttpCode, Param, Post } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { InstallCapabilityDto } from "./dto/install-capability.dto";
import { CapabilityInstallationViewDto } from "./dto/installation-view.dto";
import { CapabilityInstallationService } from "./capability-installation.service";
import { actorOfRequest } from "./install-scope";

/**
 * R38 / P0-4：安装入口——挂在 `/capabilities` 前缀下（`POST /capabilities/:key/install`）。
 *
 * 单独一个 controller 文件而不是塞进 `CapabilityController`：注册表控制器是 ADMIN 治理面
 * （建/改/删/移交），安装是**任何登录主体**的自助动作，两者的授权形态与读者完全不同。
 * 同前缀不冲突：`:key/install` 是静态尾段，与既有 `GET :key` / `GET :key/dump` 不重叠。
 *
 * `@WriteGuard(... { scope: "authenticated" })`：写的是「属于我/我能访问的作用域」这一行，
 * 作用域可达性由 service 判定（项目成员 / 员工归属），故这里如实登记为 authenticated
 * ——与 `capability-activation.record` 同一姿态（那里也是 service 内做归属判定）。
 */
@ApiTags("Capabilities")
@ApiBearerAuth("JWT")
@Controller("capabilities")
export class CapabilityInstallController {
  constructor(private readonly svc: CapabilityInstallationService) {}

  @Post(":key/install")
  @WriteGuard("capability-installation", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "安装能力到我 / 我的项目 / 我的数字员工（同目标重复安装幂等）",
  })
  @ApiParam({ name: "key", description: "capability key（非 UUID）" })
  @ApiOkResponse({
    type: CapabilityInstallationViewDto,
    description:
      "安装行（含版本快照、内容指纹快照与是否有更新的服务端判定）；重复安装返回既有行，不产生第二行",
  })
  @ApiResponse({
    status: 404,
    description: "能力不存在/不可见，或安装目标不存在/无权安装",
  })
  @ApiResponse({
    status: 409,
    description: "要求安装的版本不可安装（只能装当前版本）",
  })
  install(
    @Param("key") key: string,
    @Body() dto: InstallCapabilityDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<CapabilityInstallationViewDto> {
    const actor = actorOfRequest(user);
    if (!actor) throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    return this.svc.install(key, dto, actor);
  }
}

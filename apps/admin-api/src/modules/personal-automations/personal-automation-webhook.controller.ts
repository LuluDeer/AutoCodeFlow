import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
} from "@nestjs/common";
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";

import { Public } from "../../common/decorators/public.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { WEBHOOK_THROTTLE } from "../../config/throttle-profiles";
import { PersonalAutomationDispatchResultDto } from "./dto/personal-automation-view.dto";
import { PERSONAL_AUTOMATION_WEBHOOK_MAX_PAYLOAD_BYTES } from "./personal-automations.constants";
import { PersonalAutomationsService } from "./personal-automations.service";
import { PersonalAutomationWebhookError } from "./personal-automation-webhook.errors";
import {
  extractPersonalAutomationWebhookToken,
  isPersonalAutomationWebhookPayloadTooLarge,
} from "./personal-automation-webhook.util";

/**
 * Wave 42 Slice AUTO-1：个人自动化入站 Webhook 控制器。
 *
 * 公开机器面（`@Public()` + `@WriteGuard(scope: "public")`），路由为
 * `POST /api/personal-automations/webhooks/:automationId`。鉴权只认规则级令牌：
 * `Authorization: Bearer <token>` 或 `X-Webhook-Token: <token>`，服务层用
 * `crypto.timingSafeEqual` 与库内 sha256 哈希做恒定时间比对。
 *
 * 失败语义与任务 webhook 同范式：规则不存在 / 非 webhook 触发 / 已停用 /
 * 未生成令牌 / 令牌错误一律返回同一个 401，不泄露规则存在性。载荷按 64KB
 * 上限收口（Content-Length 与 UTF-8 JSON 实际字节数双重检查），超限 413。
 */
@ApiTags("Personal Automations")
@Controller("personal-automations/webhooks")
export class PersonalAutomationWebhookController {
  constructor(private readonly automations: PersonalAutomationsService) {}

  @Public()
  @WriteGuard("personal-automation-webhook", {
    scope: "public",
    reason:
      "个人自动化入站 Webhook：凭规则级 Bearer Token（sha256 哈希 timingSafeEqual 比对）触发的公开机器面（Wave 42 AUTO-1）",
  })
  @Throttle({ default: WEBHOOK_THROTTLE })
  @HttpCode(200)
  @Post(":automationId")
  @ApiOperation({
    summary: "入站 Webhook 触发个人自动化规则",
    description:
      "公开机器调用端点。需要 Authorization: Bearer <token> 或 X-Webhook-Token 请求头，" +
      "令牌通过 POST /api/personal-automations/:id/webhook-token/rotate 一次性获取。" +
      "请求体为 JSON（≤64KB），其字段会作为 `{{event.*}}` 变量供 run_employee 模板渲染；" +
      "触发同样经过规则级冷却与回环防护。",
  })
  @ApiParam({
    name: "automationId",
    description: "规则 UUID（triggerType=webhook）",
  })
  @ApiOkResponse({ type: PersonalAutomationDispatchResultDto })
  async receive(
    @Param("automationId", ParseUuidShapePipe) automationId: string,
    @Headers("authorization") authorization?: string,
    @Headers("x-webhook-token") headerToken?: string,
    @Headers("content-length") contentLength?: string,
    @Body() body?: unknown,
    @Req() req?: Request & { rawBody?: Buffer },
  ) {
    const declaredLength =
      typeof contentLength === "string" && contentLength.trim() !== ""
        ? Number(contentLength)
        : NaN;
    if (
      Number.isFinite(declaredLength) &&
      declaredLength > PERSONAL_AUTOMATION_WEBHOOK_MAX_PAYLOAD_BYTES
    ) {
      throw new PersonalAutomationWebhookError(
        "PERSONAL_AUTOMATION_WEBHOOK_PAYLOAD_TOO_LARGE",
        { limit: PERSONAL_AUTOMATION_WEBHOOK_MAX_PAYLOAD_BYTES },
      );
    }
    const rawSize = req?.rawBody?.length;
    if (
      typeof rawSize === "number" &&
      rawSize > PERSONAL_AUTOMATION_WEBHOOK_MAX_PAYLOAD_BYTES
    ) {
      throw new PersonalAutomationWebhookError(
        "PERSONAL_AUTOMATION_WEBHOOK_PAYLOAD_TOO_LARGE",
        { limit: PERSONAL_AUTOMATION_WEBHOOK_MAX_PAYLOAD_BYTES },
      );
    }
    if (isPersonalAutomationWebhookPayloadTooLarge(body)) {
      throw new PersonalAutomationWebhookError(
        "PERSONAL_AUTOMATION_WEBHOOK_PAYLOAD_TOO_LARGE",
        { limit: PERSONAL_AUTOMATION_WEBHOOK_MAX_PAYLOAD_BYTES },
      );
    }
    const token = extractPersonalAutomationWebhookToken(
      authorization,
      headerToken,
    );
    return this.automations.triggerWebhook(automationId, token ?? "", body);
  }
}

import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import axios from "axios";
import * as crypto from "crypto";

import { getEnvVar } from "../../config/env";
import {
  assertAndPinHttpUrl,
  pinnedAxiosConfig,
} from "../../common/utils/safe-http.util";
import { ChannelConfigStore } from "../notification/channel-config.store";
import { CARD_OUTBOUND_HOST_WHITELIST } from "./approval-im.card-payload";

/** 投递结果契约（与通知渠道 ChannelDeliveryStatus 对齐）。 */
export type CardDeliveryStatus = "sent" | "failed" | "blocked" | "skipped";

/** 渠道 → env 兜底 webhook 键名。 */
const WEBHOOK_ENV: Record<string, string> = {
  dingtalk: "DINGTALK_WEBHOOK",
  feishu: "FEISHU_WEBHOOK",
  webhook: "GENERAL_WEBHOOK",
};

/** 渠道 → env 兜底加签密钥键名（可选）。 */
const SECRET_ENV: Record<string, string> = {
  feishu: "FEISHU_SECRET",
};

/**
 * W3-5 交互卡片出站发送器。
 *
 * 与共享 `notification/` 渠道解耦：本类只发原生卡片 JSON，webhook 地址从
 * `ChannelConfigStore`（已保存配置优先）回落 env；出站经 safe-http SSRF 闸
 * （回环 / 私网 / 云元数据恒拒），并叠加自定义机器人域名白名单。
 * 失败 fail-open：返回状态串，不抛异常阻断卡片落库主链。
 */
@Injectable()
export class ImCardSender {
  private readonly logger = new Logger(ImCardSender.name);

  constructor(
    @Optional()
    private readonly store?: ChannelConfigStore | null,
    @Optional()
    private readonly configService?: ConfigService | null,
  ) {}

  /** 解析渠道 webhook：已保存配置优先，env 兜底。 */
  private resolveWebhook(channel: string): string {
    const saved = this.store?.get(channel);
    if (saved?.webhookUrl) return saved.webhookUrl;
    const envKey = WEBHOOK_ENV[channel];
    return (envKey ? getEnvVar(envKey) : undefined) ?? "";
  }

  private resolveSecret(channel: string): string {
    const saved = this.store?.get(channel);
    if (saved?.secret) return saved.secret;
    const envKey = SECRET_ENV[channel];
    return (envKey ? getEnvVar(envKey) : undefined) ?? "";
  }

  /** 发送原生卡片 JSON；返回逐渠道投递状态。 */
  async send(
    channel: string,
    payload: Record<string, unknown>,
  ): Promise<CardDeliveryStatus> {
    const url = this.resolveWebhook(channel);
    if (!url) return "skipped";

    let host: string;
    try {
      host = new URL(url).hostname;
    } catch {
      return "blocked";
    }
    if (!CARD_OUTBOUND_HOST_WHITELIST.includes(host)) {
      this.logger.warn(`[ImCardSender] host not whitelisted: ${host}`);
      return "blocked";
    }

    let pinned: Awaited<ReturnType<typeof assertAndPinHttpUrl>>;
    try {
      pinned = await assertAndPinHttpUrl(url);
    } catch (err: unknown) {
      this.logger.warn(
        `[ImCardSender] SSRF-blocked: ${err instanceof Error ? err.message : String(err)}`,
      );
      return "blocked";
    }

    const secret = this.resolveSecret(channel);
    const signed =
      channel === "feishu" ? this.buildFeishuSignature(secret) : undefined;

    try {
      await axios.post(
        url,
        { ...(signed ?? {}), ...payload },
        {
          timeout: 10_000,
          maxRedirects: 0,
          ...pinnedAxiosConfig(pinned),
        },
      );
      return "sent";
    } catch (err: unknown) {
      this.logger.error(
        `[ImCardSender] send failed (${channel}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return "failed";
    }
  }

  /** 飞书加签：`string_to_sign = "${timestamp}\n${secret}"`，HMAC key=string_to_sign、空消息体。 */
  private buildFeishuSignature(
    secret: string,
  ): { timestamp: string; sign: string } | undefined {
    if (!secret) return undefined;
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const hmac = crypto
      .createHmac("sha256", `${timestamp}\n${secret}`)
      .update("")
      .digest();
    return { timestamp, sign: hmac.toString("base64") };
  }
}

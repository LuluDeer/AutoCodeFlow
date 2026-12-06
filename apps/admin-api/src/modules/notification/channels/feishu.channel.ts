import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import axios from "axios";
import * as crypto from "crypto";
import {
  BaseChannel,
  // R150-A1（轴2）：失败原因分类（仅进日志，不改状态契约）
  classifyDeliveryFailure,
  ChannelConfigOverride,
  ChannelDeliveryStatus,
  NotificationPayload,
} from "./base.channel";
import {
  assertAndPinHttpUrl,
  PinnedHttpTarget,
  pinnedAxiosConfig,
} from "../../../common/utils/safe-http.util";
import { ChannelConfigStore } from "../channel-config.store";
import { redactUrlForLog } from "./log-safe-url.util";
// P3: 成功日志的 title 用户可控，进单行日志前净化控制字符。
import { sanitizeLogText } from "../../../common/utils/execution-summary.util";

/**
 * P2: 飞书 text 消息的纯文本转义。
 *
 * 飞书 text 消息支持 `<at user_id="all">所有人</at>` mention 语法（官方
 * 「文本消息的 @ 用法」）；告警 title/content 里若原样出现该标签，会被飞书
 * 解释成 @所有人/指定人，构成通知注入。出站前把尖括号转成 HTML 实体，
 * 标签即作为可见文本展示。控制字符剔除保留 \t \n \r（排版语义），其余
 * C0/DEL 一律删除——避免不可见字符污染群消息。
 */
function escapeFeishuText(input: string): string {
  return input
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

/**
 * NF-05: 飞书（Lark）自定义机器人渠道（open.feishu.cn 自定义机器人 webhook）。
 *
 * - payload 形态：text 消息 `{ msg_type: "text", content: { text } }`，
 *   text = title + 换行 + content（对齐 dingtalk/wecom 的"标题+正文"语义，
 *   飞书 text 消息不支持独立标题字段——故平铺拼接，slack 才有 blocks 面板）。
 * - 可选加签（secret 配置时启用）：飞书官方加签算法——
 *   `string_to_sign = "${timestamp}\n${secret}"`，sign =
 *   base64(HMAC-SHA256，KEY=string_to_sign，空消息体)。签名与 timestamp
 *   随 payload 一起发送（timestamp/sign 顶层字段），1 小时窗口内有效。
 *   secret 未配置时不加签（payload 不带 timestamp/sign 字段）——机器人
 *   侧未开启加签校验时两种形态均可送达。
 * - URL 保守声明为 https：飞书自定义机器人官方端点是 open.feishu.cn 的
 *   https 地址；assertSafeHttpUrl 同时做 scheme + SSRF 双校验。
 *   （SSRF 守卫面与 webhook/dingtalk/wecom/slack 渠道完全同源——
 *   assertSafeHttpUrl 首跳校验 + maxRedirects:0 拒绝改道。）
 */
@Injectable()
export class FeishuChannel extends BaseChannel {
  name = "feishu";
  private logger = new Logger(FeishuChannel.name);

  constructor(
    private config: ConfigService,
    private store: ChannelConfigStore,
  ) {
    super();
  }

  /**
   * 飞书加签：官方算法是「以 string_to_sign 本身作为 HMAC key、消息体为空」
   * （与常见 `HMAC(secret, msg)` 习惯相反，参照
   * https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot 侧
   * 示例实现）。secret 未配置返回 undefined——调用方省略这两个字段。
   */
  private buildSignature(
    secret: string,
  ): { timestamp: string; sign: string } | undefined {
    if (!secret) return undefined;
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const hmac = crypto
      .createHmac("sha256", `${timestamp}\n${secret}`)
      .update("") // 飞书官方约定：消息体为空，key=string_to_sign
      .digest();
    return { timestamp, sign: hmac.toString("base64") };
  }

  async send(
    p: NotificationPayload,
    configOverride?: ChannelConfigOverride,
  ): Promise<ChannelDeliveryStatus> {
    // R2: override merged over saved (override wins). Never publishes to
    // the global store — concurrent prod alerts can never see test data.
    // R150-A1（轴3）: 与 WebhookChannel 同款 enabled 闸。ChannelConfigStore 的
    // 契约头注写着「a disabled channel's config must not take effect」，管理台
    // 开关也确实 PATCH { enabled:false } 并 toast 成功——但此前全模块只有
    // webhook 一处读过 isEnabled，其余五个渠道无视开关继续用已保存配置投递：
    // 用户点「关闭此渠道」、界面报成功、告警照发。
    //
    // 只闸**已保存配置**这一层：env 兜底（SLACK_WEBHOOK 等）是部署态配置而不是
    // 管理台开关，一并闸掉会让"只配 env"的部署在启动瞬间静默失联
    // （loadFromEnv 把各渠道的 enabled 默认发布成 false）。
    // isEnabled 对"从未发布过开关"的 fixture 返回 true（`?? true`），既有
    // 直接 seed 配置的测试语义不变。
    const saved = this.store.isEnabled("feishu")
      ? (this.store.get("feishu") ?? {})
      : {};
    const override = configOverride ?? {};
    const url =
      override.webhookUrl ||
      saved.webhookUrl ||
      this.config.get<string>("notification.feishuWebhook");
    if (!url) return "skipped";

    // F-3: SSRF chokepoint (NOTIF-001) + DNS pinning (SEC-NEW): rewrite the
    // target to the validated IP so a rebinding host can't swap the address
    // between validation and connection. Fail-open like WebhookChannel /
    // dingtalk / wecom / slack. V2: report the block instead of swallowing.
    let pinned: PinnedHttpTarget;
    try {
      pinned = await assertAndPinHttpUrl(url, {
        allowPrivateNetwork:
          this.config.get<boolean>("notification.allowPrivateNetwork") === true,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `[Feishu] SSRF-blocked URL ${redactUrlForLog(url)}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return "blocked";
    }

    // 可选加签 secret：override > saved > env（与 URL 同一解析链）。
    const secret =
      override.secret ||
      saved.secret ||
      this.config.get<string>("notification.feishuSecret") ||
      "";
    const signed = this.signSafely(secret, url);

    try {
      await this.withRetry(async () => {
        const pinCfg = pinnedAxiosConfig(pinned);
        // 原始 URL 原样（new URL 归一化会加尾部斜杠）；pin 由 agent.lookup 完成。
        await axios.post(
          url,
          {
            ...(signed ?? {}),
            msg_type: "text",
            // P2: 只转义飞书 text 分支——<at> mention 标签在此会被解释。
            content: {
              text: `${escapeFeishuText(p.title)}\n${escapeFeishuText(p.content)}`,
            },
          },
          // R3: maxRedirects=0 — refuse 3xx so the validated first hop
          // is the only hop applied.
          {
            timeout: 10_000,
            maxRedirects: 0,
            ...pinCfg,
          },
        );
      });
      this.logger.log(`[Feishu] sent: ${sanitizeLogText(p.title)}`);
      return "sent";
    } catch (error) {
      // R150-A1（轴2）：括号里是失败原因分类（http_4xx/http_5xx/3xx/timeout/
      // network/unknown）——状态契约仍是 "failed"，但日志必须能区分"该改配置"
      // 与"该等对端恢复"与"该查链路"。
      this.logger.error(
        `[Feishu] send failed after retries (${classifyDeliveryFailure(error)}): ${error instanceof Error ? error.message : String(error)}`,
      );
      return "failed";
    }
  }

  /**
   * 加签失败（如 secret 含非法字符被 crypto 拒绝）fail-open 为不加签发送，
   * 与渠道整体 fail-open 姿态一致——缺签 Robot 可能拒收（返回 error 码），
   * 此时走 withRetry → "failed"，主链不受影响；warn 提示配置者修正。
   */
  private signSafely(secret: string, url: string) {
    try {
      return this.buildSignature(secret);
    } catch (err: unknown) {
      this.logger.warn(
        `[Feishu] sign failed for ${redactUrlForLog(url)} — falling back to unsigned mode: ${err instanceof Error ? err.message : String(err)}`,
      );
      return undefined;
    }
  }
}

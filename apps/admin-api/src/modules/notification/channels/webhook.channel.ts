import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import axios from "axios";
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

@Injectable()
export class WebhookChannel extends BaseChannel {
  name = "webhook";
  private logger = new Logger(WebhookChannel.name);

  constructor(
    private store: ChannelConfigStore,
    // R17: 通知出站私网豁免开关（与 wecom/dingtalk/slack/feishu 同源）。
    // @Optional：存量测试模块无 ConfigService 时按 undefined（=开关关）降级，
    // 生产行为不受影响。
    @Optional() private config?: ConfigService,
  ) {
    super();
  }

  async send(
    p: NotificationPayload,
    url?: string | ChannelConfigOverride,
    configOverride?: ChannelConfigOverride,
  ): Promise<ChannelDeliveryStatus> {
    // BaseChannel.send's contract passes the per-call override as the SECOND
    // argument; this channel's own callers (sendToChannels / sendWebhook)
    // pass an explicit webhook URL there. Accept both shapes so the
    // override is honored regardless of who calls: a string is the url, an
    // object is the override.
    const explicitUrl = typeof url === "string" ? url : undefined;
    const callOverride =
      typeof url === "string" ? configOverride : (url ?? configOverride);
    // V5 (round-7): the old env fallback read `notification.webhookUrl`, a
    // key configuration.ts never defined — dead code, removed. There is
    // therefore no env tier for this channel; the chain below ends at "no
    // url → skipped".
    // N32 (round-9) made "webhook" PATCH-able (config shape `{ url }`) and
    // flipped resolution to store-first; N37 (round-10) corrects that flip:
    // an explicit per-request `webhookUrl` (POST /notification/send body,
    // sendWebhook) must NOT be silently rerouted to the saved url, and a
    // saved url only takes effect while the channel is ENABLED.
    // R2: a per-call config override (testChannel's unsaved values) wins
    // over the saved url and is NEVER published to the store. The saved
    // url is still gated on the channel being enabled (N37).
    const savedUrl = this.store.isEnabled("webhook")
      ? this.store.get("webhook")?.url
      : undefined;
    const overrideUrl = callOverride?.url;
    const webhookUrl = explicitUrl || overrideUrl || savedUrl;
    if (!webhookUrl) return "skipped";

    // NOTIF-001 + F-3 (SEC-NEW): reject SSRF AND pin the connection to the
    // validated IP. The plain guard could be bypassed by DNS rebinding — a
    // host answering the validation query with a public IP and a later query
    // with an internal one. assertAndPinHttpUrl rewrites the target to the
    // IP literal (Host header + TLS SNI preserved), so the contacted address
    // is exactly the one that was validated.
    const url_ = webhookUrl;
    let pinned: PinnedHttpTarget;
    try {
      pinned = await assertAndPinHttpUrl(url_, {
        allowPrivateNetwork:
          this.config?.get<boolean>("notification.allowPrivateNetwork") ===
          true,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `[Webhook] SSRF-blocked URL ${redactUrlForLog(url_)}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return "blocked";
    }

    const body = {
      title: p.title,
      content: p.content,
      level: p.level ?? "info",
      timestamp: new Date().toISOString(),
    };

    try {
      await this.withRetry(async () => {
        const pinCfg = pinnedAxiosConfig(pinned);
        // 原始 URL 字符串原样传给 axios（new URL 归一化会加尾部斜杠，
        // 破坏字节级契约）；pin 由 pinCfg 的 agent.lookup 完成。
        await axios.post(url_, body, {
          timeout: 10_000,
          // R3: assertSafeHttpUrl only validates the first-hop URL; axios
          // would otherwise follow 3xx up to 5 hops to whatever the
          // remote chooses — a 302 to 169.254.169.254 or 127.0.0.1
          // reaches admin-api's own metadata/loopback. Refuse redirects
          // outright so the validated first hop is the only hop.
          maxRedirects: 0,
          headers: { "Content-Type": "application/json" },
          ...pinCfg,
        });
      });
      // R32-A2: 成功路径此前打**整条 URL**——dingtalk/wecom 形态的
      // `?access_token=`、企业微信 `?key=` 会逐条落进日志（其余渠道只打
      // title，本渠道是唯一的例外）。保留 host/path 供排障，凭据掩码。
      this.logger.log(
        `[Webhook] sent: ${sanitizeLogText(p.title)} → ${redactUrlForLog(url_)}`,
      );
      return "sent";
    } catch (error) {
      // QA5: with maxRedirects:0 a 3xx lands here as a deterministic reject —
      // say so explicitly instead of a bare "delivery failed", so an operator
      // with a short-link / http→https redirect webhook knows the fix.
      const status = (error as { response?: { status?: number } } | undefined)
        ?.response?.status;
      const reason =
        typeof status === "number" && status >= 300 && status < 400
          ? `redirect refused by SSRF policy (maxRedirects=0) — configure the final URL directly (HTTP ${status})`
          : error instanceof Error
            ? error.message
            : String(error);
      // R150-A1（轴2）：括号里是原因分类——3xx 已在上面的 reason 里说清，
      // 这里把 4xx/5xx/timeout/network 也标出来（状态仍是 "failed"，契约不变）。
      this.logger.error(
        `[Webhook] send failed after retries (${classifyDeliveryFailure(error)}): ${reason}`,
      );
      return "failed";
    }
  }
}

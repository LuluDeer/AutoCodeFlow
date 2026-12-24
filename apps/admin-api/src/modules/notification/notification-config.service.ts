import { Injectable, Logger, OnModuleInit, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NotificationService, AlertChannel } from "./notification.service";
import { ChannelConfigStore } from "./channel-config.store";
import { ChannelDeliveryStatus } from "./channels/base.channel";
// P2: 测试发送与 sendToChannels 共用同一份出站脱敏实现。
import { sanitizeNotificationPayloadWithSignals } from "./sanitize-notification-text.util";
// W11-1: 通知出站脱敏命中信号入 append-only 审计（fail-open）。
import { AuditService } from "../audit/audit.service";
// LANG-ERR-01: 用户可见报错改为稳定错误码（文案由前端按用户语言渲染）。
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";

export interface NotificationChannel {
  key: string;
  name: string;
  enabled: boolean;
  config: Record<string, string>;
  description: string;
}

@Injectable()
export class NotificationConfigService implements OnModuleInit {
  private logger = new Logger(NotificationConfigService.name);

  private channelDefaults: NotificationChannel[] = [
    {
      key: "email",
      name: "Email",
      enabled: false,
      config: {},
      description: "Send notifications via SMTP email",
    },
    {
      key: "slack",
      name: "Slack",
      enabled: false,
      config: {},
      description: "Send notifications via Slack Webhook",
    },
    {
      key: "dingtalk",
      name: "DingTalk",
      enabled: false,
      config: {},
      description: "Send notifications via DingTalk group bot",
    },
    {
      key: "wecom",
      name: "WeCom",
      enabled: false,
      config: {},
      description: "Send notifications via WeCom group bot",
    },
    {
      // N32 (round-9): webhook joined the configurable enum. Config shape is
      // `{ url }`; at send time the resolution is (N37, round-10): explicit
      // per-request webhookUrl first, then the saved url — but only while
      // the channel is enabled (see WebhookChannel.send).
      key: "webhook",
      name: "Webhook",
      enabled: false,
      config: {},
      description:
        "Generic HTTP webhook (per-request webhookUrl takes precedence; saved url applies only while the channel is enabled)",
    },
    {
      // NF-05: 飞书自定义机器人加入可配置枚举。config 形状 `{ webhookUrl,
      // secret? }`——secret 为可选加签密钥（配置后启用飞书官方加签算法）。
      key: "feishu",
      name: "Feishu",
      enabled: false,
      config: {},
      description:
        "Feishu (Lark) custom bot webhook (text payload; optional signing secret)",
    },
  ];

  // In-memory channel registry (enabled flag + config). V1: the RAW config
  // values are mirrored into ChannelConfigStore — the single source the
  // channels read at send time (config first, env fallback).
  private channelConfigs: Map<string, NotificationChannel> = new Map(
    this.channelDefaults.map((c) => [c.key, { ...c }]),
  );

  constructor(
    private configService: ConfigService,
    private notificationService: NotificationService,
    private store: ChannelConfigStore,
    @Optional()
    private readonly auditService?: AuditService,
  ) {
    this.loadFromEnv();
  }

  /**
   * V1: publish the raw (unmasked) config of a channel to the send path.
   * N37 (round-10): the enabled flag travels with it — the webhook channel
   * only honors a saved url while the channel is enabled, so the store must
   * see enable/disable transitions too (updateChannel syncs on either).
   */
  private syncStore(key: string) {
    const channel = this.channelConfigs.get(key);
    if (channel) this.store.set(key, channel.config, channel.enabled);
  }

  /**
   * P3（2026-12-07 审计）: env 只按 configuration.ts **实际注册的 flat 键**读。
   *
   * configuration.ts 的 notification 段只有 `slackWebhook` / `dingtalkWebhook` /
   * `wecomWebhook` / `feishuWebhook` / `feishuSecret` + `email.*`，没有
   * `notification.<channel>.enabled` / `.webhookUrl`（也不存在
   * `notification.email.password`）。旧实现读嵌套键，导致纯 env 部署：
   *   · GET /notification/channels 显示各渠道 disabled/空配置；
   *   · sendTest 因 channel.enabled=false 全部跳过；
   *   · 但 sendAll 仍能经各渠道自己的 env fallback 发出（观察与行为不一致）。
   * 现按「env 有可用凭据即视为启用」播种读面与 ChannelConfigStore；DB 中
   * 保存过的配置仍会在 hydrateFromPersisted 覆盖本段（saved > env）。
   */
  private loadFromEnv() {
    const emailHost =
      this.configService.get<string>("notification.email.host") || "";
    const emailUser =
      this.configService.get<string>("notification.email.user") || "";
    const emailTo =
      this.configService.get<string>("notification.email.to") || "";
    if (emailHost && emailUser && emailTo) {
      const email = this.channelConfigs.get("email")!;
      email.enabled = true;
      email.config = {
        host: emailHost,
        port: String(
          this.configService.get<number>("notification.email.port") ?? 465,
        ),
        user: emailUser,
        // env 键是 `notification.email.pass`（EMAIL_PASS），渠道配置面字段名
        // 仍是 `password`（admin-web 表单形状）。
        password:
          this.configService.get<string>("notification.email.pass") || "",
        from: this.configService.get<string>("notification.email.from") || "",
        to: emailTo,
      };
    }

    const slackWebhook =
      this.configService.get<string>("notification.slackWebhook") || "";
    if (slackWebhook) {
      const slack = this.channelConfigs.get("slack")!;
      slack.enabled = true;
      slack.config = {
        webhookUrl: slackWebhook,
        // 该键无 env 对应项，保留既有默认值（仅读面展示用，发送不依赖）。
        channel: "#alerts",
      };
    }

    const dingtalkWebhook =
      this.configService.get<string>("notification.dingtalkWebhook") || "";
    if (dingtalkWebhook) {
      const dingtalk = this.channelConfigs.get("dingtalk")!;
      dingtalk.enabled = true;
      dingtalk.config = { webhookUrl: dingtalkWebhook };
    }

    const wecomWebhook =
      this.configService.get<string>("notification.wecomWebhook") || "";
    if (wecomWebhook) {
      const wecom = this.channelConfigs.get("wecom")!;
      wecom.enabled = true;
      wecom.config = { webhookUrl: wecomWebhook };
    }

    // NF-05: 飞书 env 回退（与 slack/dingtalk/wecom 同形态；secret 可选）。
    const feishuWebhook =
      this.configService.get<string>("notification.feishuWebhook") || "";
    if (feishuWebhook) {
      const feishu = this.channelConfigs.get("feishu")!;
      feishu.enabled = true;
      feishu.config = {
        webhookUrl: feishuWebhook,
        secret:
          this.configService.get<string>("notification.feishuSecret") || "",
      };
    }

    // V1: env-loaded configs seed the store too, so the send path has one
    // consistent source of truth (saved config first, env fallback inside the
    // channels). Empty values fall through to the env defaults unchanged.
    for (const key of this.channelConfigs.keys()) {
      this.syncStore(key);
    }
  }

  // -----------------------------------------------------------------------
  // ARCH-31: 渠道配置跨实例共享（DB 写穿 + 读穿刷新）
  // -----------------------------------------------------------------------

  /**
   * 启动与周期刷新：把 DB 中已保存的渠道配置灌回**两个**内存面——
   * 读面 `channelConfigs`（GET/PATCH 响应源）与发送面 ChannelConfigStore。
   * 只灌其中之一会出现「管理台看到 A、发送用 B」的错位。
   *
   * DB 缺席（@Optional 仓储未提供）或查询异常时静默 no-op，行为与
   * 本轮之前完全一致（纯内存 + env 回退）。
   */
  async onModuleInit(): Promise<void> {
    await this.hydrateFromPersisted();
    this.store.registerRefreshTask(() => this.hydrateFromPersisted());
  }

  /**
   * 从持久化层读穿刷新，返回**实际应用到已知渠道**的行数（0 = 无持久化层、
   * 无行，或查询失败——`listPersisted` 内部已吞错并 warn，本方法绝不因 DB
   * 抖动影响进程启动）。
   */
  async hydrateFromPersisted(): Promise<number> {
    if (!this.store.isPersistent()) return 0;
    const rows = await this.store.listPersisted();
    let applied = 0;
    for (const row of rows) {
      const channel = this.channelConfigs.get(row.key);
      if (!channel) continue; // 未知渠道键（枚举演进后的遗留行）不污染内存
      // P2-3（2026-10-25 审计）：存量毒值防御——历史版本（F-53 残留窗口）曾
      // 让非 string config 值写穿 DB（jsonb 不挑类型）。直接回灌会让读面
      // maskChannel 对非 string 调 replace 抛 TypeError → GET /channels 持续
      // 500（读面被单条历史坏键扣死）。这里跳过非 string 值并 warn：单个坏键
      // 不再打挂读面，坏值也不再静默（warn 给出键名与渠道，便于运维定位清理）。
      const sanitized: Record<string, string> = {};
      for (const [k, v] of Object.entries(row.config ?? {})) {
        if (typeof v !== "string") {
          this.logger.warn(
            `[channel-config] persisted config for ${row.key}.${k} is not a string (type: ${typeof v}) — skipped (legacy poisoned value); re-save the channel in the admin UI to clean it up`,
          );
          continue;
        }
        sanitized[k] = v;
      }
      channel.config = sanitized;
      channel.enabled = row.enabled;
      // 同步发送面（env 种子值让位于已保存值，与渠道解析顺序一致）
      this.syncStore(row.key);
      applied++;
    }
    return applied;
  }

  getAllChannels(): NotificationChannel[] {
    return Array.from(this.channelConfigs.values()).map((c) =>
      this.maskChannel(c),
    );
  }

  getChannel(key: string): NotificationChannel | undefined {
    const channel = this.channelConfigs.get(key);
    return channel ? this.maskChannel(channel) : undefined;
  }

  /**
   * N11: 读面对 password/secret/token 类字段脱敏为 '***'（对应 config 模块
   * 按 isSecret 标记脱敏的做法——渠道 config 是内存对象、无逐键元数据，
   * 故按字段名判定）。返回副本，绝不改动存储中的真实值。
   *
   * N32 (round-9): 字段名规则看不到 URL 值内部——webhook 类 URL 常把凭据
   * 放在 query（?access_token=...）。同一 SECRET_FIELD_RE 因此也套用到 URL
   * query 参数名上：`...?access_token=abc` → `...?access_token=***`，
   * 使 GET/PATCH 响应自然覆盖值内机密。store/渠道侧仍是原值（发送路径不受
   * 影响）。
   */
  private maskChannel(channel: NotificationChannel): NotificationChannel {
    const config: Record<string, string> = {};
    for (const [k, v] of Object.entries(channel.config)) {
      config[k] =
        NotificationConfigService.SECRET_FIELD_RE.test(k) && v
          ? "***"
          : this.maskUrlSecrets(v);
    }
    return { ...channel, config };
  }

  private static readonly SECRET_FIELD_RE = /pass|secret|token/i;

  /**
   * `?param=VALUE` / `&param=VALUE` where the param name is secret-class.
   *
   * R150-A1（出站面审计 · 轴3）：参数名正则此前只有 `pass|secret|token`，漏了
   * `key`/`sign`——而**同一模块**的日志脱敏 regex
   * （channels/log-safe-url.util.ts 的 SECRET_QUERY_PARAM_RE）明确含 `key|sign`。
   * 于是同一个值出现两种判断：WeCom 群机器人 URL
   * `.../webhook/send?key=<凭据>`（key 就是全部认证材料）进日志是 `***`，
   * 进 GET/PATCH /notification/channels 的响应体却是明文。
   *
   * 这里对齐日志面的口径（宁可多掩）：读面只做回显，store 与发送路径始终是
   * 原值；被掩码回显回传时由 isMaskedEcho 拦下，不会覆盖真实凭据（见
   * outbound-audit-r150.spec 的往返钉子）。
   */
  private static readonly URL_SECRET_QUERY_RE =
    /([?&][^=&#]*(?:pass|secret|token|key|sign)[^=&#]*=)[^&#]+/gi;

  /** A read-surface echo: secret-class query param already masked. */
  private static readonly MASKED_URL_QUERY_RE =
    /[?&][^=&#]*(?:pass|secret|token|key|sign)[^=&#]*=\*\*\*(&|#|$)/i;

  private maskUrlSecrets(value: string): string {
    return value.replace(
      NotificationConfigService.URL_SECRET_QUERY_RE,
      "$1***",
    );
  }

  /**
   * N11 sentinel + N32 masked-URL echo：读面回显的掩码值不得覆盖存储中的
   * 真实机密——既包括 password 类字段的精确 '***'，也包括 URL 值内被掩码
   * 的 secret 类 query 参数（`...?token=***`，admin-web 表单原样提交时）。
   */
  private isMaskedEcho(key: string, value: string): boolean {
    if (
      value === "***" &&
      NotificationConfigService.SECRET_FIELD_RE.test(key)
    ) {
      return true;
    }
    return NotificationConfigService.MASKED_URL_QUERY_RE.test(value);
  }

  updateChannel(
    key: string,
    data: { enabled?: boolean; config?: Record<string, string> },
  ): NotificationChannel {
    const channel = this.channelConfigs.get(key);
    if (!channel) {
      // V4 (round-7): unknown channel keys used to escape as a bare Error →
      // HTTP 500. The key set is a fixed enum (email/slack/dingtalk/wecom/
      // webhook — webhook joined in N32, round-9), so this is a client input
      // error: 400 with the valid keys listed.
      const validKeys = Array.from(this.channelConfigs.keys()).join(", ");
      throw new AppError(ErrorCode.NOTIFICATION_CHANNEL_UNKNOWN, {
        key,
        validKeys,
      });
    }

    if (data.enabled !== undefined) {
      channel.enabled = data.enabled;
      // N37 (round-10): an enabled-only PATCH must reach the send path too —
      // the webhook channel gates the saved url on this flag.
      this.syncStore(key);
    }
    if (data.config) {
      const merged = { ...channel.config };
      for (const [k, v] of Object.entries(data.config)) {
        // 读面把 secret 字段回显为 '***'（含 URL query 内的掩码）；
        // admin-web 表单会原样提交。哨兵值不得覆盖存储中的真实机密。
        if (this.isMaskedEcho(k, v)) {
          continue;
        }
        merged[k] = v;
      }
      channel.config = merged;
      // V1: publish the merged RAW config so send()/sendTest() actually use
      // what the admin surface saved (read path stays masked).
      this.syncStore(key);
    }

    // ARCH-31: 写穿持久化（fire-and-forget——updateChannel 保持同步语义，
    // 内存态已生效；DB 写失败仅告警，不阻断管理台响应）。多实例下其余
    // 实例在下一个刷新周期读穿到本次保存的值。
    void this.store.persist(key, channel.config, channel.enabled);

    return this.maskChannel(channel);
  }

  /**
   * R8 (N29): the per-channel "test" button used to fire a full sendAll fan-
   * out, ignore the caller-supplied config AND the returned
   * ChannelDeliveryResults, and unconditionally report success — an SSRF-
   * blocked or failed channel still showed OK (the exact "fake OK" V2 set out
   * to eliminate). Now it tests only the requested channel and reports the
   * real per-channel outcome: success only when the delivery status is `sent`.
   *
   * R2: the optional config override is now passed to the channel's send()
   * as a request-scoped parameter — it is NEVER published to the global
   * ChannelConfigStore. The previous implementation wrote the override into
   * the store for the duration of the test (await up to 33s with retries),
   * which:
   *  - rerouted concurrent production alerts through unsaved admin-form
   *    values for the whole await window,
   *  - on concurrent tests, persisted the LATER override as if it had been
   *    PATCH-saved (the other test's "saved" snapshot was restored on top
   *    of the in-flight override — the wrong one won).
   * The new shape: one channel.send(payload, override) call, override lives
   * only in the call frame. The N37 'webhook enabled gating' rule still
   * applies inside WebhookChannel.send (the saved url is only honored while
   * the channel is enabled); the override url bypasses that gate because it
   * is an explicit per-call argument (matches the sendWebhook semantics).
   */
  async testChannel(
    key: string,
    config?: Record<string, string>,
  ): Promise<{
    success: boolean;
    message: string;
    results?: Record<string, ChannelDeliveryStatus>;
  }> {
    const channel = this.channelConfigs.get(key);
    if (!channel) {
      const validKeys = Array.from(this.channelConfigs.keys()).join(", ");
      throw new AppError(ErrorCode.NOTIFICATION_CHANNEL_UNKNOWN, {
        key,
        validKeys,
      });
    }

    // Build the per-call override. The N11 '***' masked echo must not
    // reach the channel as a real value — channels now merge override
    // over saved+env, and a '***' for a secret-class key would clobber
    // the saved secret for the duration of the test. Strip those echoes
    // out so the channel falls through to the saved/env value.
    const override: Record<string, string> = {};
    if (config) {
      for (const [k, v] of Object.entries(config)) {
        if (this.isMaskedEcho(k, v)) continue;
        override[k] = v;
      }
    }

    const payload = {
      title: "AutoFlow Test Notification",
      content: `This is a test notification\nTime: ${new Date().toLocaleString()}`,
      level: "info" as const,
    };

    try {
      // R2: invoke the channel directly with the override. The global
      // send path (sendToChannels / sendAll) is intentionally NOT called —
      // those paths have no override and would also publish any change
      // to the store as a side effect of the test.
      const status = await this.notificationService.testChannel(
        payload,
        key as AlertChannel,
        Object.keys(override).length > 0 ? override : undefined,
      );
      const results = { [key]: status };
      if (status === "sent") {
        return {
          success: true,
          message: `Test message sent via ${key}`,
          results,
        };
      }
      const reason =
        status === "skipped"
          ? "channel not configured (no webhook URL / credentials resolved)"
          : `delivery ${status}`;
      return {
        success: false,
        message: `Test notification not delivered via ${key}: ${reason}`,
        results,
      };
    } catch (err: unknown) {
      return {
        success: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async sendTest(data: {
    channels: string[];
    title: string;
    content: string;
  }): Promise<{
    success: boolean;
    message: string;
    results?: Record<string, ChannelDeliveryStatus>;
  }> {
    const { channels, title, content } = data;
    // P2: 与 sendToChannels A-5 同口径——测试发送同样不得把 secret 形态
    // 字符串原样发给目标渠道。W11-1: 命中时记一条只含白名单元数据的审计。
    const { payload, signals } = sanitizeNotificationPayloadWithSignals({
      title,
      content,
      level: "info" as const,
    });
    if (signals.redactedFields.length > 0 && this.auditService) {
      try {
        void Promise.resolve(
          this.auditService.log({
            action: "notification.payload_redacted",
            resource: "notification_channel",
            resourceId: "outbound",
            detail: {
              redactedFields: signals.redactedFields.slice(0, 2),
              matchCount: Math.trunc(signals.matchCount),
              payloadKind: "sendTest",
            },
          }),
        ).catch((err: unknown) => {
          this.logger.warn(
            `notification redaction audit append failed (fail-open): ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      } catch (err: unknown) {
        this.logger.warn(
          `notification redaction audit append failed (fail-open): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    try {
      // V2 (round-7): channels no longer throw on SSRF blocks / transport
      // errors — they return a status. Collect it per channel and reflect it
      // in success/message so the admin "test" button can't report OK for a
      // blocked or failed delivery.
      const results: Record<string, ChannelDeliveryStatus> = {};
      for (const channel of channels) {
        const config = this.channelConfigs.get(channel);
        if (!config?.enabled) {
          this.logger.warn(`Channel ${channel} is not enabled, skipping`);
          continue;
        }

        let status: ChannelDeliveryStatus | undefined;
        switch (channel) {
          case "email":
            status = (await this.notificationService["email"].send(payload)) as
              ChannelDeliveryStatus | undefined;
            break;
          case "slack":
            status = (await this.notificationService["slack"].send(payload)) as
              ChannelDeliveryStatus | undefined;
            break;
          case "dingtalk":
            status = (await this.notificationService["dingtalk"].send(
              payload,
            )) as ChannelDeliveryStatus | undefined;
            break;
          case "wecom":
            status = (await this.notificationService["wecom"].send(payload)) as
              ChannelDeliveryStatus | undefined;
            break;
          // NF-05: feishu joined the configurable enum — same "fake OK"
          // guard as webhook (N32): a requested+enabled feishu test must
          // report the real delivery status, never a silent no-op.
          case "feishu":
            status = (await this.notificationService["feishu"].send(
              payload,
            )) as ChannelDeliveryStatus | undefined;
            break;
          // N32: webhook joined the configurable enum — without this case a
          // requested+enabled webhook test would silently report "sent" for
          // zero delivery attempts (the N29 "fake OK" class).
          case "webhook":
            status = (await this.notificationService["webhook"].send(
              payload,
            )) as ChannelDeliveryStatus | undefined;
            break;
        }
        results[channel] = status ?? "sent";
      }

      // R8 (N29): every requested channel was disabled/unknown → zero delivery
      // attempts. Reporting success:true for an empty fan-out is the same
      // "fake OK" as the blocked branch — fail explicitly instead.
      if (Object.keys(results).length === 0) {
        return {
          success: false,
          message: `No enabled channels to test (requested: ${channels.join(", ") || "none"}). Enable a channel first.`,
          results,
        };
      }

      // R32-A2: 'skipped' 同样是"没投出去"——渠道已启用但没解析到 URL/
      // 凭据（零次投递尝试）。此前只把 blocked/failed 判失败，于是
      // sendTest 对"一条都没发"的请求回 success:true + "sent"，与
      // ChannelTestResponseDto 的契约（"当所有目标通道都失败/跳过时为 false"）
      // 直接冲突，也是 testChannel（N29 起）已修好的同一类 "fake OK"。
      // 语义与 blocked/failed 一致：任一路非 'sent' 即回 success:false（本方法
      // 的 message 也照实列出每个未投递成功的渠道），不因为"另一路发了"就
      // 把这条渠道的 skipped 记成成功。
      const bad = Object.entries(results).filter(
        ([, s]) => s === "blocked" || s === "failed" || s === "skipped",
      );
      if (bad.length > 0) {
        const detail = bad.map(([c, s]) => `${c}=${s}`).join(", ");
        return {
          success: false,
          message: `Test notification not delivered: ${detail}`,
          results,
        };
      }
      return {
        success: true,
        message: "Test notification sent",
        results,
      };
    } catch (err: unknown) {
      return {
        success: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

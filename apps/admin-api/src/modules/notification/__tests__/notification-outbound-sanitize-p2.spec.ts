import { Test } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import { NotificationService, AlertChannel } from "../notification.service";
import { NotificationConfigService } from "../notification-config.service";
import { ChannelConfigStore } from "../channel-config.store";
import { WecomChannel } from "../channels/wecom.channel";
import { DingtalkChannel } from "../channels/dingtalk.channel";
import { EmailChannel } from "../channels/email.channel";
import { SlackChannel } from "../channels/slack.channel";
import { WebhookChannel } from "../channels/webhook.channel";
import { FeishuChannel } from "../channels/feishu.channel";
import {
  detectNotificationRedaction,
  sanitizeNotificationPayloadWithSignals,
} from "../sanitize-notification-text.util";
import { AuditService } from "../../audit/audit.service";

const mockChannel = () => ({ send: jest.fn() });

/**
 * P2（2026-12-07 审计）：sendWebhook / testChannel / sendTest 三条发送路径
 * 此前绕过 sanitizeOutbound（只有 sendToChannels 做了 A-5 脱敏）。
 *
 * 本 spec 用真实 NotificationService + NotificationConfigService，仅把渠道
 * transport 换成 jest mock —— 钉住「到达渠道 send() 的 payload 已脱敏」。
 */
describe("P2: 直发/测试发送的出站脱敏", () => {
  let service: NotificationService;
  let configService: NotificationConfigService;
  let slack: { send: jest.Mock };
  let webhook: { send: jest.Mock };

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        NotificationService,
        NotificationConfigService,
        { provide: WecomChannel, useFactory: mockChannel },
        { provide: DingtalkChannel, useFactory: mockChannel },
        { provide: EmailChannel, useFactory: mockChannel },
        { provide: SlackChannel, useFactory: mockChannel },
        { provide: WebhookChannel, useFactory: mockChannel },
        { provide: FeishuChannel, useFactory: mockChannel },
        { provide: ChannelConfigStore, useValue: new ChannelConfigStore() },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue(undefined) },
        },
      ],
    }).compile();

    service = module.get(NotificationService);
    configService = module.get(NotificationConfigService);
    slack = module.get(SlackChannel);
    webhook = module.get(WebhookChannel);
  });

  const expectNoSecret = (payload: {
    title: string;
    content: string;
  }): void => {
    expect(payload.title).toBe("token=[REDACTED]");
    expect(payload.content).toBe("password=[REDACTED]");
    expect(JSON.stringify(payload)).not.toContain("abc123");
  };

  it("sendWebhook：出站 payload 已脱敏（与失败审计同口径）", async () => {
    webhook.send.mockResolvedValue("sent");
    await service.sendWebhook(
      {
        title: "token=abc123",
        content: "password=abc123",
        level: "info",
      },
      "https://example.com/hook",
    );

    expectNoSecret(webhook.send.mock.calls[0][0]);
  });

  it("testChannel：任一渠道的测试发送都先脱敏", async () => {
    slack.send.mockResolvedValue("sent");
    await service.testChannel(
      {
        title: "token=abc123",
        content: "password=abc123",
        level: "info",
      },
      AlertChannel.SLACK,
    );

    expectNoSecret(slack.send.mock.calls[0][0]);
  });

  it("sendTest：测试发送走同一份脱敏规则", async () => {
    slack.send.mockResolvedValue("sent");
    configService.updateChannel("slack", { enabled: true });

    await configService.sendTest({
      channels: ["slack"],
      title: "token=abc123",
      content: "password=abc123",
    });

    expectNoSecret(slack.send.mock.calls[0][0]);
  });
});

/**
 * W11-1：通知出站脱敏命中信号入 append-only 审计。
 * 仅断言白名单元数据，任何原文/脱敏后正文/vars 都不得进 detail。
 */
describe("W11-1: 通知出站脱敏命中审计", () => {
  const REDACTION_ACTION = "notification.payload_redacted";
  const SECRET_TITLE = "DB_PASSWORD=Sup3rSecret123";
  const SECRET_CONTENT = "apiKey=sk-live-abc";

  let service: NotificationService;
  let configService: NotificationConfigService;
  let store: ChannelConfigStore;
  let audit: { log: jest.Mock };
  let slack: { send: jest.Mock };
  let webhook: { send: jest.Mock };

  beforeEach(async () => {
    audit = { log: jest.fn().mockResolvedValue(undefined) };
    const module = await Test.createTestingModule({
      providers: [
        NotificationService,
        NotificationConfigService,
        { provide: WecomChannel, useFactory: mockChannel },
        { provide: DingtalkChannel, useFactory: mockChannel },
        { provide: EmailChannel, useFactory: mockChannel },
        { provide: SlackChannel, useFactory: mockChannel },
        { provide: WebhookChannel, useFactory: mockChannel },
        { provide: FeishuChannel, useFactory: mockChannel },
        {
          provide: ChannelConfigStore,
          useFactory: () => new ChannelConfigStore(),
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue(undefined) },
        },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();

    service = module.get(NotificationService);
    configService = module.get(NotificationConfigService);
    store = module.get(ChannelConfigStore);
    slack = module.get(SlackChannel);
    webhook = module.get(WebhookChannel);
    slack.send.mockResolvedValue("sent");
    webhook.send.mockResolvedValue("sent");
  });

  const assertWhitelistDetail = (
    detail: Record<string, unknown>,
    expectedChannel?: string,
  ) => {
    const expectedKeys = ["matchCount", "payloadKind", "redactedFields"];
    if (expectedChannel) expectedKeys.push("channel");
    expect(Object.keys(detail).sort()).toEqual(expectedKeys.sort());
    if (expectedChannel) expect(detail.channel).toBe(expectedChannel);
    expect(Array.isArray(detail.redactedFields)).toBe(true);
    expect(Number.isInteger(detail.matchCount)).toBe(true);
    expect((detail.matchCount as number) > 0).toBe(true);
    const serialized = JSON.stringify(detail);
    for (const forbidden of [
      "Sup3rSecret123",
      "sk-live-abc",
      "[REDACTED]",
      "hello",
      "world",
      "vars",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  };

  it("sanitizeNotificationPayloadWithSignals：检测 title/content 脱敏字段与次数，保持既有函数行为", async () => {
    const { sanitizeNotificationPayload } =
      await import("../sanitize-notification-text.util");
    const original = {
      title: SECRET_TITLE,
      content: SECRET_CONTENT,
      level: "info" as const,
    };
    const { payload, signals } =
      sanitizeNotificationPayloadWithSignals(original);
    expect(payload).toEqual(sanitizeNotificationPayload(original));
    expect(payload.title).toBe("DB_PASSWORD=[REDACTED]");
    expect(payload.content).toBe("apiKey=[REDACTED]");
    expect(signals.redactedFields).toEqual(["title", "content"]);
    expect(signals.matchCount).toBe(2);
    expect(signals.payload).toEqual({
      title: payload.title,
      content: payload.content,
    });

    const titleOnly = sanitizeNotificationPayloadWithSignals({
      title: SECRET_TITLE,
      content: "plain text",
    });
    expect(titleOnly.signals.redactedFields).toEqual(["title"]);
    expect(titleOnly.signals.matchCount).toBe(1);
    expect(titleOnly.payload.content).toBe("plain text");

    const clean = sanitizeNotificationPayloadWithSignals({
      title: "hello",
      content: "world",
    });
    expect(clean.signals.redactedFields).toEqual([]);
    expect(clean.signals.matchCount).toBe(0);
    expect(detectNotificationRedaction("hello")).toEqual({
      redacted: false,
      matchCount: 0,
    });
    expect(detectNotificationRedaction(SECRET_CONTENT).redacted).toBe(true);
  });

  it("sendToChannels：命中脱敏写一条审计，detail 严格白名单无原文", async () => {
    await service.sendToChannels(
      {
        title: SECRET_TITLE,
        content: SECRET_CONTENT,
        level: "error",
        vars: { secret: "do-not-log" },
      },
      [AlertChannel.SLACK, AlertChannel.EMAIL],
    );

    expect(audit.log).toHaveBeenCalledTimes(1);
    const entry = audit.log.mock.calls[0][0];
    expect(entry.action).toBe(REDACTION_ACTION);
    expect(entry.resource).toBe("notification_channel");
    expect(entry.resourceId).toBe("outbound");
    expect(entry.detail.redactedFields).toEqual(["title", "content"]);
    expect(entry.detail.payloadKind).toBe("sendToChannels");
    assertWhitelistDetail(entry.detail);
    expect(slack.send.mock.calls[0][0].title).toBe("DB_PASSWORD=[REDACTED]");
  });

  it("sendWebhook / testChannel：各自写一条带渠道和 payloadKind 的审计", async () => {
    await service.sendWebhook(
      { title: SECRET_TITLE, content: "plain", level: "info" },
      "https://example.com/hook",
    );
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls[0][0].detail).toMatchObject({
      channel: "webhook",
      payloadKind: "sendWebhook",
      redactedFields: ["title"],
    });
    assertWhitelistDetail(audit.log.mock.calls[0][0].detail, "webhook");

    await service.testChannel(
      { title: "plain", content: SECRET_CONTENT, level: "info" },
      AlertChannel.SLACK,
    );
    expect(audit.log).toHaveBeenCalledTimes(2);
    expect(audit.log.mock.calls[1][0].resourceId).toBe("slack");
    expect(audit.log.mock.calls[1][0].detail).toMatchObject({
      channel: "slack",
      payloadKind: "testChannel",
      redactedFields: ["content"],
    });
    assertWhitelistDetail(audit.log.mock.calls[1][0].detail, "slack");
  });

  it("无敏感串时不写审计", async () => {
    await service.sendToChannels(
      { title: "hello", content: "world", level: "info" },
      [AlertChannel.SLACK],
    );
    await service.sendWebhook(
      { title: "hello", content: "world", level: "info" },
      "https://example.com/hook",
    );
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("审计抛错或返回 rejected 时 fail-open，不改变发出的 payload", async () => {
    audit.log.mockImplementationOnce(() => {
      throw new Error("audit down");
    });
    await service.sendToChannels(
      { title: SECRET_TITLE, content: SECRET_CONTENT, level: "error" },
      [AlertChannel.SLACK],
    );
    expect(slack.send.mock.calls[0][0].title).toBe("DB_PASSWORD=[REDACTED]");
    expect(slack.send.mock.calls[0][0].content).toBe("apiKey=[REDACTED]");

    audit.log.mockImplementationOnce(() =>
      Promise.reject(new Error("audit async down")),
    );
    await service.sendWebhook(
      { title: SECRET_TITLE, content: "plain", level: "error" },
      "https://example.com/hook",
    );
    expect(webhook.send.mock.calls[0][0].title).toBe("DB_PASSWORD=[REDACTED]");
  });

  it("sendTest：命中脱敏写审计且 detail 严格白名单", async () => {
    configService.updateChannel("slack", { enabled: true });
    await configService.sendTest({
      channels: ["slack"],
      title: SECRET_TITLE,
      content: SECRET_CONTENT,
    });
    expect(audit.log).toHaveBeenCalledTimes(1);
    const entry = audit.log.mock.calls[0][0];
    expect(entry.action).toBe(REDACTION_ACTION);
    expect(entry.resource).toBe("notification_channel");
    expect(entry.resourceId).toBe("outbound");
    expect(entry.detail.payloadKind).toBe("sendTest");
    expect(entry.detail.redactedFields).toEqual(["title", "content"]);
    assertWhitelistDetail(entry.detail);
    expect(slack.send.mock.calls[0][0].title).toBe("DB_PASSWORD=[REDACTED]");
  });

  it("applyChannelTemplates：模板渲染副本命中脱敏同样写审计", async () => {
    // 模板把 vars 中的敏感串渲染进 title/content，base 本身是干净的。
    store.set(
      "slack",
      {
        titleTemplate: "Alert: {{summary}}",
        contentTemplate: "Detail: {{detail}}",
      },
      true,
    );
    await service.sendToChannels(
      {
        title: "hello",
        content: "world",
        level: "info",
        vars: { summary: SECRET_TITLE, detail: SECRET_CONTENT },
      },
      [AlertChannel.SLACK],
    );
    expect(audit.log).toHaveBeenCalledTimes(1);
    const entry = audit.log.mock.calls[0][0];
    expect(entry.action).toBe(REDACTION_ACTION);
    expect(entry.resourceId).toBe("slack");
    expect(entry.detail.payloadKind).toBe("channelTemplate");
    expect(entry.detail.channel).toBe("slack");
    expect(entry.detail.redactedFields).toEqual(["title", "content"]);
    expect(entry.detail.matchCount).toBe(2);
    assertWhitelistDetail(entry.detail, "slack");
    expect(slack.send.mock.calls[0][0].title).toBe(
      "Alert: DB_PASSWORD=[REDACTED]",
    );
    expect(slack.send.mock.calls[0][0].content).toBe(
      "Detail: apiKey=[REDACTED]",
    );
  });
});

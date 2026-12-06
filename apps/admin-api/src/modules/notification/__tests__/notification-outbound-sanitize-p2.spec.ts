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

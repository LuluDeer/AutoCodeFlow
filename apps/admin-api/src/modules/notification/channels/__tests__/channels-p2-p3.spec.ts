import { ConfigService } from "@nestjs/config";
import { Logger } from "@nestjs/common";
import axios from "axios";

jest.mock("axios");
// V3 (round-7): assertSafeHttpUrl 会真实解析 DNS；与 channels.spec.ts 同款
// mock，避免本机 TUN/proxy 把测试域名解析到 198.18/15 拒绝段。
jest.mock("node:dns/promises", () => ({
  lookup: jest.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
}));

const mockedAxios = axios as jest.Mocked<typeof axios>;

import { SlackChannel } from "../slack.channel";
import { WecomChannel } from "../wecom.channel";
import { DingtalkChannel } from "../dingtalk.channel";
import { WebhookChannel } from "../webhook.channel";
import { FeishuChannel } from "../feishu.channel";
import { ChannelConfigStore } from "../../channel-config.store";

function makeConfig(values: Record<string, any>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

function makeStore(): ChannelConfigStore {
  return new ChannelConfigStore();
}

// ============================================================================
// P2（2026-12-07 审计）：飞书 text 消息支持 <at user_id="all"> mention 语法。
// title/content 未转义时，用户可控文本里的 <at …> 会被解释成 @所有人。
// ============================================================================
describe("P2: Feishu text mention 注入", () => {
  const FEISHU_URL = "https://open.feishu.cn/open-apis/bot/v2/hook/xxx";

  it("escapes <at> tags and strips C0 control chars in the text payload", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const channel = new FeishuChannel(
      makeConfig({ "notification.feishuWebhook": FEISHU_URL }),
      makeStore(),
    );

    await expect(
      channel.send({
        title: '<at user_id="all">所有人</at>\u0000',
        content: 'body\u0007<at user_id="ou_1">x</at>\u001b[31m',
      }),
    ).resolves.toBe("sent");

    const body = (mockedAxios.post as jest.Mock).mock.calls[0][1];
    // 反证：mention 标签只剩可见实体，飞书无法将其解释成 @。
    expect(body.content.text).toBe(
      '&lt;at user_id="all"&gt;所有人&lt;/at&gt;\nbody&lt;at user_id="ou_1"&gt;x&lt;/at&gt;[31m',
    );
    expect(body.content.text).not.toContain("<at");
    expect(body.content.text).not.toContain("\u0000");
    expect(body.content.text).not.toContain("\u0007");
    expect(body.content.text).not.toContain("\u001b");
  });
});

// ============================================================================
// P3（2026-12-07 审计）：五个渠道的成功日志直接拼 p.title —— 标题含换行时
// 会伪造出额外的日志行，含 [ERROR] 时更像真实错误。统一钉住 sanitizeLogText
// 的输出：无裸换行/控制字符，原值以可见转义保留。
// ============================================================================
describe("P3: 渠道成功日志的 title 注入防护", () => {
  const FEISHU_URL = "https://open.feishu.cn/open-apis/bot/v2/hook/xxx";

  it("五个渠道的成功日志不含裸换行/控制字符，保留可见转义", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const logSpy = jest.spyOn(Logger.prototype, "log").mockImplementation();
    try {
      const evilTitle = "Title\n[ERROR] forged root login\t\u001b[2J";
      const payload = { title: evilTitle, content: "body" };

      await new SlackChannel(
        makeConfig({
          "notification.slackWebhook": "https://hooks.example.com/x",
        }),
        makeStore(),
      ).send(payload);
      await new WecomChannel(
        makeConfig({
          "notification.wecomWebhook": "https://qy.example.com/x",
        }),
        makeStore(),
      ).send(payload);
      await new DingtalkChannel(
        makeConfig({
          "notification.dingtalkWebhook": "https://oapi.example.com/x",
        }),
        makeStore(),
      ).send(payload);
      await new WebhookChannel(makeStore()).send(
        payload,
        "https://example.com/x",
      );
      await new FeishuChannel(
        makeConfig({ "notification.feishuWebhook": FEISHU_URL }),
        makeStore(),
      ).send(payload);

      const sent = logSpy.mock.calls
        .map((c) => String(c[0]))
        .filter((m) =>
          /^\[(Slack|Wecom|Dingtalk|Webhook|Feishu)\] sent:/.test(m),
        );
      expect(sent).toHaveLength(5);
      for (const line of sent) {
        expect(line).not.toMatch(/[\r\n]/);
        expect(line).toContain("Title\\n[ERROR] forged root login\\t\\x1b[2J");
      }
    } finally {
      logSpy.mockRestore();
    }
  });
});

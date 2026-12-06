import { Test, TestingModule } from "@nestjs/testing";
import { BadRequestException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NotificationConfigService } from "../notification-config.service";
import { NotificationService } from "../notification.service";
import { ChannelConfigStore } from "../channel-config.store";

describe("NotificationConfigService", () => {
  let service: NotificationConfigService;
  let store: ChannelConfigStore;
  let notificationService: jest.Mocked<Partial<NotificationService>>;

  beforeEach(async () => {
    notificationService = {
      sendAll: jest.fn(),
      sendToChannels: jest.fn().mockResolvedValue({}),
    };
    store = new ChannelConfigStore();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationConfigService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue(undefined),
          },
        },
        {
          provide: NotificationService,
          useValue: notificationService,
        },
        { provide: ChannelConfigStore, useValue: store },
      ],
    }).compile();

    service = module.get<NotificationConfigService>(NotificationConfigService);
  });

  describe("getAllChannels", () => {
    it("should return all 6 default channels (NF-05: feishu joined)", () => {
      const channels = service.getAllChannels();
      expect(channels).toHaveLength(6);
      const keys = channels.map((c) => c.key);
      expect(keys).toContain("email");
      expect(keys).toContain("slack");
      expect(keys).toContain("dingtalk");
      expect(keys).toContain("wecom");
      // N32 (round-9): webhook joined the PATCH-able enum (V2 §7.1 gap).
      expect(keys).toContain("webhook");
      // NF-05: feishu（飞书自定义机器人）加入可配置枚举。
      expect(keys).toContain("feishu");
    });

    it("should have all channels disabled by default", () => {
      const channels = service.getAllChannels();
      channels.forEach((c) => expect(c.enabled).toBe(false));
    });
  });

  // P3（2026-12-07 审计）：configuration.ts 只注册 flat env 键
  // （notification.slackWebhook / dingtalkWebhook / wecomWebhook /
  // feishuWebhook / feishuSecret + email.*）。旧 loadFromEnv 读
  // notification.<channel>.enabled/.webhookUrl，纯 env 部署在 GET /channels
  // 显示 disabled/空、sendTest 全部跳过，但 sendAll 仍能经渠道 env fallback
  // 发出。这里用真实 flat 键形状反证读面已与发送面一致。
  describe("env-only channel config (P3 flat keys)", () => {
    it("GET /channels shows env-configured channels as enabled with webhookUrl", async () => {
      const env: Record<string, unknown> = {
        "notification.email.host": "smtp.example.com",
        "notification.email.port": 465,
        "notification.email.user": "bot@example.com",
        "notification.email.pass": "smtp-pass",
        "notification.email.from": "from@example.com",
        "notification.email.to": "to@example.com",
        "notification.slackWebhook": "https://hooks.slack.example/x",
        "notification.dingtalkWebhook": "https://oapi.dingtalk.example/x",
        "notification.wecomWebhook": "https://qy.wecom.example/x",
        "notification.feishuWebhook": "https://open.feishu.example/x",
        "notification.feishuSecret": "feishu-secret",
      };
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          NotificationConfigService,
          {
            provide: ConfigService,
            useValue: { get: jest.fn((key: string) => env[key]) },
          },
          { provide: NotificationService, useValue: { sendAll: jest.fn() } },
          { provide: ChannelConfigStore, useValue: new ChannelConfigStore() },
        ],
      }).compile();
      const svc = module.get(NotificationConfigService);
      const store = module.get(ChannelConfigStore);

      const byKey = new Map(svc.getAllChannels().map((c) => [c.key, c]));
      expect(byKey.get("email")).toMatchObject({
        enabled: true,
        config: {
          host: "smtp.example.com",
          user: "bot@example.com",
          to: "to@example.com",
          // 读面脱敏，但非空证明 env password 已读入
          password: "***",
        },
      });
      expect(byKey.get("slack")).toMatchObject({
        enabled: true,
        config: { webhookUrl: "https://hooks.slack.example/x" },
      });
      expect(byKey.get("dingtalk")).toMatchObject({
        enabled: true,
        config: { webhookUrl: "https://oapi.dingtalk.example/x" },
      });
      expect(byKey.get("wecom")).toMatchObject({
        enabled: true,
        config: { webhookUrl: "https://qy.wecom.example/x" },
      });
      expect(byKey.get("feishu")).toMatchObject({
        enabled: true,
        config: {
          webhookUrl: "https://open.feishu.example/x",
          secret: "***",
        },
      });

      // 发送面（ChannelConfigStore）与读面同源：env URL 已发布给渠道。
      expect(store.get("slack")).toEqual({
        webhookUrl: "https://hooks.slack.example/x",
        channel: "#alerts",
      });
      expect(store.get("dingtalk")).toEqual({
        webhookUrl: "https://oapi.dingtalk.example/x",
      });
    });
  });

  describe("getChannel", () => {
    it("should return the channel for a known key", () => {
      const ch = service.getChannel("email");
      expect(ch).toBeDefined();
      expect(ch!.key).toBe("email");
    });

    it("should return undefined for unknown key", () => {
      expect(service.getChannel("unknown")).toBeUndefined();
    });
  });

  describe("updateChannel", () => {
    it("should enable a channel", () => {
      service.updateChannel("slack", { enabled: true });
      expect(service.getChannel("slack")!.enabled).toBe(true);
    });

    it("should merge config fields", () => {
      service.updateChannel("dingtalk", {
        config: { webhookUrl: "https://oapi.dingtalk.com/robot/xxx" },
      });
      expect(service.getChannel("dingtalk")!.config.webhookUrl).toBe(
        "https://oapi.dingtalk.com/robot/xxx",
      );
    });

    // V4 (round-7): unknown keys used to escape as a bare Error → HTTP 500.
    // The channel key set is a fixed enum → 400 with the valid keys listed.
    it("should throw BadRequestException (400, not 500) for unknown channel key", () => {
      expect(() =>
        service.updateChannel("telegram", { enabled: true }),
      ).toThrow(BadRequestException);
      expect(() =>
        service.updateChannel("telegram", { enabled: true }),
      ).toThrow(/未知的通知渠道：telegram/);
      // 消息列出合法 key；N32 起 webhook 也是可配置渠道
      try {
        service.updateChannel("telegram", { enabled: true });
      } catch (e: unknown) {
        const msg = (e as Error).message;
        for (const key of ["email", "slack", "dingtalk", "wecom", "webhook"]) {
          expect(msg).toContain(key);
        }
      }
    });

    // N32 (round-9): the V4 repro — PATCH /channels/webhook — is now a
    // supported 200 path (config shape { url }), not a 400.
    it("PATCH /channels/webhook is accepted and publishes { url } to the store", () => {
      const updated = service.updateChannel("webhook", {
        enabled: true,
        config: { url: "https://example.com/hook" },
      });
      expect(updated.key).toBe("webhook");
      expect(updated.enabled).toBe(true);
      expect(updated.config.url).toBe("https://example.com/hook");
      expect(store.get("webhook")).toEqual({
        url: "https://example.com/hook",
      });
    });

    // V1 (round-7): saved config is published to the ChannelConfigStore that
    // the send path reads — raw values, not the masked read-surface echo.
    it("publishes saved config to the store consumed by the send path", () => {
      service.updateChannel("slack", {
        config: { webhookUrl: "https://saved.example.com/hook" },
      });
      expect(store.get("slack")).toEqual({
        webhookUrl: "https://saved.example.com/hook",
      });
    });

    it("store keeps the raw secret, never the '***' masked echo", () => {
      service.updateChannel("email", {
        config: { host: "smtp.example.com", password: "real-secret" },
      });
      // read surface is masked
      expect(service.getChannel("email")!.config.password).toBe("***");
      // send path sees the raw value
      expect(store.get("email")).toEqual({
        host: "smtp.example.com",
        password: "real-secret",
      });
      // a '***' round-trip does not poison the store either
      service.updateChannel("email", { config: { password: "***" } });
      expect(store.get("email")!.password).toBe("real-secret");
    });
  });

  // R8 (N29): testChannel must test the REQUESTED channel only, honor the
  // optional unsaved config override, and report the real per-channel result
  // instead of an unconditional success:true.
  // R2: the override is now a request-scoped argument to the channel's
  // send() — it is NEVER published to ChannelConfigStore. The old
  // test-time publish/restore dance is gone.
  describe("testChannel (N29 + R2)", () => {
    // The new flow calls NotificationService.testChannel(payload, key,
    // override) instead of sendToChannels. The spec mocks the dedicated
    // method on the partial mock used by the test module.
    const setTestChannel = (impl: (...args: any[]) => unknown) => {
      (notificationService as any).testChannel = jest.fn(impl);
    };

    it("should throw BadRequestException for unknown channel key", async () => {
      await expect(service.testChannel("telegram", {})).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.testChannel("telegram", {})).rejects.toThrow(
        /未知的通知渠道：telegram/,
      );
    });

    it("returns success only when the channel reports 'sent', with results", async () => {
      setTestChannel(async () => "sent");
      const result = await service.testChannel("slack", {});
      expect(result.success).toBe(true);
      expect(result.results).toEqual({ slack: "sent" });
      // only the requested channel is exercised — no full sendAll fan-out
      expect(notificationService.sendAll).not.toHaveBeenCalled();
    });

    it("SSRF-blocked channel is reported as failure, not fake OK", async () => {
      setTestChannel(async () => "blocked");
      const result = await service.testChannel("slack", {});
      expect(result.success).toBe(false);
      expect(result.message).toContain("blocked");
      expect(result.results).toEqual({ slack: "blocked" });
    });

    it("failed channel is reported as failure", async () => {
      setTestChannel(async () => "failed");
      const result = await service.testChannel("wecom", {});
      expect(result.success).toBe(false);
      expect(result.message).toContain("failed");
      expect(result.results).toEqual({ wecom: "failed" });
    });

    it("unconfigured channel (skipped) is reported as failure", async () => {
      setTestChannel(async () => "skipped");
      const result = await service.testChannel("email", {});
      expect(result.success).toBe(false);
      expect(result.message).toContain("not configured");
    });

    it("testChannel throwing still degrades to success:false", async () => {
      setTestChannel(async () => {
        throw new Error("SMTP connection failed");
      });
      const result = await service.testChannel("email", {});
      expect(result.success).toBe(false);
      expect(result.message).toContain("SMTP connection failed");
    });

    it("R2: optional config override is passed to the channel as request-scoped data, never written to the store", async () => {
      let receivedOverride: Record<string, string> | undefined;
      setTestChannel(
        async (_p: unknown, _c: unknown, override?: Record<string, string>) => {
          receivedOverride = override;
          return "sent";
        },
      );
      const result = await service.testChannel("slack", {
        webhookUrl: "https://unsaved.example.com/hook",
      });
      expect(result.success).toBe(true);
      // The override reaches the channel as a call argument — NOT the store.
      expect(receivedOverride).toEqual({
        webhookUrl: "https://unsaved.example.com/hook",
      });
      // store untouched: the empty default seeded by loadFromEnv.
      expect(store.get("slack")).toEqual({});
    });

    it("R2: a '***' masked-echo override is filtered out before reaching the channel, preserving the saved secret", async () => {
      service.updateChannel("email", {
        config: { host: "smtp.saved.com", password: "real-secret" },
      });
      let receivedOverride: Record<string, string> | undefined;
      setTestChannel(
        async (_p: unknown, _c: unknown, override?: Record<string, string>) => {
          receivedOverride = override;
          return "sent";
        },
      );
      await service.testChannel("email", {
        host: "smtp.unsaved.com",
        password: "***",
      });
      // override sent to channel has password stripped (echo would clobber
      // the saved secret inside the channel's merge logic)
      expect(receivedOverride).toEqual({ host: "smtp.unsaved.com" });
      // the saved config was never touched
      expect(store.get("email")).toEqual({
        host: "smtp.saved.com",
        password: "real-secret",
      });
    });

    it("R2: a concurrent test does not poison the channel for other code paths", async () => {
      // Two back-to-back tests with different overrides; the second must
      // not see the first's value in the store.
      setTestChannel(async () => "sent");
      await service.testChannel("slack", {
        webhookUrl: "https://first.example.com/hook",
      });
      await service.testChannel("slack", {
        webhookUrl: "https://second.example.com/hook",
      });
      expect(store.get("slack")).toEqual({});
      // the production send path (NotificationService.sendAll /
      // sendToChannels) was never called from testChannel
      expect(notificationService.sendAll).not.toHaveBeenCalled();
    });

    it("R2: when no override is supplied the channel is called with undefined and the store is not mutated", async () => {
      let receivedOverride: unknown = "sentinel";
      setTestChannel(
        async (_p: unknown, _c: unknown, override?: Record<string, string>) => {
          receivedOverride = override;
          return "sent";
        },
      );
      await service.testChannel("slack", {});
      // no override → undefined passed; channels fall back to saved+env
      expect(receivedOverride).toBeUndefined();
      expect(store.get("slack")).toEqual({});
    });
  });

  describe("sendTest", () => {
    // R8 (N29): all requested channels disabled → zero delivery attempts.
    // An empty fan-out must NOT report success ("fake OK" class bug).
    it("should fail with an explicit message when all requested channels are disabled", async () => {
      // all channels disabled by default
      const result = await service.sendTest({
        channels: ["email", "slack"],
        title: "Test",
        content: "hello",
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("No enabled channels");
      expect(result.results).toEqual({});
      // notificationService methods not called since channels disabled
    });

    it("should fail when the requested channel list is empty", async () => {
      const result = await service.sendTest({
        channels: [],
        title: "Test",
        content: "hello",
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("No enabled channels");
    });

    it("should call the correct channel method when enabled", async () => {
      service.updateChannel("slack", { enabled: true });
      const mockSlackSend = jest.fn().mockResolvedValue(undefined);
      (notificationService as any)["slack"] = { send: mockSlackSend };

      const result = await service.sendTest({
        channels: ["slack"],
        title: "Alert",
        content: "Task failed",
      });
      expect(result.success).toBe(true);
      expect(mockSlackSend).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Alert", content: "Task failed" }),
      );
    });

    // P2（2026-12-07 审计）：sendTest 与 sendAll 同口径，secret 形态字符串
    // 在外发前必须已脱敏。
    it("P2: sanitizes secret-shaped title/content before dispatch", async () => {
      service.updateChannel("slack", { enabled: true });
      const mockSlackSend = jest.fn().mockResolvedValue("sent");
      (notificationService as any)["slack"] = { send: mockSlackSend };

      await service.sendTest({
        channels: ["slack"],
        title: "token=abc123",
        content: "password=abc123",
      });

      const sent = mockSlackSend.mock.calls[0][0];
      expect(sent.title).toBe("token=[REDACTED]");
      expect(sent.content).toBe("password=[REDACTED]");
      expect(JSON.stringify(sent)).not.toContain("abc123");
    });

    it("should return failure when channel send throws", async () => {
      service.updateChannel("wecom", { enabled: true });
      const mockWecomSend = jest
        .fn()
        .mockRejectedValue(new Error("webhook error"));
      (notificationService as any)["wecom"] = { send: mockWecomSend };

      const result = await service.sendTest({
        channels: ["wecom"],
        title: "Test",
        content: "content",
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("webhook error");
    });

    // V2 (round-7): channels report 'blocked'/'failed' statuses instead of
    // throwing — sendTest must reflect that in success/message/results so the
    // admin "test" button can't show OK for a blocked delivery.
    it("reports blocked channels as failure with per-channel results", async () => {
      service.updateChannel("slack", { enabled: true });
      (notificationService as any)["slack"] = {
        send: jest.fn().mockResolvedValue("blocked"),
      };

      const result = await service.sendTest({
        channels: ["slack"],
        title: "Test",
        content: "content",
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("slack=blocked");
      expect(result.results).toEqual({ slack: "blocked" });
    });

    // R32-A2: 契约写在 dto/notification-response.dto.ts:34——「当所有目标通道
    // 都失败/跳过时为 false」。实现此前只把 blocked/failed 判失败：一个
    // **已启用但没有配置**的渠道返回 'skipped'（零次投递尝试），sendTest 却
    // 回 success:true + "Test notification sent"。这正是 testChannel 已经修好
    // （N29）、sendTest 漏掉的同一类 "fake OK"。
    it("R32-A2: 已启用但未配置（skipped）的渠道不得报 success", async () => {
      service.updateChannel("slack", { enabled: true });
      (notificationService as any)["slack"] = {
        send: jest.fn().mockResolvedValue("skipped"),
      };

      const result = await service.sendTest({
        channels: ["slack"],
        title: "Test",
        content: "content",
      });

      expect(result.success).toBe(false);
      expect(result.message).toContain("slack=skipped");
      expect(result.results).toEqual({ slack: "skipped" });
    });

    // 反向钉子：本方法的既有语义是「任一路非 sent 即失败」（blocked/failed
    // 早已如此，见上一条 spec），skipped 必须与之一致——否则同一个回执里
    // "一路没发出去"记 success 还是 failure，取决于它撞上哪个状态值。
    it("R32-A2: 一路 sent + 一路 skipped 仍报失败（任一路非 sent 即失败）", async () => {
      service.updateChannel("slack", { enabled: true });
      service.updateChannel("wecom", { enabled: true });
      (notificationService as any)["slack"] = {
        send: jest.fn().mockResolvedValue("sent"),
      };
      (notificationService as any)["wecom"] = {
        send: jest.fn().mockResolvedValue("skipped"),
      };

      const result = await service.sendTest({
        channels: ["slack", "wecom"],
        title: "Test",
        content: "content",
      });

      expect(result.success).toBe(false);
      expect(result.message).toContain("wecom=skipped");
      expect(result.results).toEqual({ slack: "sent", wecom: "skipped" });
    });

    it("reports successful sends with per-channel results", async () => {
      service.updateChannel("slack", { enabled: true });
      (notificationService as any)["slack"] = {
        send: jest.fn().mockResolvedValue("sent"),
      };

      const result = await service.sendTest({
        channels: ["slack"],
        title: "Test",
        content: "content",
      });
      expect(result.success).toBe(true);
      expect(result.results).toEqual({ slack: "sent" });
    });
  });

  // N11: the read surface must never leak SMTP credentials — password-type
  // config fields are masked to '***', and the sentinel must not overwrite
  // the stored secret when admin-web echoes it back through PATCH.
  describe("secret masking (N11)", () => {
    const buildService = async () => {
      const env: Record<string, unknown> = {
        "notification.email.host": "smtp.example.com",
        "notification.email.user": "bot@example.com",
        "notification.email.to": "dest@example.com",
        "notification.email.pass": "s3cret-smtp",
        "notification.slackWebhook": "https://hooks.slack.com/services/T/B/X",
      };
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          NotificationConfigService,
          {
            provide: ConfigService,
            useValue: { get: jest.fn((key: string) => env[key]) },
          },
          { provide: NotificationService, useValue: { sendAll: jest.fn() } },
          { provide: ChannelConfigStore, useValue: new ChannelConfigStore() },
        ],
      }).compile();
      return module.get(NotificationConfigService);
    };

    it("getAllChannels masks email password but keeps non-secret fields", async () => {
      const svc = await buildService();
      const email = svc.getAllChannels().find((c) => c.key === "email")!;
      expect(email.config.password).toBe("***");
      expect(email.config.host).toBe("smtp.example.com");
      // slack webhookUrl is not a password-class field — left intact
      const slack = svc.getAllChannels().find((c) => c.key === "slack")!;
      expect(slack.config.webhookUrl).toBe(
        "https://hooks.slack.com/services/T/B/X",
      );
    });

    it("getChannel and updateChannel responses are masked too", async () => {
      const svc = await buildService();
      expect(svc.getChannel("email")!.config.password).toBe("***");
      const updated = svc.updateChannel("email", {
        config: { password: "new-secret", host: "smtp2.example.com" },
      });
      expect(updated.config.password).toBe("***");
      expect(updated.config.host).toBe("smtp2.example.com");
    });

    it('a "***" round-trip from the client does not overwrite the stored secret', async () => {
      const svc = await buildService();
      svc.updateChannel("email", {
        config: { password: "***", host: "smtp.example.com" },
      });
      const stored = (svc as any).channelConfigs.get("email").config;
      expect(stored.password).toBe("s3cret-smtp");
    });

    it("a real new password is persisted", async () => {
      const svc = await buildService();
      svc.updateChannel("email", { config: { password: "rotated" } });
      const stored = (svc as any).channelConfigs.get("email").config;
      expect(stored.password).toBe("rotated");
    });
  });

  // N32 (round-9): webhook 渠道的 URL 常把凭据放在 query（?access_token=…）。
  // N11 的 SECRET_FIELD_RE 因此也套用到 URL query 参数名上——读面（GET/
  // PATCH 响应）掩码，store 与发送路径保持原值，掩码回显不得覆盖真实值。
  describe("URL query secret masking (N32)", () => {
    const TOKEN_URL =
      "https://hooks.example.com/notify?access_token=s3cr3t-value&format=json";

    it("masks secret-class query params in url values on the read surface", () => {
      service.updateChannel("webhook", {
        config: { url: TOKEN_URL },
      });
      const read = service.getChannel("webhook")!.config.url;
      expect(read).toBe(
        "https://hooks.example.com/notify?access_token=***&format=json",
      );
      expect(read).not.toContain("s3cr3t-value");
      // PATCH 响应同样脱敏
      expect(service.updateChannel("webhook", { config: {} }).config.url).toBe(
        read,
      );
    });

    it("keeps the raw url in the store consumed by the send path", () => {
      service.updateChannel("webhook", { config: { url: TOKEN_URL } });
      expect(store.get("webhook")).toEqual({ url: TOKEN_URL });
    });

    it('a masked "?…=***" round-trip does not overwrite the stored url', () => {
      service.updateChannel("webhook", { config: { url: TOKEN_URL } });
      service.updateChannel("webhook", {
        config: {
          url: "https://hooks.example.com/notify?access_token=***&format=json",
        },
      });
      expect(store.get("webhook")).toEqual({ url: TOKEN_URL });
    });

    it("a genuinely new url (no masked echo) replaces the stored one", () => {
      service.updateChannel("webhook", { config: { url: TOKEN_URL } });
      service.updateChannel("webhook", {
        config: { url: "https://hooks.example.com/other?token=new-value" },
      });
      expect(store.get("webhook")).toEqual({
        url: "https://hooks.example.com/other?token=new-value",
      });
      expect(service.getChannel("webhook")!.config.url).toBe(
        "https://hooks.example.com/other?token=***",
      );
    });

    // R150-A1（出站面审计 · 轴3）：本用例原来钉的是「?key= 不是机密，读面
    // 原样回显」。该判断与本模块**自己的**日志脱敏口径冲突——
    // channels/log-safe-url.util.ts 的 SECRET_QUERY_PARAM_RE 含 key|sign，理由
    // 就写在它的头注里（"dingtalk/wecom 的 ?access_token=、企业微信的 ?key="）。
    // WeCom 群机器人 URL 的形态是 /cgi-bin/webhook/send?key=<凭据>，那个 key
    // 就是全部认证材料：不进日志、却进 GET/PATCH 响应体，等于把同一个值按
    // 两个口径分类。现口径统一为"宁可多掩"（掩码只作用于读面回显，store 与
    // 发送路径恒为原值；掩码回传由 isMaskedEcho 拦下，不会覆盖真实凭据）。
    it("?key= 按机密处理（WeCom 机器人凭据），而 format/x 类参数照旧保留", () => {
      service.updateChannel("webhook", {
        config: { url: "https://example.com/hook?key=plain&x=1&format=json" },
      });
      expect(service.getChannel("webhook")!.config.url).toBe(
        "https://example.com/hook?key=***&x=1&format=json",
      );
      // store（发送路径）不受掩码影响
      expect(store.get("webhook")).toEqual({
        url: "https://example.com/hook?key=plain&x=1&format=json",
      });
    });

    it("?key=*** 的掩码回传不覆盖真实凭据（往返安全）", () => {
      service.updateChannel("webhook", {
        config: { url: "https://example.com/hook?key=plain&x=1" },
      });
      service.updateChannel("webhook", {
        config: { url: "https://example.com/hook?key=***&x=1" },
      });
      expect(store.get("webhook")).toEqual({
        url: "https://example.com/hook?key=plain&x=1",
      });
    });

    it("covers dingtalk webhookUrl values carrying access_token too", () => {
      service.updateChannel("dingtalk", {
        config: {
          webhookUrl: "https://oapi.dingtalk.com/robot/send?access_token=abc",
        },
      });
      expect(service.getChannel("dingtalk")!.config.webhookUrl).toBe(
        "https://oapi.dingtalk.com/robot/send?access_token=***",
      );
      // 字段名规则不变：password 类仍整体掩码
      expect(store.get("dingtalk")).toEqual({
        webhookUrl: "https://oapi.dingtalk.com/robot/send?access_token=abc",
      });
    });
  });

  // N37 (round-10): the enabled flag travels with the config into the store
  // the send path reads — a disabled channel's saved url must not silently
  // reroute /notification/send traffic (WebhookChannel gates on isEnabled).
  describe("enabled propagation to the send path (N37)", () => {
    it("PATCH { enabled } alone publishes the flag to the store", () => {
      service.updateChannel("webhook", {
        config: { url: "https://example.com/hook" },
      });
      // config-only PATCH keeps the (default) disabled state visible
      expect(store.isEnabled("webhook")).toBe(false);
      service.updateChannel("webhook", { enabled: true });
      expect(store.isEnabled("webhook")).toBe(true);
      service.updateChannel("webhook", { enabled: false });
      expect(store.isEnabled("webhook")).toBe(false);
      // the saved config itself is untouched by enabled-only PATCHes
      expect(store.get("webhook")).toEqual({
        url: "https://example.com/hook",
      });
    });

    it("PATCH { enabled, config } publishes both in one sync", () => {
      service.updateChannel("webhook", {
        enabled: true,
        config: { url: "https://example.com/hook" },
      });
      expect(store.isEnabled("webhook")).toBe(true);
      expect(store.get("webhook")).toEqual({
        url: "https://example.com/hook",
      });
    });

    it("R2/N37: testChannel does not modify the store (override reaches the channel as a call argument, not via the store)", async () => {
      service.updateChannel("webhook", {
        config: { url: "https://saved.example.com/hook" },
      });
      expect(store.isEnabled("webhook")).toBe(false);
      let receivedOverride: Record<string, string> | undefined;
      (notificationService as any).testChannel = jest.fn(
        async (_p: unknown, _c: unknown, override?: Record<string, string>) => {
          receivedOverride = override;
          return "sent";
        },
      );
      const result = await service.testChannel("webhook", {});
      expect(result.success).toBe(true);
      // The override is undefined (no admin-form body was supplied). The
      // channel's WebhookChannel.send reads saved+enabled itself; this
      // service no longer pins the enabled flag into the global store.
      expect(receivedOverride).toBeUndefined();
      // store was never mutated by the test send
      expect(store.isEnabled("webhook")).toBe(false);
      expect(store.get("webhook")).toEqual({
        url: "https://saved.example.com/hook",
      });
    });

    it("R2/N37: an admin-form url override reaches the channel via the override argument, store stays clean", async () => {
      service.updateChannel("webhook", {
        enabled: true,
        config: { url: "https://saved.example.com/hook" },
      });
      let receivedOverride: Record<string, string> | undefined;
      (notificationService as any).testChannel = jest.fn(
        async (_p: unknown, _c: unknown, override?: Record<string, string>) => {
          receivedOverride = override;
          return "sent";
        },
      );
      const result = await service.testChannel("webhook", {
        url: "https://unsaved.example.com/hook",
      });
      expect(result.success).toBe(true);
      expect(receivedOverride).toEqual({
        url: "https://unsaved.example.com/hook",
      });
      // store is exactly what the admin PATCH-ed — override never written
      expect(store.isEnabled("webhook")).toBe(true);
      expect(store.get("webhook")).toEqual({
        url: "https://saved.example.com/hook",
      });
    });
  });
});

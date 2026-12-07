import { ConfigService } from "@nestjs/config";
// R32-A2: 出站日志凭据脱敏的断言需要拦 Logger 输出（见文件末尾的 describe）
import { Logger } from "@nestjs/common";
import axios from "axios";
import * as nodemailer from "nodemailer";
import { createHmac } from "node:crypto";

jest.mock("axios");
jest.mock("nodemailer");
// V3 (round-7): assertSafeHttpUrl resolves hostnames via real DNS — dev
// machines behind a TUN/proxy stack hand out 198.18.0.0/15 answers (now on
// the deny list), which would make these tests environment-dependent.
// Mock the resolver so hostnames always "resolve" to a public address;
// IP-literal SSRF cases are unaffected.
jest.mock("node:dns/promises", () => ({
  lookup: jest.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
}));

const mockedAxios = axios as jest.Mocked<typeof axios>;

import { DingtalkChannel } from "../dingtalk.channel";
import { WecomChannel } from "../wecom.channel";
import { WebhookChannel } from "../webhook.channel";
import { EmailChannel } from "../email.channel";
import { SlackChannel } from "../slack.channel";
// NF-05: 飞书自定义机器人渠道
import { FeishuChannel } from "../feishu.channel";
import { ChannelConfigStore } from "../../channel-config.store";

function makeConfig(values: Record<string, any>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

// V1: a store pre-seeded with saved channel configs (what PATCH
// /notification/channels/:key persists at runtime).
function makeStore(values: Record<string, Record<string, string>> = {}) {
  const store = new ChannelConfigStore();
  for (const [key, config] of Object.entries(values)) store.set(key, config);
  return store;
}

// ────────────────────────────────────────────────────────────
// DingtalkChannel
// ────────────────────────────────────────────────────────────
describe("DingtalkChannel", () => {
  const payload = { title: "Test Alert", content: "Something happened" };

  it("skips (status 'skipped') when webhook URL is not configured", async () => {
    const channel = new DingtalkChannel(makeConfig({}), makeStore());
    await expect(channel.send(payload)).resolves.toBe("skipped");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it("posts markdown message to configured webhook", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const channel = new DingtalkChannel(
      makeConfig({
        "notification.dingtalkWebhook":
          "https://oapi.dingtalk.com/robot/send?access_token=xxx",
      }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("sent");
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://oapi.dingtalk.com/robot/send?access_token=xxx",
      expect.objectContaining({
        msgtype: "markdown",
        markdown: expect.objectContaining({ title: "Test Alert" }),
      }),
      expect.objectContaining({ timeout: 10_000 }),
    );
  });

  it("logs error and returns 'failed' when post fails", async () => {
    mockedAxios.post = jest.fn().mockRejectedValue(new Error("network error"));
    const channel = new DingtalkChannel(
      makeConfig({
        "notification.dingtalkWebhook": "https://example.com/hook",
      }),
      makeStore(),
    );
    // Should not throw even when axios fails on all retries
    await expect(channel.send(payload)).resolves.toBe("failed");
  });

  // V1: saved channel config wins over the env default
  it("prefers saved channel config over env webhook", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const channel = new DingtalkChannel(
      makeConfig({ "notification.dingtalkWebhook": "https://env.example.com" }),
      makeStore({ dingtalk: { webhookUrl: "https://saved.example.com" } }),
    );
    await channel.send(payload);
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://saved.example.com",
      expect.anything(),
      expect.anything(),
    );
  });

  // V1: empty saved value falls back to env (维持现 env 行为)
  it("falls back to env when saved config has no webhookUrl", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const channel = new DingtalkChannel(
      makeConfig({ "notification.dingtalkWebhook": "https://env.example.com" }),
      makeStore({ dingtalk: { webhookUrl: "" } }),
    );
    await channel.send(payload);
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://env.example.com",
      expect.anything(),
      expect.anything(),
    );
  });
});

// ────────────────────────────────────────────────────────────
// WecomChannel
// ────────────────────────────────────────────────────────────
describe("WecomChannel", () => {
  const payload = { title: "Wecom Alert", content: "Details here" };

  beforeEach(() => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
  });

  it("skips (status 'skipped') when webhook URL is not configured", async () => {
    const channel = new WecomChannel(makeConfig({}), makeStore());
    await expect(channel.send(payload)).resolves.toBe("skipped");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it("posts markdown message to configured webhook", async () => {
    const channel = new WecomChannel(
      makeConfig({
        "notification.wecomWebhook":
          "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxx",
      }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("sent");
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxx",
      expect.objectContaining({
        msgtype: "markdown",
        markdown: expect.objectContaining({
          content: expect.stringContaining("Wecom Alert"),
        }),
      }),
      expect.objectContaining({ timeout: 10_000 }),
    );
  });

  it("logs error and returns 'failed' when post fails", async () => {
    mockedAxios.post = jest
      .fn()
      .mockRejectedValue(new Error("connection refused"));
    const channel = new WecomChannel(
      makeConfig({ "notification.wecomWebhook": "https://example.com/hook" }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("failed");
  });

  // V1: saved channel config wins over the env default
  it("prefers saved channel config over env webhook", async () => {
    const channel = new WecomChannel(
      makeConfig({ "notification.wecomWebhook": "https://env.example.com" }),
      makeStore({ wecom: { webhookUrl: "https://saved.example.com" } }),
    );
    await channel.send(payload);
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://saved.example.com",
      expect.anything(),
      expect.anything(),
    );
  });
});

// ────────────────────────────────────────────────────────────
// WebhookChannel
// ────────────────────────────────────────────────────────────
describe("WebhookChannel", () => {
  const payload = {
    title: "Webhook Test",
    content: "Body text",
    level: "error" as any,
  };

  beforeEach(() => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
  });

  it("skips (status 'skipped') when URL is not configured", async () => {
    const channel = new WebhookChannel(makeStore());
    await expect(channel.send(payload)).resolves.toBe("skipped");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  // V1/V5: the target comes from the per-request url argument or the saved
  // channel config — the never-defined `notification.webhookUrl` env key is
  // gone (dead reference removed in round 7).
  // N32 (round-9) made "webhook" PATCH-able with config shape `{ url }`;
  // N37 (round-10) fixes the resolution chain: explicit request argument >
  // saved AND enabled channel config > env fallback (none for webhook).
  it("uses saved channel config when no explicit URL passed", async () => {
    const channel = new WebhookChannel(
      makeStore({ webhook: { url: "https://example.com/notify" } }),
    );
    await expect(channel.send(payload)).resolves.toBe("sent");
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://example.com/notify",
      expect.objectContaining({ title: "Webhook Test", level: "error" }),
      expect.objectContaining({
        headers: { "Content-Type": "application/json" },
      }),
    );
  });

  // N37 (round-10): updates the round-9 "prefers saved channel config url
  // over the explicit URL argument (N32 config-first)" case — an explicit
  // per-request url must never be silently rerouted to the saved config.
  it("prefers the explicit URL argument over the saved channel config (N37)", async () => {
    const channel = new WebhookChannel(
      makeStore({ webhook: { url: "https://config-url.com" } }),
    );
    await channel.send(payload, "https://example.com/override");
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://example.com/override",
      expect.any(Object),
      expect.any(Object),
    );
  });

  // N37: a DISABLED channel's saved url must not take effect either — the
  // send falls back to the explicit argument (here) / nothing (below).
  it("ignores the saved config url when the channel is disabled (N37)", async () => {
    const store = new ChannelConfigStore();
    store.set("webhook", { url: "https://config-url.com" }, false);
    const channel = new WebhookChannel(store);
    await expect(channel.send(payload)).resolves.toBe("skipped");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it("falls back to the explicit URL argument when the channel is disabled (N37)", async () => {
    const store = new ChannelConfigStore();
    store.set("webhook", { url: "https://config-url.com" }, false);
    const channel = new WebhookChannel(store);
    await channel.send(payload, "https://example.com/override");
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://example.com/override",
      expect.any(Object),
      expect.any(Object),
    );
  });

  it("falls back to the explicit URL argument when no config url is saved", async () => {
    const channel = new WebhookChannel(makeStore({ webhook: { url: "" } }));
    await channel.send(payload, "https://example.com/override");
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://example.com/override",
      expect.any(Object),
      expect.any(Object),
    );
  });

  it("NOTIF-001: refuses loopback URL and reports 'blocked'", async () => {
    const channel = new WebhookChannel(makeStore());
    await expect(channel.send(payload, "http://127.0.0.1:9000")).resolves.toBe(
      "blocked",
    );
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it("NOTIF-001: refuses AWS metadata URL and reports 'blocked'", async () => {
    const channel = new WebhookChannel(makeStore());
    await expect(
      channel.send(payload, "http://169.254.169.254/latest"),
    ).resolves.toBe("blocked");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it("NOTIF-001: refuses private RFC1918 URL and reports 'blocked'", async () => {
    const channel = new WebhookChannel(makeStore());
    await expect(channel.send(payload, "http://10.0.0.5/admin")).resolves.toBe(
      "blocked",
    );
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  // V3 (round-7): the TUN-occupied benchmark range used to bypass the guard
  it("V3: refuses RFC 2544 benchmark URL (198.18.0.0/15)", async () => {
    const channel = new WebhookChannel(makeStore());
    await expect(
      channel.send(payload, "http://198.18.0.1:9999/webhook"),
    ).resolves.toBe("blocked");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  // V3 (round-7): CGNAT (Tailscale) range
  it("V3: refuses CGNAT URL (100.64.0.0/10)", async () => {
    const channel = new WebhookChannel(makeStore());
    await expect(
      channel.send(payload, "http://100.64.0.1:9999/webhook"),
    ).resolves.toBe("blocked");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it("NOTIF-001: refuses non-http(s) schemes", async () => {
    const channel = new WebhookChannel(makeStore());
    await expect(channel.send(payload, "file:///etc/passwd")).resolves.toBe(
      "blocked",
    );
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it("includes level=info as default when level not provided", async () => {
    const channel = new WebhookChannel(
      makeStore({ webhook: { url: "https://example.com/notify" } }),
    );
    await channel.send({ title: "No level", content: "content" });
    expect(mockedAxios.post).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ level: "info" }),
      expect.any(Object),
    );
  });

  it("logs error and returns 'failed' when post fails", async () => {
    mockedAxios.post = jest.fn().mockRejectedValue(new Error("timeout"));
    const channel = new WebhookChannel(
      makeStore({ webhook: { url: "https://example.com/notify" } }),
    );
    await expect(channel.send(payload)).resolves.toBe("failed");
  });
});

// ────────────────────────────────────────────────────────────
// F-3: dingtalk/wecom/slack channels share the SSRF chokepoint
// ────────────────────────────────────────────────────────────
describe("F-3: SSRF guard on env-configured notification channels", () => {
  const payload = { title: "F3", content: "body" } as any;

  beforeEach(() => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
  });

  it("DingtalkChannel: refuses metadata URL and reports 'blocked'", async () => {
    const channel = new DingtalkChannel(
      makeConfig({
        "notification.dingtalkWebhook": "http://169.254.169.254/hook",
      }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("blocked");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it("DingtalkChannel: refuses loopback URL and reports 'blocked'", async () => {
    const channel = new DingtalkChannel(
      makeConfig({
        "notification.dingtalkWebhook": "http://127.0.0.1:9000/hook",
      }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("blocked");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it("WecomChannel: refuses private RFC1918 URL and reports 'blocked'", async () => {
    const channel = new WecomChannel(
      makeConfig({ "notification.wecomWebhook": "http://10.0.0.5/hook" }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("blocked");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it("SlackChannel: refuses metadata URL and reports 'blocked'", async () => {
    const channel = new SlackChannel(
      makeConfig({
        "notification.slackWebhook": "http://169.254.169.254/latest",
      }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("blocked");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it("still delivers to a public webhook URL", async () => {
    const channel = new DingtalkChannel(
      makeConfig({
        "notification.dingtalkWebhook":
          "https://oapi.dingtalk.com/robot/send?access_token=xxx",
      }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("sent");
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://oapi.dingtalk.com/robot/send?access_token=xxx",
      expect.anything(),
      expect.anything(),
    );
  });
});

// ────────────────────────────────────────────────────────────
// SlackChannel — V1 config precedence
// ────────────────────────────────────────────────────────────
describe("SlackChannel config precedence (V1)", () => {
  const payload = { title: "Slack V1", content: "body" } as any;

  beforeEach(() => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
  });

  it("prefers saved channel config over env webhook", async () => {
    const channel = new SlackChannel(
      makeConfig({ "notification.slackWebhook": "https://env.example.com" }),
      makeStore({ slack: { webhookUrl: "https://saved.example.com" } }),
    );
    await channel.send(payload);
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://saved.example.com",
      expect.anything(),
      expect.anything(),
    );
  });

  it("falls back to env when nothing was saved", async () => {
    const channel = new SlackChannel(
      makeConfig({ "notification.slackWebhook": "https://env.example.com" }),
      makeStore(),
    );
    await channel.send(payload);
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://env.example.com",
      expect.anything(),
      expect.anything(),
    );
  });
});

// ────────────────────────────────────────────────────────────
// EmailChannel
// ────────────────────────────────────────────────────────────
describe("EmailChannel", () => {
  const payload = { title: "Email Subject", content: "Email body text" };
  let sendMailMock: jest.Mock;
  let createTransportSpy: jest.SpyInstance;

  beforeEach(() => {
    sendMailMock = jest.fn().mockResolvedValue({ messageId: "123" });
    createTransportSpy = jest
      .spyOn(nodemailer, "createTransport")
      .mockReturnValue({ sendMail: sendMailMock } as any);
  });

  afterEach(() => {
    createTransportSpy.mockRestore();
  });

  it("skips (status 'skipped') when email config is incomplete", async () => {
    const channel = new EmailChannel(makeConfig({}), makeStore());
    await expect(channel.send(payload)).resolves.toBe("skipped");
    expect(createTransportSpy).not.toHaveBeenCalled();
  });

  it("skips when host is missing", async () => {
    const channel = new EmailChannel(
      makeConfig({
        "notification.email.user": "u",
        "notification.email.to": "to@x.com",
      }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("skipped");
    expect(createTransportSpy).not.toHaveBeenCalled();
  });

  it("sends email when fully configured", async () => {
    const channel = new EmailChannel(
      makeConfig({
        "notification.email.host": "smtp.example.com",
        "notification.email.user": "user@example.com",
        "notification.email.to": "dest@example.com",
        "notification.email.pass": "secret",
        "notification.email.port": 465,
        "notification.email.secure": true,
        "notification.email.from": "from@example.com",
      }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("sent");
    expect(createTransportSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "smtp.example.com",
        port: 465,
        secure: true,
      }),
    );
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "dest@example.com",
        subject: "Email Subject",
        text: "Email body text",
      }),
    );
  });

  it("uses user as from when from is not configured", async () => {
    const channel = new EmailChannel(
      makeConfig({
        "notification.email.host": "smtp.example.com",
        "notification.email.user": "user@example.com",
        "notification.email.to": "dest@example.com",
      }),
      makeStore(),
    );
    await channel.send(payload);
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({ from: "user@example.com" }),
    );
  });

  it("LOG-INJ 反证：邮件标题里的换行/ESC 不伪造日志行、不残留控制字符", async () => {
    const logSpy = jest.spyOn(Logger.prototype, "log").mockImplementation();
    try {
      const channel = new EmailChannel(
        makeConfig({
          "notification.email.host": "smtp.example.com",
          "notification.email.user": "user@example.com",
          "notification.email.to": "dest@example.com",
        }),
        makeStore(),
      );
      const evilTitle = "Subject\nERROR: forged root login\x1b[2J\x00";
      await expect(
        channel.send({ title: evilTitle, content: "body" }),
      ).resolves.toBe("sent");

      const messages = logSpy.mock.calls.map((c) => String(c[0]));
      const sent = messages.find((m) => m.startsWith("[Email] sent:"));
      expect(sent).toBeDefined();
      expect(sent).not.toMatch(/[\p{Cc}\p{Cf}]/u);
      expect(sent).toContain("Subject\\nERROR: forged root login\\x1b[2J\\x00");
      expect(messages.some((m) => m.startsWith("ERROR: forged"))).toBe(false);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("logs error and returns 'failed' when sendMail fails", async () => {
    sendMailMock.mockRejectedValue(new Error("SMTP error"));
    const channel = new EmailChannel(
      makeConfig({
        "notification.email.host": "smtp.example.com",
        "notification.email.user": "user@example.com",
        "notification.email.to": "dest@example.com",
      }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("failed");
  });

  // V1: SMTP settings saved via PATCH /channels/email drive the actual send,
  // env is fallback only. The RAW stored password (not the '***' masked echo)
  // must reach the transporter.
  it("prefers saved SMTP config over env, including the raw password", async () => {
    const channel = new EmailChannel(
      makeConfig({
        "notification.email.host": "env.example.com",
        "notification.email.user": "env@example.com",
        "notification.email.to": "env-dest@example.com",
        "notification.email.pass": "env-pass",
        "notification.email.port": 465,
        "notification.email.secure": true,
      }),
      makeStore({
        email: {
          host: "saved.example.com",
          port: "587",
          secure: "false",
          user: "saved@example.com",
          password: "real-smtp-secret",
          from: "saved-from@example.com",
          to: "saved-dest@example.com",
        },
      }),
    );
    await channel.send(payload);
    expect(createTransportSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "saved.example.com",
        port: 587,
        secure: false,
        auth: { user: "saved@example.com", pass: "real-smtp-secret" },
      }),
    );
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "saved-from@example.com",
        to: "saved-dest@example.com",
      }),
    );
  });
});

// ────────────────────────────────────────────────────────────
// R2: per-call config override
//
// testChannel no longer publishes the override to the global
// ChannelConfigStore — it passes it as a request-scoped argument to
// the channel's send(). The override wins over the saved+env value for
// one call only; the store is never mutated.
// ────────────────────────────────────────────────────────────
describe("R2: per-call config override reaches the channel without mutating the store", () => {
  const payload = { title: "Override Test", content: "body" } as any;
  let sendMailMock: jest.Mock;
  let createTransportSpy: jest.SpyInstance;

  beforeEach(() => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    sendMailMock = jest.fn().mockResolvedValue({ messageId: "123" });
    createTransportSpy = jest
      .spyOn(nodemailer, "createTransport")
      .mockReturnValue({ sendMail: sendMailMock } as any);
  });

  afterEach(() => {
    createTransportSpy.mockRestore();
  });

  it("SlackChannel: override wins over saved, env not consulted", async () => {
    const channel = new SlackChannel(
      makeConfig({ "notification.slackWebhook": "https://env.example.com" }),
      makeStore({ slack: { webhookUrl: "https://saved.example.com" } }),
    );
    await channel.send(payload, {
      webhookUrl: "https://override.example.com",
    });
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://override.example.com",
      expect.anything(),
      expect.anything(),
    );
  });

  it("SlackChannel: override is request-scoped — store is not written", async () => {
    const store = makeStore({
      slack: { webhookUrl: "https://saved.example.com" },
    });
    const channel = new SlackChannel(makeConfig({}), store);
    await channel.send(payload, {
      webhookUrl: "https://override.example.com",
    });
    // store still has only what the admin PATCH-ed
    expect(store.get("slack")).toEqual({
      webhookUrl: "https://saved.example.com",
    });
  });

  it("WebhookChannel: override.url wins over saved url (N37 gating stays in effect for saved url, override bypasses)", async () => {
    const store = new ChannelConfigStore();
    store.set("webhook", { url: "https://saved.example.com" }, false); // disabled
    const channel = new WebhookChannel(store);
    // override bypasses the disabled flag (explicit per-call semantics)
    await channel.send(payload, undefined, {
      url: "https://override.example.com",
    });
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://override.example.com",
      expect.anything(),
      expect.anything(),
    );
  });

  it("EmailChannel: a '***' override for password falls through to saved secret", async () => {
    const channel = new EmailChannel(
      makeConfig({}),
      makeStore({
        email: {
          host: "smtp.saved.com",
          port: "587",
          secure: "false",
          user: "saved@example.com",
          password: "real-smtp-secret",
          to: "saved-dest@example.com",
        },
      }),
    );
    await channel.send(payload, {
      host: "smtp.unsaved.com",
      password: "***", // masked echo from the admin form
    });
    // nodemailer was created with the SAVED password, not "***"
    expect(createTransportSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "smtp.unsaved.com",
        auth: { user: "saved@example.com", pass: "real-smtp-secret" },
      }),
    );
  });
});

// ────────────────────────────────────────────────────────────
// R3: SSRF first-hop bypass via redirects — every axios call guarded by
// assertSafeHttpUrl must pin maxRedirects: 0 so a 3xx cannot hop the
// validated public URL into a private/metadata target.
// ────────────────────────────────────────────────────────────
describe("R3: redirects refused (maxRedirects: 0)", () => {
  const payload = { title: "R3", content: "body" };

  beforeEach(() => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
  });

  const postConfigOf = (callIndex = 0) =>
    (mockedAxios.post as jest.Mock).mock.calls[callIndex][2];

  it("DingtalkChannel sends with maxRedirects: 0", async () => {
    const channel = new DingtalkChannel(
      makeConfig({
        "notification.dingtalkWebhook": "https://oapi.dingtalk.com/robot/send",
      }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("sent");
    expect(postConfigOf()).toEqual(
      expect.objectContaining({ maxRedirects: 0 }),
    );
  });

  it("WecomChannel sends with maxRedirects: 0", async () => {
    const channel = new WecomChannel(
      makeConfig({
        "notification.wecomWebhook": "https://qyapi.weixin.qq.com/hook",
      }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("sent");
    expect(postConfigOf()).toEqual(
      expect.objectContaining({ maxRedirects: 0 }),
    );
  });

  it("SlackChannel sends with maxRedirects: 0", async () => {
    const channel = new SlackChannel(
      makeConfig({ "notification.slackWebhook": "https://hooks.slack.com/x" }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("sent");
    expect(postConfigOf()).toEqual(
      expect.objectContaining({ maxRedirects: 0 }),
    );
  });

  it("WebhookChannel sends with maxRedirects: 0", async () => {
    const channel = new WebhookChannel(makeStore());
    await channel.send(payload, "https://target.example.com/hook");
    expect(postConfigOf()).toEqual(
      expect.objectContaining({ maxRedirects: 0 }),
    );
  });

  it("WebhookChannel: a 302 response is a FAILURE, not a followed hop (status 'failed')", async () => {
    // With maxRedirects: 0 axios rejects 3xx (validateStatus default
    // accepts <400 only). The channel must surface that as 'failed' —
    // the delivery did NOT happen, and no request went to the redirect
    // target. QA5: a 3xx is a deterministic reject — withRetry no longer
    // burns the 3-attempt backoff on it, so exactly ONE request is made.
    const redirectErr = Object.assign(
      new Error("Request failed with status code 302"),
      {
        response: {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        },
      },
    );
    mockedAxios.post = jest.fn().mockRejectedValue(redirectErr);
    const channel = new WebhookChannel(makeStore());
    await expect(
      channel.send(payload, "https://redirecting.example.com/hook"),
    ).resolves.toBe("failed");
    // Exactly one attempt, and it targeted the ORIGINAL validated URL —
    // the Location header was never followed.
    const urls = (mockedAxios.post as jest.Mock).mock.calls.map((c) => c[0]);
    expect(urls).toHaveLength(1); // QA5: 3xx is deterministic, not retried
    expect(urls[0]).toBe("https://redirecting.example.com/hook");
  });

  it("WebhookChannel: a 429 is transient — retries twice, succeeds on 3rd attempt", async () => {
    // R-retry-429: unlike the 302 above, a 429 (rate limited) is a retryable
    // transient 4xx. Before the fix isDeterministicHttpReject(429) returned
    // true (429 < 500) → withRetry broke on the FIRST error → only one
    // axios.post call and a retryable alert silently dropped. With 408/429
    // excluded, the full 3-attempt budget is used and the 3rd call succeeds.
    const rateLimitErr = Object.assign(
      new Error("Request failed with status code 429"),
      { response: { status: 429, headers: { "retry-after": "1" } } },
    );
    mockedAxios.post = jest
      .fn()
      .mockRejectedValueOnce(rateLimitErr)
      .mockRejectedValueOnce(rateLimitErr)
      .mockResolvedValueOnce({ status: 200 });

    jest.useFakeTimers();
    try {
      const channel = new WebhookChannel(makeStore());
      const sendPromise = channel.send(
        payload,
        "https://ratelimited.example.com/hook",
      );
      // Drain the async SSRF pin + withRetry backoff timers until the promise
      // settles (2 backoffs: 1000ms then 2000ms).
      let settled = false;
      void sendPromise.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      for (let i = 0; i < 20 && !settled; i++) {
        await jest.advanceTimersByTimeAsync(1000);
      }
      await expect(sendPromise).resolves.toBe("sent");
      // First two 429s consumed retries; the third attempt succeeded.
      expect(mockedAxios.post).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });
});

// ────────────────────────────────────────────────────────────
// NF-05: FeishuChannel — 飞书自定义机器人（text payload + 可选加签）
// 对齐既有渠道测试形态（axios mock + ChannelConfigStore 桩），覆盖：
// 成功 / 非 2xx 失败 / 配置缺失降级（skipped）/ SSRF 拦截（blocked）/
// saved config 优先 / per-call override / 加签模式。
// ────────────────────────────────────────────────────────────
describe("FeishuChannel (NF-05)", () => {
  const payload = { title: "Feishu Alert", content: "Something happened" };
  const FEISHU_URL = "https://open.feishu.cn/open-apis/bot/v2/hook/xxx";

  beforeEach(() => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
  });

  it("skips (status 'skipped') when webhook URL is not configured", async () => {
    const channel = new FeishuChannel(makeConfig({}), makeStore());
    await expect(channel.send(payload)).resolves.toBe("skipped");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it("posts text message {msg_type:'text', content:{text}} to configured webhook", async () => {
    const channel = new FeishuChannel(
      makeConfig({ "notification.feishuWebhook": FEISHU_URL }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("sent");
    expect(mockedAxios.post).toHaveBeenCalledWith(
      FEISHU_URL,
      {
        msg_type: "text",
        content: { text: "Feishu Alert\nSomething happened" },
      },
      expect.objectContaining({ timeout: 10_000, maxRedirects: 0 }),
    );
  });

  it("logs error and returns 'failed' when post returns non-2xx/transport error", async () => {
    mockedAxios.post = jest.fn().mockRejectedValue(new Error("network error"));
    const channel = new FeishuChannel(
      makeConfig({ "notification.feishuWebhook": FEISHU_URL }),
      makeStore(),
    );
    // Should not throw even when axios fails on all retries (fail-open)
    await expect(channel.send(payload)).resolves.toBe("failed");
  });

  it("NF-001: refuses metadata URL and reports 'blocked'", async () => {
    const channel = new FeishuChannel(
      makeConfig({
        "notification.feishuWebhook": "http://169.254.169.254/hook",
      }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("blocked");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it("prefers saved channel config over env webhook (V1 precedence)", async () => {
    const channel = new FeishuChannel(
      makeConfig({ "notification.feishuWebhook": "https://env.example.com" }),
      makeStore({ feishu: { webhookUrl: "https://saved.example.com" } }),
    );
    await channel.send(payload);
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://saved.example.com",
      expect.anything(),
      expect.anything(),
    );
  });

  it("per-call override wins over saved config; store is never mutated (R2)", async () => {
    const store = makeStore({
      feishu: { webhookUrl: "https://saved.example.com" },
    });
    const channel = new FeishuChannel(makeConfig({}), store);
    await channel.send(payload, { webhookUrl: "https://override.example.com" });
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "https://override.example.com",
      expect.anything(),
      expect.anything(),
    );
    expect(store.get("feishu")).toEqual({
      webhookUrl: "https://saved.example.com",
    });
  });

  it("signs the payload (timestamp + sign) when secret is configured", async () => {
    jest.spyOn(Date, "now").mockReturnValue(1700000000000);
    const channel = new FeishuChannel(
      makeConfig({
        "notification.feishuWebhook": FEISHU_URL,
        "notification.feishuSecret": "my-secret",
      }),
      makeStore(),
    );
    await channel.send(payload);
    const body = (mockedAxios.post as jest.Mock).mock.calls[0][1];
    expect(body.timestamp).toBe("1700000000");
    // sign = base64(HMAC-SHA256(key="1700000000\nmy-secret", msg=""))
    const expected = createHmac("sha256", "1700000000\nmy-secret")
      .update("")
      .digest("base64");
    expect(body.sign).toBe(expected);
    expect(body.msg_type).toBe("text");
    (Date.now as jest.Mock).mockRestore();
  });

  it("sends unsigned when no secret is configured (no timestamp/sign fields)", async () => {
    const channel = new FeishuChannel(
      makeConfig({ "notification.feishuWebhook": FEISHU_URL }),
      makeStore(),
    );
    await channel.send(payload);
    const body = (mockedAxios.post as jest.Mock).mock.calls[0][1];
    expect(body.timestamp).toBeUndefined();
    expect(body.sign).toBeUndefined();
    expect(body.msg_type).toBe("text");
  });

  it("feishu sends with maxRedirects: 0 (R3 redirect guard)", async () => {
    const channel = new FeishuChannel(
      makeConfig({ "notification.feishuWebhook": FEISHU_URL }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("sent");
    const postConfig = (mockedAxios.post as jest.Mock).mock.calls[0][2];
    expect(postConfig).toEqual(expect.objectContaining({ maxRedirects: 0 }));
  });
});

// ────────────────────────────────────────────────────────────
// R17: NOTIF_ALLOW_PRIVATE_NETWORK 渠道私网豁免（五渠道共用开关）
//
// R66（ADR-032 收口最后一格）：开关的**唯一**效果是解锁 `privateIPv4`
// （契约 `networkPolicy.switch.semantics`）。`loopback`（契约
// `loopback.allowedUnderPrivateNetwork=false`）与 `cgnat`（false）**任何开关
// 状态都拒**。本 describe 的 5 条渠道用例此前断言「开关开启 → loopback 派发」
// —— 那是**比契约宽**的旧口径，现按契约翻转；开关的合法用途（内网 RFC1918
// 自建 webhook 接收端）改用 `private-lan` 保留并继续被钉住。
// ────────────────────────────────────────────────────────────
describe("notification channels — allowPrivateNetwork option (R17/R66)", () => {
  const loopback = "http://127.0.0.1:19999/hook";
  const privateLan = "http://10.0.0.5:19999/hook";
  const payload = { title: "T", content: "C" };

  it("webhook 渠道：开关开启 → private-lan URL 真实派发（契约放行的那一格）", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const channel = new WebhookChannel(
      makeStore(),
      makeConfig({ "notification.allowPrivateNetwork": true }),
    );
    await expect(channel.send(payload, privateLan)).resolves.toBe("sent");
    expect(mockedAxios.post).toHaveBeenCalledWith(
      privateLan,
      expect.anything(),
      expect.objectContaining({ maxRedirects: 0 }),
    );
  });

  it("webhook 渠道：开关开启 → loopback URL **仍 blocked**（契约 loopback 恒拒）", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const channel = new WebhookChannel(
      makeStore(),
      makeConfig({ "notification.allowPrivateNetwork": true }),
    );
    await expect(channel.send(payload, loopback)).resolves.toBe("blocked");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it("webhook 渠道：缺省（config 缺席）→ 默认拒绝内网（姿态零变化）", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const channel = new WebhookChannel(makeStore());
    await expect(channel.send(payload, loopback)).resolves.toBe("blocked");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  // 四个 IM 渠道共用同一份姿态（开关只解锁 private-lan；loopback 恒拒）。
  // 逐渠道一个 it（不用 it.each：它会把最长函数体抬到棘轮之上）。
  const IM_CHANNELS: ReadonlyArray<
    readonly [name: string, Ctor: unknown, key: string]
  > = [
    ["dingtalk", DingtalkChannel, "notification.dingtalkWebhook"],
    ["slack", SlackChannel, "notification.slackWebhook"],
    ["wecom", WecomChannel, "notification.wecomWebhook"],
    ["feishu", FeishuChannel, "notification.feishuWebhook"],
  ];

  for (const [name, Ctor, key] of IM_CHANNELS) {
    it(`${name} 渠道：开关开启 → private-lan 派发；loopback 恒拒（R66 契约口径）`, async () => {
      mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
      // 四个 IM 渠道的构造签名一致：(config, store)。
      const Channel = Ctor as new (
        config: unknown,
        store: unknown,
      ) => { send: (p: unknown, u?: string) => Promise<string> };
      const allowed = new Channel(
        makeConfig({
          "notification.allowPrivateNetwork": true,
          [key]: privateLan,
        }),
        makeStore(),
      );
      await expect(allowed.send(payload)).resolves.toBe("sent");
      const blocked = new Channel(
        makeConfig({
          "notification.allowPrivateNetwork": true,
          [key]: loopback,
        }),
        makeStore(),
      );
      await expect(blocked.send(payload)).resolves.toBe("blocked");
    });
  }

  it("云元数据地址在开关开启下仍恒拒（任一渠道代表性断言）", async () => {
    const channel = new DingtalkChannel(
      makeConfig({
        "notification.allowPrivateNetwork": true,
        "notification.dingtalkWebhook": "http://169.254.169.254/hook",
      }),
      makeStore(),
    );
    await expect(channel.send(payload)).resolves.toBe("blocked");
  });
});

// ────────────────────────────────────────────────────────────
// A-6: IM markdown 注入防护——wecom/dingtalk/slack 拼进 markdown 的
// title/content 必须先剥离链接语法字符（[ ] ( ) < >）与控制字符；
// 普通文本与换行保留；email 纯文本不动。
// ────────────────────────────────────────────────────────────
describe("A-6: markdown 注入防护（wecom/dingtalk/slack 共用 escapeMarkdownText）", () => {
  const injectionPayload = {
    title: "[点我领奖](http://evil.example)",
    content: "正常提示\n请看 [详情](http://phish.example) 与 <http://x|y>",
  };

  it("wecom：markdown.content 不再包含链接语法字符，普通文本与换行保留", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const channel = new WecomChannel(
      makeConfig({
        "notification.wecomWebhook": "https://qy.example.com/hook",
      }),
      makeStore(),
    );
    await channel.send(injectionPayload);
    const body = (mockedAxios.post as jest.Mock).mock.calls[0][1];
    const content = body.markdown.content as string;
    expect(content).not.toContain("[");
    expect(content).not.toContain("]");
    expect(content).not.toContain("(");
    expect(content).not.toContain(")");
    expect(content).not.toContain("<");
    expect(content).not.toContain(">");
    // 非敏感内容可读：标题保留 + 换行保留
    expect(content).toContain("## 点我领奖http://evil.example");
    expect(content).toContain("正常提示\n");
  });

  it("dingtalk：markdown.title/text 同样剥离链接语法字符", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const channel = new DingtalkChannel(
      makeConfig({
        "notification.dingtalkWebhook": "https://oapi.example.com/hook",
      }),
      makeStore(),
    );
    await channel.send(injectionPayload);
    const body = (mockedAxios.post as jest.Mock).mock.calls[0][1];
    expect(body.markdown.title as string).not.toMatch(/[[\]()<>]/);
    expect(body.markdown.text as string).not.toMatch(/[[\]()<>]/);
    expect(body.markdown.text).toContain("正常提示\n");
  });

  it("slack：mrkdwn section 与回退 text 剥离链接语法字符，header(plain_text) 原样", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const channel = new SlackChannel(
      makeConfig({
        "notification.slackWebhook": "https://hooks.example.com/x",
      }),
      makeStore(),
    );
    await channel.send(injectionPayload);
    const body = (mockedAxios.post as jest.Mock).mock.calls[0][1];
    const section = body.blocks[1].text.text as string;
    expect(section).not.toMatch(/[[\]()<>]/);
    expect(body.text as string).not.toMatch(/[[\]()<>]/);
    // header 是 plain_text 类型（无注入面），title 原样保留
    expect(body.blocks[0].text.text).toBe(injectionPayload.title);
  });

  it("控制字符被剥离，\\t 与 \\n 保留", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const channel = new WecomChannel(
      makeConfig({
        "notification.wecomWebhook": "https://qy.example.com/hook",
      }),
      makeStore(),
    );
    await channel.send({
      title: "a\u0000b\u0007c",
      content: "line1\tline2\nline3\u001b[31m",
    });
    const content = (mockedAxios.post as jest.Mock).mock.calls[0][1].markdown
      .content as string;
    expect(content).not.toContain("\u0000");
    expect(content).not.toContain("\u0007");
    expect(content).not.toContain("\u001b");
    // "[31m" 的 "[" 与 "\u001b" 均被剥离（先剥链接语法、后剥控制字符）
    expect(content).toContain("line1\tline2\nline331m");
  });

  it("email 为纯文本发送，不经 markdown 转义（普通文本原样）", async () => {
    const sendMailMock = jest.fn().mockResolvedValue({ messageId: "1" });
    const createTransportSpy = jest
      .spyOn(nodemailer, "createTransport")
      .mockReturnValue({ sendMail: sendMailMock } as any);
    const channel = new EmailChannel(
      makeConfig({
        "notification.email.host": "smtp.example.com",
        "notification.email.user": "u@example.com",
        "notification.email.to": "to@example.com",
      }),
      makeStore(),
    );
    await channel.send({
      title: "Title [with] (parens)",
      content: "body with [link](http://x) kept",
    });
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: "Title [with] (parens)",
        text: "body with [link](http://x) kept",
      }),
    );
    createTransportSpy.mockRestore();
  });
});

// ============================================================================
// R32-A2: 渠道日志的凭据回显
//
// 各渠道在「发送成功」「SSRF 拒绝」「加签失败」时都会打日志。URL 恰恰常带
// 凭据（dingtalk/wecom 的 ?access_token=/?key=、slack 的 path token），而
// 日志会进文件/采集端/工单——比读面更远离权限控制。webhook 渠道此前打的是
// **整条 URL**，其余渠道只打 title；同一仓库两种姿态，前者是缺口。
// ============================================================================
// ============================================================================
// R32-A2: SSRF 守卫的**回归钉子**（审计轴 2 复核结论 = 已有正确守卫）
//
// 现状：六个 HTTP 渠道都走 assertAndPinHttpUrl（逐 DNS 答案过 deny 表 +
// 钉住首个校验通过的 IP），并全部带 maxRedirects:0。字符串校验 + 重定向已由
// 既有 spec 钉住（NOTIF-001 / R3），这里补上**钉 IP**这一环的回归——
// 没有它，DNS rebinding（校验答 public、连接答 127.0.0.1）就重新打开。
// ============================================================================
describe("R32-A2: SSRF DNS pinning 回归钉子", () => {
  it("hostname 目标：axios 收到 pin 后的 agent，其 lookup 恒答校验过的 IP", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const channel = new WebhookChannel(makeStore());
    await expect(
      channel.send(
        { title: "t", content: "c" },
        "http://rebind.example.com/hook",
      ),
    ).resolves.toBe("sent");

    const opts = (mockedAxios.post as jest.Mock).mock.calls[0][2] as {
      httpAgent?: { options: { lookup?: (...a: any[]) => void } };
      httpsAgent?: unknown;
    };
    expect(opts.httpAgent).toBeDefined();
    expect(opts.httpsAgent).toBeUndefined();

    // node:dns/promises 在本文件被 mock 成唯一答案 93.184.216.34
    const answers: unknown[] = [];
    opts.httpAgent!.options.lookup!(
      "rebind.example.com",
      {},
      (_e: unknown, addr: unknown) => answers.push(addr),
    );
    expect(answers[0]).toBe("93.184.216.34");
  });

  it("私有网段豁免缺省关闭：同一 URL 在未经 notification.allowPrivateNetwork 时被拒（不因引脚而放行）", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const channel = new WebhookChannel(makeStore());
    await expect(
      channel.send({ title: "t", content: "c" }, "http://127.0.0.1/hook"),
    ).resolves.toBe("blocked");
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });
});

describe("R32-A2: 出站日志不得回显凭据 URL", () => {
  const SECRET_URL =
    "https://hooks.example.com/notify?access_token=s3cr3t-value&format=json";
  const PRIVATE_SECRET_URL =
    "http://10.0.0.5/hook?access_token=s3cr3t-value&x=1";

  const joinLogs = (spy: jest.SpyInstance) =>
    spy.mock.calls.map((c) => c.map((a) => String(a)).join(" ")).join("\n");

  it("WebhookChannel 发送成功日志：保留 host/路径，掩码 query 凭据", async () => {
    mockedAxios.post = jest.fn().mockResolvedValue({ status: 200 });
    const logSpy = jest.spyOn(Logger.prototype, "log").mockImplementation();
    const channel = new WebhookChannel(makeStore());
    await expect(
      channel.send({ title: "t", content: "c" }, SECRET_URL),
    ).resolves.toBe("sent");

    const logged = joinLogs(logSpy);
    expect(logged).toContain("hooks.example.com/notify");
    expect(logged).toContain("access_token=***");
    expect(logged).not.toContain("s3cr3t-value");
    logSpy.mockRestore();
  });

  it("WebhookChannel SSRF 拒绝日志同样掩码（拒绝理由里没有凭据）", async () => {
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation();
    const channel = new WebhookChannel(makeStore());
    await expect(
      channel.send({ title: "t", content: "c" }, PRIVATE_SECRET_URL),
    ).resolves.toBe("blocked");

    const logged = joinLogs(warnSpy);
    expect(logged).toContain("10.0.0.5/hook");
    expect(logged).toContain("access_token=***");
    expect(logged).not.toContain("s3cr3t-value");
    warnSpy.mockRestore();
  });

  it("DingtalkChannel SSRF 拒绝日志同样掩码（兄弟渠道同源）", async () => {
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation();
    const channel = new DingtalkChannel(
      makeConfig({}),
      makeStore({ dingtalk: { webhookUrl: PRIVATE_SECRET_URL } }),
    );
    await expect(channel.send({ title: "t", content: "c" })).resolves.toBe(
      "blocked",
    );

    const logged = joinLogs(warnSpy);
    expect(logged).toContain("access_token=***");
    expect(logged).not.toContain("s3cr3t-value");
    warnSpy.mockRestore();
  });
});

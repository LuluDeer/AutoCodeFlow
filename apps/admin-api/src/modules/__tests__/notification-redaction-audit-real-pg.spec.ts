/**
 * Wave 11 (R48) W11-1 通知出站脱敏命中审计真 PG 断言（验收级别：第 3 级 真实 PG + 生产 Service 直装）；
 * Wave 13 (R50) W13-3 升级为可靠等待写后的立即回查断言。
 *
 * 专属库 `autoflow_r48_pg`（127.0.0.1:5432，全量迁移已应用）；严禁触碰
 * autoflow / autoflow_test / autoflow_r48_browser 等库。
 *
 * 直接实例化真 `AuditService` + 真 TypeORM `Repository<AuditLog>` + 真 DataSource，
 * 并把它注入真 `NotificationService`（仅渠道 transport 用 jest mock 替代真实网络），
 * 断言真实 `audit_logs` 行的落库副作用与 detail 白名单，不使用内存审计替身。
 * W13-3: 发送方法返回后**立即**查 `audit_logs`（无 sleep / poll / 等 Promise 数组），
 * 证明审计已在方法返回前落库。
 *
 * 运行（显式开 PG 门控）：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_r48_pg \
 *     npm test -- src/modules/__tests__/notification-redaction-audit-real-pg.spec.ts --runInBand
 * 不带 DB_HOST 时整组 skip，不污染常规单测。
 */
import "reflect-metadata";
import { config } from "dotenv";
import { parse as parseEnv } from "dotenv";
import { readFileSync } from "node:fs";

config({ path: "/Users/zou/project/AutoCodeFlow/.env" });
// 单测 setupFiles 预置了占位 DB_PASSWORD，真 PG 模式从根 .env 读取本机密码。
if (process.env.DB_HOST) {
  const rootEnv = parseEnv(
    readFileSync("/Users/zou/project/AutoCodeFlow/.env", "utf8"),
  );
  if (rootEnv.DB_PASSWORD) process.env.DB_PASSWORD = rootEnv.DB_PASSWORD;
}

jest.setTimeout(120_000);

import { DataSource } from "typeorm";
import { ConfigService } from "@nestjs/config";
import { AuditLog } from "../audit/entities/audit-log.entity";
import { AuditService } from "../audit/audit.service";
import {
  NotificationService,
  AlertChannel,
} from "../notification/notification.service";
import { NotificationConfigService } from "../notification/notification-config.service";
import { ChannelConfigStore } from "../notification/channel-config.store";
import { WecomChannel } from "../notification/channels/wecom.channel";
import { DingtalkChannel } from "../notification/channels/dingtalk.channel";
import { EmailChannel } from "../notification/channels/email.channel";
import { SlackChannel } from "../notification/channels/slack.channel";
import { WebhookChannel } from "../notification/channels/webhook.channel";
import { FeishuChannel } from "../notification/channels/feishu.channel";

const describeWithPg =
  process.env.DB_HOST === "127.0.0.1" ? describe : describe.skip;

const AUDIT_ACTION = "notification.payload_redacted";
const SECRET_DB = "DB_PASSWORD=Sup3rSecret123";
const SECRET_API = "apiKey=sk-live-abc";

describeWithPg("W11-1 通知出站脱敏命中审计真 PG 断言", () => {
  let dataSource: DataSource;
  let notificationService: NotificationService;
  let configService: NotificationConfigService;
  let slackSend: jest.Mock;
  let webhookSend: jest.Mock;

  const sql = (query: string, params?: unknown[]) =>
    dataSource.query(query, params ?? []);

  /** 立即回查真实 audit_logs 行（W13-3: 不再 sleep/poll/flush）。 */
  const countRedactionRows = async (): Promise<number> => {
    const rows = await sql(
      `SELECT count(*)::int AS n FROM audit_logs WHERE action = $1`,
      [AUDIT_ACTION],
    );
    return Number(rows[0].n);
  };

  beforeAll(async () => {
    // 防误连生产库：仅允许专属库 autoflow_r48*。
    const database = process.env.DB_DATABASE;
    if (!database || !database.startsWith("autoflow_r48")) {
      throw new Error(
        `refuse to run real-PG suite against database=${String(database)}`,
      );
    }

    dataSource = new DataSource({
      type: "postgres",
      host: process.env.DB_HOST ?? "127.0.0.1",
      port: Number(process.env.DB_PORT ?? 5432),
      username: process.env.DB_USERNAME ?? "autoflow",
      password: process.env.DB_PASSWORD ?? "",
      database,
      entities: [AuditLog],
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();

    // 真 AuditService 落真 PG，不包任何 Promise 收集器：发送方法返回时
    // 审计必须已经完成落库，测试立即回查真实表行。
    const auditService = new AuditService(
      dataSource.getRepository(AuditLog),
      dataSource,
    );
    slackSend = jest.fn().mockResolvedValue("sent");
    webhookSend = jest.fn().mockResolvedValue("sent");
    const mockChannel = (
      send: jest.Mock,
      config: { get: jest.Mock } = {
        get: jest.fn().mockReturnValue(undefined),
      },
    ) => ({ send, config });
    const emptyChannel = () =>
      mockChannel(
        jest.fn().mockResolvedValue("sent"),
      ) as unknown as WecomChannel;

    notificationService = new NotificationService(
      emptyChannel(),
      emptyChannel() as unknown as DingtalkChannel,
      emptyChannel() as unknown as EmailChannel,
      mockChannel(slackSend) as unknown as SlackChannel,
      mockChannel(webhookSend) as unknown as WebhookChannel,
      emptyChannel() as unknown as FeishuChannel,
      undefined,
      new ChannelConfigStore(),
      new ConfigService({ get: () => undefined }),
      auditService,
    );
    configService = new NotificationConfigService(
      new ConfigService({ get: () => undefined }),
      notificationService,
      new ChannelConfigStore(),
      auditService,
    );
  });

  afterAll(async () => {
    if (!dataSource?.isInitialized) return;
    // audit_logs 是 append-only（DELETE 触发器拒绝；仅维护任务走 bypass 事务），
    // 本 spec 使用独立专属库且只写白名单元数据，故保留落库行作为真实证据。
    await dataSource.destroy();
  });

  it("sendToChannels 返回后立即查 audit_logs 即有真落行，detail 不含原文与正文", async () => {
    const before = await countRedactionRows();
    await notificationService.sendToChannels(
      { title: SECRET_DB, content: SECRET_API, level: "error" },
      [AlertChannel.SLACK],
    );

    // 无 sleep / poll / flush：方法返回 ⇒ 审计已落库
    expect(await countRedactionRows()).toBe(before + 1);
    expect(slackSend).toHaveBeenCalledTimes(1);
    expect(slackSend.mock.calls[0][0].title).toBe("DB_PASSWORD=[REDACTED]");
    expect(slackSend.mock.calls[0][0].content).toBe("apiKey=[REDACTED]");

    const rows = await sql(
      `SELECT action, resource, "resourceId", detail
       FROM audit_logs WHERE action = $1 ORDER BY id DESC LIMIT 1`,
      [AUDIT_ACTION],
    );
    const row = rows[0];
    expect(row.action).toBe(AUDIT_ACTION);
    expect(row.resource).toBe("notification_channel");
    expect(row.resourceId).toBe("outbound");
    expect(Object.keys(row.detail).sort()).toEqual(
      ["matchCount", "payloadKind", "redactedFields"].sort(),
    );
    expect(row.detail.redactedFields).toEqual(["title", "content"]);
    expect(row.detail.matchCount).toBe(2);
    expect(row.detail.payloadKind).toBe("sendToChannels");
    const detailText = JSON.stringify(row.detail);
    for (const forbidden of [
      "Sup3rSecret123",
      "sk-live-abc",
      "[REDACTED]",
      "DB_PASSWORD",
      "apiKey",
    ]) {
      expect(detailText).not.toContain(forbidden);
    }
  });

  it("sendTest 返回后立即查 audit_logs 即有真落行（detail 严格白名单）", async () => {
    configService.updateChannel("slack", { enabled: true });
    const before = await countRedactionRows();
    await configService.sendTest({
      channels: ["slack"],
      title: SECRET_DB,
      content: SECRET_API,
    });

    expect(await countRedactionRows()).toBe(before + 1);
    const rows = await sql(
      `SELECT detail FROM audit_logs WHERE action = $1 ORDER BY id DESC LIMIT 1`,
      [AUDIT_ACTION],
    );
    expect(rows[0].detail).toEqual({
      redactedFields: ["title", "content"],
      matchCount: 2,
      payloadKind: "sendTest",
    });
    const detailText = JSON.stringify(rows[0].detail);
    for (const forbidden of ["Sup3rSecret123", "sk-live-abc", "[REDACTED]"]) {
      expect(detailText).not.toContain(forbidden);
    }
  });

  it("sendWebhook 与 testChannel 返回后同样立即落真 PG 审计行", async () => {
    const before = await countRedactionRows();
    await notificationService.sendWebhook(
      { title: SECRET_DB, content: "plain", level: "info" },
      "https://example.com/hook",
    );
    expect(await countRedactionRows()).toBe(before + 1);
    let rows = await sql(
      `SELECT detail FROM audit_logs WHERE action = $1 ORDER BY id DESC LIMIT 1`,
      [AUDIT_ACTION],
    );
    expect(rows[0].detail).toEqual({
      redactedFields: ["title"],
      matchCount: 1,
      payloadKind: "sendWebhook",
      channel: "webhook",
    });

    await notificationService.testChannel(
      { title: "plain", content: SECRET_API, level: "info" },
      AlertChannel.SLACK,
    );
    expect(await countRedactionRows()).toBe(before + 2);
    rows = await sql(
      `SELECT detail FROM audit_logs WHERE action = $1 ORDER BY id DESC LIMIT 1`,
      [AUDIT_ACTION],
    );
    expect(rows[0].detail).toEqual({
      redactedFields: ["content"],
      matchCount: 1,
      payloadKind: "testChannel",
      channel: "slack",
    });
  });

  it("无敏感串的 payload 不新增该 action 的审计行", async () => {
    const before = await countRedactionRows();
    await notificationService.sendToChannels(
      { title: "plain title", content: "plain content", level: "info" },
      [AlertChannel.SLACK],
    );
    await notificationService.sendWebhook(
      { title: "plain title", content: "plain content", level: "info" },
      "https://example.com/hook",
    );
    expect(await countRedactionRows()).toBe(before);
  });
});

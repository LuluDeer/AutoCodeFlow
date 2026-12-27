import { Test } from "@nestjs/testing";
import { BadRequestException, Logger } from "@nestjs/common";
import { NotificationService } from "../notification.service";
import {
  AlertLevel,
  AlertChannel,
  MAX_ALERT_SILENCES,
  // R33-A1: 投递结局 → 指标 result label 的映射（口径钉子）
  mapDeliveryResultLabel,
} from "../notification.service";
import { WecomChannel } from "../channels/wecom.channel";
import { DingtalkChannel } from "../channels/dingtalk.channel";
import { EmailChannel } from "../channels/email.channel";
import { SlackChannel } from "../channels/slack.channel";
import { WebhookChannel } from "../channels/webhook.channel";
// NF-05: feishu 渠道注入桩（第六路扇出）
import { FeishuChannel } from "../channels/feishu.channel";
// QA-02 第二阶段：silenceStore 写穿持久化分支的注入桩
import { NotificationSilenceService } from "../notification-silence.service";
// FEAT-10: 渠道级模板渲染的读取源注入桩
import { ChannelConfigStore } from "../channel-config.store";
// A-1: 「全部渠道失败」审计兜底的注入桩
import { AuditService } from "../../audit/audit.service";
// 可观测性补齐轮：投递结果计数模块级快照（埋点断言入口）
import {
  getRuntimeCountersSnapshot,
  resetRuntimeMetrics,
} from "../../metrics/runtime-metrics-entry";
// R33-A1: 指标 result 值域登记（metrics 侧）；本 spec 校验映射表与之无漂移
import {
  RUNTIME_NOTIFICATION_RESULTS,
  // R284-A: 被静默计数的 level 值域登记（校验写点传值 ⊆ 登记表）
  RUNTIME_NOTIFICATION_SILENCE_LEVELS,
} from "../../metrics/runtime-metrics";

const mockChannel = () => ({ send: jest.fn() });

/** 读取运行时计数（模块级单调快照；本文件用例内 afterEach 重置） */
const runtimeCount = (
  name: string,
  labels: Record<string, string> = {},
): number =>
  getRuntimeCountersSnapshot()
    .get(name as never)
    ?.get(JSON.stringify(labels)) ?? 0;

describe("NotificationService", () => {
  let service: NotificationService;
  let email: { send: jest.Mock };
  let slack: { send: jest.Mock };
  let wecom: { send: jest.Mock };
  let dingtalk: { send: jest.Mock };
  let webhook: { send: jest.Mock };
  let feishu: { send: jest.Mock };

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        NotificationService,
        { provide: WecomChannel, useFactory: mockChannel },
        { provide: DingtalkChannel, useFactory: mockChannel },
        { provide: EmailChannel, useFactory: mockChannel },
        { provide: SlackChannel, useFactory: mockChannel },
        { provide: WebhookChannel, useFactory: mockChannel },
        { provide: FeishuChannel, useFactory: mockChannel },
      ],
    }).compile();

    service = module.get(NotificationService);
    email = module.get(EmailChannel);
    slack = module.get(SlackChannel);
    wecom = module.get(WecomChannel);
    dingtalk = module.get(DingtalkChannel);
    webhook = module.get(WebhookChannel);
    feishu = module.get(FeishuChannel);
  });

  describe("notifyFailureWithConfig", () => {
    it("should only call configured channels", async () => {
      email.send.mockResolvedValue(undefined);
      slack.send.mockResolvedValue(undefined);

      await service.notifyFailureWithConfig(
        "task",
        "exec-1",
        "err",
        "",
        undefined,
        ["email", "slack"],
      );
      expect(email.send).toHaveBeenCalledTimes(1);
      expect(slack.send).toHaveBeenCalledTimes(1);
      expect(wecom.send).not.toHaveBeenCalled();
      expect(dingtalk.send).not.toHaveBeenCalled();
    });

    // sendToChannels uses Promise.allSettled — channel failures are logged as warnings
    // and do NOT propagate as exceptions, so the main execution flow is never interrupted.
    // V2 (round-7): the failure is still reported — via the returned per-channel results.
    it("should not throw when a channel fails — logs a warning and reports 'failed'", async () => {
      email.send.mockRejectedValue(new Error("smtp error"));
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});

      await expect(
        service.notifyFailureWithConfig(
          "task",
          "exec-1",
          "err",
          "",
          undefined,
          ["email"],
        ),
      ).resolves.toEqual({ email: "failed" });

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("email"));
      warnSpy.mockRestore();
    });

    it("should fall back to sendAll (log-only) when no channels configured", async () => {
      const logSpy = jest
        .spyOn(Logger.prototype, "log")
        .mockImplementation(() => {});

      // sendAll now resolves to the per-channel results map (V2), not undefined
      await expect(
        service.notifyFailureWithConfig(
          "task",
          "exec-1",
          "err",
          "",
          undefined,
          [],
        ),
      ).resolves.toBeDefined();

      // sendAll fans out to all channels — wecom.send is called
      expect(wecom.send).toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("[sendAll]"));
      logSpy.mockRestore();
    });

    // 改动2: notifyFailureWithConfig 补透传 taskId 给 isSilenced，使任务级静默
    // 窗口对本路径生效（此前恒传 undefined，与 notifyFailure 行为不一致）。
    it("passes taskId through to isSilenced when provided", async () => {
      email.send.mockResolvedValue(undefined);
      const spy = jest.spyOn(service, "isSilenced").mockReturnValue(false);

      await service.notifyFailureWithConfig(
        "task",
        "exec-1",
        "err",
        "",
        undefined,
        ["email"],
        undefined,
        "task-1",
      );

      // NETOPT-5①: isSilenced 增加第三参 applicationId（此处未传 → undefined）
      expect(spy).toHaveBeenCalledWith("task-1", AlertLevel.ERROR, undefined);
      spy.mockRestore();
    });

    it("is silenced by a TASK-LEVEL silence when taskId is provided", async () => {
      service.addSilence({
        taskId: "task-1",
        level: AlertLevel.ERROR,
        durationMinutes: 10,
      });
      const fanout = jest.spyOn(service, "sendToChannels");

      await service.notifyFailureWithConfig(
        "task",
        "exec-1",
        "err",
        "",
        undefined,
        ["email"],
        undefined,
        "task-1",
      );

      // 修复前 isSilenced(undefined,...) 不命中该任务级规则、会照常发送；
      // 现在 taskId 命中静默 → 不发送。
      expect(fanout).not.toHaveBeenCalled();
      fanout.mockRestore();
    });

    it("does NOT pass a taskId to isSilenced when omitted (legacy behavior)", async () => {
      email.send.mockResolvedValue(undefined);
      const spy = jest.spyOn(service, "isSilenced").mockReturnValue(false);

      await service.notifyFailureWithConfig(
        "task",
        "exec-1",
        "err",
        "",
        undefined,
        ["email"],
      );

      expect(spy).toHaveBeenCalledWith(undefined, AlertLevel.ERROR, undefined);
      spy.mockRestore();
    });
  });

  describe("sendWebhook", () => {
    it("should delegate to WebhookChannel.send with the given url", async () => {
      webhook.send.mockResolvedValue(undefined);
      const payload = {
        title: "Test",
        content: "body",
        level: "info" as const,
      };
      await service.sendWebhook(payload, "https://example.com/hook");
      expect(webhook.send).toHaveBeenCalledWith(
        payload,
        "https://example.com/hook",
      );
    });

    // V2 (round-7): the one-off direct-call path must make an SSRF block
    // visible to its caller (400), unlike the fail-open fan-out paths.
    it("should throw BadRequestException when the URL is SSRF-blocked", async () => {
      webhook.send.mockResolvedValue("blocked");
      const payload = {
        title: "Test",
        content: "body",
        level: "info" as const,
      };
      await expect(
        service.sendWebhook(payload, "http://127.0.0.1:9999/hook"),
      ).rejects.toThrow(BadRequestException);
    });

    it("should pass through a successful status without throwing", async () => {
      webhook.send.mockResolvedValue("sent");
      await expect(
        service.sendWebhook(
          { title: "t", content: "c", level: "info" },
          "https://example.com/hook",
        ),
      ).resolves.toBe("sent");
    });
  });

  // ============================================================================
  // WEBHOOK-AUDIT: sendWebhook 直发失败（quota.maybeAlert 配 URL 时的主路径）
  // 此前只有 recordDelivery + maybeAlert 的 warn，审计面零痕迹。这里钉住：
  // 失败/被拦 → 一条与扇出同款的 NOTIFICATION_FAILED；成功 → 零审计噪声；
  // 审计写失败 → warn 可见且不外抛；扇出路径不因此重复落证。
  // ============================================================================
  describe("sendWebhook — 直发失败的 NOTIFICATION_FAILED 审计收口", () => {
    /** 编译带 AuditService 桩的独立模块（渠道桩必须取自同一模块实例）。 */
    const makeDirectServiceWithAudit = async (audit: unknown) => {
      const module = await Test.createTestingModule({
        providers: [
          NotificationService,
          { provide: WecomChannel, useFactory: mockChannel },
          { provide: DingtalkChannel, useFactory: mockChannel },
          { provide: EmailChannel, useFactory: mockChannel },
          { provide: SlackChannel, useFactory: mockChannel },
          { provide: WebhookChannel, useFactory: mockChannel },
          { provide: FeishuChannel, useFactory: mockChannel },
          { provide: AuditService, useValue: audit },
        ],
      }).compile();
      return {
        svc: module.get(NotificationService),
        hook: module.get(WebhookChannel) as { send: jest.Mock },
      };
    };
    const payload = {
      title: "Task failed: t",
      content: "boom",
      level: "error" as const,
    };

    it("渠道自报 failed → 一条 NOTIFICATION_FAILED（同 detail 骨架），原状态返回不抛错", async () => {
      const auditLog = jest.fn().mockResolvedValue(undefined);
      const { svc, hook } = await makeDirectServiceWithAudit({
        log: auditLog,
      });
      hook.send.mockResolvedValue("failed");
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});

      await expect(
        svc.sendWebhook(payload, "https://hooks.example.com/x"),
      ).resolves.toBe("failed");

      expect(auditLog).toHaveBeenCalledTimes(1);
      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "NOTIFICATION_FAILED",
          detail: expect.objectContaining({
            title: payload.title,
            level: payload.level,
            channels: ["webhook"],
            results: { webhook: "failed" },
            failures: expect.arrayContaining([
              expect.stringContaining("channel reported 'failed'"),
            ]),
          }),
        }),
      );
      warnSpy.mockRestore();
    });

    it("SSRF blocked → 抛 AppError 之前先落一条 NOTIFICATION_FAILED", async () => {
      const auditLog = jest.fn().mockResolvedValue(undefined);
      const { svc, hook } = await makeDirectServiceWithAudit({
        log: auditLog,
      });
      hook.send.mockResolvedValue("blocked");
      const errSpy = jest
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => {});

      await expect(
        svc.sendWebhook(payload, "http://127.0.0.1:9999/hook"),
      ).rejects.toThrow(BadRequestException);
      expect(auditLog).toHaveBeenCalledTimes(1);
      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "NOTIFICATION_FAILED",
          detail: expect.objectContaining({
            results: { webhook: "blocked" },
            failures: expect.arrayContaining([
              expect.stringContaining("blocked by SSRF guard"),
            ]),
          }),
        }),
      );
      errSpy.mockRestore();
    });

    it("成功送达 → 不落审计（不放大审计噪声）", async () => {
      const auditLog = jest.fn().mockResolvedValue(undefined);
      const { svc, hook } = await makeDirectServiceWithAudit({
        log: auditLog,
      });
      hook.send.mockResolvedValue("sent");

      await expect(
        svc.sendWebhook(payload, "https://hooks.example.com/x"),
      ).resolves.toBe("sent");
      expect(auditLog).not.toHaveBeenCalled();
    });

    it("审计写入抛错 → warn 可见且绝不外抛（failed 仍返回原状态）", async () => {
      const auditLog = jest.fn().mockRejectedValue(new Error("audit db down"));
      const { svc, hook } = await makeDirectServiceWithAudit({
        log: auditLog,
      });
      hook.send.mockResolvedValue("failed");
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});

      await expect(
        svc.sendWebhook(payload, "https://hooks.example.com/x"),
      ).resolves.toBe("failed");
      expect(auditLog).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("NOTIFICATION_FAILED 审计兜底写入失败"),
      );
      warnSpy.mockRestore();
    });

    it("审计写入抛错且渠道 blocked → 仍抛原 AppError，不被审计错误顶替", async () => {
      const auditLog = jest.fn().mockRejectedValue(new Error("audit db down"));
      const { svc, hook } = await makeDirectServiceWithAudit({
        log: auditLog,
      });
      hook.send.mockResolvedValue("blocked");
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      const errSpy = jest
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => {});

      await expect(
        svc.sendWebhook(payload, "http://127.0.0.1:9999/hook"),
      ).rejects.toThrow(BadRequestException);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("NOTIFICATION_FAILED 审计兜底写入失败"),
      );
      warnSpy.mockRestore();
      errSpy.mockRestore();
    });

    it("扇出路径仍只落一条审计（直发收口不重复计数）", async () => {
      const auditLog = jest.fn().mockResolvedValue(undefined);
      const { svc, hook } = await makeDirectServiceWithAudit({
        log: auditLog,
      });
      hook.send.mockResolvedValue("failed");
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});

      await svc.sendToChannels(payload, ["webhook" as any]);

      expect(auditLog).toHaveBeenCalledTimes(1);
      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "NOTIFICATION_FAILED",
          resource: "notification_fanout",
        }),
      );
      warnSpy.mockRestore();
    });

    it("auditService 缺席（@Optional）时直发失败仅降级为原状态，不抛错", async () => {
      // 外层 beforeEach 的模块未装配 AuditService——正好覆盖 @Optional 降级面。
      webhook.send.mockResolvedValue("failed");
      await expect(
        service.sendWebhook(payload, "https://hooks.example.com/x"),
      ).resolves.toBe("failed");
    });
  });

  describe("sendToChannels — webhook channel", () => {
    it("should call webhook.send when WEBHOOK channel is included", async () => {
      webhook.send.mockResolvedValue(undefined);
      const payload = {
        title: "Alert",
        content: "msg",
        level: "error" as const,
      };
      await service.sendToChannels(
        payload,
        ["webhook" as any],
        "https://hook.example.com",
      );
      expect(webhook.send).toHaveBeenCalledWith(
        payload,
        "https://hook.example.com",
      );
      expect(email.send).not.toHaveBeenCalled();
    });
  });

  // V2 (round-7): fan-out keeps 2xx semantics but reports per-channel truth.
  describe("sendToChannels — per-channel delivery results (V2)", () => {
    const payload = { title: "t", content: "c", level: "info" as const };

    it("maps each channel's returned status into the results record", async () => {
      email.send.mockResolvedValue("sent");
      slack.send.mockResolvedValue("blocked");
      wecom.send.mockResolvedValue("skipped");

      const results = await service.sendToChannels(payload, [
        "email" as any,
        "slack" as any,
        "wecom" as any,
      ]);
      expect(results).toEqual({
        email: "sent",
        slack: "blocked",
        wecom: "skipped",
      });
    });

    it("SSRF-blocked webhook surfaces as results.webhook === 'blocked' and does not throw", async () => {
      webhook.send.mockResolvedValue("blocked");
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});

      await expect(
        service.sendToChannels(payload, ["webhook" as any], "http://10.0.0.1"),
      ).resolves.toEqual({ webhook: "blocked" });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("blocked by SSRF guard"),
      );
      warnSpy.mockRestore();
    });

    it("sendAll returns the results map for all six channels (NF-05: feishu joined)", async () => {
      const logSpy = jest
        .spyOn(Logger.prototype, "log")
        .mockImplementation(() => {});
      email.send.mockResolvedValue("sent");
      slack.send.mockResolvedValue("skipped");
      dingtalk.send.mockResolvedValue("skipped");
      wecom.send.mockResolvedValue("skipped");
      webhook.send.mockResolvedValue("skipped");
      feishu.send.mockResolvedValue("sent");

      const results = await service.sendAll(payload);
      expect(results).toEqual({
        email: "sent",
        slack: "skipped",
        dingtalk: "skipped",
        wecom: "skipped",
        webhook: "skipped",
        feishu: "sent",
      });
      logSpy.mockRestore();
    });
  });

  // 可观测性补齐轮：投递结果计数（autoflow_notification_delivery_total{channel,result}）。
  // WEBHOOK-METRIC: 覆盖扇出、sendWebhook 直发与 testChannel 诊断三条出站路径。
  // fail-open 语义不变——埋点只记计数，不改变返回与控制流。
  describe("delivery outcome counters (fan-out / direct webhook / diagnostic test)", () => {
    // 模块级计数跨用例/文件共享，进入本组用例前显式重置保证隔离。
    beforeEach(() => {
      resetRuntimeMetrics();
    });
    afterEach(() => {
      resetRuntimeMetrics();
    });
    const payload = { title: "t", content: "c", level: "info" as const };
    const deliveryCount = (
      channel: string,
      result: "success" | "failure" | "blocked" | "skipped",
    ) =>
      runtimeCount("autoflow_notification_delivery_total", {
        channel,
        result,
      });
    /** 该计数器当前落地的全部 label 组合（复现/取证用：打印实际收到的值） */
    const deliveryLabels = () =>
      Array.from(
        getRuntimeCountersSnapshot()
          .get("autoflow_notification_delivery_total" as never)
          ?.entries() ?? [],
      ).map(([key, count]) => ({ ...JSON.parse(key), count }));

    it("counts per-channel success/failure and accumulates across fan-outs", async () => {
      const errSpy = jest
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => {});
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      email.send.mockResolvedValue("sent");
      slack.send.mockRejectedValue(new Error("smtp down"));

      await service.sendToChannels(payload, ["email" as any, "slack" as any]);
      expect(deliveryCount("email", "success")).toBe(1);
      expect(deliveryCount("slack", "failure")).toBe(1);
      expect(deliveryCount("email", "failure")).toBe(0);

      // 跨次 fan-out 单调累计
      await service.sendToChannels(payload, ["email" as any]);
      expect(deliveryCount("email", "success")).toBe(2);
      errSpy.mockRestore();
      warnSpy.mockRestore();
    });

    // R33-A1: 旧断言是「blocked/skipped 一律计 success」——那正是缺陷的固化
    // （SSRF 策略拦截 ≠ 投递成功，但也不是投递故障；二者语义还互不相同）。
    // 现为三条互斥 series：blocked / skipped / legacy-void→success。
    it("R33-A1: blocked / skipped / legacy-void are three distinct series — none is success", async () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      // slack 被 SSRF 拦截、dingtalk 未配置、wecom 是老 mock 渠道（返回 undefined）
      slack.send.mockResolvedValue("blocked");
      dingtalk.send.mockResolvedValue("skipped");
      wecom.send.mockResolvedValue(undefined);

      await service.sendToChannels(payload, [
        "slack" as any,
        "dingtalk" as any,
        "wecom" as any,
      ]);
      // blocked 与 skipped 各自成值，既不混入 success 也不混入 failure
      expect(deliveryCount("slack", "blocked")).toBe(1);
      expect(deliveryCount("slack", "success")).toBe(0);
      expect(deliveryCount("slack", "failure")).toBe(0);
      expect(deliveryCount("dingtalk", "skipped")).toBe(1);
      expect(deliveryCount("dingtalk", "success")).toBe(0);
      expect(deliveryCount("dingtalk", "failure")).toBe(0);
      // legacy 渠道返回 undefined 仍按历史契约算 "sent" → success（零破坏）
      expect(deliveryCount("wecom", "success")).toBe(1);
      expect(deliveryCount("wecom", "failure")).toBe(0);
      warnSpy.mockRestore();
    });

    it("R33-A1: rejected promise and channel-reported 'failed' land on the SAME failure series", async () => {
      jest.spyOn(Logger.prototype, "error").mockImplementation(() => {});
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      // 两种「没投出去」的到达路径：抛错 vs 自报 failed（生产常态）
      email.send.mockRejectedValue(new Error("smtp down"));
      slack.send.mockResolvedValue("failed");

      await service.sendToChannels(payload, ["email" as any, "slack" as any]);
      expect(deliveryCount("email", "failure")).toBe(1);
      expect(deliveryCount("slack", "failure")).toBe(1);
      expect(deliveryCount("email", "success")).toBe(0);
      expect(deliveryCount("slack", "success")).toBe(0);
      warnSpy.mockRestore();
    });

    // WEBHOOK-METRIC 反证：旧钉子断言「sendWebhook 直发不计数」，正是绕过点本身。
    // quota.maybeAlert 配了 URL 时走的就是这条路径（业务告警主路径），必须计入。
    it("sendWebhook direct path IS counted — success records exactly once", async () => {
      webhook.send.mockResolvedValue("sent");
      await expect(
        service.sendWebhook(payload, "https://hooks.example.com/x"),
      ).resolves.toBe("sent");
      expect(deliveryCount("webhook", "success")).toBe(1);
      expect(deliveryCount("webhook", "failure")).toBe(0);
      expect(deliveryCount("webhook", "blocked")).toBe(0);
    });

    it("sendWebhook channel-reported 'failed' records exactly one failure", async () => {
      webhook.send.mockResolvedValue("failed");
      await expect(
        service.sendWebhook(payload, "https://hooks.example.com/x"),
      ).resolves.toBe("failed");
      expect(deliveryCount("webhook", "failure")).toBe(1);
      expect(deliveryCount("webhook", "success")).toBe(0);
    });

    it("sendWebhook SSRF-blocked records 'blocked' before surfacing the error", async () => {
      const errSpy = jest
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => {});
      webhook.send.mockResolvedValue("blocked");
      await expect(
        service.sendWebhook(payload, "http://127.0.0.1:9999/hook"),
      ).rejects.toThrow(BadRequestException);
      expect(deliveryCount("webhook", "blocked")).toBe(1);
      expect(deliveryCount("webhook", "success")).toBe(0);
      expect(deliveryCount("webhook", "failure")).toBe(0);
      errSpy.mockRestore();
    });

    // 裁决反证：testChannel 是人工诊断，不进业务指标；且不得偷加未登记的
    // source label（会破坏 /metrics 渲染）。全渠道各发一次，计数必须全为 0。
    it("testChannel diagnostic sends are NOT counted in the business metric", async () => {
      const allChannels: Array<[string, { send: jest.Mock }]> = [
        ["email", email],
        ["slack", slack],
        ["dingtalk", dingtalk],
        ["wecom", wecom],
        ["webhook", webhook],
        ["feishu", feishu],
      ];
      for (const [, channel] of allChannels)
        channel.send.mockResolvedValue("sent");
      for (const [name] of allChannels) {
        await expect(service.testChannel(payload, name as any)).resolves.toBe(
          "sent",
        );
      }
      expect(deliveryLabels()).toEqual([]);
    });

    // ── R33-A1 复现 ────────────────────────────────────────────────
    // 缺陷：:417-420 的判据是 `result.status === "rejected" ? "failure" : "success"`,
    // 只问 promise 有没有 reject，**完全不看渠道自报的 ChannelDeliveryStatus**。
    // 而生产常态恰恰是渠道把传输失败吞成返回值 'failed'（重试 3 次退避耗尽，
    // wecom/dingtalk/slack/email 同型，见各 channel.send 的 catch 分支），
    // 于是「没投出去」在指标里 100% 记成 success。同一函数下方 :465-467 的 A-1
    // 审计兜底却按 delivery[name] === 'failed' 判定，两套口径并存。
    it("R33-A1 repro: a channel self-reporting 'failed' must NOT be counted as success", async () => {
      jest.spyOn(Logger.prototype, "error").mockImplementation(() => {});
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      slack.send.mockResolvedValue("failed");

      const results = await service.sendToChannels(payload, ["slack" as any]);
      // 返回值侧口径本来就是对的（'failed'）——只有指标侧失真
      expect(results).toEqual({ slack: "failed" });

      // 打印实际落地的 label，让「被记成什么」可肉眼核验

      console.log(
        "R33-A1 actual delivery labels:",
        JSON.stringify(deliveryLabels()),
      );

      expect(deliveryCount("slack", "success")).toBe(0);
      expect(deliveryCount("slack", "failure")).toBe(1);
      warnSpy.mockRestore();
    });

    // R33-A1: 映射表的硬约束钉子——(a) 'failed' 绝不进 success；
    // (b) 'blocked'（SSRF 策略拦截）与 'skipped'（渠道未配置）不得合并成一个值；
    // (c) success/failure 两个老 label 值仍在（加性变更，老 series 不消失）。
    it("R33-A1: mapDeliveryResultLabel keeps the four outcomes pairwise distinct", () => {
      expect(mapDeliveryResultLabel("sent")).toBe("success");
      expect(mapDeliveryResultLabel("failed")).toBe("failure");
      expect(mapDeliveryResultLabel("blocked")).toBe("blocked");
      expect(mapDeliveryResultLabel("skipped")).toBe("skipped");
      const statuses = ["sent", "failed", "blocked", "skipped"] as const;
      const labels = statuses.map(mapDeliveryResultLabel);
      // 四态 → 四值，无折叠
      expect(new Set(labels).size).toBe(statuses.length);
      // 加性：老的两个值仍在值域内
      expect(labels).toEqual(expect.arrayContaining(["success", "failure"]));
      // 只有 'sent' 能落进 success —— 'failed'/'blocked'/'skipped' 都不行
      expect(
        statuses.filter((s) => mapDeliveryResultLabel(s) === "success"),
      ).toEqual(["sent"]);
      // 与 metrics 侧登记表零漂移：映射表能产出的值 === RUNTIME_NOTIFICATION_RESULTS。
      // 漏登记 → 新值没有 0 值基线（rate()/告警在首次命中前是「无数据」）；
      // 多登记 → 永远为 0 的死 series。两边任一改动而不同步，本断言即红。
      expect([...RUNTIME_NOTIFICATION_RESULTS].sort()).toEqual(
        [...new Set(labels)].sort(),
      );
    });
  });

  describe("sendAll — NOTIF-002 log redaction", () => {
    let logSpy: jest.SpyInstance;

    beforeEach(() => {
      logSpy = jest.spyOn(Logger.prototype, "log").mockImplementation(() => {});
      webhook.send.mockResolvedValue(undefined);
    });

    afterEach(() => {
      logSpy.mockRestore();
    });

    it("should NOT log raw content — only length plus redacted 80-char digest", async () => {
      const secret = "API_SECRET_KEY=super-secret-value-123456";
      const token =
        "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig-part";
      const hexToken =
        "deadbeefcafebabe0123456789abcdefdeadbeefcafebabe0123456789abcdef";
      const padding =
        "additional operation context message to push the content well past the 80 char digest window";
      await service.sendAll({
        title: "Task failed: t",
        content: `Error: ${secret}\n${token}\nkey=${hexToken}\n${padding}`,
        level: "error",
      });

      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("[sendAll]"));
      const logged = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
      // 原文敏感片段不得进入日志
      expect(logged).not.toContain("super-secret-value-123456");
      expect(logged).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
      expect(logged).not.toContain(hexToken);
      // 记录了内容长度
      expect(logged).toContain("chars]");
      // 摘要截断到 80 字符以内并带省略号
      expect(logged).toMatch(/.{0,80}\.\.\./);
    });

    it("小写凭据在 sendAll 的日志摘要里同样被打码（内联复制已删除）", async () => {
      await service.sendAll({
        title: "Task failed: t",
        content: "boom apiKey=sk-live-abc123",
        level: "error",
      });
      const logged = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logged).not.toContain("sk-live-abc123");
      expect(logged).toContain("apiKey=[REDACTED]");
    });

    it("should log channel fan-out types in the digest line", async () => {
      await service.sendAll({
        title: "t",
        content: "hello world",
        level: "info",
      });
      const logged = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
      // fan-out 目标渠道类型可见（sendAll 固定发这 5 个渠道）
      for (const channel of [
        "email",
        "slack",
        "dingtalk",
        "wecom",
        "webhook",
      ]) {
        expect(logged).toContain(channel);
      }
    });

    it("should redact env-style secrets inside the digest prefix", async () => {
      const password = "DB_PASSWORD=hunter2verysecret";
      await service.sendAll({
        title: "t",
        // secret 放在前 80 字符内，确保脱敏逻辑作用在摘要里
        content: `${password} and some padding text to reach length`,
        level: "warning",
      });
      const logged = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logged).not.toContain("hunter2verysecret");
      expect(logged).toContain("DB_PASSWORD=[REDACTED]");
    });

    it("LOG-INJ 反证：title 里的 \\n/\\r/ESC/NUL 不伪造日志行、不残留控制字符", async () => {
      const evilTitle = "evil\nFAKE admin login\r\x1b[2J\x00";
      await service.sendAll({
        title: evilTitle,
        content: "boom",
        level: "error",
      });
      const messages = logSpy.mock.calls.map((c) => String(c[0]));
      const line = messages.find((m) => m.startsWith("[sendAll]"));
      expect(line).toBeDefined();
      expect(line).not.toMatch(/[\p{Cc}\p{Cf}]/u);
      expect(line).toContain("evil\\nFAKE admin login\\r\\x1b[2J\\x00");
      expect(messages.some((m) => m.startsWith("FAKE admin login"))).toBe(
        false,
      );
    });
  });

  describe("AlertSilence — NOTIF-003", () => {
    beforeEach(() => {
      // compile() 不会触发生命周期钩子，手动启动与生产一致的清理定时器
      service.onModuleInit();
    });

    afterEach(() => {
      service.onModuleDestroy();
    });

    it("should reject new silences when the map reaches its size limit", () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      for (let i = 0; i < MAX_ALERT_SILENCES; i++) {
        service.addSilence({ durationMinutes: 10 });
      }
      expect(service.getSilences()).toHaveLength(MAX_ALERT_SILENCES);

      expect(() => service.addSilence({ durationMinutes: 10 })).toThrow(
        BadRequestException,
      );
      // 超限后 Map 不再增长
      expect(service.getSilences()).toHaveLength(MAX_ALERT_SILENCES);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("reached limit"),
      );
      warnSpy.mockRestore();
    });

    it("should allow adding again after entries are removed (cap is not permanent)", () => {
      jest.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
      for (let i = 0; i < MAX_ALERT_SILENCES; i++) {
        service.addSilence({ durationMinutes: 10 });
      }
      expect(() => service.addSilence({ durationMinutes: 10 })).toThrow(
        BadRequestException,
      );
      service.getSilences().forEach((s) => service.removeSilence(s.id!));
      const id = service.addSilence({ durationMinutes: 10 });
      expect(id).toBeDefined();
      jest.restoreAllMocks();
    });

    it("cleanExpiredSilences should remove only expired entries", () => {
      service.addSilence({ durationMinutes: 10 }); // 活跃
      // endTime 直接落在过去（durationMinutes<=0 不会生成 endTime）
      const expiredId = service.addSilence({
        durationMinutes: 0,
        endTime: new Date(Date.now() - 1000),
      } as any);
      const removed = service.cleanExpiredSilences();
      expect(removed).toBe(1);
      expect(service.getSilences().map((s) => s.id)).not.toContain(expiredId);
      expect(service.getSilences()).toHaveLength(1);
    });

    it("onModuleDestroy should clear the cleanup interval", () => {
      const clearSpy = jest.spyOn(global, "clearInterval");
      const timer = (service as any).silenceCleanupTimer;
      expect(timer).toBeDefined();
      service.onModuleDestroy();
      expect(clearSpy).toHaveBeenCalledWith(timer);
      expect((service as any).silenceCleanupTimer).toBeUndefined();
      clearSpy.mockRestore();
    });

    it("cleanup interval created in onModuleInit should be unref'ed so it never keeps the process alive", () => {
      const timer = (service as any).silenceCleanupTimer as NodeJS.Timeout;
      expect(typeof timer.unref).toBe("function");
      // unref 后 hasRef() 为 false：定时器不会阻止进程退出
      expect(timer.hasRef()).toBe(false);
    });
  });

  // ============================================================================
  // QA-02 第二阶段（branches 冲 75）：notification.service 剩余分支定向补测。
  // 范围：notify() 渠道分流、notify* 家族静默短路、testChannel default 分支、
  // sendToChannels 错误堆栈日志、FEAT-01 写穿持久化（silenceStore 注入）双路径。
  // 全部断言具体行为，无凑数弱断言。
  // ============================================================================

  describe("notify() — channel routing and silencing (QA-02 phase 2)", () => {
    it("fans out to only the requested channels when channels are provided", async () => {
      email.send.mockResolvedValue("sent");
      slack.send.mockResolvedValue("sent");
      await service.notify("job", "hello", AlertLevel.INFO, "task-1", [
        "email" as any,
        "slack" as any,
      ]);
      expect(email.send).toHaveBeenCalledTimes(1);
      expect(slack.send).toHaveBeenCalledTimes(1);
      expect(wecom.send).not.toHaveBeenCalled();
      expect(webhook.send).not.toHaveBeenCalled();
    });

    it("falls back to sendAll (all five channels) when channels are omitted", async () => {
      const logSpy = jest
        .spyOn(Logger.prototype, "log")
        .mockImplementation(() => {});
      await service.notify("job", "hello", AlertLevel.INFO);
      expect(email.send).toHaveBeenCalledTimes(1);
      expect(wecom.send).toHaveBeenCalledTimes(1);
      expect(webhook.send).toHaveBeenCalledTimes(1);
      logSpy.mockRestore();
    });

    it("falls back to sendAll for an empty channels array (not a no-op)", async () => {
      const logSpy = jest
        .spyOn(Logger.prototype, "log")
        .mockImplementation(() => {});
      await service.notify("job", "hello", AlertLevel.INFO, undefined, []);
      expect(email.send).toHaveBeenCalledTimes(1);
      logSpy.mockRestore();
    });

    it("short-circuits when the (taskId, level) pair is silenced", async () => {
      service.addSilence({
        taskId: "task-9",
        level: AlertLevel.WARNING,
        durationMinutes: 10,
      });
      const sendAll = jest.spyOn(service, "sendAll");
      await service.notify("job", "hello", AlertLevel.WARNING, "task-9");
      expect(sendAll).not.toHaveBeenCalled();
      sendAll.mockRestore();
    });
  });

  describe("notify* family — per-level silencing (QA-02 phase 2)", () => {
    it("notifySuccess skips the fan-out when INFO is silenced for the task", async () => {
      service.addSilence({
        taskId: "t1",
        level: AlertLevel.INFO,
        durationMinutes: 10,
      });
      const sendAll = jest.spyOn(service, "sendAll");
      await service.notifySuccess("job", "exec-1", 1234, "t1");
      expect(sendAll).not.toHaveBeenCalled();
      sendAll.mockRestore();
    });

    it("notifySuccess fans out with the duration payload otherwise", async () => {
      const sendAll = jest
        .spyOn(service, "sendAll")
        .mockResolvedValue(undefined);
      await service.notifySuccess("job", "exec-1", 1234, "t1");
      expect(sendAll).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Task succeeded: job",
          content: expect.stringContaining("1234ms"),
          level: "info",
        }),
      );
      sendAll.mockRestore();
    });

    it("notifyTimeout skips the fan-out when WARNING is silenced", async () => {
      service.addSilence({
        taskId: "t1",
        level: AlertLevel.WARNING,
        durationMinutes: 10,
      });
      const sendAll = jest.spyOn(service, "sendAll");
      await service.notifyTimeout("job", "exec-1", 300, "t1");
      expect(sendAll).not.toHaveBeenCalled();
      sendAll.mockRestore();
    });

    it("notifyTimeout fans out with the timeout payload otherwise", async () => {
      const sendAll = jest
        .spyOn(service, "sendAll")
        .mockResolvedValue(undefined);
      await service.notifyTimeout("job", "exec-1", 300);
      expect(sendAll).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Task timed out: job",
          content: expect.stringContaining("Timeout: 300s"),
          level: "warning",
        }),
      );
      sendAll.mockRestore();
    });

    it("notifyFailure skips the fan-out when ERROR is silenced", async () => {
      service.addSilence({
        taskId: "t1",
        level: AlertLevel.ERROR,
        durationMinutes: 10,
      });
      const sendAll = jest.spyOn(service, "sendAll");
      await service.notifyFailure("job", "exec-1", "boom", undefined, "t1");
      expect(sendAll).not.toHaveBeenCalled();
      sendAll.mockRestore();
    });

    it("notifyFailure includes the runbook section only when a runbook is provided", async () => {
      const sendAll = jest
        .spyOn(service, "sendAll")
        .mockResolvedValue(undefined);
      await service.notifyFailure(
        "job",
        "exec-1",
        "boom",
        "AI says",
        "t1",
        "redeploy.md",
      );
      expect(sendAll).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining("Runbook:\nredeploy.md"),
        }),
      );
      sendAll.mockRestore();
    });

    it("notifyExecutorOffline/Online honor global (undefined-task) silences", async () => {
      service.addSilence({ level: AlertLevel.WARNING, durationMinutes: 10 });
      const sendAll = jest.spyOn(service, "sendAll");
      await service.notifyExecutorOffline("node-1", "10.0.0.9:3002");
      expect(sendAll).not.toHaveBeenCalled();

      // WARNING 静默不影响 INFO 渠道
      await service.notifyExecutorOnline("node-1", "10.0.0.9:3002");
      expect(sendAll).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Executor online: node-1" }),
      );
      sendAll.mockRestore();
    });

    it("notifyFailureWithConfig masks the recipient into the content only when alarmEmail exists", async () => {
      const sendToChannels = jest
        .spyOn(service, "sendToChannels")
        .mockResolvedValue({});
      await service.notifyFailureWithConfig(
        "job",
        "exec-1",
        "boom",
        "AI says",
        "ops@example.com",
        ["email"],
      );
      expect(sendToChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining("Recipient: ops@example.com"),
        }),
        ["email"],
        undefined,
      );
      sendToChannels.mockRestore();
    });
  });

  // ============================================================================
  // NETOPT-5①: isSilenced 的 scope 语义。此前匹配只看 taskId+level+时间窗，
  // scope/applicationId 全被忽略——scope=application（无 taskId）的规则因
  // `!silence.taskId` 恒真而匹配一切任务的通知，应用级静默 = 全平台消音，
  // 方向是吞告警（最危险）。
  // ============================================================================
  describe("isSilenced — scope-aware matching (NETOPT-5①)", () => {
    const addAppSilence = () =>
      service.addSilence({
        scope: "application",
        applicationId: "app-A",
        durationMinutes: 10,
      } as never);

    it("scope=application only silences tasks of that application", () => {
      addAppSilence();
      expect(service.isSilenced("task-1", AlertLevel.CRITICAL, "app-A")).toBe(
        true,
      );
    });

    it("scope=application does NOT silence tasks of other applications (was: swallowed everything)", () => {
      addAppSilence();
      expect(service.isSilenced("task-2", AlertLevel.CRITICAL, "app-B")).toBe(
        false,
      );
    });

    it("scope=application does NOT silence notifications without application context (executor alerts)", () => {
      addAppSilence();
      // executor 上下线等无 applicationId 的通知不属于任何应用 → 放行
      expect(service.isSilenced(undefined, AlertLevel.WARNING)).toBe(false);
      expect(service.isSilenced("task-3", AlertLevel.CRITICAL)).toBe(false);
    });

    it("scope=application with missing applicationId silences nothing (fail-open)", () => {
      service.addSilence({
        scope: "application",
        durationMinutes: 10,
      } as never);
      expect(service.isSilenced("task-1", AlertLevel.CRITICAL, "app-A")).toBe(
        false,
      );
    });

    it("scope=task still matches only its own task (regression)", () => {
      service.addSilence({
        scope: "task",
        taskId: "t-42",
        durationMinutes: 10,
      } as never);
      expect(service.isSilenced("t-42", AlertLevel.ERROR)).toBe(true);
      expect(service.isSilenced("t-other", AlertLevel.ERROR)).toBe(false);
      expect(service.isSilenced(undefined, AlertLevel.ERROR)).toBe(false);
    });

    it("legacy in-memory silences without explicit scope keep field-based semantics", () => {
      // 未标记 scope 的存量内存规则：设了 taskId 按任务匹配，否则全局
      service.addSilence({ taskId: "t-7", durationMinutes: 10 });
      expect(service.isSilenced("t-7")).toBe(true);
      expect(service.isSilenced("t-8")).toBe(false);

      service.addSilence({ durationMinutes: 10 });
      expect(service.isSilenced("whatever")).toBe(true);
      expect(service.isSilenced()).toBe(true);
    });

    it("notifyFailureWithConfig forwards applicationId so application-scoped silences apply", async () => {
      addAppSilence();
      const sendAll = jest
        .spyOn(service, "sendAll")
        .mockResolvedValue(undefined);
      await service.notifyFailureWithConfig(
        "job",
        "exec-1",
        "boom",
        "",
        undefined,
        undefined,
        undefined,
        "task-1",
        undefined,
        "app-A",
      );
      expect(sendAll).not.toHaveBeenCalled();

      // 其他应用的任务不受影响
      await service.notifyFailureWithConfig(
        "job",
        "exec-2",
        "boom",
        "",
        undefined,
        undefined,
        undefined,
        "task-2",
        undefined,
        "app-B",
      );
      expect(sendAll).toHaveBeenCalledWith(expect.anything());
      sendAll.mockRestore();
    });
  });

  describe("FEAT-10 — per-channel template rendering in sendToChannels", () => {
    it("renders title/content from the channel's saved templates when payload carries vars", async () => {
      const store = new ChannelConfigStore();
      store.set(
        "dingtalk",
        {
          webhookUrl: "https://oapi.example.com/x",
          titleTemplate: "[{{level}}] {{task}}",
          contentTemplate: "exec {{executionId}} failed: {{failedReason}}",
        },
        true,
      );
      const module2 = await Test.createTestingModule({
        providers: [
          NotificationService,
          { provide: WecomChannel, useFactory: mockChannel },
          { provide: DingtalkChannel, useFactory: mockChannel },
          { provide: EmailChannel, useFactory: mockChannel },
          { provide: SlackChannel, useFactory: mockChannel },
          { provide: WebhookChannel, useFactory: mockChannel },
          { provide: FeishuChannel, useFactory: mockChannel },
          { provide: ChannelConfigStore, useValue: store },
        ],
      }).compile();
      const svc = module2.get(NotificationService);
      const ding = module2.get(DingtalkChannel) as { send: jest.Mock };
      const emailCh = module2.get(EmailChannel) as { send: jest.Mock };
      ding.send.mockResolvedValue("sent");
      emailCh.send.mockResolvedValue("skipped");

      await svc.sendToChannels(
        {
          title: "Task failed: nightly",
          content: "Execution ID: e1\nError: boom",
          level: "error",
          vars: {
            task: "nightly",
            executionId: "e1",
            failedReason: "boom",
            level: "error",
          },
        },
        [AlertChannel.DINGTALK, AlertChannel.EMAIL],
      );

      // dingtalk 收到模板渲染后的专属副本
      expect(ding.send).toHaveBeenCalledTimes(1);
      const rendered = ding.send.mock.calls[0][0];
      expect(rendered.title).toBe("[error] nightly");
      expect(rendered.content).toBe("exec e1 failed: boom");
      // 渲染副本不携带 vars（防下游二次渲染）
      expect(rendered.vars).toBeUndefined();
      // email 无模板 → 原样载荷
      expect(emailCh.send).toHaveBeenCalledTimes(1);
      expect(emailCh.send.mock.calls[0][0].title).toBe("Task failed: nightly");
    });

    it("channels without templates receive the payload verbatim (zero breakage, no store)", async () => {
      email.send.mockResolvedValue("sent");
      const payload = {
        title: "t",
        content: "c",
        level: "info" as const,
        vars: { task: "x" },
      };
      await service.sendToChannels(payload, [AlertChannel.EMAIL]);
      expect(email.send).toHaveBeenCalledWith(payload);
    });

    it("a broken template fails open — original payload used, warn logged, delivery continues", async () => {
      const store = new ChannelConfigStore();
      store.set("wecom", { webhookUrl: "https://qy.example.com/y" }, true);
      // 模拟渲染失败：直接往 store 塞一个无法命中渲染器的值不行（渲染器不抛），
      // 因此改为 monkey-patch renderTemplate 入口不可行——这里以 getter 抛错模拟。
      const bomb = {
        get titleTemplate(): string {
          throw new Error("boom");
        },
      } as unknown as Record<string, string>;
      (store as any).configs = new Map([["wecom", bomb]]);

      const module2 = await Test.createTestingModule({
        providers: [
          NotificationService,
          { provide: WecomChannel, useFactory: mockChannel },
          { provide: DingtalkChannel, useFactory: mockChannel },
          { provide: EmailChannel, useFactory: mockChannel },
          { provide: SlackChannel, useFactory: mockChannel },
          { provide: WebhookChannel, useFactory: mockChannel },
          { provide: FeishuChannel, useFactory: mockChannel },
          { provide: ChannelConfigStore, useValue: store },
        ],
      }).compile();
      const svc = module2.get(NotificationService);
      const wecomCh = module2.get(WecomChannel) as { send: jest.Mock };
      wecomCh.send.mockResolvedValue("sent");
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});

      const payload = {
        title: "orig",
        content: "orig-content",
        level: "error" as const,
        vars: { task: "t" },
      };
      await svc.sendToChannels(payload, [AlertChannel.WECOM]);

      expect(wecomCh.send).toHaveBeenCalledWith(payload);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("falling back to the default content"),
      );
      warnSpy.mockRestore();
    });

    it("notifyFailure populates the documented variable set (task/executionId/failedReason/runbook...)", async () => {
      const sendAll = jest
        .spyOn(service, "sendAll")
        .mockResolvedValue(undefined);
      await service.notifyFailure(
        "nightly-etl",
        "exec-9",
        "TIMEOUT: 60s",
        "AI says retry",
        "task-1",
        "docs/rb.md",
      );
      const arg = sendAll.mock.calls[0][0];
      expect(arg.vars).toMatchObject({
        task: "nightly-etl",
        taskName: "nightly-etl",
        taskId: "task-1",
        executionId: "exec-9",
        failedReason: "TIMEOUT: 60s",
        aiAnalysis: "AI says retry",
        runbook: "docs/rb.md",
        level: "error",
      });
      // 固定拼串行为不变（零破坏）
      expect(arg.title).toBe("Task failed: nightly-etl");
      expect(arg.content).toContain("Runbook:\ndocs/rb.md");
      sendAll.mockRestore();
    });
  });

  describe("testChannel — switch dispatch (QA-02 phase 2)", () => {
    const payload = { title: "t", content: "c", level: "info" as const };

    it("dispatches to each concrete channel exactly once with the override", async () => {
      email.send.mockResolvedValue("sent");
      slack.send.mockResolvedValue("sent");
      dingtalk.send.mockResolvedValue("sent");
      wecom.send.mockResolvedValue("sent");
      webhook.send.mockResolvedValue("sent");

      await expect(
        service.testChannel(payload, "email" as any, { user: "u" }),
      ).resolves.toBe("sent");
      expect(email.send).toHaveBeenCalledWith(payload, { user: "u" });

      await expect(service.testChannel(payload, "slack" as any)).resolves.toBe(
        "sent",
      );
      expect(slack.send).toHaveBeenCalledWith(payload, undefined);

      await expect(
        service.testChannel(payload, "dingtalk" as any),
      ).resolves.toBe("sent");
      await expect(service.testChannel(payload, "wecom" as any)).resolves.toBe(
        "sent",
      );
      await expect(
        service.testChannel(payload, "webhook" as any),
      ).resolves.toBe("sent");
      expect(webhook.send).toHaveBeenCalledWith(payload, undefined, undefined);
    });

    it("returns 'skipped' for an unknown channel key (default branch)", async () => {
      await expect(
        service.testChannel(payload, "carrier-pigeon" as any),
      ).resolves.toBe("skipped");
      // 未触达任何渠道
      expect(email.send).not.toHaveBeenCalled();
      expect(webhook.send).not.toHaveBeenCalled();
    });
  });

  describe("sendToChannels — error logging branches (QA-02 phase 2)", () => {
    it("logs the rejected reason's message for Error and string failures alike", async () => {
      const errSpy = jest
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => {});
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      email.send.mockRejectedValue(new Error("smtp exploded"));
      slack.send.mockRejectedValue("plain-string-reason");
      webhook.send.mockRejectedValue(new Error("hook down"));

      const results = await service.sendToChannels(
        { title: "t", content: "c", level: "error" as const },
        ["email" as any, "slack" as any, "webhook" as any],
      );

      expect(results).toEqual({
        email: "failed",
        slack: "failed",
        webhook: "failed",
      });
      const logged = errSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logged).toContain("smtp exploded");
      expect(logged).toContain("plain-string-reason");
      errSpy.mockRestore();
      warnSpy.mockRestore();
    });
  });

  describe("silenceStore write-through (FEAT-01 @Optional, QA-02 phase 2)", () => {
    const makeServiceWithStore = async (store: unknown) => {
      const module = await Test.createTestingModule({
        providers: [
          NotificationService,
          { provide: WecomChannel, useFactory: mockChannel },
          { provide: DingtalkChannel, useFactory: mockChannel },
          { provide: EmailChannel, useFactory: mockChannel },
          { provide: SlackChannel, useFactory: mockChannel },
          { provide: WebhookChannel, useFactory: mockChannel },
          { provide: FeishuChannel, useFactory: mockChannel },
          { provide: NotificationSilenceService, useValue: store },
        ],
      }).compile();
      return module.get(NotificationService);
    };

    it("persists a new silence through the store and adopts the DB row id", async () => {
      let resolveCreate: (row: unknown) => void = () => {};
      const create = jest.fn(
        () =>
          new Promise((resolve) => {
            resolveCreate = resolve;
          }),
      );
      const svc = await makeServiceWithStore({
        create,
        remove: jest.fn(),
        cleanExpired: jest.fn(),
      });

      const localId = svc.addSilence({
        taskId: "t1",
        level: AlertLevel.ERROR,
        durationMinutes: 5,
      });
      expect(localId).toBeDefined();
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: "task",
          taskId: "t1",
          level: AlertLevel.ERROR,
          durationMinutes: 5,
        }),
      );

      // DB 行落库（生成正式 id）→ 内存条目记录 dbId，无失败告警。
      // ARCH-31: 内存键保持 addSilence 返回给调用方的本地 id（管理台拿它去
      // DELETE），DB 行 id 另存 dbId——否则「创建后立刻删除」在库里查不到行。
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      resolveCreate({ id: "db-row-1" });
      await new Promise((r) => setImmediate(r));
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining("persist failed"),
      );
      warnSpy.mockRestore();
      const persisted = svc.getSilences()[0];
      expect(persisted.id).toBe(localId);
      expect(persisted.dbId).toBe("db-row-1");
      expect(persisted.persisted).toBe(true);
    });

    it("keeps memory semantics when the store create fails (warn, not throw)", async () => {
      const create = jest.fn().mockRejectedValue(new Error("pg down"));
      const svc = await makeServiceWithStore({
        create,
        remove: jest.fn(),
        cleanExpired: jest.fn(),
      });
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});

      const id = svc.addSilence({ taskId: "t1", durationMinutes: 5 });
      expect(id).toBeDefined();
      await new Promise((r) => setImmediate(r));
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("persist failed"),
      );
      expect(svc.getSilences()).toHaveLength(1);
      warnSpy.mockRestore();
    });

    it("removeSilence deletes from both memory and store; a store failure does not block", async () => {
      const remove = jest.fn().mockResolvedValue(undefined);
      const create = jest.fn().mockResolvedValue({ id: "db-1" });
      const svc = await makeServiceWithStore({
        create,
        remove,
        cleanExpired: jest.fn(),
      });
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});

      const id = svc.addSilence({ taskId: "t1", durationMinutes: 5 });
      await new Promise((r) => setImmediate(r));
      expect(svc.removeSilence(id)).toBe(true);
      // ARCH-31: 删库走 DB 行 id（内存键是本地临时 id，库里查不到）
      expect(remove).toHaveBeenCalledWith("db-1");
      expect(svc.getSilences()).toHaveLength(0);

      // store 删除失败 → 仅 warn，内存态不受影响（catch 异步落地，等一拍）
      remove.mockRejectedValue(new Error("pg down"));
      const id2 = svc.addSilence({ taskId: "t2", durationMinutes: 5 });
      await new Promise((r) => setImmediate(r));
      expect(svc.removeSilence(id2)).toBe(true);
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("DB remove failed"),
      );
      warnSpy.mockRestore();
    });

    it("cleanExpiredSilences also sweeps the store (fire-and-forget)", async () => {
      const cleanExpired = jest.fn().mockResolvedValue(undefined);
      const create = jest.fn().mockResolvedValue({ id: "db-1" });
      const svc = await makeServiceWithStore({
        create,
        remove: jest.fn(),
        cleanExpired,
      });
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});

      svc.addSilence({
        taskId: "t1",
        durationMinutes: 0,
        endTime: new Date(Date.now() - 1000),
      } as any);
      const removed = svc.cleanExpiredSilences();
      expect(removed).toBe(1);
      expect(cleanExpired).toHaveBeenCalledWith(expect.any(Date));
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      expect(warnSpy).not.toHaveBeenCalled();

      // store 清扫失败 → 仅 warn
      cleanExpired.mockRejectedValue(new Error("pg down"));
      svc.addSilence({
        taskId: "t2",
        durationMinutes: 0,
        endTime: new Date(Date.now() - 1000),
      } as any);
      svc.cleanExpiredSilences();
      await new Promise((r) => setImmediate(r));
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("DB cleanup failed"),
      );
      warnSpy.mockRestore();
    });

    it("restoreSilencesFromStore rehydrates active rows after a restart", async () => {
      const listActive = jest.fn().mockResolvedValue([
        {
          id: "db-row-1",
          scope: "task",
          channelType: null,
          applicationId: null,
          taskId: "t1",
          level: "error",
          reason: "maintenance",
          startTime: null,
          endTime: new Date(Date.now() + 60_000),
          durationMinutes: 10,
          createdAt: new Date(),
        },
      ]);
      const svc = await makeServiceWithStore({
        create: jest.fn(),
        remove: jest.fn(),
        cleanExpired: jest.fn(),
        listActive,
      });

      await (svc as any).restoreSilencesFromStore();
      expect(svc.getSilences()).toHaveLength(1);
      const restored = svc.getSilences()[0];
      expect(restored.id).toBe("db-row-1");
      expect(restored.taskId).toBe("t1");
      expect(restored.level).toBe(AlertLevel.ERROR);
    });

    it("restoreSilencesFromStore warns and keeps an empty map on store failure", async () => {
      const listActive = jest.fn().mockRejectedValue(new Error("pg down"));
      const svc = await makeServiceWithStore({
        listActive,
        remove: jest.fn(),
        cleanExpired: jest.fn(),
        create: jest.fn(),
      });
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});

      await (svc as any).restoreSilencesFromStore();
      expect(svc.getSilences()).toHaveLength(0);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("DB restore failed"),
      );
      warnSpy.mockRestore();
    });

    it("addSilence persists an application-scoped silence with the application scope", async () => {
      const create = jest.fn().mockResolvedValue({ id: "db-app-1" });
      const svc = await makeServiceWithStore({
        create,
        remove: jest.fn(),
        cleanExpired: jest.fn(),
      });

      svc.addSilence({
        scope: "application",
        applicationId: "app-1",
        durationMinutes: 30,
      } as any);
      await new Promise((r) => setImmediate(r));
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: "application",
          applicationId: "app-1",
        }),
      );
    });
  });

  describe("ARCH-31 跨实例静默读穿刷新（多实例一致性）", () => {
    const makeServiceWithStore = async (store: unknown) => {
      const module = await Test.createTestingModule({
        providers: [
          NotificationService,
          { provide: WecomChannel, useFactory: mockChannel },
          { provide: DingtalkChannel, useFactory: mockChannel },
          { provide: EmailChannel, useFactory: mockChannel },
          { provide: SlackChannel, useFactory: mockChannel },
          { provide: WebhookChannel, useFactory: mockChannel },
          { provide: FeishuChannel, useFactory: mockChannel },
          { provide: NotificationSilenceService, useValue: store },
        ],
      }).compile();
      return module.get(NotificationService);
    };

    const activeRow = (over: Record<string, unknown> = {}) => ({
      id: "db-row-1",
      scope: "global",
      channelType: null,
      applicationId: null,
      taskId: null,
      level: null,
      reason: null,
      startTime: null,
      endTime: new Date(Date.now() + 60_000),
      durationMinutes: 10,
      createdAt: new Date(),
      ...over,
    });

    const noopStore = (listActive: unknown) => ({
      listActive,
      create: jest.fn().mockResolvedValue({ id: "db-1" }),
      remove: jest.fn().mockResolvedValue(undefined),
      cleanExpired: jest.fn().mockResolvedValue(0),
    });

    it("周期刷新把「另一个实例创建的静默」读进本实例（此前只有启动回灌一次）", async () => {
      const svc = await makeServiceWithStore(
        noopStore(jest.fn().mockResolvedValue([activeRow()])),
      );
      // 刷新前：本实例对该规则一无所知（多实例失效路径）
      expect(svc.isSilenced()).toBe(false);

      await (svc as any).syncSilencesFromStore();
      expect(svc.isSilenced()).toBe(true);
      expect(svc.getSilences()).toHaveLength(1);
    });

    it("刷新保留写穿在途的本地静默（还没拿到 DB id 的规则不被抖掉）", async () => {
      let resolveCreate: (row: unknown) => void = () => {};
      const svc = await makeServiceWithStore({
        ...noopStore(jest.fn().mockResolvedValue([])),
        create: jest.fn(
          () =>
            new Promise((resolve) => {
              resolveCreate = resolve;
            }),
        ),
      });
      const id = svc.addSilence({ taskId: "t1", durationMinutes: 5 });

      await (svc as any).syncSilencesFromStore();
      expect(svc.getSilences().map((s) => s.id)).toEqual([id]);

      resolveCreate({ id: "db-row-9" });
      await new Promise((r) => setImmediate(r));
      // 落库后再刷新：本地键与 DB 同源行去重，只剩一条且可继续删除
      await (svc as any).syncSilencesFromStore();
      expect(svc.getSilences()).toHaveLength(1);
      expect(svc.getSilences()[0].id).toBe(id);
      expect(svc.getSilences()[0].dbId).toBe("db-row-9");
    });

    it("刷新丢弃已被其他实例删除（或已过期）的静默——但仅在 DB 确认存在过之后", async () => {
      let rows: unknown[] = [activeRow({ id: "db-removed" })];
      const listActive = jest.fn().mockImplementation(async () => rows);
      const create = jest.fn().mockResolvedValue({ id: "db-removed" });
      const svc = await makeServiceWithStore({
        ...noopStore(listActive),
        create,
      });
      const id = svc.addSilence({ taskId: "t1", durationMinutes: 5 });
      await new Promise((r) => setImmediate(r));

      // 第一次刷新：DB 确认存在（去重后保留本地键，条目数不变）
      await (svc as any).syncSilencesFromStore();
      expect(svc.getSilences()).toHaveLength(1);
      expect(svc.getSilences()[0].id).toBe(id);

      // 另一个实例删除了该规则 → 下一次刷新丢弃
      rows = [];
      await (svc as any).syncSilencesFromStore();
      expect(svc.getSilences()).toHaveLength(0);
      expect(svc.removeSilence(id)).toBe(false);
    });

    it("刷新查询失败时保持内存态（不因 DB 抖动丢掉已生效的静默）", async () => {
      const svc = await makeServiceWithStore(
        noopStore(jest.fn().mockRejectedValue(new Error("pg down"))),
      );
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      svc.addSilence({ taskId: "t1", durationMinutes: 5 });

      await (svc as any).syncSilencesFromStore();
      expect(svc.getSilences()).toHaveLength(1);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("DB sync failed"),
      );
      warnSpy.mockRestore();
    });

    it("启动回灌只补缺失行，不覆盖本地态（NOTIF-003 语义不变）", async () => {
      const svc = await makeServiceWithStore(
        noopStore(jest.fn().mockResolvedValue([activeRow({ id: "db-x" })])),
      );
      const localId = svc.addSilence({ taskId: "t1", durationMinutes: 5 });

      await (svc as any).restoreSilencesFromStore();
      const ids = svc.getSilences().map((s) => s.id);
      expect(ids).toContain(localId);
      expect(ids).toContain("db-x");
    });
  });

  // ============================================================================
  // A-1: 渠道故障审计盲区。渠道把异常吞成 "failed" 返回值，listener 的
  // NOTIFICATION_FAILED 兜底只在 notify 链路抛错时触发——渠道级故障（重试
  // 耗尽）此前永不落审计。修复后：全部请求渠道失败 → 落一条含 per-channel
  // 结果摘要的审计；部分失败仍只走日志+指标；审计写失败自身吞掉。
  // ============================================================================
  describe("sendToChannels — 全部渠道失败的 NOTIFICATION_FAILED 审计兜底 (A-1)", () => {
    /** 编译独立模块并返回（service, email 桩, slack 桩, audit 桩）——
     *  渠道桩必须取自新模块（外层 describe 的桩属于另一个实例）。 */
    const makeServiceWithAudit = async (audit: unknown) => {
      const module = await Test.createTestingModule({
        providers: [
          NotificationService,
          { provide: WecomChannel, useFactory: mockChannel },
          { provide: DingtalkChannel, useFactory: mockChannel },
          { provide: EmailChannel, useFactory: mockChannel },
          { provide: SlackChannel, useFactory: mockChannel },
          { provide: WebhookChannel, useFactory: mockChannel },
          { provide: FeishuChannel, useFactory: mockChannel },
          { provide: AuditService, useValue: audit },
        ],
      }).compile();
      return {
        svc: module.get(NotificationService),
        email: module.get(EmailChannel) as { send: jest.Mock },
        slack: module.get(SlackChannel) as { send: jest.Mock },
      };
    };

    it("全部渠道失败 → 落一条 NOTIFICATION_FAILED 审计（含 per-channel results 摘要）", async () => {
      const auditLog = jest.fn().mockResolvedValue(undefined);
      const { svc, email, slack } = await makeServiceWithAudit({
        log: auditLog,
      });
      const errSpy = jest
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => {});
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      email.send.mockRejectedValue(new Error("smtp down"));
      slack.send.mockRejectedValue(new Error("hook down"));

      await svc.sendToChannels(
        { title: "Task failed: t", content: "boom", level: "error" },
        ["email" as any, "slack" as any],
      );

      expect(auditLog).toHaveBeenCalledTimes(1);
      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "NOTIFICATION_FAILED",
          resource: "notification_fanout",
          detail: expect.objectContaining({
            channels: ["email", "slack"],
            results: { email: "failed", slack: "failed" },
            failures: expect.arrayContaining([
              expect.stringContaining("smtp down"),
              expect.stringContaining("hook down"),
            ]),
          }),
        }),
      );
      errSpy.mockRestore();
      warnSpy.mockRestore();
    });

    it("部分失败不落审计（fail-open 语义不变，不放大审计噪声）", async () => {
      const auditLog = jest.fn().mockResolvedValue(undefined);
      const { svc, email, slack } = await makeServiceWithAudit({
        log: auditLog,
      });
      const errSpy = jest
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => {});
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      email.send.mockResolvedValue("sent");
      slack.send.mockRejectedValue(new Error("hook down"));

      const results = await svc.sendToChannels(
        { title: "t", content: "c", level: "error" },
        ["email" as any, "slack" as any],
      );
      expect(results).toEqual({ email: "sent", slack: "failed" });
      expect(auditLog).not.toHaveBeenCalled();
      errSpy.mockRestore();
      warnSpy.mockRestore();
    });

    it("审计写失败自身吞掉（兜底路径不二次炸主链），且 warn 可见（巡查收口）", async () => {
      const auditLog = jest.fn().mockRejectedValue(new Error("audit db down"));
      const { svc, email } = await makeServiceWithAudit({ log: auditLog });
      const errSpy = jest
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => {});
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      email.send.mockRejectedValue(new Error("smtp down"));

      await expect(
        svc.sendToChannels({ title: "t", content: "c", level: "error" }, [
          "email" as any,
        ]),
      ).resolves.toEqual({ email: "failed" });
      expect(auditLog).toHaveBeenCalledTimes(1);
      // 巡查·静默吞错收口：这条审计是全渠道失败后的唯一落痕，兜底写失败
      // 必须在日志面可见（此前 bare catch 完全静默 = 告警双重丢失零痕迹）。
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("NOTIFICATION_FAILED 审计兜底写入失败"),
      );
      errSpy.mockRestore();
      warnSpy.mockRestore();
    });

    it("无渠道失败（含 skipped/blocked）不落审计", async () => {
      const auditLog = jest.fn().mockResolvedValue(undefined);
      const { svc, email, slack } = await makeServiceWithAudit({
        log: auditLog,
      });
      email.send.mockResolvedValue("sent");
      slack.send.mockResolvedValue("skipped");

      await svc.sendToChannels({ title: "t", content: "c", level: "info" }, [
        "email" as any,
        "slack" as any,
      ]);
      expect(auditLog).not.toHaveBeenCalled();
    });

    // R32-A2：真实渠道**从不抛错**——传输失败被吞成返回值 "failed"（正是本
    // describe 头注描述的形态）。此前"全部失败"的判据只看 rejected promise
    // （failures 数组），于是「全部渠道 status='failed'」这条**生产常态**路径
    // 一条审计都不落：A-1 声称消灭的盲区原样还在，只是从"渠道级故障"换成了
    // "状态级故障"。判据应是逐渠道**投递结果**，不是 promise 有没有 reject。
    it("R32-A2: 全部渠道 status=failed（不抛错）同样落一条 NOTIFICATION_FAILED 审计", async () => {
      const auditLog = jest.fn().mockResolvedValue(undefined);
      const { svc, email, slack } = await makeServiceWithAudit({
        log: auditLog,
      });
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      email.send.mockResolvedValue("failed");
      slack.send.mockResolvedValue("failed");

      const results = await svc.sendToChannels(
        { title: "Task failed: t", content: "boom", level: "error" },
        ["email" as any, "slack" as any],
      );

      expect(results).toEqual({ email: "failed", slack: "failed" });
      expect(auditLog).toHaveBeenCalledTimes(1);
      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "NOTIFICATION_FAILED",
          resource: "notification_fanout",
          detail: expect.objectContaining({
            channels: ["email", "slack"],
            results: { email: "failed", slack: "failed" },
          }),
        }),
      );
      warnSpy.mockRestore();
    });

    // 反向钉子：部分成功（哪怕另一路是 status='failed'）仍不落审计——
    // fail-open 语义与"不放大审计噪声"不变。
    it("R32-A2: 部分渠道 status=failed（有渠道成功）时不落审计", async () => {
      const auditLog = jest.fn().mockResolvedValue(undefined);
      const { svc, email, slack } = await makeServiceWithAudit({
        log: auditLog,
      });
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      email.send.mockResolvedValue("sent");
      slack.send.mockResolvedValue("failed");

      const results = await svc.sendToChannels(
        { title: "t", content: "c", level: "error" },
        ["email" as any, "slack" as any],
      );
      expect(results).toEqual({ email: "sent", slack: "failed" });
      expect(auditLog).not.toHaveBeenCalled();
      warnSpy.mockRestore();
    });
  });

  // ============================================================================
  // A-5: 出站正文脱敏——errorSummary/日志原文里的 env 赋值、Bearer token、
  // 长 hex/base64 密钥进渠道前掩码；普通错误文本逐字保留。
  // ============================================================================
  describe("sendToChannels — 出站正文脱敏 (A-5)", () => {
    it("token 样本在渠道收到的 payload 里被掩码", async () => {
      email.send.mockResolvedValue("sent");
      await service.sendToChannels(
        {
          title: "Task failed: t",
          content:
            "Error: API_SECRET_KEY=sk-super-secret-value\n" +
            "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig\n" +
            "key=deadbeefcafebabe0123456789abcdefdeadbeefcafebabe0123456789abcdef",
          level: "error",
        },
        ["email" as any],
      );

      const sent = email.send.mock.calls[0][0];
      expect(sent.title).toBe("Task failed: t");
      expect(sent.content).toContain("API_SECRET_KEY=[REDACTED]");
      expect(sent.content).toContain("Bearer [REDACTED]");
      expect(sent.content).toContain("[REDACTED_HEX]");
      // 原文敏感片段不得出站
      expect(sent.content).not.toContain("sk-super-secret-value");
      expect(sent.content).not.toContain(
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      );
      expect(sent.content).not.toContain(
        "deadbeefcafebabe0123456789abcdefdeadbeefcafebabe0123456789abcdef",
      );
    });

    it("小写/混写凭据同样被掩码（N8：内联复制曾丢掉这条规则）", async () => {
      email.send.mockResolvedValue("sent");
      await service.sendToChannels(
        {
          title: "Task failed: t",
          content: "upstream says apiKey=sk-live-abc123 token=abcdef123456",
          level: "error",
        },
        ["email" as any],
      );
      const sent = email.send.mock.calls[0][0];
      expect(sent.content).toBe(
        "upstream says apiKey=[REDACTED] token=[REDACTED]",
      );
      expect(sent.content).not.toContain("sk-live-abc123");
    });

    it("普通错误文本原样保留（可读性不变）", async () => {
      email.send.mockResolvedValue("sent");
      await service.sendToChannels(
        {
          title: "Task failed: nightly-etl",
          content: "script_error: Traceback\ndivide by zero",
          level: "error",
        },
        ["email" as any],
      );
      const sent = email.send.mock.calls[0][0];
      expect(sent.title).toBe("Task failed: nightly-etl");
      expect(sent.content).toBe("script_error: Traceback\ndivide by zero");
    });

    it("notifyFailure 携带 errorMessage/logs 原文时同样被渠道收口脱敏", async () => {
      email.send.mockResolvedValue("sent");
      await service.notifyFailure(
        "t",
        "exec-1",
        "DB_PASSWORD=hunter2secret leaked",
        "",
        "t1",
      );
      const sent = email.send.mock.calls[0][0];
      expect(sent.content).toContain("DB_PASSWORD=[REDACTED]");
      expect(sent.content).not.toContain("hunter2secret");
    });
  });

  // ============================================================================
  // A-11: notifyTimeout 的任务级渠道路由——透传 alarmChannels 时与失败告警
  // 同源走 sendToChannels；空/缺省回落 sendAll 全渠道（存量行为零漂移）。
  // ============================================================================
  describe("notifyTimeout — alarmChannels 路由 (A-11)", () => {
    it("透传 alarmChannels 时按任务渠道扇出（大小写归一，与 notifyFailureWithConfig 同款）", async () => {
      const sendToChannels = jest
        .spyOn(service, "sendToChannels")
        .mockResolvedValue({});
      await service.notifyTimeout("job", "exec-1", 300, "t1", undefined, [
        "Email",
        "SLACK",
      ]);
      expect(sendToChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Task timed out: job",
          level: "warning",
        }),
        ["email", "slack"],
      );
      sendToChannels.mockRestore();
    });

    it("alarmChannels 为空数组/缺省时回落 sendAll 全渠道", async () => {
      const sendAll = jest.spyOn(service, "sendAll").mockResolvedValue({});
      const sendToChannels = jest.spyOn(service, "sendToChannels");

      await service.notifyTimeout("job", "exec-1", 300, "t1", undefined, []);
      await service.notifyTimeout("job", "exec-1", 300, "t1");

      expect(sendAll).toHaveBeenCalledTimes(2);
      expect(sendToChannels).not.toHaveBeenCalled();
      sendAll.mockRestore();
      sendToChannels.mockRestore();
    });
  });

  // ============================================================================
  // R284-A（P1）：告警被静默规则吞掉后**零痕迹**。
  //
  // 7 个早退点此前只 `logger.debug` 就 return，而 LOG_LEVEL 默认 info
  // （config/configuration.ts:57）⇒ 默认部署下那行 debug 根本不输出 ⇒ 一条
  // `scope=global` 静默能永久吞掉全部告警而全平台零痕迹。
  //
  // 本组钉三件事（真断言，不是 toHaveBeenCalled）：
  //   ① 被静默 ⇒ audit 真的落一条，且参数含 taskId + silence.id/scope；
  //   ② 指标 `autoflow_notification_silenced_total{level}` +1；
  //   ③ 未被静默 ⇒ 本组两条落痕**都不出现**（行为零变化）。
  // ============================================================================
  describe("R284-A: 被静默的告警必须留痕（指标 + 审计）", () => {
    /** 独立模块 + 真 AuditService 桩；silence id 由 addSilence 返回，便于逐字断言 */
    const makeServiceWithAudit = async (audit: unknown) => {
      const module = await Test.createTestingModule({
        providers: [
          NotificationService,
          { provide: WecomChannel, useFactory: mockChannel },
          { provide: DingtalkChannel, useFactory: mockChannel },
          { provide: EmailChannel, useFactory: mockChannel },
          { provide: SlackChannel, useFactory: mockChannel },
          { provide: WebhookChannel, useFactory: mockChannel },
          { provide: FeishuChannel, useFactory: mockChannel },
          { provide: AuditService, useValue: audit },
        ],
      }).compile();
      return module.get(NotificationService);
    };

    const silencedCount = (level: "info" | "warning" | "error") =>
      runtimeCount("autoflow_notification_silenced_total", { level });

    beforeEach(() => {
      resetRuntimeMetrics();
    });
    afterEach(() => {
      resetRuntimeMetrics();
    });

    it("① 被静默 ⇒ audit 落一条 notification.silenced，参数含 taskId + silence.id/scope", async () => {
      const auditLog = jest.fn().mockResolvedValue(undefined);
      const svc = await makeServiceWithAudit({ log: auditLog });
      const sendAll = jest.spyOn(svc, "sendAll");
      // 关键现场形态：没填 durationMinutes 的 scope=global 静默
      const silenceId = svc.addSilence({
        scope: "global",
        level: AlertLevel.ERROR,
        durationMinutes: 0,
      });

      await svc.notifyFailure("job", "exec-1", "boom", undefined, "task-42");

      // 行为不变：仍然不扇出
      expect(sendAll).not.toHaveBeenCalled();
      // 审计真的落了一条，且参数可查
      expect(auditLog).toHaveBeenCalledTimes(1);
      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "notification.silenced",
          resource: "notification",
          resourceId: "task-42",
          detail: expect.objectContaining({
            taskId: "task-42",
            level: "error",
            silence: expect.objectContaining({
              id: silenceId,
              scope: "global",
              level: "error",
              // durationMinutes=0 ⇒ 无 endTime ⇒ 永久生效；这一点必须可查
              endTime: null,
            }),
          }),
        }),
      );
      sendAll.mockRestore();
    });

    it("③ 默认 LOG_LEVEL=info 下 audit 仍可查：落痕不依赖 debug 日志", async () => {
      // 现场缺陷的根因就是「唯一落痕是一行 logger.debug，而默认 info 级别把它丢了」。
      // 本用例把 debug 通道**整体吞掉**（mockImplementation 空实现 = 等价于
      // LOG_LEVEL=info 下该行不产生任何可见输出），审计与指标仍必须成立——
      // 否则「可查」只是靠 debug 侥幸成立，换个日志级别就again归零。
      const auditLog = jest.fn().mockResolvedValue(undefined);
      const svc = await makeServiceWithAudit({ log: auditLog });
      const debugSpy = jest
        .spyOn(Logger.prototype, "debug")
        .mockImplementation(() => {});
      const silenceId = svc.addSilence({
        scope: "global",
        level: AlertLevel.ERROR,
        durationMinutes: 0,
      });
      const sendAll = jest.spyOn(svc, "sendAll");

      await svc.notifyFailure("job", "exec-1", "boom", undefined, "task-7");

      // 上面那条 spy 把 debug 造成**空实现**——正是 LOG_LEVEL=info 下这行的
      // 效果：调用会发生，但**不产生任何可见输出**。此刻审计与指标仍必须成立，
      // 才能证明落痕不是建立在那行 debug 之上（换任何级别都一样可查）。
      expect(debugSpy).toHaveBeenCalled();
      expect(auditLog).toHaveBeenCalledTimes(1);
      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "notification.silenced",
          detail: expect.objectContaining({
            taskId: "task-7",
            level: "error",
            silence: expect.objectContaining({ id: silenceId }),
          }),
        }),
      );
      expect(silencedCount("error")).toBe(1);
      expect(sendAll).not.toHaveBeenCalled();
      debugSpy.mockRestore();
      sendAll.mockRestore();
    });

    it("② 指标 autoflow_notification_silenced_total{level} +1", async () => {
      const svc = await makeServiceWithAudit({ log: jest.fn() });
      svc.addSilence({
        scope: "global",
        level: AlertLevel.WARNING,
        durationMinutes: 0,
      });
      const sendAll = jest.spyOn(svc, "sendAll");

      expect(silencedCount("warning")).toBe(0);
      await svc.notifyTimeout("job", "exec-1", 300, "task-1");
      expect(silencedCount("warning")).toBe(1);
      // 单调累计
      await svc.notifyTimeout("job", "exec-2", 300, "task-1");
      expect(silencedCount("warning")).toBe(2);
      // 不串级别：warning 的抑制不该抬高 info
      expect(silencedCount("info")).toBe(0);
      expect(sendAll).not.toHaveBeenCalled();
      sendAll.mockRestore();
    });

    it("③ 7 个早退点全部留痕（不是只修 notifyFailure 一条路径）", async () => {
      const auditLog = jest.fn().mockResolvedValue(undefined);
      const svc = await makeServiceWithAudit({ log: auditLog });
      svc.addSilence({ scope: "global", durationMinutes: 0 });

      await svc.notify("job", "hello", AlertLevel.INFO, "task-1");
      await svc.notifyFailure("job", "exec-1", "boom", undefined, "task-1");
      await svc.notifySuccess("job", "exec-1", 10, "task-1");
      await svc.notifyTimeout("job", "exec-1", 300, "task-1");
      await svc.notifyExecutorOffline("node-1", "10.0.0.9:3002");
      await svc.notifyExecutorOnline("node-1", "10.0.0.9:3002");
      await svc.notifyFailureWithConfig(
        "job",
        "exec-1",
        "boom",
        "",
        undefined,
        ["email"],
        undefined,
        "task-1",
      );

      expect(auditLog).toHaveBeenCalledTimes(7);
      for (const call of auditLog.mock.calls) {
        expect(call[0]).toEqual(
          expect.objectContaining({ action: "notification.silenced" }),
        );
      }
    });

    it("④ 未被静默的告警行为零变化：不落 silenced 审计、不记 silenced 指标", async () => {
      const auditLog = jest.fn().mockResolvedValue(undefined);
      const svc = await makeServiceWithAudit({ log: auditLog });
      const sendAll = jest
        .spyOn(svc, "sendAll")
        .mockResolvedValue({ email: "sent" });

      await svc.notifyFailure("job", "exec-1", "boom", undefined, "task-1");

      // 照常扇出（既有行为）
      expect(sendAll).toHaveBeenCalledTimes(1);
      // 两条新落痕都不该出现
      expect(auditLog).not.toHaveBeenCalled();
      expect(silencedCount("error")).toBe(0);
      sendAll.mockRestore();
    });

    it("⑤ 审计写失败不炸主链，但 warn 可见（抑制的落痕不许再静默消失）", async () => {
      const auditLog = jest.fn().mockRejectedValue(new Error("audit db down"));
      const svc = await makeServiceWithAudit({ log: auditLog });
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      svc.addSilence({ scope: "global", durationMinutes: 0 });
      const sendAll = jest.spyOn(svc, "sendAll");

      await expect(
        svc.notifyFailure("job", "exec-1", "boom", undefined, "task-1"),
      ).resolves.toBeUndefined();

      // 指标仍然记上了（先记指标后写审计：审计炸了也不许让告警变成无数据）
      expect(silencedCount("error")).toBe(1);
      // 审计失败可见
      await new Promise((r) => setImmediate(r));
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("notification.silenced 审计写入失败"),
      );
      expect(sendAll).not.toHaveBeenCalled();
      warnSpy.mockRestore();
      sendAll.mockRestore();
    });

    it("metrics 侧登记表与写点传值零漂移（level 三值，无 critical 死 series）", async () => {
      // 写点只可能传 info/warning/error；登记表若多登记 critical 就是一条
      // 永远 0 的假 series（同 RUNTIME_METRICS_RENDER_QUERIES 的纪律）。
      expect([...RUNTIME_NOTIFICATION_SILENCE_LEVELS].sort()).toEqual([
        "error",
        "info",
        "warning",
      ]);
      const svc = await makeServiceWithAudit({ log: jest.fn() });
      svc.addSilence({ scope: "global", durationMinutes: 0 });
      await svc.notify("job", "hello", AlertLevel.INFO, "task-1");
      await svc.notifyTimeout("job", "exec-1", 300, "task-1");
      await svc.notifyFailure("job", "exec-1", "boom", undefined, "task-1");
      // 实测落地的 label 全部在登记表内（不是无界字符串）
      for (const [key] of getRuntimeCountersSnapshot().get(
        "autoflow_notification_silenced_total" as never,
      ) ?? []) {
        const { level } = JSON.parse(key);
        expect(RUNTIME_NOTIFICATION_SILENCE_LEVELS).toContain(level);
      }
    });
  });

  describe("sendToChannels per-call emailTo override", () => {
    it("forwards options.emailTo as configOverride.to to EmailChannel.send and preserves 1-arg call when omitted", async () => {
      email.send.mockResolvedValue("sent");

      const payload = {
        title: "Daily Ops Briefing",
        content: "All systems nominal",
        level: "info" as const,
      };

      const withOverride = await service.sendToChannels(
        payload,
        [AlertChannel.EMAIL],
        undefined,
        { emailTo: "  briefing-ops@example.com  " },
      );
      expect(withOverride).toEqual({ email: "sent" });
      expect(email.send).toHaveBeenLastCalledWith(
        expect.objectContaining({ title: "Daily Ops Briefing" }),
        { to: "briefing-ops@example.com" },
      );

      email.send.mockClear();
      await service.sendToChannels(payload, [AlertChannel.EMAIL]);
      expect(email.send).toHaveBeenCalledTimes(1);
      expect(email.send.mock.calls[0]).toHaveLength(1);
    });
  });
});

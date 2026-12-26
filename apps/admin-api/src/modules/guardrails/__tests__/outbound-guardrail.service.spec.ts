import "reflect-metadata";
import { Logger, RequestMethod, ValidationPipe } from "@nestjs/common";
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import type { ConfigService } from "@nestjs/config";
import type { ModuleRef } from "@nestjs/core";
import type { Repository } from "typeorm";

import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentRuntimeService } from "../../agent/runtime/agent-runtime.service";
import {
  setOutboundGuardrailPort,
  screenExternalNotifyOutbound,
} from "../../agent/runtime/agent-outbound-guardrail.helper";
import { ToolBinderService } from "../../agent/tools/tool-binder.service";
import { AlertChannel } from "../../notification/notification.service";
import { SystemConfigService } from "../../config/config.service";
import { GuardrailHit } from "../entities/guardrail-hit.entity";
import { GuardrailsController } from "../guardrails.controller";
import type { GuardrailsService } from "../guardrails.service";
import {
  DEFAULT_BLOCKED_EXTERNAL_NOTIFY_TEXT,
  DEFAULT_BLOCKED_FINAL_REPLY_TEXT,
  EvaluateOutboundGuardrailDto,
  OUTBOUND_FAIL_OPEN_CONFIG_KEY,
  OutboundGuardrailEvaluateResultDto,
  OutboundGuardrailService,
} from "../outbound-guardrail.service";

const VALID_UUID = "11111111-1111-4111-8111-111111111111";

function makeHitsRepo() {
  const saved: Partial<GuardrailHit>[] = [];
  const repo = {
    create: jest.fn((data: Partial<GuardrailHit>) => ({ ...data })),
    save: jest.fn(async (rows: Partial<GuardrailHit>[]) => {
      saved.push(...rows);
      return rows;
    }),
  };
  return { repo: repo as unknown as Repository<GuardrailHit>, saved };
}

function makeModuleRef(systemConfigValue?: string | Error) {
  if (systemConfigValue === undefined) return null;
  const sysConfig = {
    findOne: jest.fn(async (key: string) => {
      if (key !== OUTBOUND_FAIL_OPEN_CONFIG_KEY) {
        throw new Error("not found");
      }
      if (systemConfigValue instanceof Error) throw systemConfigValue;
      return { key, value: systemConfigValue };
    }),
  };
  return {
    get: jest.fn((token: unknown) =>
      token === SystemConfigService ? sysConfig : null,
    ),
  } as unknown as ModuleRef;
}

describe("OutboundGuardrailService", () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    setOutboundGuardrailPort(null);
    warnSpy.mockRestore();
  });

  it("block 命中：返回安全替代文案、写入 guardrail_hits 并输出不含原文的结构化 warn 日志", async () => {
    const evaluateText = jest.fn(async () => ({
      action: "block" as const,
      blocked: true,
      output: "绝密口令 TOP_SECRET_TOKEN",
      hits: [
        {
          policyId: VALID_UUID,
          policyName: "企业机密阻断",
          action: "block" as const,
          ruleLabel: "keyword:TOP_SECRET",
          excerpt: "绝密口令 [REDACTED]",
        },
      ],
    }));
    const { repo, saved } = makeHitsRepo();
    const svc = new OutboundGuardrailService(
      { evaluateText } as unknown as GuardrailsService,
      repo,
    );

    const res = await svc.evaluateOutbound("绝密口令 TOP_SECRET_TOKEN", {
      mode: "final_reply",
      sessionId: "sess-1",
      userId: "user:alice",
      source: "agent.runtime",
    });

    expect(evaluateText).toHaveBeenCalledWith(
      "output",
      "绝密口令 TOP_SECRET_TOKEN",
    );
    expect(res).toMatchObject({
      action: "block",
      mode: "final_reply",
      direction: "outbound",
      blocked: true,
      redacted: false,
      warned: false,
      output: DEFAULT_BLOCKED_FINAL_REPLY_TEXT,
      evaluationFailed: false,
      failOpen: true,
      persistedHitCount: 1,
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      policyId: VALID_UUID,
      policyName: "企业机密阻断",
      direction: "output",
      action: "block",
      ruleLabel: "keyword:TOP_SECRET",
      excerpt: "绝密口令 [REDACTED]",
      userId: "user:alice",
      source: "outbound:final_reply:agent.runtime",
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = String(warnSpy.mock.calls[0][0]);
    expect(logged).toContain("guardrails.outbound.blocked");
    expect(logged).not.toContain("TOP_SECRET_TOKEN");
  });

  it("redact / mask 命中：替换为脱敏文本继续发送并记录 hit", async () => {
    const evaluateText = jest.fn(async () => ({
      action: "mask" as unknown as "redact",
      blocked: false,
      output: "联系邮箱：[REDACTED]",
      hits: [
        {
          policyId: VALID_UUID,
          policyName: "PII 脱敏",
          action: "redact" as const,
          ruleLabel: "pii:email",
          excerpt: "联系邮箱：[REDACTED]",
        },
      ],
    }));
    const { repo, saved } = makeHitsRepo();
    const svc = new OutboundGuardrailService(
      { evaluateText } as unknown as GuardrailsService,
      repo,
    );

    const res = await svc.evaluateOutbound("联系邮箱：alice@example.com", {
      mode: "external_notify",
      source: "tool:notify.send",
    });

    expect(res).toMatchObject({
      action: "redact",
      mode: "external_notify",
      blocked: false,
      redacted: true,
      warned: false,
      output: "联系邮箱：[REDACTED]",
      evaluationFailed: false,
      persistedHitCount: 1,
    });
    expect(saved[0]).toMatchObject({
      direction: "output",
      action: "redact",
      source: "outbound:external_notify:tool:notify.send",
    });
  });

  it("flag / warn / audit 命中：放行原文并记录 hit（落库 action 归一化为 flag）", async () => {
    const evaluateText = jest.fn(async () => ({
      action: "flag" as const,
      blocked: false,
      output: "包含内部代号项目 Alpha",
      hits: [
        {
          policyId: "non-uuid-policy",
          policyName: "外发审计",
          action: "flag" as const,
          ruleLabel: "audit:codename",
          excerpt: "包含内部代号项目 [REDACTED]",
        },
      ],
    }));
    const { repo, saved } = makeHitsRepo();
    const svc = new OutboundGuardrailService(
      { evaluateText } as unknown as GuardrailsService,
      repo,
    );

    const res = await svc.evaluateOutbound("包含内部代号项目 Alpha", {
      mode: "final_reply",
    });

    expect(res).toMatchObject({
      action: "warn",
      blocked: false,
      redacted: false,
      warned: true,
      output: "包含内部代号项目 Alpha",
      persistedHitCount: 1,
    });
    expect(saved[0]).toMatchObject({
      policyId: null,
      direction: "output",
      action: "flag",
    });
  });

  it("评估异常 + failOpen=true（默认）：放行原文、打 warn 且返回 evaluationFailed=true", async () => {
    const evaluateText = jest.fn(async () => {
      throw new Error("pg connection lost");
    });
    const svc = new OutboundGuardrailService({
      evaluateText,
    } as unknown as GuardrailsService);

    const res = await svc.evaluateOutbound("最终总结内容", {
      mode: "final_reply",
      sessionId: "sess-failopen",
    });

    expect(res).toMatchObject({
      action: "allow",
      blocked: false,
      output: "最终总结内容",
      evaluationFailed: true,
      failOpen: true,
      reason: "outbound_evaluation_failed_fail_open",
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0][0])).toContain(
      "guardrails.outbound.evaluation_failed",
    );
  });

  it("评估异常 + 系统配置 guardrails.outbound.fail_open=false：fail-closed 阻断并返回安全文案", async () => {
    const evaluateText = jest.fn(async () => {
      throw new Error("db timeout");
    });
    const moduleRef = makeModuleRef("false");
    const svc = new OutboundGuardrailService(
      { evaluateText } as unknown as GuardrailsService,
      null,
      null,
      moduleRef,
    );

    const res = await svc.evaluateOutbound("外发敏感告警", {
      mode: "external_notify",
    });

    expect(res).toMatchObject({
      action: "block",
      blocked: true,
      output: DEFAULT_BLOCKED_EXTERNAL_NOTIFY_TEXT,
      evaluationFailed: true,
      failOpen: false,
      reason: "outbound_evaluation_failed_fail_closed",
    });
  });

  it("配置回退 ConfigService 的 guardrails.outbound.fail_open", async () => {
    const evaluateText = jest.fn(async () => {
      throw new Error("boom");
    });
    const configService = {
      get: jest.fn((key: string) =>
        key === OUTBOUND_FAIL_OPEN_CONFIG_KEY ? "0" : undefined,
      ),
    } as unknown as ConfigService;
    const svc = new OutboundGuardrailService(
      { evaluateText } as unknown as GuardrailsService,
      null,
      configService,
      null,
    );

    const res = await svc.evaluateOutbound("测试内容");
    expect(res.failOpen).toBe(false);
    expect(res.blocked).toBe(true);
    expect(res.evaluationFailed).toBe(true);
  });

  it("external_notify helper：title/content 命中 block 返回阻断且不透出原文本", async () => {
    const evaluateText = jest.fn(async (_dir: string, text: string) =>
      text.includes("SECRET")
        ? {
            action: "block" as const,
            blocked: true,
            output: text,
            hits: [
              {
                policyId: VALID_UUID,
                policyName: "外发阻断",
                action: "block" as const,
                ruleLabel: "secret",
                excerpt: "[REDACTED]",
              },
            ],
          }
        : { action: "allow" as const, blocked: false, output: text, hits: [] },
    );
    const svc = new OutboundGuardrailService({
      evaluateText,
    } as unknown as GuardrailsService);

    const out = await screenExternalNotifyOutbound(
      { title: "巡检通知", content: "密码 SECRET_999" },
      svc,
    );
    expect(out.blocked).toBe(true);
    expect(out.content).toBe(DEFAULT_BLOCKED_EXTERNAL_NOTIFY_TEXT);
    expect(out.content).not.toContain("SECRET_999");
  });
});

describe("GuardrailsController.evaluateOutbound 契约与 DTO 校验", () => {
  const handler = GuardrailsController.prototype.evaluateOutbound;
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });

  it("暴露 POST /guardrails/evaluate-outbound，HTTP 200，authenticated WriteGuard 与 Swagger 响应", () => {
    expect(Reflect.getMetadata(PATH_METADATA, GuardrailsController)).toBe(
      "guardrails",
    );
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(
      "evaluate-outbound",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(200);
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toEqual({
      resource: "guardrails",
      scope: "authenticated",
    });
    const responses = Reflect.getMetadata("swagger/apiResponse", handler);
    expect(responses["200"]).toEqual(
      expect.objectContaining({ type: OutboundGuardrailEvaluateResultDto }),
    );
  });

  it("DTO 接受合法参数并拒绝非法 mode 或多余字段", async () => {
    const valid = (await pipe.transform(
      {
        text: "hello",
        mode: "external_notify",
        persist: "true",
        failOpen: "0",
      },
      { type: "body", metatype: EvaluateOutboundGuardrailDto },
    )) as EvaluateOutboundGuardrailDto;
    expect(valid).toBeInstanceOf(EvaluateOutboundGuardrailDto);
    expect(valid.mode).toBe("external_notify");
    expect(valid.persist).toBe(true);
    expect(valid.failOpen).toBe(false);

    await expect(
      pipe.transform(
        { text: "hello", mode: "bogus" },
        { type: "body", metatype: EvaluateOutboundGuardrailDto },
      ),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      pipe.transform(
        { text: "hello", extra: "bad" },
        { type: "body", metatype: EvaluateOutboundGuardrailDto },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("委托 OutboundGuardrailService.evaluatePreview", async () => {
    const expected: OutboundGuardrailEvaluateResultDto = {
      action: "redact",
      mode: "final_reply",
      direction: "outbound",
      blocked: false,
      redacted: true,
      warned: false,
      output: "key=[REDACTED]",
      evaluationFailed: false,
      failOpen: true,
      hits: [],
      persistedHitCount: 0,
      reason: null,
    };
    const evaluatePreview = jest.fn().mockResolvedValue(expected);
    const controller = new GuardrailsController(
      {} as GuardrailsService,
      { evaluatePreview } as unknown as OutboundGuardrailService,
    );
    const user = { id: 42 } as unknown as AuthUser;
    const dto = Object.assign(new EvaluateOutboundGuardrailDto(), {
      text: "key=sk-12345",
      mode: "final_reply" as const,
    });

    await expect(controller.evaluateOutbound(user, dto)).resolves.toEqual(
      expected,
    );
    expect(evaluatePreview).toHaveBeenCalledWith(user, dto);
  });
});

describe("AgentRuntimeService.run · 出站终稿护栏接线", () => {
  afterEach(() => {
    setOutboundGuardrailPort(null);
  });

  function makeRuntimeHarness(replyContent: string) {
    const session: Record<string, unknown> = {
      id: "sess-out",
      status: "pending",
      createdBy: "user:bob",
      totalSteps: 1,
      budgetJson: null,
      contextJson: null,
      waitingFor: null,
      startedAt: new Date(),
      contextFoldStreak: 0,
    };
    const steps: Array<Record<string, unknown>> = [];
    const finished: Array<{ status: string; patch: Record<string, unknown> }> =
      [];
    const sessionService = {
      requireById: jest.fn(async () => session),
      markRunning: jest.fn(async () => {
        session.status = "running";
        return true;
      }),
      listSteps: jest.fn(async () => [
        {
          id: "st-user",
          role: "user",
          content: "汇报当前状态",
          summary: null,
          toolCallId: null,
          toolCallsJson: null,
        },
      ]),
      listToolCalls: jest.fn(async () => []),
      getUsage: jest.fn(async () => ({
        steps: 0,
        tokensIn: 0,
        tokensOut: 0,
        wallClockMs: 0,
      })),
      appendStep: jest.fn(
        async (_id: string, input: Record<string, unknown>) => {
          steps.push(input);
          return {
            id: `step-${steps.length}`,
            eventSeq: steps.length,
            ...input,
          };
        },
      ),
      finish: jest.fn(
        async (
          _id: string,
          status: string,
          patch: Record<string, unknown> = {},
        ) => {
          finished.push({ status, patch });
          session.status = status;
        },
      ),
      recordToolCall: jest.fn(async (input: unknown) => input),
      tryAppendEvent: jest.fn(async () => 1),
      markWaiting: jest.fn(async () => undefined),
      claimAutoResume: jest.fn(async () => true),
      recordContextFold: jest.fn(async () => undefined),
      updateToolCallByToolCallId: jest.fn(async () => true),
    };
    const budgetService = {
      check: jest.fn(() => ({ ok: true })),
      resolveContextWindow: jest.fn(() => ({
        maxTokens: 24_000,
        minRecentMessages: 12,
        preemptUnrecoverable: false,
      })),
    };
    const aiService = {
      chatMultimodal: jest.fn(async () => ({
        content: replyContent,
        toolCalls: [],
        usage: { tokensIn: 10, tokensOut: 20 },
        model: "qwen-vl-max",
      })),
      getActiveRoute: jest.fn(async () => ({
        provider: "qwen",
        model: "qwen-vl-max",
      })),
    };
    const runtime = new AgentRuntimeService(
      sessionService as never,
      budgetService as never,
      aiService as never,
    );
    runtime.llmRetryOptions = {
      sleep: async () => undefined,
      random: () => 0.5,
    };
    return { runtime, steps, finished };
  }

  it("未注入出站护栏时无痛跳过，原文正常落库", async () => {
    const h = makeRuntimeHarness("系统运行正常");
    const out = await h.runtime.run("sess-out");
    expect(out.status).toBe("succeeded");
    expect(h.steps[0].content).toBe("系统运行正常");
    expect(h.finished[0].patch).toMatchObject({
      result: { conclusion: "系统运行正常" },
      summary: "系统运行正常",
    });
  });

  it("注入出站护栏并命中 block 时：assistant step 与 finish 结论均替换为安全文案", async () => {
    const h = makeRuntimeHarness("内部绝密口令 FORBIDDEN_123");
    const evaluateOutbound = jest.fn(async () => ({
      action: "block" as const,
      mode: "final_reply" as const,
      direction: "outbound" as const,
      blocked: true,
      redacted: false,
      warned: false,
      output: DEFAULT_BLOCKED_FINAL_REPLY_TEXT,
      evaluationFailed: false,
      failOpen: true,
      hits: [],
      persistedHitCount: 1,
      reason: "命中出站阻断策略",
    }));
    setOutboundGuardrailPort({ evaluateOutbound });

    const out = await h.runtime.run("sess-out");
    expect(out.status).toBe("succeeded");
    expect(evaluateOutbound).toHaveBeenCalledWith(
      "内部绝密口令 FORBIDDEN_123",
      expect.objectContaining({
        mode: "final_reply",
        sessionId: "sess-out",
        userId: "user:bob",
        persistHits: true,
      }),
    );
    expect(h.steps[0].content).toBe(DEFAULT_BLOCKED_FINAL_REPLY_TEXT);
    expect(h.finished[0].patch).toMatchObject({
      result: { conclusion: DEFAULT_BLOCKED_FINAL_REPLY_TEXT },
      summary: DEFAULT_BLOCKED_FINAL_REPLY_TEXT,
    });
  });

  it("注入出站护栏并命中 redact 时：assistant step 与 finish 结论均落脱敏文本", async () => {
    const h = makeRuntimeHarness("联系邮箱：alice@example.com");
    const evaluateOutbound = jest.fn(async () => ({
      action: "redact" as const,
      mode: "final_reply" as const,
      direction: "outbound" as const,
      blocked: false,
      redacted: true,
      warned: false,
      output: "联系邮箱：[REDACTED]",
      evaluationFailed: false,
      failOpen: true,
      hits: [],
      persistedHitCount: 1,
      reason: "命中出站脱敏策略",
    }));
    setOutboundGuardrailPort({ evaluateOutbound });

    const out = await h.runtime.run("sess-out");
    expect(out.status).toBe("succeeded");
    expect(h.steps[0].content).toBe("联系邮箱：[REDACTED]");
    expect(h.finished[0].patch).toMatchObject({
      result: { conclusion: "联系邮箱：[REDACTED]" },
      summary: "联系邮箱：[REDACTED]",
    });
  });
});

describe("ToolBinderService.notify.send · 出站护栏集成", () => {
  afterEach(() => {
    setOutboundGuardrailPort(null);
  });

  function makeNotifyBinder(outboundService: OutboundGuardrailService | null) {
    const handlers = new Map<
      string,
      (args: Record<string, unknown>, ctx?: unknown) => Promise<unknown>
    >();
    const api = {
      register: jest.fn(
        (
          name: string,
          fn: (
            args: Record<string, unknown>,
            ctx?: unknown,
          ) => Promise<unknown>,
        ) => {
          handlers.set(name, fn);
        },
      ),
      implementedTools: jest.fn(() => [...handlers.keys()]),
    };
    const notifications = { notify: jest.fn(async () => ({})) };
    const channelStore = {
      isEnabled: jest.fn((ch: string) => ch === AlertChannel.WEBHOOK),
      get: jest.fn((ch: string) =>
        ch === AlertChannel.WEBHOOK
          ? { webhookUrl: "https://hooks.internal.example.com/a" }
          : undefined,
      ),
    };
    const sessionRepo = {
      findOne: jest.fn(async () => ({
        id: "sess-n1",
        kind: "ops_watch",
        createdBy: "user:ops",
        contextJson: null,
      })),
    };
    setOutboundGuardrailPort(outboundService);

    const svc = new ToolBinderService(
      api as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      notifications as never,
      channelStore as never,
      sessionRepo as never,
    );
    svc.onModuleInit();
    return {
      call: (args: Record<string, unknown>) =>
        handlers.get("notify.send")!(args, { sessionId: "sess-n1" }),
      notifications,
    };
  }

  it("notify.send 命中 block：阻断外发且不调用 notifications.notify", async () => {
    const outbound = new OutboundGuardrailService({
      evaluateText: jest.fn(async (_dir: string, text: string) =>
        text.includes("TOP_SECRET")
          ? {
              action: "block" as const,
              blocked: true,
              output: text,
              hits: [
                {
                  policyId: VALID_UUID,
                  policyName: "外发合规阻断",
                  action: "block" as const,
                  ruleLabel: "keyword:TOP_SECRET",
                  excerpt: "[REDACTED]",
                },
              ],
            }
          : {
              action: "allow" as const,
              blocked: false,
              output: text,
              hits: [],
            },
      ),
    } as unknown as GuardrailsService);
    const { call, notifications } = makeNotifyBinder(outbound);

    await expect(
      call({ title: "运维告警", content: "泄漏 TOP_SECRET 凭据" }),
    ).rejects.toThrow(DEFAULT_BLOCKED_EXTERNAL_NOTIFY_TEXT);
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it("notify.send 命中 redact：以脱敏后的正文继续发送", async () => {
    const outbound = new OutboundGuardrailService({
      evaluateText: jest.fn(async (_dir: string, text: string) =>
        text.includes("sk-live-secret")
          ? {
              action: "redact" as const,
              blocked: false,
              output: text.replace("sk-live-secret", "[REDACTED]"),
              hits: [
                {
                  policyId: VALID_UUID,
                  policyName: "密钥脱敏",
                  action: "redact" as const,
                  ruleLabel: "secret:sk",
                  excerpt: "[REDACTED]",
                },
              ],
            }
          : {
              action: "allow" as const,
              blocked: false,
              output: text,
              hits: [],
            },
      ),
    } as unknown as GuardrailsService);
    const { call, notifications } = makeNotifyBinder(outbound);

    await expect(
      call({ title: "巡检通知", content: "token=sk-live-secret 请核查" }),
    ).resolves.toMatchObject({ ok: true });
    expect(notifications.notify).toHaveBeenCalledWith(
      "巡检通知",
      "token=[REDACTED] 请核查",
      expect.anything(),
      undefined,
      [AlertChannel.WEBHOOK],
    );
  });
});

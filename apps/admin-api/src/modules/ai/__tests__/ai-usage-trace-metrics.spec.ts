/**
 * BUG-BE-13（W47-6）：AI 调用台账 Trace 指标全链路写入单测（单测 / 内存替身）。
 *
 * 装配真实 `AiService` + 真实 `AiQuotaService`（内存 `ledgerRepo.insert`），
 * 验证流式与非流式调用在成功 / 备选切换 / Key 池轮换 / 流中失败场景下，
 * 准确落库 `stepSeq`、`ttftMs`、`generationDurationMs`、`attemptCount`、
 * `fallbackHops`、`keyFingerprint`。
 */
import {
  AiService,
  type MultimodalRequest,
  type MultimodalResponse,
} from "../ai.service";
import { AiQuotaService } from "../ai-quota.service";
import { fingerprintSecret } from "../ai-quota.util";
import type { ResolvedRoute } from "../ai-route";
import type { MultimodalStreamHandlers } from "../ai-stream.util";
import type { AiUsageLedger } from "../entities/ai-usage-ledger.entity";

const SESSION_ID = "00000000-0000-4000-8000-0000000000cc";

function makeRoute(
  provider: string,
  model: string,
  apiKey: string,
): ResolvedRoute {
  return {
    purpose: "agent",
    provider,
    model,
    baseUrl: `https://${provider}.example.com/v1`,
    apiKey,
    maxTokens: 256,
    timeoutMs: 3000,
    transport: "openai",
    supportsVideo: false,
    notes: [],
  };
}

function makeHarness(opts?: {
  primaryRoute?: ResolvedRoute;
  fallback?: Record<string, unknown>;
  keyPool?: Record<string, unknown>;
}) {
  const primaryRoute =
    opts?.primaryRoute ?? makeRoute("p1", "m1", "primary-secret-key");
  const ledger: AiUsageLedger[] = [];

  const ruleRepo = { find: jest.fn(async () => []) };
  const bucketRepo = {
    findOneBy: jest.fn(async () => null),
    query: jest.fn(async () => []),
  };
  const ledgerRepo = {
    insert: jest.fn(async (row: Partial<AiUsageLedger>) => {
      ledger.push({
        id: `ledger-${ledger.length + 1}`,
        createdAt: new Date(),
        ...row,
      } as AiUsageLedger);
      return { identifiers: [{ id: `ledger-${ledger.length}` }] };
    }),
  };

  const quota = new AiQuotaService(
    ruleRepo as never,
    bucketRepo as never,
    ledgerRepo as never,
  );

  const service = new AiService(
    { get: jest.fn() } as never,
    { findOne: jest.fn(async () => null) } as never,
    opts?.fallback as never,
    undefined,
    quota,
    opts?.keyPool as never,
  );

  (service as unknown as { routeFor: unknown }).routeFor = jest.fn(
    async () => ({ status: "ok", route: primaryRoute }),
  );

  return { service, quota, ledger, ledgerRepo };
}

describe("AiService -> AiQuotaService Trace 指标全链路落库（BUG-BE-13）", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("chatMultimodalStream：记录首块 ttftMs、generationDurationMs=totalMs-ttftMs 与 keyFingerprint", async () => {
    let nowMs = 1_000;
    jest.spyOn(Date, "now").mockImplementation(() => nowMs);

    const route = makeRoute("p-stream", "m-stream", "stream-secret-key");
    const { service, ledger } = makeHarness({ primaryRoute: route });

    (service as unknown as { openStream: unknown }).openStream = jest.fn(
      async (
        _r: ResolvedRoute,
        _req: MultimodalRequest,
        handlers: MultimodalStreamHandlers,
      ): Promise<MultimodalResponse> => {
        nowMs = 1_150;
        handlers.onDelta?.("你");
        nowMs = 1_400;
        handlers.onDelta?.("好");
        nowMs = 1_600;
        return {
          content: "你好",
          usage: { tokensIn: 100, tokensOut: 40, cachedTokens: 20 },
          model: route.model,
          provider: route.provider,
        };
      },
    );

    const deltas: string[] = [];
    await service.chatMultimodalStream(
      {
        messages: [{ role: "user", content: "hello" }],
        sessionId: SESSION_ID,
        stepSeq: 7,
      },
      { onDelta: (t) => deltas.push(t) },
    );

    expect(deltas).toEqual(["你", "好"]);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      status: "succeeded",
      providerId: "p-stream",
      model: "m-stream",
      sessionId: SESSION_ID,
      stepSeq: 7,
      latencyMs: 600,
      ttftMs: 150,
      generationDurationMs: 450,
      attemptCount: 1,
      fallbackHops: 0,
      keyFingerprint: fingerprintSecret("stream-secret-key"),
    });
  });

  it("chatMultimodalStream：首块前触发备选切换后准确落库 attemptCount=2、fallbackHops=1 及新路由指纹", async () => {
    let nowMs = 2_000;
    jest.spyOn(Date, "now").mockImplementation(() => nowMs);

    const primary = makeRoute("p1", "m1", "p1-key");
    const backup = makeRoute("p2", "m2", "p2-backup-key");

    const fallback = {
      chainStream: jest.fn(
        async (
          _opts: unknown,
          invoke: (
            route: ResolvedRoute,
          ) => Promise<{ result: MultimodalResponse; produced: boolean }>,
        ) => {
          try {
            return (await invoke(primary)).result;
          } catch {
            return (await invoke(backup)).result;
          }
        },
      ),
    };

    const { service, ledger } = makeHarness({
      primaryRoute: primary,
      fallback,
    });

    (service as unknown as { openStream: unknown }).openStream = jest.fn(
      async (
        candidate: ResolvedRoute,
        _req: MultimodalRequest,
        handlers: MultimodalStreamHandlers,
      ): Promise<MultimodalResponse> => {
        if (candidate.provider === "p1") {
          nowMs = 2_200;
          throw Object.assign(new Error("upstream 503"), {
            response: { status: 503 },
          });
        }
        nowMs = 2_320;
        handlers.onReasoningDelta?.("thinking...");
        nowMs = 2_500;
        handlers.onToolCallDelta?.({
          index: 0,
          id: "call_1",
          name: "read_file",
          argumentsDelta: "{}",
        });
        nowMs = 2_800;
        return {
          content: "",
          usage: { tokensIn: 80, tokensOut: 60 },
          model: candidate.model,
          provider: candidate.provider,
        };
      },
    );

    await service.chatMultimodalStream(
      {
        messages: [{ role: "user", content: "run tool" }],
        sessionId: SESSION_ID,
        stepSeq: 12,
      },
      {},
    );

    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      status: "succeeded",
      providerId: "p2",
      model: "m2",
      sessionId: SESSION_ID,
      stepSeq: 12,
      latencyMs: 800,
      ttftMs: 320,
      generationDurationMs: 480,
      attemptCount: 2,
      fallbackHops: 1,
      keyFingerprint: fingerprintSecret("p2-backup-key"),
    });
  });

  it("chatMultimodalStream：流中出块后失败仍落库已采集的 ttftMs 与 generationDurationMs", async () => {
    let nowMs = 3_000;
    jest.spyOn(Date, "now").mockImplementation(() => nowMs);

    const route = makeRoute("p1", "m1", "k-fail-mid");
    const { service, ledger } = makeHarness({ primaryRoute: route });

    (service as unknown as { openStream: unknown }).openStream = jest.fn(
      async (
        _r: ResolvedRoute,
        _req: MultimodalRequest,
        handlers: MultimodalStreamHandlers,
      ): Promise<MultimodalResponse> => {
        nowMs = 3_100;
        handlers.onDelta?.("partial");
        nowMs = 3_350;
        throw new Error("stream disconnected");
      },
    );

    await expect(
      service.chatMultimodalStream(
        {
          messages: [{ role: "user", content: "hi" }],
          sessionId: SESSION_ID,
        },
        {},
      ),
    ).rejects.toThrow("stream disconnected");

    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      status: "failed",
      sessionId: SESSION_ID,
      latencyMs: 350,
      ttftMs: 100,
      generationDurationMs: 250,
      attemptCount: 1,
      fallbackHops: 0,
      keyFingerprint: fingerprintSecret("k-fail-mid"),
    });
  });

  it("chatMultimodal：非流式单次成功时 ttftMs/generationDurationMs 为 null，attemptCount=1、fallbackHops=0", async () => {
    let nowMs = 4_000;
    jest.spyOn(Date, "now").mockImplementation(() => nowMs);

    const route = makeRoute("p1", "m1", "nonstream-key");
    const { service, ledger } = makeHarness({ primaryRoute: route });

    (service as unknown as { callCompatible: unknown }).callCompatible =
      jest.fn(async (): Promise<MultimodalResponse> => {
        nowMs = 4_250;
        return {
          content: "done",
          usage: { tokensIn: 50, tokensOut: 25 },
          model: "m1",
          provider: "p1",
        };
      });

    await service.chatMultimodal({
      messages: [{ role: "user", content: "hi" }],
      sessionId: SESSION_ID,
      stepSeq: 3,
    });

    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      status: "succeeded",
      providerId: "p1",
      model: "m1",
      sessionId: SESSION_ID,
      stepSeq: 3,
      latencyMs: 250,
      ttftMs: null,
      generationDurationMs: null,
      attemptCount: 1,
      fallbackHops: 0,
      keyFingerprint: fingerprintSecret("nonstream-key"),
    });
  });

  it("chatMultimodal：多跳备选切换（p1 -> p2 -> p3）正确统计 attemptCount=3、fallbackHops=2", async () => {
    const p1 = makeRoute("p1", "m1", "k1");
    const p2 = makeRoute("p2", "m2", "k2");
    const p3 = makeRoute("p3", "m3", "k3");

    const fallback = {
      chainNonFallback: jest.fn(
        async (opts: {
          invoke: (r: ResolvedRoute) => Promise<MultimodalResponse>;
        }) => {
          for (const candidate of [p1, p2, p3]) {
            try {
              return await opts.invoke(candidate);
            } catch {
              // 继续切下一个备选
            }
          }
          throw new Error("exhausted");
        },
      ),
    };

    const { service, ledger } = makeHarness({ primaryRoute: p1, fallback });

    (service as unknown as { callCompatible: unknown }).callCompatible =
      jest.fn(async (candidate: ResolvedRoute): Promise<MultimodalResponse> => {
        if (candidate.provider !== "p3") {
          throw Object.assign(new Error(`${candidate.provider} 503`), {
            response: { status: 503 },
          });
        }
        return {
          content: "recovered",
          usage: { tokensIn: 12, tokensOut: 8 },
          model: candidate.model,
          provider: candidate.provider,
        };
      });

    await service.chatMultimodal({
      messages: [{ role: "user", content: "retry me" }],
      sessionId: SESSION_ID,
    });

    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      status: "succeeded",
      providerId: "p3",
      model: "m3",
      ttftMs: null,
      generationDurationMs: null,
      attemptCount: 3,
      fallbackHops: 2,
      keyFingerprint: fingerprintSecret("k3"),
    });
  });

  it("chatMultimodal：多 Key 池内轮换计入 attemptCount 且 fallbackHops=0，并落库胜出 Key 指纹", async () => {
    const route = makeRoute("p1", "m1", "fallback-key");
    const fp1 = fingerprintSecret("pool-key-1");
    const fp2 = fingerprintSecret("pool-key-2");

    const keyPool = {
      invokeWithKeys: jest.fn(
        async (
          _providerId: string,
          fn: (
            key: string | undefined,
            fp: string | undefined,
          ) => Promise<unknown>,
        ) => {
          try {
            return await fn("pool-key-1", fp1);
          } catch {
            return await fn("pool-key-2", fp2);
          }
        },
      ),
    };

    const { service, ledger } = makeHarness({ primaryRoute: route, keyPool });

    let callIdx = 0;
    (service as unknown as { callCompatible: unknown }).callCompatible =
      jest.fn(
        async (
          candidate: ResolvedRoute,
          _req: MultimodalRequest,
          trace?: unknown,
        ): Promise<MultimodalResponse> => {
          // 经真实 withKey 触发 Key 池轮换，绕过真实网络请求
          const withKey = (
            service as unknown as {
              withKey: <T>(
                providerId: string,
                fallbackKey: string,
                fn: (bearer: string) => Promise<T>,
                t?: unknown,
              ) => Promise<T>;
            }
          ).withKey.bind(service);

          return withKey(
            candidate.provider,
            candidate.apiKey,
            async () => {
              callIdx += 1;
              if (callIdx === 1) {
                throw Object.assign(new Error("429"), {
                  response: { status: 429 },
                });
              }
              return {
                content: "ok-from-key-2",
                usage: { tokensIn: 20, tokensOut: 10 },
                model: candidate.model,
                provider: candidate.provider,
              };
            },
            trace,
          );
        },
      );

    await service.chatMultimodal({
      messages: [{ role: "user", content: "key rotation" }],
      sessionId: SESSION_ID,
    });

    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      status: "succeeded",
      providerId: "p1",
      model: "m1",
      ttftMs: null,
      generationDurationMs: null,
      attemptCount: 2,
      fallbackHops: 0,
      keyFingerprint: fp2,
    });
  });
});

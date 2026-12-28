/**
 * 切片 E1（task-16）：POST /workbench/sessions/:id/convert-to-sop
 * —— workbench → SOP 直连的最后一条跳板（单测 / 内存替身级）。
 *
 * 框架不 mock（workbench-session.spec.ts 同款边界：真实 @nestjs/common /
 * 装饰器在 ts-jest 下可加载，WorkbenchController → SopService 真链为先例）；
 * SopService / AgentSessionService / AgentApprovalsService / AuditService /
 * ModuleRef 全部内存替身。
 *
 * 判据是**返回码 + draft 落库副作用 + audit 调用**，不是日志文本：
 *   · 映射正确：slug=goal 归一化、title=卡 title、front-matter 走
 *     buildDraftPayloadFromCard 契约、body 含 goal/cadence/steps/acceptance；
 *   · 审批未 consumed（granted/pending/缺单）⇒ 409 WORKBENCH_CONVERT_APPROVAL_NOT_CONSUMED；
 *   · 卡漂移 ⇒ 409 WORKBENCH_CONVERT_CARD_DRIFT；无 commit 锚点 ⇒ 409 NO_COMMIT；
 *   · 会话不存在 / 越权 ⇒ 404 AGENT_SESSION_NOT_FOUND（防枚举同码）；
 *   · slug 冲突 ⇒ -2 后缀；草稿恒 draft 且**绝不调 publish**；audit 写入。
 */
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { AgentSessionService } from "../../agent/runtime/agent-session.service";
import { AgentApprovalsService } from "../../agent/runtime/agent-approvals.service";
import { AuditService } from "../../audit/audit.service";
import { rebuildCardFromInput } from "../preview-validator";
import {
  CONVERT_RESULT_CACHE_MAX_ENTRIES,
  CONVERT_RESULT_CACHE_TTL_MS,
  ConvertToSopService,
  buildSopConvertKey,
} from "../convert-to-sop.service";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const REVIEW_ID = "22222222-2222-4222-8222-222222222222";
const GOAL = "Weekly status report";
/** commit 同源锚点：fixture 的 cardHash 必须等于真重建值，否则 ③ 闸会如实拒绝。 */
const CARD_HASH = rebuildCardFromInput({
  goal: GOAL,
  cadence: "weekly",
}).cardHash;
const SOURCE_SOP_ID = "sop-src-1";

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION_ID,
    kind: "sop_authoring",
    status: "pending",
    createdBy: "user:42",
    contextJson: {
      goal: GOAL,
      sopId: SOURCE_SOP_ID,
      cardHash: CARD_HASH,
      policyGeneration: "0123456789abcdef",
    },
    ...overrides,
  };
}

function makeHarness(
  options: {
    session?: Record<string, unknown> | null;
    approvalRows?: Array<{ toolName: string; status: string; scope: string }>;
    reviewSession?: { id: string; contextJson: Record<string, unknown> } | null;
    existingSlugs?: string[];
    /** 注入 draft 的落库异常（用于反证 23505 幂等命中分支）。 */
    draftError?: unknown;
    /** convertKey → 既有 SOP 行（模拟 DB 唯一索引回读到的胜者）。 */
    existingByConvertKey?: Record<string, Record<string, unknown> | null>;
    steps?: Array<{ seq: number; role: string; content: string | null }>;
  } = {},
) {
  const draft = jest.fn(async (input: Record<string, unknown>) => {
    if (options.draftError !== undefined) throw options.draftError;
    return {
      id: "sop-new-1",
      status: "draft",
      slug: input.slug,
      ...input,
    };
  });
  const publish = jest.fn(async () => {
    throw new Error("publish must never be called by convert-to-sop");
  });
  const sops = {
    getSop: jest.fn(async (id: string) => {
      if (id !== SOURCE_SOP_ID) {
        throw new AppError(ErrorCode.SOP_NOT_FOUND, { sopId: id });
      }
      return {
        id,
        slug: `workbench-${CARD_HASH.slice(0, 8)}`,
        title: "Weekly status report",
        status: "draft",
        createdBy: "user:42",
        frontMatterJson: {
          capabilities: ["http"],
          acceptance: [
            { kind: "platform", check: "task_status", expect: "success" },
          ],
        },
        bodyMarkdown: "# Weekly status report",
      };
    }),
    getBySlug: jest.fn(async (slug: string) => {
      const taken = options.existingSlugs ?? [];
      if (taken.includes(slug)) {
        return { slug };
      }
      throw new AppError(ErrorCode.SOP_NOT_FOUND, { sopId: slug });
    }),
    getByConvertKey: jest.fn(async (key: string) => {
      const rows = options.existingByConvertKey ?? {};
      return rows[key] ?? null;
    }),
    draft,
    publish,
  };
  const sessions = {
    findById: jest.fn(async () =>
      options.session === null ? null : makeSession(options.session ?? {}),
    ),
    list: jest.fn(async () => ({
      items:
        options.reviewSession === null
          ? []
          : [
              options.reviewSession ?? {
                id: REVIEW_ID,
                contextJson: { sopId: SOURCE_SOP_ID },
              },
            ],
      total: 1,
    })),
    listSteps: jest.fn(
      async () =>
        options.steps ?? [
          { seq: 1, role: "assistant", content: "读取项目列表并汇总状态" },
          { seq: 2, role: "user", content: "补充阻塞项说明" },
        ],
    ),
  };
  const approvals = {
    listForSession: jest.fn(
      async () =>
        options.approvalRows ?? [
          { toolName: "sop_publish", status: "consumed", scope: "once" },
        ],
    ),
  };
  const audit = {
    log: jest.fn(async (payload?: Record<string, unknown>) => void payload),
  };
  const moduleRef = {
    get: (token: unknown) => {
      // constant-time-exempt: Nest DI token 判别（mock moduleRef.get），非凭据比较
      if (token === AgentSessionService) return sessions;
      // constant-time-exempt: Nest DI token 判别（mock moduleRef.get），非凭据比较
      if (token === AgentApprovalsService) return approvals;
      // constant-time-exempt: Nest DI token 判别（mock moduleRef.get），非凭据比较
      if (token === AuditService) return audit;
      return null;
    },
  };
  const service = new ConvertToSopService(sops as never, moduleRef as never);
  const user = { id: 42, username: "alice", role: "user" };
  const call = (overrides: Record<string, unknown> = {}) =>
    service.convert({
      sessionId: SESSION_ID,
      user,
      cadence: "weekly",
      ip: "10.0.0.7",
      ...overrides,
    } as never);
  return {
    service,
    sops,
    sessions,
    approvals,
    audit,
    draft,
    publish,
    call,
    user,
  };
}

/** commit 同源重建：goal/cadence 与 fixture 一致 ⇒ cardHash 与锚点相同。 */
const SAME_CARD_INPUT = { cadence: "weekly" as const };

describe("ConvertToSopService — workbench 会话转 SOP 草稿（切片 E1）", () => {
  it("映射正确：slug=goal 归一化、title=卡 title、body 含 goal/cadence/steps/acceptance，audit 写入，绝不 publish", async () => {
    const h = makeHarness();
    const result = await h.call(SAME_CARD_INPUT);

    expect(result.status).toBe("draft");
    expect(result.published).toBe(false);
    expect(result.slug).toBe("weekly-status-report");
    expect(result.sopId).toBe("sop-new-1");
    expect(result.deeplink).toBe("/sops?sop=sop-new-1");

    expect(h.draft).toHaveBeenCalledTimes(1);
    const input = h.draft.mock.calls[0][0] as Record<string, unknown>;
    expect(input.slug).toBe("weekly-status-report");
    // 卡 title 是 buildPreview 的确定性标题（带「方案卡：」前缀），转换逐字沿用。
    expect(input.title).toBe("方案卡：Weekly status report");
    expect(input.createdBy).toBe("user:42");
    expect(input.applicationId).toBeNull();
    // DB 级幂等键：随 draft 一起落库，跨进程/重启复用同一 sessionId。
    expect(input.convertKey).toBe(buildSopConvertKey(SESSION_ID));
    const body = String(input.bodyMarkdown);
    expect(body).toContain("## 目标");
    expect(body).toContain(GOAL);
    expect(body).toContain("cadence: weekly");
    expect(body).toContain("读取项目列表并汇总状态");
    expect(body).toContain("## 方案卡留痕");
    expect(body).toContain(`cardHash: ${CARD_HASH}`);
    // front-matter 是 buildDraftPayloadFromCard 同源 YAML：白名单外的
    // capabilityHints 不进 front-matter（goal 未命中能力词 ⇒ 只有 acceptance）。
    expect(String(input.frontMatterYaml)).toContain("acceptance:");
    expect(String(input.frontMatterYaml)).toContain("task_status");
    expect(h.publish).not.toHaveBeenCalled();
    expect(h.audit.log).toHaveBeenCalledTimes(1);
    const auditPayload = h.audit.log.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(auditPayload.action).toBe("workbench.convert_to_sop");
    expect(auditPayload.resource).toBe("workbench");
    expect(auditPayload.userId).toBe(42);
  });

  it("审批未 consumed（granted）⇒ 409 WORKBENCH_CONVERT_APPROVAL_NOT_CONSUMED，且绝不落草稿", async () => {
    const h = makeHarness({
      approvalRows: [
        { toolName: "sop_publish", status: "granted", scope: "once" },
      ],
    });
    await expect(h.call(SAME_CARD_INPUT)).rejects.toMatchObject({
      errorCode: "WORKBENCH_CONVERT_APPROVAL_NOT_CONSUMED",
    });
    expect(h.draft).not.toHaveBeenCalled();
    expect(h.publish).not.toHaveBeenCalled();
  });

  it("审批单不存在（无 sop_review 会话）⇒ 同码 409", async () => {
    const h = makeHarness({ reviewSession: null });
    await expect(h.call(SAME_CARD_INPUT)).rejects.toMatchObject({
      errorCode: "WORKBENCH_CONVERT_APPROVAL_NOT_CONSUMED",
    });
    expect(h.draft).not.toHaveBeenCalled();
  });

  it("卡漂移（cadence 改动 ⇒ 重建 hash ≠ 锚点）⇒ 409 WORKBENCH_CONVERT_CARD_DRIFT", async () => {
    const h = makeHarness();
    await expect(h.call({ cadence: "daily" })).rejects.toMatchObject({
      errorCode: "WORKBENCH_CONVERT_CARD_DRIFT",
    });
    expect(h.draft).not.toHaveBeenCalled();
  });

  it("无 commit 锚点（prompt-first 会话）⇒ 409 WORKBENCH_CONVERT_NO_COMMIT", async () => {
    const h = makeHarness({
      session: { contextJson: { prompt: "帮我写周报" } },
    });
    await expect(h.call(SAME_CARD_INPUT)).rejects.toMatchObject({
      errorCode: "WORKBENCH_CONVERT_NO_COMMIT",
    });
    expect(h.draft).not.toHaveBeenCalled();
  });

  it("会话不存在 / 非本人（USER）⇒ 404 AGENT_SESSION_NOT_FOUND（防枚举同码）", async () => {
    const missing = makeHarness({ session: null });
    await expect(missing.call(SAME_CARD_INPUT)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });

    const otherOwner = makeHarness({
      session: { createdBy: "user:99" },
    });
    await expect(otherOwner.call(SAME_CARD_INPUT)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    expect(otherOwner.draft).not.toHaveBeenCalled();
  });

  it("ADMIN 可代转他人会话；新草稿仍归属当前操作用户", async () => {
    const h = makeHarness({ session: { createdBy: "user:99" } });
    const result = await h.call({
      ...SAME_CARD_INPUT,
      user: { id: 7, username: "root", role: "admin" },
    });
    expect(result.status).toBe("draft");
    expect(
      (h.draft.mock.calls[0][0] as Record<string, unknown>).createdBy,
    ).toBe("user:7");
    expect((h.draft.mock.calls[0][0] as Record<string, unknown>).slug).toBe(
      "weekly-status-report",
    );
  });

  it("slug 冲突 ⇒ 自动 -2 后缀，不覆盖既有草稿", async () => {
    const h = makeHarness({ existingSlugs: ["weekly-status-report"] });
    const result = await h.call(SAME_CARD_INPUT);
    expect(result.slug).toBe("weekly-status-report-2");
    expect((h.draft.mock.calls[0][0] as Record<string, unknown>).slug).toBe(
      "weekly-status-report-2",
    );
  });

  it("并发两次 convert 同一会话（同一审批）⇒ 只建一份草稿：slug 相同、draft 只调 1 次", async () => {
    const h = makeHarness();
    // 同一 tick 发起两次：没有串行化 + 结果缓存时，slugExists→draft 的
    // check-then-create 窗口会让两次调用都走到 draft（各建一份，或落成
    // base 与 base-2 两份）。这是前轮审计残留竞态的反证。
    const [first, second] = await Promise.all([
      h.call(SAME_CARD_INPUT),
      h.call(SAME_CARD_INPUT),
    ]);

    expect(first.slug).toBe("weekly-status-report");
    expect(second.slug).toBe(first.slug);
    expect(second.sopId).toBe(first.sopId);
    expect(h.draft).toHaveBeenCalledTimes(1);
    expect((h.draft.mock.calls[0][0] as Record<string, unknown>).slug).toBe(
      "weekly-status-report",
    );

    // 串行重复调用（非并发）同样命中进程内缓存，不二次落库。
    const third = await h.call(SAME_CARD_INPUT);
    expect(third.slug).toBe(first.slug);
    expect(h.draft).toHaveBeenCalledTimes(1);
  });

  it("纯中文 goal ⇒ slug 回落 cardHash 前缀（sop slug 契约 ^[a-z0-9][a-z0-9-]{0,127}$）", async () => {
    const cnGoal = "每周汇总项目状态";
    // 锚点用「该 goal+cadence 的真重建 hash」——与 commit 写入 context 的口径一致。
    const real = {
      cardHash: rebuildCardFromInput({ goal: cnGoal, cadence: "weekly" })
        .cardHash,
    };
    const h = makeHarness({
      session: {
        contextJson: {
          goal: cnGoal,
          sopId: SOURCE_SOP_ID,
          cardHash: real.cardHash,
        },
      },
    });
    const result = await h.call({ cadence: "weekly" });
    expect(result.slug).toBe(`workbench-${real.cardHash.slice(0, 8)}`);
  });

  // ── DB 级幂等（owner-sop-dedup-db）：进程内缓存之外的兜底反证 ──────────────
  it("draft 撞 23505 ⇒ 按 convertKey 回读既有草稿并返回（不建 base-2）", async () => {
    const convertKey = buildSopConvertKey(SESSION_ID);
    const winner = {
      id: "sop-winner-1",
      slug: "weekly-status-report",
      status: "draft",
    };
    const h = makeHarness({
      // 模拟进程重启/多 pod：内存缓存丢失，既有 base 已占用 ⇒ 本次尝试 base-2。
      existingSlugs: ["weekly-status-report"],
      draftError: Object.assign(
        new Error("duplicate key value violates unique constraint"),
        { code: "23505", constraint: "uq_sops_convertKey" },
      ),
      existingByConvertKey: { [convertKey]: winner },
    });

    const result = await h.call(SAME_CARD_INPUT);

    expect(result).toEqual({
      slug: "weekly-status-report",
      sopId: "sop-winner-1",
      status: "draft",
      published: false,
      deeplink: "/sops?sop=sop-winner-1",
    });
    // 只尝试了一次 draft；落库尝试的是 base-2，返回的胜者却是 base。
    expect(h.draft).toHaveBeenCalledTimes(1);
    expect((h.draft.mock.calls[0][0] as Record<string, unknown>).slug).toBe(
      "weekly-status-report-2",
    );
    expect(h.sops.getByConvertKey).toHaveBeenCalledWith(convertKey);
    expect(h.publish).not.toHaveBeenCalled();
    // 幂等命中不是新的成功落库事实，不留新的成功审计。
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it("23505 但按 convertKey 查不到既有行 ⇒ 原错上抛，绝不伪装成功", async () => {
    const err = Object.assign(new Error("duplicate key"), {
      code: "23505",
      constraint: "uq_sops_slug",
    });
    const h = makeHarness({ draftError: err, existingByConvertKey: {} });
    await expect(h.call(SAME_CARD_INPUT)).rejects.toBe(err);
    expect(h.sops.getByConvertKey).toHaveBeenCalledWith(
      buildSopConvertKey(SESSION_ID),
    );
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it("非 23505 的 draft 异常直接上抛，不查 convertKey", async () => {
    const err = new Error("db down");
    const h = makeHarness({ draftError: err });
    await expect(h.call(SAME_CARD_INPUT)).rejects.toBe(err);
    expect(h.sops.getByConvertKey).not.toHaveBeenCalled();
  });
});

describe("ConvertToSopService · convertResults 有界 LRU + 24h TTL（PERF-06）", () => {
  it("超出 2000 上限时按 LRU 淘汰最久未用条目", () => {
    const h = makeHarness();
    const cache = (
      h.service as unknown as {
        convertResults: {
          size: number;
          get(k: string): Record<string, unknown> | undefined;
          set(k: string, v: Record<string, unknown>): void;
        };
      }
    ).convertResults;

    for (let i = 0; i < CONVERT_RESULT_CACHE_MAX_ENTRIES; i += 1) {
      cache.set(`s-${i}`, {
        slug: `slug-${i}`,
        sopId: `sop-${i}`,
        status: "draft",
        published: false,
        deeplink: `/sops?sop=sop-${i}`,
      });
    }
    expect(cache.size).toBe(CONVERT_RESULT_CACHE_MAX_ENTRIES);

    // 刷新 s-0，再写入 3 条 → s-1..s-3 被淘汰，s-0 保留
    expect(cache.get("s-0")?.sopId).toBe("sop-0");
    for (let j = 0; j < 3; j += 1) {
      cache.set(`extra-${j}`, {
        slug: `extra-${j}`,
        sopId: `extra-${j}`,
        status: "draft",
        published: false,
        deeplink: `/sops?sop=extra-${j}`,
      });
    }
    expect(cache.size).toBe(CONVERT_RESULT_CACHE_MAX_ENTRIES);
    expect(cache.get("s-0")?.sopId).toBe("sop-0");
    expect(cache.get("s-1")).toBeUndefined();
    expect(cache.get("s-3")).toBeUndefined();
    expect(cache.get("s-4")?.sopId).toBe("sop-4");
  });

  it("超过 24h TTL 后缓存失效，再次 convert 重新进入底层路径", async () => {
    const baseNow = 1_700_000_000_000;
    const nowSpy = jest.spyOn(Date, "now").mockReturnValue(baseNow);
    try {
      const h = makeHarness();
      const first = await h.call(SAME_CARD_INPUT);
      expect(h.draft).toHaveBeenCalledTimes(1);

      // TTL 内命中进程内缓存
      const second = await h.call(SAME_CARD_INPUT);
      expect(second).toEqual(first);
      expect(h.draft).toHaveBeenCalledTimes(1);

      // 超过 24h TTL：缓存失效，重新走底层转换（生产由 DB convertKey 唯一索引兜底）
      nowSpy.mockReturnValue(baseNow + CONVERT_RESULT_CACHE_TTL_MS + 1);
      await h.call(SAME_CARD_INPUT);
      expect(h.draft).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

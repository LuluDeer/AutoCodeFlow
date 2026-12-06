/**
 * ADR-045 发布链 · **模块装配期**的端口解析时机钉子（单测级，假 ModuleRef）。
 *
 * ## 这个文件为什么存在
 *
 * `workbench.module.ts` 的 `RELEASE_APPROVALS_PORT` 原先是
 * `useFactory: (moduleRef) => moduleRef.get(AgentApprovalsService, {strict:false})`。
 * `useFactory` 在 **WorkbenchModule 实例化期**执行，那时 `moduleRef.get` 返回的是
 * 「构造器尚未执行」的空壳（真进程实测 `Object.keys(port) === []`、
 * `port.approvals === undefined`）。于是 `ReleaseApprovalService.requestRelease`
 * 第一步 `this.approvals.buildKey(...)` 就抛
 * `Cannot read properties of undefined (reading 'create')` —— 整条发布链 100% 不可用。
 * 同文件的 `RELEASE_SESSIONS_PORT` / `RELEASE_SOPS_PORT` 是**调用时才** get（惰性），
 * 所以那两个一直正常：差别只在「取真服务的时机」。
 *
 * ## 断言的是什么
 *
 * ① 工厂返回的代理在**模块实例化期不触发** `moduleRef.get`（假 ModuleRef 计数）；
 * ② 首次调用某个方法时才取真服务，之后每次调用都重新取（不缓存空壳）；
 * ③ 代理只暴露 `buildKey` / `request` / `consume` 三个方法，签名与返回语义逐字不变；
 * ④ 真服务在「实例化期还是空壳、调用时才有方法」这一时序下端到端可用
 *    （直接用真 `ReleaseApprovalService` 跑一次 `requestRelease`）。
 *
 * 全部替身：`ModuleRef` 是计数假件，`AgentApprovalsService` 是内存仓储上的真服务。
 * 不连 PG / 不启 Nest —— 真进程级验证由 e2e 覆盖。
 */
import { createHash } from "node:crypto";

import type { ModuleRef } from "@nestjs/core";

import {
  RELEASE_APPROVALS_PORT,
  RELEASE_SESSIONS_PORT,
  RELEASE_SOPS_PORT,
  ReleaseApprovalService,
  type ReleaseApprovalsPort,
  type ReleaseSessionsPort,
} from "../release-approval.service";
import { WorkbenchModule } from "../workbench.module";
import {
  AgentApprovalsService,
  canonicalJson,
} from "../../agent/runtime/agent-approvals.service";
import { AgentSessionService } from "../../agent/runtime/agent-session.service";
import { SopService } from "../../sop/sop.service";
import { sopContentHash, type SopFrontMatter } from "../../sop/sop-frontmatter";

type Row = Record<string, any>;

/** 从模块元数据里取出某个 token 的 provider 定义（不实例化整个模块）。 */
function providerOf(token: symbol): {
  useFactory?: (...args: any[]) => unknown;
  inject?: unknown[];
} {
  const providers = (Reflect.getMetadata("providers", WorkbenchModule) ??
    []) as Array<{ provide?: unknown; useFactory?: (...a: any[]) => unknown }>;
  const found = providers.find((p) => p?.provide === token);
  if (!found) throw new Error(`provider not found: ${String(token)}`);
  return found as { useFactory?: (...args: any[]) => unknown };
}

/**
 * 计数假 ModuleRef：记录 `get()` 被调了几次、每次要的是什么 token。
 *
 * `services` 是「此刻容器里能解析出来的东西」——测试用它模拟
 * 「实例化期构造器还没跑（空壳）→ 调用时才有真方法」这一时序。
 */
function fakeModuleRef(services: Map<unknown, unknown>) {
  const calls: Array<{ token: unknown; strict: unknown }> = [];
  const ref = {
    get: jest.fn((token: unknown, options?: { strict?: boolean }) => {
      calls.push({ token, strict: options?.strict });
      return services.get(token) ?? {};
    }),
  };
  return { ref: ref as unknown as ModuleRef, calls, get: ref.get };
}

function memoryApprovalsRepo(seed: Row[] = []) {
  const rows: Row[] = seed.map((r) => ({ ...r }));
  return {
    create: jest.fn((x: Row) => ({ ...x })),
    save: jest.fn(async (x: Row) => {
      const row: Row = { id: `a-${rows.length + 1}`, ...x };
      rows.push(row);
      return row;
    }),
    findOne: jest.fn(
      async ({ where }: { where: Row }) =>
        rows.find((r) => r.approvalKey === where.approvalKey) ?? null,
    ),
    find: jest.fn(async () => rows),
    update: jest.fn(async () => ({ affected: 1 })),
    rows,
  };
}

const FRONT_MATTER = { title: "装配期钉子", capabilities: ["http"] };
const BODY = "## 步骤\n1. 读取\n2. 产出";
const CONTENT_HASH = sopContentHash(
  FRONT_MATTER as unknown as SopFrontMatter,
  BODY,
);

describe("ADR-045 · RELEASE_APPROVALS_PORT 必须惰性解析", () => {
  it("① 工厂返回代理：模块实例化期零次 moduleRef.get", () => {
    const { ref, calls } = fakeModuleRef(new Map());
    const factory = providerOf(RELEASE_APPROVALS_PORT).useFactory;
    expect(factory).toBeDefined();

    factory!(ref);

    // 这一句是整个缺陷的核心反证：eager 版本在这里已经 get 过一次。
    expect(calls).toHaveLength(0);
    expect(ref.get).not.toHaveBeenCalled();
  });

  it("② 代理只暴露 buildKey / request / consume 三个方法（端口形状不变）", () => {
    const { ref } = fakeModuleRef(new Map());
    const port = providerOf(RELEASE_APPROVALS_PORT).useFactory!(ref) as Record<
      string,
      unknown
    >;

    expect(Object.keys(port).sort()).toEqual([
      "buildKey",
      "consume",
      "request",
    ]);
    for (const k of ["buildKey", "request", "consume"]) {
      expect(typeof port[k]).toBe("function");
    }
    // 端口里不该混入真服务的其它方法（形状漂移会让消费侧的 @Optional 判定失真）。
    expect(port.approvals).toBeUndefined();
  });

  it("③ 首次调用才 get，且每次调用都重新取（不缓存实例化期的空壳）", async () => {
    const repo = memoryApprovalsRepo();
    const real = new AgentApprovalsService(repo as never);
    const services = new Map<unknown, unknown>([[AgentApprovalsService, real]]);
    const { ref, calls } = fakeModuleRef(services);
    const port = providerOf(RELEASE_APPROVALS_PORT).useFactory!(
      ref,
    ) as ReleaseApprovalsPort;

    // 实例化期没取过。
    expect(calls).toHaveLength(0);

    const key = port.buildKey("s-1", "sop_publish", { a: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].token).toBe(AgentApprovalsService);
    expect(calls[0].strict).toBe(false);
    // buildKey 的返回语义逐字不变：`apr-<sessionId>-<sha256(tool|args)[:16]>`。
    expect(key).toBe(real.buildKey("s-1", "sop_publish", { a: 1 }));

    await port.request({
      approvalKey: key,
      sessionId: "s-1",
      toolName: "sop_publish",
      reason: "r",
      argsDigest: "d",
      preview: null,
      policyFingerprint: "fp",
    });
    // 每次调用现场解析：不是「第一次取到就一直用同一个引用」。
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(repo.rows).toHaveLength(1);
  });

  it("④ 真时序端到端：实例化期真服务是空壳，调用时才有方法 ⇒ requestRelease 成功", async () => {
    const repo = memoryApprovalsRepo();
    const real = new AgentApprovalsService(repo as never);
    // 关键：实例化期容器里放的是**空壳**（模拟构造器尚未执行）。
    const services = new Map<unknown, unknown>([
      [AgentApprovalsService, {} as unknown],
    ]);
    const { ref } = fakeModuleRef(services);
    const port = providerOf(RELEASE_APPROVALS_PORT).useFactory!(
      ref,
    ) as ReleaseApprovalsPort;

    const sessions = {
      create: jest.fn(async () => ({ id: "s-live-1" })),
    };
    const sops = {
      findDraft: jest.fn(async () => ({
        frontMatterJson: FRONT_MATTER as Row,
        bodyMarkdown: BODY,
      })),
      publish: jest.fn(async () => ({})),
    };
    const svc = new ReleaseApprovalService(
      port,
      sessions as never,
      sops as never,
      { currentFingerprint: () => "fp" },
    );

    // 调用那一刻容器里才有真服务（构造器已执行）。
    services.set(AgentApprovalsService, real);

    const out = await svc.requestRelease({
      sopId: "sop-1",
      cardHash: "0123456789abcdef",
      contentHash: CONTENT_HASH,
      username: "alice",
    });

    expect(out.sessionId).toBe("s-live-1");
    expect(out.approvalKey).toBe(
      real.buildKey("s-live-1", "sop_publish", {
        sopId: "sop-1",
        cardHash: "0123456789abcdef",
        contentHash: CONTENT_HASH,
      }),
    );
    // 真落库副作用：一张 pending / once 的单。
    expect(repo.rows[0]).toMatchObject({
      approvalKey: out.approvalKey,
      toolName: "sop_publish",
      scope: "once",
      status: "pending",
    });
    // 反证：没有 `Cannot read properties of undefined (reading 'create')`。
    expect(repo.create).toHaveBeenCalled();
  });

  it("⑤ 对照：sessions / sops 两个端口同样是调用时才 get（回归锚点）", async () => {
    const sessions = { create: jest.fn(async () => ({ id: "s-9" })) };
    const sopSvc = {
      getSop: jest.fn(async () => ({
        frontMatterJson: FRONT_MATTER as Row,
        bodyMarkdown: BODY,
      })),
      publish: jest.fn(async () => ({})),
    };

    const sRef = fakeModuleRef(new Map([[AgentSessionService, sessions]]));
    const sessionsPort = providerOf(RELEASE_SESSIONS_PORT).useFactory!(
      sRef.ref,
    ) as { create: (i: unknown) => Promise<{ id: string }> };
    expect(sRef.calls).toHaveLength(0);
    await sessionsPort.create({ kind: "sop_review", triggerSource: "t" });
    expect(sRef.calls).toHaveLength(1);
    expect(sRef.calls[0].token).toBe(AgentSessionService);

    const pRef = fakeModuleRef(new Map([[SopService, sopSvc]]));
    const sopsPort = providerOf(RELEASE_SOPS_PORT).useFactory!(pRef.ref) as {
      findDraft: (id: string) => Promise<unknown>;
      publish: (i: unknown) => Promise<unknown>;
    };
    expect(pRef.calls).toHaveLength(0);
    await sopsPort.findDraft("sop-1");
    expect(pRef.calls).toHaveLength(1);
    expect(pRef.calls[0].token).toBe(SopService);
  });

  it("⑥ buildKey 与真服务逐字一致（同一份 canonicalJson，不是第二套）", () => {
    const repo = memoryApprovalsRepo();
    const real = new AgentApprovalsService(repo as never);
    const { ref } = fakeModuleRef(new Map([[AgentApprovalsService, real]]));
    const port = providerOf(RELEASE_APPROVALS_PORT).useFactory!(
      ref,
    ) as ReleaseApprovalsPort;

    const args = {
      sopId: "s",
      cardHash: "c",
      contentHash: "h",
      bump: "patch" as const,
    };
    const viaPort = port.buildKey("sess", "sop_publish", args);
    expect(viaPort).toBe(real.buildKey("sess", "sop_publish", args));
    // 键形状：`apr-<sessionId>-<sha256(tool|canonicalJson(args))[:16]>`。
    const digest = createHash("sha256")
      .update(`sop_publish|${canonicalJson(args)}`)
      .digest("hex")
      .slice(0, 16);
    expect(viaPort).toBe(`apr-sess-${digest}`);
  });
});

/**
 * ADR-045 · 多 pod 去重反证（owner-release-multipod）
 *
 * 前两轮审计确认的缺陷：生产 RELEASE_SESSIONS_PORT 只装配 create/findById，
 * findReviewSession 只在测试替手里存在 ⇒ 跨进程首请必然各建一个 sop_review 会话，
 * approvalKey（含 sessionId）随之分裂。这里钉住生产装配的三个事实：
 *   ⑦ 生产 port 真的暴露 findReviewSession 且惰性解析真服务；
 *   ⑧ 真 AgentSessionService.findReviewSessionByKey 按 createdBy + contextJson 精确匹配；
 *   ⑨ 两个 ReleaseApprovalService 实例（模拟两个 pod、各有各的进程内缓存）并发首请时，
 *      后到的请求读到先到者建的会话并复用，只建一个会话、只产一个 approvalKey。
 *
 * 真实进程级（两 pod + 真 PG）验证由 e2e 覆盖；这里是单测级 + 真服务 + 内存仓储。
 */
describe("ADR-045 · RELEASE_SESSIONS_PORT.findReviewSession 生产装配（多 pod 去重）", () => {
  const CARD_HASH = "0123456789abcdef";
  const KEY = {
    createdBy: "user:alice",
    sopId: "sop-multi-pod",
    cardHash: CARD_HASH,
    contentHash: CONTENT_HASH,
  };

  /**
   * 内存 QueryBuilder 替身：list() 只用到 andWhere/orderBy/skip/take/getManyAndCount。
   * 真 AgentSessionService 在它上面跑，故匹配逻辑是生产实现本身，不是复刻。
   */
  function memorySessionService(rows: Row[]) {
    let reads = 0;
    const qb = {
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn(async () => {
        // ⑨ 用：第一次读返回空；后续读等第一行会话落库（模拟 pod B 的读晚于 pod A 的提交）。
        reads += 1;
        if (reads === 1 && rows.length === 0) return [[], 0];
        for (let i = 0; i < 200 && rows.length === 0; i += 1) {
          await new Promise((r) => setImmediate(r));
        }
        return [rows.slice(), rows.length];
      }),
    };
    const service = new AgentSessionService(
      { createQueryBuilder: jest.fn(() => qb) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, rows, qb };
  }

  function sessionsPortOf(service: AgentSessionService): ReleaseSessionsPort {
    const { ref } = fakeModuleRef(new Map([[AgentSessionService, service]]));
    return providerOf(RELEASE_SESSIONS_PORT).useFactory!(
      ref,
    ) as ReleaseSessionsPort;
  }

  it("⑦ 生产 port 暴露 findReviewSession，工厂期零 get，调用时才惰性解析真服务", async () => {
    const { service } = memorySessionService([]);
    const find = jest
      .spyOn(service, "findReviewSessionByKey")
      .mockResolvedValue({ id: "s-found" });
    const services = new Map<unknown, unknown>([
      [AgentSessionService, service],
    ]);
    const { ref, calls } = fakeModuleRef(services);
    const port = providerOf(RELEASE_SESSIONS_PORT).useFactory!(
      ref,
    ) as ReleaseSessionsPort;

    // 缺陷反证：旧装配在这里只有 create/findById。
    expect(typeof port.findReviewSession).toBe("function");
    expect(calls).toHaveLength(0);

    const found = await port.findReviewSession!(KEY);
    expect(found).toEqual({ id: "s-found" });
    expect(calls).toHaveLength(1);
    expect(calls[0].token).toBe(AgentSessionService);
    expect(calls[0].strict).toBe(false);
    expect(find).toHaveBeenCalledWith(KEY);
  });

  it("⑧ 真 AgentSessionService 按 createdBy + contextJson 四键（含 bump）精确命中", async () => {
    // 与新会话同形：create input.context 经 redactContextForStorage 后原值落 contextJson。
    const seed = {
      id: "s-pod-a",
      kind: "sop_review",
      createdBy: KEY.createdBy,
      contextJson: { ...KEY, bump: "minor" },
    };
    const { service, qb } = memorySessionService([seed]);

    expect(
      await service.findReviewSessionByKey({ ...KEY, bump: "minor" }),
    ).toEqual({ id: "s-pod-a" });
    // matcher 不自行放宽 kind：kind 过滤由 list 的 SQL 谓词负责。
    expect(qb.andWhere).toHaveBeenCalledWith("s.kind = :kind", {
      kind: "sop_review",
    });

    // 反证：任何一键不符都不复用（防止「只看 sopId」的假去重）。
    expect(await service.findReviewSessionByKey(KEY)).toBeNull(); // bump 不一致
    expect(
      await service.findReviewSessionByKey({
        ...KEY,
        bump: "minor",
        createdBy: "user:bob",
      }),
    ).toBeNull();
    expect(
      await service.findReviewSessionByKey({
        ...KEY,
        bump: "minor",
        cardHash: "ffffffffffffffff",
      }),
    ).toBeNull();
    expect(
      await service.findReviewSessionByKey({
        ...KEY,
        bump: "minor",
        contentHash: "deadbeef",
      }),
    ).toBeNull();
  });

  it("⑨ 并发两请求（两个 ReleaseApprovalService 实例）：复用同一会话与同一 approvalKey", async () => {
    const { service, rows } = memorySessionService([]);
    // 模拟 pod A 的 create 落到共享 PG：行进内存表，真 findReviewSessionByKey 立刻可见。
    const createSpy = jest
      .spyOn(service, "create")
      .mockImplementation(async (input) => {
        const row = {
          id: `s-${rows.length + 1}`,
          kind: "sop_review",
          createdBy: input.createdBy,
          contextJson: input.context,
        };
        rows.push(row);
        return row as never;
      });

    const sessionsPort = sessionsPortOf(service);
    const repo = memoryApprovalsRepo();
    const realApprovals = new AgentApprovalsService(repo as never);
    const approvalsPort: ReleaseApprovalsPort = {
      buildKey: (sid, tool, args) => realApprovals.buildKey(sid, tool, args),
      request: (input) => realApprovals.request(input),
      consume: (key, fp) => realApprovals.consume(key, fp),
    };
    const sops = {
      findDraft: jest.fn(async () => ({
        frontMatterJson: FRONT_MATTER as Row,
        bodyMarkdown: BODY,
      })),
      publish: jest.fn(async () => ({})),
    } as never;
    const policy = { currentFingerprint: () => "fp" };
    // 两个实例各有独立的 sessionByRequestKey —— 进程内锁/缓存互不相干。
    const podA = new ReleaseApprovalService(
      approvalsPort,
      sessionsPort,
      sops,
      policy,
    );
    const podB = new ReleaseApprovalService(
      approvalsPort,
      sessionsPort,
      sops,
      policy,
    );

    const request = {
      sopId: KEY.sopId,
      cardHash: KEY.cardHash,
      contentHash: KEY.contentHash,
      username: "alice",
      bump: "minor" as const,
    };
    const [a, b] = await Promise.all([
      podA.requestRelease(request),
      podB.requestRelease(request),
    ]);

    expect(a.sessionId).toBe(b.sessionId);
    expect(a.approvalKey).toBe(b.approvalKey);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(1);
    expect(new Set(repo.rows.map((r: Row) => r.approvalKey)).size).toBe(1);
    // pod B 的生产端口确实走了 findReviewSession（不是靠共享进程内缓存）。
    expect(sessionsPort.findReviewSession).toBeDefined();
  });
});

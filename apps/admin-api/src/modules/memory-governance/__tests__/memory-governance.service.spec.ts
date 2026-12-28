/**
 * W5-2 · 记忆治理服务单测（第 2 级：内存替身，不触网 / 不连 PG）。
 *
 * 覆盖面：
 *  ① 统计聚合：按状态 / 低重要性 / 候选分组返回；
 *  ② auto-score：dryRun 不落库；真跑条件 UPDATE 带 status='active' 谓词；分数 clamp 到 [0,1]；
 *  ③ 冲突识别：相似命中、不相似不命中、跨员工不误配；
 *  ④ merge：keep_target / keep_source / concat 三策略；并发 0 行命中 → 409 回滚；
 *  ⑤ archive / restore：状态机边界（superseded 不可归档 / 不可恢复，幂等返回）；
 *  ⑥ 审阅门：submit / approve / reject 状态机、幂等、并发 409、审计旁路；
 *  ⑦ 治理列表：过滤条件进 QB，分页回显。
 *
 * 错误码断言：全局目录 `AppError`（原型挂 Nest 内置异常类，不按 instanceof 断言），
 * 只断言 `errorCode`（标准 UPPER_SNAKE）与 `getStatus()`。
 */
import { MemoryGovernanceService } from "../memory-governance.service";
import { AppError } from "../../../common/errors/app-error";
import type { Memory } from "../../memory/entities/memory.entity";

const EMP_A = "11111111-1111-4111-8111-111111111111";
const EMP_B = "22222222-2222-4222-8222-222222222222";

function makeRow(over: Partial<Memory> = {}): Memory {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    employeeId: EMP_A,
    scope: "private",
    content: "客户偏好使用企业微信同步日程",
    sensitivity: "internal",
    importance: 0.5,
    status: "active",
    supersededById: null,
    kind: "fact",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  } as Memory;
}

interface MockOverrides {
  find?: jest.Mock;
  findOne?: jest.Mock;
  update?: jest.Mock;
  query?: jest.Mock;
  qb?: jest.Mock;
  tx?: jest.Mock;
  auditLog?: jest.Mock;
}

const defaultUpdate = async () => ({ affected: 1 });

/** 取 mock 调用参数（绕过 jest.fn() 无实现时的零参元组类型）。 */
function callArgs(mock: jest.Mock, index: number): unknown[] {
  return (mock.mock.calls[index] ?? []) as unknown[];
}

function makeService(over: MockOverrides = {}) {
  const manager = {
    findOne: jest.fn(over.findOne),
    update: jest.fn(over.update ?? defaultUpdate),
  };
  const repo = {
    find: jest.fn(over.find),
    findOne: jest.fn(over.findOne),
    update: jest.fn(over.update ?? defaultUpdate),
    createQueryBuilder: jest.fn(over.qb),
    manager: { query: jest.fn(over.query) },
  };
  const defaultTx = async (cb: (m: typeof manager) => unknown) => cb(manager);
  const dataSource = { transaction: jest.fn(over.tx ?? defaultTx) };
  const auditLog = over.auditLog ?? jest.fn().mockResolvedValue(undefined);
  const audit = { log: auditLog };
  const service = new MemoryGovernanceService(
    repo as never,
    dataSource as never,
    audit as never,
  );
  return { service, repo, manager, dataSource, auditLog };
}

const actor = {
  id: 7,
  username: "tester",
  email: "tester@example.com",
  role: "user",
  isActive: true,
} as never;

describe("W5-2 记忆治理服务", () => {
  it("统计：返回状态计数、低重要性、平均重要性与候选分组数", async () => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes("candidateGroups")) return [{ candidateGroups: 3 }];
      return [
        {
          active: 12,
          superseded: 2,
          archived: 4,
          lowImportance: 5,
          avgImportance: 0.61,
        },
      ];
    });
    const { service } = makeService({ query });
    const stats = await service.getStats();
    expect(stats).toEqual({
      active: 12,
      superseded: 2,
      archived: 4,
      lowImportance: 5,
      avgImportance: 0.61,
      candidateGroups: 3,
    });
  });

  it("auto-score dryRun：只算不写库，结果逐条带 current 与 proposed", async () => {
    const fresh = makeRow({
      id: "a",
      kind: "experience",
      updatedAt: new Date(),
    });
    const stale = makeRow({
      id: "b",
      kind: "episode",
      updatedAt: new Date(Date.now() - 120 * 86_400_000),
    });
    const { service, repo } = makeService({
      find: jest.fn(async () => [fresh, stale]),
    });

    const result = await service.autoScore({ dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(result.updated).toBe(0);
    expect(repo.update).not.toHaveBeenCalled();
    expect(result.results).toHaveLength(2);
    for (const r of result.results) {
      expect(r.proposed).toBeGreaterThanOrEqual(0);
      expect(r.proposed).toBeLessThanOrEqual(1);
    }
  });

  it("auto-score 真跑：按条件 UPDATE 写回 importance，条件谓词带 status", async () => {
    const row = makeRow({ id: "a" });
    const update = jest.fn(defaultUpdate);
    const { service } = makeService({
      find: jest.fn(async () => [row]),
      update,
    });

    const result = await service.autoScore({ dryRun: false });
    expect(result.dryRun).toBe(false);
    expect(update).toHaveBeenCalledTimes(1);
    const [criteria, partial] = callArgs(update, 0);
    expect(criteria).toEqual({ id: "a", status: "active" });
    expect(partial).toHaveProperty("importance");
    expect(
      (partial as { importance: number }).importance,
    ).toBeGreaterThanOrEqual(0);
    expect((partial as { importance: number }).importance).toBeLessThanOrEqual(
      1,
    );
  });

  it("冲突识别：两条高相似同员工同范围返回冲突对，跨员工不误配", async () => {
    const a = makeRow({ id: "a", content: "周报需要在每周五下午三点前提交" });
    const b = makeRow({
      id: "b",
      content: "周报需要在每周五下午三点前提交材料",
    });
    const c = makeRow({
      id: "c",
      employeeId: EMP_B,
      content: "供应链季度采购预算与审批权限说明",
    });
    const { service } = makeService({ find: jest.fn(async () => [a, b, c]) });

    const hit = await service.listConflicts({});
    expect(hit.items).toHaveLength(1);
    expect(hit.items[0].memoryA.id).toBe("a");
    expect(hit.items[0].memoryB.id).toBe("b");
    expect(hit.items[0].similarity).toBeGreaterThanOrEqual(0.65);
  });

  it("冲突识别：内容不相似不产生冲突对", async () => {
    const a = makeRow({ id: "a", content: "客户偏好使用企业微信同步日程" });
    const b = makeRow({ id: "b", content: "季度财报预算审批流程与签字权限" });
    const { service } = makeService({ find: jest.fn(async () => [a, b]) });
    const hit = await service.listConflicts({});
    expect(hit.items).toHaveLength(0);
  });

  it("merge keep_target：loser 置 superseded 指向 winner，winner 取重要性最大值，落审计", async () => {
    const source = makeRow({
      id: "src",
      importance: 0.4,
      content: "来源记忆内容",
    });
    const target = makeRow({
      id: "tar",
      importance: 0.7,
      content: "目标记忆内容",
    });
    const findOne = jest.fn(
      async (_entity: unknown, criteria: { where: { id: string } }) =>
        criteria.where.id === "src" ? source : target,
    );
    const auditLog = jest.fn().mockResolvedValue(undefined);
    const { service, manager } = makeService({ findOne, auditLog });

    const result = await service.merge(
      { sourceId: "src", targetId: "tar", strategy: "keep_target" },
      actor,
    );
    expect(result.winner.id).toBe("tar");
    expect(result.loser.id).toBe("src");
    const loserUpdate = callArgs(manager.update, 0);
    expect(loserUpdate[2]).toEqual({
      status: "superseded",
      supersededById: "tar",
    });
    const winnerUpdate = callArgs(manager.update, 1);
    expect((winnerUpdate[2] as { importance: number }).importance).toBe(0.7);
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "memory_governance.merge",
        resource: "memory",
      }),
    );
    expect(manager.findOne).toHaveBeenCalledTimes(4);
  });

  it("merge keep_source：winner 为来源，loser 为目标", async () => {
    const source = makeRow({ id: "src" });
    const target = makeRow({ id: "tar" });
    const findOne = jest.fn(
      async (_entity: unknown, criteria: { where: { id: string } }) =>
        criteria.where.id === "src" ? source : target,
    );
    const { service, manager } = makeService({ findOne });
    const result = await service.merge(
      { sourceId: "src", targetId: "tar", strategy: "keep_source" },
      actor,
    );
    expect(result.winner.id).toBe("src");
    expect(result.loser.id).toBe("tar");
    expect(
      (callArgs(manager.update, 0)[2] as { supersededById: string })
        .supersededById,
    ).toBe("src");
  });

  it("merge concat：两段正文按分隔符拼接进 winner", async () => {
    const source = makeRow({ id: "src", content: "第一段内容" });
    const target = makeRow({ id: "tar", content: "第二段内容" });
    const findOne = jest.fn(
      async (_entity: unknown, criteria: { where: { id: string } }) =>
        criteria.where.id === "src" ? source : target,
    );
    const { service, manager } = makeService({ findOne });
    const result = await service.merge(
      { sourceId: "src", targetId: "tar", strategy: "concat" },
      actor,
    );
    expect(result.winner.id).toBe("tar");
    const winnerUpdate = callArgs(manager.update, 1);
    expect((winnerUpdate[2] as { content: string }).content).toBe(
      "第一段内容\n——\n第二段内容",
    );
  });

  it("merge：并发下 loser 条件更新 0 行 → 409 版本冲突，winner 不被覆盖", async () => {
    const source = makeRow({ id: "src" });
    const target = makeRow({ id: "tar" });
    const findOne = jest.fn(
      async (_entity: unknown, criteria: { where: { id: string } }) =>
        criteria.where.id === "src" ? source : target,
    );
    const update = jest.fn(async () => ({ affected: 0 }));
    const { service, manager } = makeService({ findOne, update });

    const err = await service
      .merge(
        { sourceId: "src", targetId: "tar", strategy: "keep_target" },
        actor,
      )
      .catch((e: unknown) => e);
    const govErr = err as AppError;
    expect(govErr.errorCode).toBe("MEMORY_GOVERNANCE_VERSION_CONFLICT");
    expect(govErr.getStatus()).toBe(409);
    expect(manager.update).toHaveBeenCalledTimes(1);
  });

  it("merge：来源已 superseded → 409；目标不存在 → 404", async () => {
    const source = makeRow({ id: "src", status: "superseded" });
    const target = makeRow({ id: "tar" });
    const findOne = jest.fn(
      async (_entity: unknown, criteria: { where: { id: string } }) =>
        criteria.where.id === "src" ? source : target,
    );
    const { service } = makeService({ findOne });

    await expect(
      service.merge(
        { sourceId: "src", targetId: "tar", strategy: "keep_target" },
        actor,
      ),
    ).rejects.toMatchObject({
      errorCode: "MEMORY_GOVERNANCE_ALREADY_SUPERSEDED",
    });

    const missing = jest.fn(async () => null);
    const { service: svc2 } = makeService({ findOne: missing });
    await expect(
      svc2.merge(
        { sourceId: "x", targetId: "y", strategy: "keep_target" },
        actor,
      ),
    ).rejects.toMatchObject({ errorCode: "MEMORY_GOVERNANCE_NOT_FOUND" });
  });

  it("merge：来源与目标为同一条 → 400 自合并", async () => {
    const row = makeRow({ id: "same" });
    const findOne = jest.fn(async () => row);
    const { service } = makeService({ findOne });
    await expect(
      service.merge(
        { sourceId: "same", targetId: "same", strategy: "keep_target" },
        actor,
      ),
    ).rejects.toMatchObject({
      errorCode: "MEMORY_GOVERNANCE_SELF_MERGE",
    });
  });

  it("merge：目标非 active → 400 非法合并目标", async () => {
    const source = makeRow({ id: "src" });
    const target = makeRow({ id: "tar", status: "archived" });
    const findOne = jest.fn(
      async (_entity: unknown, criteria: { where: { id: string } }) =>
        criteria.where.id === "src" ? source : target,
    );
    const { service } = makeService({ findOne });
    await expect(
      service.merge(
        { sourceId: "src", targetId: "tar", strategy: "keep_target" },
        actor,
      ),
    ).rejects.toMatchObject({
      errorCode: "MEMORY_GOVERNANCE_INVALID_TARGET",
    });
  });

  it("archive：active 归档成功；superseded 不可归档；不存在 404", async () => {
    const state = { status: "active" };
    const row = makeRow({ id: "a" });
    const findOne = jest.fn(async () => ({ ...row, status: state.status }));
    const update = jest.fn(async (_c: unknown, p: { status: string }) => {
      state.status = p.status;
      return { affected: 1 };
    });
    const { service, repo } = makeService({ findOne, update });
    const done = await service.archive("a", actor);
    expect(done.status).toBe("archived");
    expect(callArgs(repo.update, 0)[0]).toEqual({ id: "a", status: "active" });

    const superseded = makeRow({ id: "b", status: "superseded" });
    const svc2 = makeService({ findOne: jest.fn(async () => superseded) });
    await expect(svc2.service.archive("b", actor)).rejects.toMatchObject({
      errorCode: "MEMORY_GOVERNANCE_INVALID_STATUS",
    });

    const svc3 = makeService({ findOne: jest.fn(async () => null) });
    await expect(svc3.service.archive("nope", actor)).rejects.toMatchObject({
      errorCode: "MEMORY_GOVERNANCE_NOT_FOUND",
    });
  });

  it("restore：archived 恢复为 active；superseded 不可恢复；已 active 幂等返回", async () => {
    const state = { status: "archived" };
    const row = makeRow({ id: "a", status: "archived" });
    const findOne = jest.fn(async () => ({ ...row, status: state.status }));
    const update = jest.fn(async (_c: unknown, p: { status: string }) => {
      state.status = p.status;
      return { affected: 1 };
    });
    const { service, repo } = makeService({ findOne, update });
    const done = await service.restore("a", actor);
    expect(done.status).toBe("active");
    expect(callArgs(repo.update, 0)[0]).toEqual({
      id: "a",
      status: "archived",
    });

    const superseded = makeRow({ id: "b", status: "superseded" });
    const svc2 = makeService({ findOne: jest.fn(async () => superseded) });
    await expect(svc2.service.restore("b", actor)).rejects.toMatchObject({
      errorCode: "MEMORY_GOVERNANCE_INVALID_STATUS",
    });

    const active = makeRow({ id: "c" });
    const svc3 = makeService({ findOne: jest.fn(async () => active) });
    const idempotent = await svc3.service.restore("c", actor);
    expect(idempotent.status).toBe("active");
    expect(svc3.repo.update).not.toHaveBeenCalled();
  });

  // ─────────────────────────────── 审阅门 ───────────────────────────────

  it("submitReview：active → pending_review，条件谓词带 active，落审计", async () => {
    const row = makeRow({ id: "a" });
    const update = jest.fn(defaultUpdate);
    const auditLog = jest.fn().mockResolvedValue(undefined);
    const { service, repo } = makeService({
      findOne: jest.fn(async () => row),
      update,
      auditLog,
    });
    const done = await service.submitReview("a", actor);
    expect(done.status).toBe("active");
    expect(callArgs(repo.update, 0)[0]).toEqual({ id: "a", status: "active" });
    expect(callArgs(repo.update, 0)[1]).toEqual({ status: "pending_review" });
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "memory_governance.review_submit" }),
    );
  });

  it("submitReview：已待审幂等返回；非 active（archived）拒绝进入审阅流", async () => {
    const pending = makeRow({ id: "a", status: "pending_review" });
    const svc1 = makeService({ findOne: jest.fn(async () => pending) });
    const idempotent = await svc1.service.submitReview("a", actor);
    expect(idempotent.status).toBe("pending_review");
    expect(svc1.repo.update).not.toHaveBeenCalled();

    const archived = makeRow({ id: "b", status: "archived" });
    const svc2 = makeService({ findOne: jest.fn(async () => archived) });
    await expect(svc2.service.submitReview("b", actor)).rejects.toMatchObject({
      errorCode: "MEMORY_GOVERNANCE_INVALID_STATUS",
    });

    const svc3 = makeService({ findOne: jest.fn(async () => null) });
    await expect(
      svc3.service.submitReview("nope", actor),
    ).rejects.toMatchObject({ errorCode: "MEMORY_GOVERNANCE_NOT_FOUND" });
  });

  it("submitReview：并发条件更新 0 行 → 409 版本冲突", async () => {
    const row = makeRow({ id: "a" });
    const update = jest.fn(async () => ({ affected: 0 }));
    const { service } = makeService({
      findOne: jest.fn(async () => row),
      update,
    });
    await expect(service.submitReview("a", actor)).rejects.toMatchObject({
      errorCode: "MEMORY_GOVERNANCE_VERSION_CONFLICT",
    });
  });

  it("approveReview：pending_review → active，落审计；已 active 幂等", async () => {
    const pending = makeRow({ id: "a", status: "pending_review" });
    const update = jest.fn(defaultUpdate);
    const auditLog = jest.fn().mockResolvedValue(undefined);
    const { service, repo } = makeService({
      findOne: jest.fn(async () => pending),
      update,
      auditLog,
    });
    const done = await service.approveReview("a", actor);
    expect(done.status).toBe("pending_review");
    expect(callArgs(repo.update, 0)[0]).toEqual({
      id: "a",
      status: "pending_review",
    });
    expect(callArgs(repo.update, 0)[1]).toEqual({ status: "active" });
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "memory_governance.review_approve" }),
    );

    const active = makeRow({ id: "b" });
    const svc2 = makeService({ findOne: jest.fn(async () => active) });
    const idempotent = await svc2.service.approveReview("b", actor);
    expect(idempotent.status).toBe("active");
    expect(svc2.repo.update).not.toHaveBeenCalled();
  });

  it("approveReview：非 pending_review（archived）拒绝通过", async () => {
    const archived = makeRow({ id: "b", status: "archived" });
    const svc = makeService({ findOne: jest.fn(async () => archived) });
    await expect(svc.service.approveReview("b", actor)).rejects.toMatchObject({
      errorCode: "MEMORY_GOVERNANCE_INVALID_STATUS",
    });
  });

  it("rejectReview：pending_review → archived，落审计；active 驳回被拒", async () => {
    const pending = makeRow({ id: "a", status: "pending_review" });
    const update = jest.fn(defaultUpdate);
    const auditLog = jest.fn().mockResolvedValue(undefined);
    const { service, repo } = makeService({
      findOne: jest.fn(async () => pending),
      update,
      auditLog,
    });
    const done = await service.rejectReview("a", actor);
    expect(done.status).toBe("pending_review");
    expect(callArgs(repo.update, 0)[0]).toEqual({
      id: "a",
      status: "pending_review",
    });
    expect(callArgs(repo.update, 0)[1]).toEqual({ status: "archived" });
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "memory_governance.review_reject" }),
    );

    const active = makeRow({ id: "b" });
    const svc2 = makeService({ findOne: jest.fn(async () => active) });
    await expect(svc2.service.rejectReview("b", actor)).rejects.toMatchObject({
      errorCode: "MEMORY_GOVERNANCE_INVALID_STATUS",
    });
  });

  it("listPending：复用治理列表并带 pending_review 谓词", async () => {
    const qb = {
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn(async () => [[], 0]),
    };
    const { service } = makeService({ qb: jest.fn(() => qb) });
    await service.listPending({ page: 1, pageSize: 10 });
    expect(qb.andWhere).toHaveBeenCalledWith("m.status = :status", {
      status: "pending_review",
    });
  });

  it("治理列表：过滤条件进 QB，分页回显", async () => {
    const rows = [makeRow({ id: "a" })];
    const qb = {
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn(async () => [rows, 1]),
    };
    const { service } = makeService({ qb: jest.fn(() => qb) });
    const result = await service.listMemories({
      status: "active",
      minImportance: 0.2,
      page: 1,
      pageSize: 10,
    });
    expect(result.total).toBe(1);
    expect(result.items).toHaveLength(1);
    expect(qb.andWhere).toHaveBeenCalled();
  });

  it("AppError 携带标准码与正确 HTTP 状态", () => {
    const err = new AppError("MEMORY_GOVERNANCE_NOT_FOUND");
    expect(err.errorCode).toBe("MEMORY_GOVERNANCE_NOT_FOUND");
    expect(err.getStatus()).toBe(404);
    const conflict = new AppError("MEMORY_GOVERNANCE_VERSION_CONFLICT");
    expect(conflict.errorCode).toBe("MEMORY_GOVERNANCE_VERSION_CONFLICT");
    expect(conflict.getStatus()).toBe(409);
  });
});

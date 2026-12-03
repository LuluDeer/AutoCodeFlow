import type { Repository } from "typeorm";

import {
  AGENT_APPROVAL_TTL_MS,
  AgentApprovalsService,
} from "../runtime/agent-approvals.service";
import type { AgentApproval } from "../entities/agent-approval.entity";

/**
 * PK-19：待审批单 TTL 收口。
 *
 * pending 单没有 TTL 时，没人点的审批会让会话永久 waiting_input（既不执行、
 * 也不失败），运营看板上永远挂着「待审批」。
 *
 * ## R6：从「逐行 update」改成「一条 UPDATE … RETURNING」
 *
 * 旧实现是 N+1：`find` 出 W 张陈旧单再**串行**发 W 条 `UPDATE`。这条路径挂在
 * 每 5 分钟一次的 cron 上，W 由「没人处置的审批积压」决定 ⇒ 事故里几百张单
 * 就是几百次串行往返。
 *
 * 本 spec 因此把断言钉在**语句数**上（与 `task.service.cancelled-dependent-batch`
 * 同一口径）：`createQueryBuilder().update()` 必须**恰好被调用一次**，且
 * `WHERE` 里同时出现 `id IN (…)` 与 `status = 'pending'`（条件写不能被批量化
 * 顺手丢掉——那是这条路径唯一的并发正确性依据）。
 */

/**
 * 仓储替身：只建模 `expireStalePending` 消费的面（`find` + QueryBuilder 链）。
 *
 * `retained` 模拟「并发已被人工处置」的行：谓词 `id IN (…) AND status='pending'`
 * 对它们不命中 ⇒ 不出现在 RETURNING 里（等价于旧实现的 `affected === 0`）。
 */
function harness(
  rows: Array<Partial<AgentApproval>>,
  options: { retained?: string[] } = {},
) {
  const retained = new Set(options.retained ?? []);
  const builder = {
    update: jest.fn(() => builder),
    set: jest.fn(() => builder),
    where: jest.fn(() => builder),
    andWhere: jest.fn(() => builder),
    returning: jest.fn(() => builder),
    execute: jest.fn(async () => {
      const hits = rows.filter((r) => !retained.has(String(r.id)));
      return {
        affected: hits.length,
        raw: hits.map((r) => ({ id: r.id, sessionId: r.sessionId })),
      };
    }),
  };
  const repo = {
    find: jest.fn(async (_q?: unknown) => rows),
    createQueryBuilder: jest.fn(() => builder),
    update: jest.fn(async () => ({ affected: 1 })),
    findOne: jest.fn(),
    save: jest.fn(),
    create: jest.fn(),
    delete: jest.fn(),
    count: jest.fn(),
  };
  const svc = new AgentApprovalsService(
    repo as unknown as Repository<AgentApproval>,
  );
  return { svc, repo, builder };
}

/** 取某次 builder 调用的第 `argIndex` 个实参（0 = SQL 片段，1 = 绑定参数）。 */
function argAt(mock: jest.Mock, call: number, argIndex = 0): unknown {
  return (mock.mock.calls[call] as unknown[] | undefined)?.[argIndex];
}

describe("AgentApprovalsService.expireStalePending（PK-19）", () => {
  it("只扫 status='pending' 且 createdAt < cutoff，条件写钉住 pending", async () => {
    const now = new Date("2026-10-29T00:00:00Z");
    const cutoff = new Date(now.getTime() - AGENT_APPROVAL_TTL_MS);
    const { svc, repo, builder } = harness([
      { id: "a1", sessionId: "s1" },
      { id: "a2", sessionId: "s2" },
    ]);

    const res = await svc.expireStalePending(cutoff, now);

    expect(res).toEqual({ expired: 2, sessionIds: ["s1", "s2"] });
    const findArg = (repo.find.mock.calls[0] as unknown[])[0] as {
      where: { status: string; createdAt: unknown };
    };
    expect(findArg.where.status).toBe("pending");
    expect(findArg.where.createdAt).toBeDefined();

    // 写入面：一条语句（R6），且 SET 的语义与旧实现逐字相同。
    expect(repo.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(builder.set).toHaveBeenCalledWith({
      status: "expired",
      decidedBy: "system:approval-ttl",
      decidedAt: now,
    });
    // 条件写：WHERE 必须同时钉 id 集合与 status='pending'。
    // R9-FIX：id 集合改成**单个数组参数** `= ANY(:ids::uuid[])`（PG 绑定参数上限
    // 65535；`IN (:...ids)` 在积压 6.5 万张时会整批被拒 ⇒ 陈旧单永不过期）。
    expect(String(argAt(builder.where, 0))).toContain(
      '"id" = ANY(:ids::uuid[])',
    );
    expect(argAt(builder.where, 0, 1)).toEqual({ ids: ["a1", "a2"] });
    expect(String(argAt(builder.andWhere, 0))).toContain('"status" = :pending');
    expect(argAt(builder.andWhere, 0, 1)).toEqual({ pending: "pending" });
  });

  it("并发下已被人工处置（谓词不命中）的单不计入、不覆盖人工结论", async () => {
    const { svc } = harness([{ id: "a1", sessionId: "s1" }], {
      retained: ["a1"],
    });
    const res = await svc.expireStalePending(new Date());
    expect(res).toEqual({ expired: 0, sessionIds: [] });
  });

  it("没有陈旧单时不产生任何写", async () => {
    const { svc, repo, builder } = harness([]);
    const res = await svc.expireStalePending(new Date());
    expect(res).toEqual({ expired: 0, sessionIds: [] });
    expect(repo.createQueryBuilder).not.toHaveBeenCalled();
    expect(builder.execute).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("W=300 张陈旧单 ⇒ 仍然只有 1 条 UPDATE（语句数与 W 无关）", async () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({
      id: `a${i}`,
      sessionId: `s${i}`,
    }));
    const { svc, repo, builder } = harness(rows);

    const res = await svc.expireStalePending(new Date());

    expect(res.expired).toBe(300);
    expect(res.sessionIds).toHaveLength(300);
    // 反证面：旧实现这里会是 300 次 update；现在恒为 1 次 QueryBuilder UPDATE。
    expect(repo.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(builder.execute).toHaveBeenCalledTimes(1);
    expect(repo.update).not.toHaveBeenCalled();
    // 单次 WHERE 覆盖全部 id（不是分批多次）。
    expect(argAt(builder.where, 0, 1)).toEqual({ ids: rows.map((r) => r.id) });
  });

  it("驱动不回 RETURNING 行 ⇒ 退回扫描集合（宁可多收敛，不可留永久 waiting_input）", async () => {
    // 替身只建模 affected（`raw: []`）——这是 PG 之外驱动/裁剪替身的真实形态。
    // 若这里返回空 sessionIds，会话就永久挂在 waiting_input，而审批单已被改成
    // expired、下一拍再也扫不到它（正是 PK-19 要消灭的死状态）。
    const rows = [
      { id: "a1", sessionId: "s1" },
      { id: "a2", sessionId: "s2" },
    ];
    const builder = {
      update: jest.fn(() => builder),
      set: jest.fn(() => builder),
      where: jest.fn(() => builder),
      andWhere: jest.fn(() => builder),
      returning: jest.fn(() => builder),
      execute: jest.fn(async () => ({ affected: 2, raw: [] })),
    };
    const repo = {
      find: jest.fn(async () => rows),
      createQueryBuilder: jest.fn(() => builder),
      update: jest.fn(),
    };
    const svc = new AgentApprovalsService(
      repo as unknown as Repository<AgentApproval>,
    );

    const res = await svc.expireStalePending(new Date());

    expect(res.expired).toBe(2);
    expect(res.sessionIds.sort()).toEqual(["s1", "s2"]);
  });

  it("同一会话多张陈旧单 ⇒ sessionIds 去重（调用方只收敛一次）", async () => {
    const { svc } = harness([
      { id: "a1", sessionId: "s1" },
      { id: "a2", sessionId: "s1" },
      { id: "a3", sessionId: "s2" },
    ]);

    const res = await svc.expireStalePending(new Date());

    expect(res.expired).toBe(3);
    expect(res.sessionIds.sort()).toEqual(["s1", "s2"]);
  });
});

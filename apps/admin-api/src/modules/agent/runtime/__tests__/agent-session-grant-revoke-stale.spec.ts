import type { FindManyOptions, Repository } from "typeorm";
import { FindOperator } from "typeorm";

import {
  AgentApprovalsService,
  SESSION_GRANT_REVOKE_MAX_PAGES,
  SESSION_GRANT_REVOKE_PAGE_SIZE,
  computeApprovalPolicyFingerprint,
} from "../agent-approvals.service";
import type { AgentApproval } from "../../entities/agent-approval.entity";
import { AppError } from "../../../../common/errors/app-error";

/**
 * R303 · service 级：批量撤销本会话内「策略已变更（stale）」的会话级免审授权。
 *
 * 钉住 brief：
 *  ① 只挑 stale：指纹与当前一致的行保持放行，不动；
 *  ② 历史行指纹为 NULL 天然落 stale，被撤（纯函数语义，无额外分支）；
 *  ③ `revokeSessionGrant` 抛 409（并发输家 / 已不可撤）→ 行进 `skipped`，其余行照撤；
 *  ④ 其它异常（DB 故障等）**上抛**，不吞；已落库的撤销不回滚；
 *  ⑤ `currentFingerprint === null` → 返回空且**不查库**（unknown 不当 stale 乱撤）；
 *  ⑥ 串行执行：逐行顺序撤销，不 `Promise.all` 打满池；
 *  ⑦ keyset 分页：第 101 条 stale 授权必须被撤，硬上限 1000 条。
 *
 * 装配：真实 `AgentApprovalsService` + 内存假仓储；`revokeSessionGrant` 用 jest.fn
 * 替身模拟 409 / DB 故障 / 串行顺序，不复刻第二套撤销 UPDATE。
 */

const SESSION = "11111111-1111-1111-1111-111111111111";
const DIGEST = "d".repeat(64);
const EARLY = new Date("2026-12-10T00:00:00.000Z");
const LATE = new Date("2026-12-17T00:00:00.000Z");
const NOW = new Date("2026-12-10T08:00:00.000Z");

function keyAt(index: number): string {
  return `aprs-page-${index.toString(16).padStart(32, "0")}`;
}

type PagingWhere = Record<string, unknown>;
type PagingFindOptions = FindManyOptions<AgentApproval> & {
  where: PagingWhere | PagingWhere[];
};

/** 忠实模拟 keyset 分页 + 条件 UPDATE 的内存仓储。 */
function makePagingService(initialRows: AgentApproval[]) {
  const rows = initialRows.map((r) => ({ ...r }));
  const revokedKeys: string[] = [];
  let findCalls = 0;

  const matchesBase = (row: AgentApproval, where: PagingWhere) => {
    for (const [field, expected] of Object.entries(where)) {
      const actual = row[field as keyof AgentApproval];
      if (expected instanceof FindOperator) {
        if (expected.type === "moreThan") {
          if (!(actual > expected.value)) return false;
        } else if (expected.type === "isNull") {
          if (actual !== null && actual !== undefined) return false;
        } else if (actual !== expected.value) {
          return false;
        }
      } else if (actual !== expected) {
        return false;
      }
    }
    return true;
  };

  const repo = {
    find: jest.fn(async (options: PagingFindOptions) => {
      findCalls += 1;
      const branches = Array.isArray(options.where)
        ? options.where
        : [options.where];
      return rows
        .filter((row) => branches.some((branch) => matchesBase(row, branch)))
        .sort((a, b) => {
          const byExpiry =
            (a.expiresAt?.getTime() ?? 0) - (b.expiresAt?.getTime() ?? 0);
          if (byExpiry !== 0) return byExpiry;
          return a.approvalKey.localeCompare(b.approvalKey);
        })
        .slice(0, options.take ?? Number.MAX_SAFE_INTEGER)
        .map((r) => ({ ...r }));
    }),
    findOne: jest.fn(async (options: { where: PagingWhere }) => {
      const row = rows.find((r) => r.approvalKey === options.where.approvalKey);
      return row ? { ...row } : null;
    }),
    update: jest.fn(
      async (criteria: PagingWhere, patch: Partial<AgentApproval>) => {
        const row = rows.find((r) => r.approvalKey === criteria.approvalKey);
        if (
          !row ||
          row.scope !== criteria.scope ||
          row.status !== criteria.status ||
          row.revokedAt !== null
        ) {
          return { affected: 0 };
        }
        Object.assign(row, patch);
        revokedKeys.push(row.approvalKey);
        return { affected: 1 };
      },
    ),
  };
  const svc = new AgentApprovalsService(
    repo as unknown as Repository<AgentApproval>,
  );
  return {
    repo,
    svc,
    rows,
    revokedKeys,
    get findCalls() {
      return findCalls;
    },
  };
}

function staleBatch(count: number): AgentApproval[] {
  return Array.from({ length: count }, (_, i) =>
    makeRow({
      id: `paging-${i}`,
      approvalKey: keyAt(i),
      expiresAt: new Date(NOW.getTime() + 60_000 + i * 60_000),
      policyFingerprint: FP_OTHER,
    }),
  );
}

const FP = computeApprovalPolicyFingerprint({
  writeRequiresApproval: false,
  dangerousRequiresApproval: true,
  allowDangerous: false,
  executableSourceGate: true,
});
const FP_OTHER = computeApprovalPolicyFingerprint({
  writeRequiresApproval: true,
  dangerousRequiresApproval: true,
  allowDangerous: false,
  executableSourceGate: true,
});

function makeRow(over: Partial<AgentApproval> = {}): AgentApproval {
  return {
    id: "row-1",
    approvalKey: "aprs-11111111-1111-1111-1111-111111111111-abcdef1234567890",
    sessionId: SESSION,
    toolName: "stop_deployment",
    reason: "会话级授权（派生自审批单 apr-x）：本会话内同参免审",
    argsDigest: DIGEST,
    preview: null,
    status: "granted",
    scope: "session",
    policyFingerprint: FP,
    expiresAt: LATE,
    decidedBy: "alice",
    decidedAt: EARLY,
    consumedAt: null,
    revokedAt: null,
    revokedBy: null,
    createdAt: EARLY,
    ...over,
  } as AgentApproval;
}

function makeService(rows: AgentApproval[]) {
  const repo = {
    find: jest.fn(async () => rows.map((r) => ({ ...r }))),
    findOne: jest.fn(),
    update: jest.fn(),
  };
  const svc = new AgentApprovalsService(
    repo as unknown as Repository<AgentApproval>,
  );
  return { repo, svc };
}

describe("R303 · service：批量撤销 stale 会话级免审授权", () => {
  it("① 只挑 stale：指纹一致的 current 行不动，只撤 stale 行", async () => {
    const currentRow = makeRow({
      approvalKey: "aprs-current-0000000000000000000000000000",
      policyFingerprint: FP,
    });
    const staleRow = makeRow({
      approvalKey: "aprs-stale-0000000000000000000000000000",
      policyFingerprint: FP_OTHER,
    });
    const { repo, svc } = makeService([currentRow, staleRow]);
    const revoke = jest.fn(async (key: string) => ({
      ...staleRow,
      approvalKey: key,
    }));
    svc.revokeSessionGrant = revoke;

    const out = await svc.revokeStaleSessionGrants(SESSION, FP, "bob", NOW);

    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(staleRow.approvalKey, "bob", NOW);
    expect(out.revoked.map((r) => r.approvalKey)).toEqual([
      staleRow.approvalKey,
    ]);
    expect(out.skipped).toEqual([]);
    expect(out.truncated).toBe(false);
    // 选行来自 listActiveSessionGrants（仓储 find）；current 行未进撤销写面。
    expect(repo.find).toHaveBeenCalledTimes(1);
  });

  it("② 历史行指纹为 NULL：天然落 stale，被撤", async () => {
    const nullFpRow = makeRow({
      approvalKey: "aprs-nullfp-0000000000000000000000000000",
      policyFingerprint: null,
    });
    const { svc } = makeService([nullFpRow]);
    const revoke = jest.fn(async (key: string) => ({
      ...nullFpRow,
      approvalKey: key,
    }));
    svc.revokeSessionGrant = revoke;

    const out = await svc.revokeStaleSessionGrants(SESSION, FP, "bob", NOW);

    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(nullFpRow.approvalKey, "bob", NOW);
    expect(out.revoked.map((r) => r.approvalKey)).toEqual([
      nullFpRow.approvalKey,
    ]);
    expect(out.skipped).toEqual([]);
    expect(out.truncated).toBe(false);
  });

  it("③ 409 行进 skipped，其余 stale 行照撤", async () => {
    const loser = makeRow({
      approvalKey: "aprs-loser-0000000000000000000000000000",
      policyFingerprint: FP_OTHER,
    });
    const winner = makeRow({
      approvalKey: "aprs-winner-0000000000000000000000000000",
      policyFingerprint: FP_OTHER,
    });
    const { svc } = makeService([loser, winner]);
    const revoke = jest.fn(async (key: string) => {
      if (key === loser.approvalKey) {
        throw new AppError("AGENT_APPROVAL_ALREADY_DECIDED", {
          approvalKey: key,
          status: "revoked",
          scope: "session",
        });
      }
      return { ...winner, approvalKey: key };
    });
    svc.revokeSessionGrant = revoke;

    const out = await svc.revokeStaleSessionGrants(SESSION, FP, "bob", NOW);

    expect(revoke).toHaveBeenCalledTimes(2);
    expect(out.skipped).toEqual([loser.approvalKey]);
    expect(out.revoked.map((r) => r.approvalKey)).toEqual([winner.approvalKey]);
    expect(out.truncated).toBe(false);
  });

  it("④ 其它异常（DB 故障）上抛、不吞；不把失败行进 skipped", async () => {
    const broken = makeRow({
      approvalKey: "aprs-broken-0000000000000000000000000000",
      policyFingerprint: FP_OTHER,
    });
    const healthy = makeRow({
      approvalKey: "aprs-healthy-0000000000000000000000000000",
      policyFingerprint: FP_OTHER,
    });
    const { svc } = makeService([broken, healthy]);
    const dbError = new Error("connection reset by peer");
    const revoke = jest.fn(async (key: string) => {
      if (key === broken.approvalKey) throw dbError;
      return { ...healthy, approvalKey: key };
    });
    svc.revokeSessionGrant = revoke;

    const err = await svc
      .revokeStaleSessionGrants(SESSION, FP, "bob", NOW)
      .catch((e) => e);

    expect(err).toBe(dbError);
    // 故障行之后的行不再被尝试；失败不归 skipped（那是 409 / 回读不存在的口径）。
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it("⑤ currentFingerprint=null：返回空且不查库（unknown 不当 stale 乱撤）", async () => {
    const row = makeRow({ policyFingerprint: FP_OTHER });
    const { repo, svc } = makeService([row]);
    // R344 收口：不用 `svc.member = jest.fn()` 覆写（成员搬走后桩恒不被调用，
    // 负向断言会恒真）。spy 保留真实方法引用，断言的是「这次调用没有发生」。
    const revoke = jest.spyOn(svc, "revokeSessionGrant");

    const out = await svc.revokeStaleSessionGrants(SESSION, null, "bob", NOW);

    expect(out).toEqual({ revoked: [], skipped: [], truncated: false });
    expect(repo.find).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  it("⑥ 串行执行：逐行 start/finish 交错，不并发打满池", async () => {
    const keys = [
      "aprs-serial-000000000000000000000000000001",
      "aprs-serial-000000000000000000000000000002",
      "aprs-serial-000000000000000000000000000003",
    ];
    const rows = keys.map((k, i) =>
      makeRow({ approvalKey: k, policyFingerprint: FP_OTHER, id: `row-${i}` }),
    );
    const { svc } = makeService(rows);

    const trace: string[] = [];
    const revoke = jest.fn(async (key: string) => {
      trace.push(`start:${key}`);
      // 让出事件循环两次：若并发（Promise.all），后到的 start 会先于前一个 finish。
      await Promise.resolve();
      await Promise.resolve();
      trace.push(`finish:${key}`);
      return makeRow({ approvalKey: key, policyFingerprint: FP_OTHER });
    });
    svc.revokeSessionGrant = revoke;

    const out = await svc.revokeStaleSessionGrants(SESSION, FP, "bob", NOW);

    expect(out.revoked).toHaveLength(3);
    // 串行顺序：start1 → finish1 → start2 → finish2 → start3 → finish3。
    expect(trace).toEqual([
      `start:${keys[0]}`,
      `finish:${keys[0]}`,
      `start:${keys[1]}`,
      `finish:${keys[1]}`,
      `start:${keys[2]}`,
      `finish:${keys[2]}`,
    ]);
  });

  it("⑦ 第 101 条 stale 授权也进入扫描并被真实撤销", async () => {
    const all = staleBatch(SESSION_GRANT_REVOKE_PAGE_SIZE + 1);
    const last = all[SESSION_GRANT_REVOKE_PAGE_SIZE];
    const harness = makePagingService(all);
    const out = await harness.svc.revokeStaleSessionGrants(
      SESSION,
      FP,
      "bob",
      NOW,
    );

    expect(harness.revokedKeys).toContain(last.approvalKey);
    expect(out.revoked.map((r) => r.approvalKey)).toContain(last.approvalKey);
    expect(out.truncated).toBe(false);
  });

  it("⑧ 上限 1000 条：找 10 页，第 1001 条不撤，truncated=true", async () => {
    const limit =
      SESSION_GRANT_REVOKE_PAGE_SIZE * SESSION_GRANT_REVOKE_MAX_PAGES;
    const all = staleBatch(limit + 1);
    const harness = makePagingService(all);
    const out = await harness.svc.revokeStaleSessionGrants(
      SESSION,
      FP,
      "bob",
      NOW,
    );

    expect(harness.findCalls).toBe(SESSION_GRANT_REVOKE_MAX_PAGES);
    expect(out.revoked).toHaveLength(limit);
    expect(harness.revokedKeys).toHaveLength(limit);
    expect(harness.revokedKeys).not.toContain(all[limit].approvalKey);
    expect(harness.rows[limit].status).toBe("granted");
    expect(out.truncated).toBe(true);
  });
});

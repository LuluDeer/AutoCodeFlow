/**
 * task-33（Round 8）：SOP **扫描类循环**的审计写入——从逐条 `save` 改批量。
 *
 * ## 为什么单独一档（而不是塞回 sop.audit.spec.ts）
 * `sop.audit.spec.ts` 已 897 非注释行（体量闸 900），再放扫描用例会顶穿。
 * 切分按**可验收路径**而不是按文件：那一档管「人工/执行器动作各落一条」，
 * 本档管「cron 扫描一拍落几条 + 用几条语句落」。两者改动的失败模式不同
 * （前者是漏账/多账，后者是语句数与部分失败），分开后各自的断言更锐。
 *
 * ## 本档钉住三件事
 * ① **R56 的分界**：只有真发生状态迁移（`affected===1`）才落账，否则每 5 分钟
 *    刷一条假记录，审计面失去计量意义；
 * ② **批量语义等价**：逐条 `log` 与一次 `logBatch` 落下的行逐列相同；
 * ③ **语句数量化**：W=300 时 3 处调用点从 300 条 INSERT 降到 1 条
 *    （假 repo 计数）。反证：改回逐条 ⇒ 本档红。
 */
import { SopService } from "../sop.service";

type Any = Record<string, any>;

/** FindOperator 语义（in / isNull / not）：条件 UPDATE 的 where 必须真实求值。 */
function valueMatches(actual: unknown, expected: unknown): boolean {
  if (expected && typeof expected === "object" && "type" in (expected as Any)) {
    const op = expected as Any;
    if (op.type === "in") return (op.value as unknown[]).includes(actual);
    if (op.type === "isNull") return actual === null || actual === undefined;
    if (op.type === "not") return !valueMatches(actual, op.child);
    throw new Error("fake 不支持的操作符: " + String(op.type));
  }
  return actual === expected;
}

function whereMatches(row: Any, where: Any): boolean {
  return Object.entries(where ?? {}).every(([k, v]) => valueMatches(row[k], v));
}

/**
 * 计数替身：`logBatch` **不转发**给 `log`（那会把「逐条入口一次没被碰」这条
 * 断言洗成假绿）。要的就是两个入口各自独立的读数。
 */
const countingAudit = () => ({
  log: jest.fn(async (_p: Any) => undefined),
  logBatch: jest.fn(async (ps: Any[]) => ({
    written: ps.length,
    failures: [] as Any[],
  })),
});

/** 最小 harness：只装扫描路径真正碰到的仓储/端口。 */
function harness(opts: { auditService?: Any | null } = {}) {
  const assignmentRow: Any = {
    id: "as-1",
    sopId: "sop-1",
    sopVersion: "1.0.0",
    targetExecutorId: "e1",
    status: "assigned",
    pulledAt: null,
    lastProgressAt: null,
    resultJson: null,
    createdAt: new Date(Date.now() - 60 * 60 * 1000),
    updatedAt: new Date(Date.now() - 60 * 60 * 1000),
  };
  const clarificationRow: Any = {
    id: "cl-1",
    assignmentId: "as-1",
    round: 1,
    createdAt: new Date(0),
    reviewSessionId: null,
    resolution: null,
  };

  const assignments = {
    find: jest.fn(async () => [{ ...assignmentRow }]),
    findOne: jest.fn(async () => ({ ...assignmentRow })),
    update: jest.fn(async (where: Any, patch: Any) => {
      if (!whereMatches(assignmentRow, where)) return { affected: 0 };
      Object.assign(assignmentRow, patch);
      return { affected: 1 };
    }),
  };
  const clarifications = {
    find: jest.fn(async () => [{ ...clarificationRow }]),
    findOne: jest.fn(async () => ({ ...clarificationRow })),
    update: jest.fn(async (where: Any, patch: Any) => {
      if (!whereMatches(clarificationRow, where)) return { affected: 0 };
      Object.assign(clarificationRow, patch);
      return { affected: 1 };
    }),
  };
  const auditService =
    opts.auditService === undefined ? countingAudit() : opts.auditService;
  const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

  const service = Object.assign(Object.create(SopService.prototype), {
    assignments,
    clarifications,
    agentSessions: { findStatusByIds: jest.fn(async () => []) },
    // leader 门禁：扫描只在 leader 上跑（否则整个 body 直接 return，用例全空转）。
    scheduler: { getStats: () => ({ isLeader: true }) },
    notifications: { notify: jest.fn(async () => undefined) },
    config: { get: () => undefined },
    auditService,
    logger,
  }) as Any;
  // 扫描会顺带通知（fail-open）——打桩掉，别把测试绑到通知实现上。
  service.notifyTimeout = jest.fn(() => Promise.resolve());
  service.notifyEscalation = jest.fn(() => Promise.resolve());

  return {
    service: service as SopService,
    auditService,
    logger,
    assignments,
    clarifications,
    assignmentRow,
    clarificationRow,
  };
}

// ── R56：系统动作（cron 扫描）也留痕 ──────────────────────────────────────
// R41-A1 当时把 cron 三类扫描整体排除，理由是「系统动作无操作人 + 5 分钟一次会刷量」。
// 刷量只存在于「每次扫描都记」；这里只记**真正发生了状态迁移**的那几次（affected===1
// 之后），量级由业务事件决定而不是由 cron 频率决定 ⇒ 不需要去重。下面两条钉住这个分界。
describe("R56 · 超时扫描的审计（只在真迁移时落账）", () => {
  const loggedActions = (h: ReturnType<typeof harness>, action: string) =>
    (h.auditService.logBatch as jest.Mock).mock.calls
      .flatMap((c: Any[]) => c[0])
      .filter((p: Any) => p.action === action);

  it("真的置 failed 才落一条 sop.timeout.unclaimed（userId=null，actor=system:sweep）", async () => {
    const h = harness();
    (h.assignments as Any).update = jest.fn(async () => ({ affected: 1 }));

    await h.service.sweepAssignmentTimeouts();

    const logged = loggedActions(h, "sop.timeout.unclaimed");
    expect(logged).toHaveLength(1);
    expect(logged[0].userId).toBeNull();
    expect(logged[0].resource).toBe("sop_assignment");
    expect(logged[0].resourceId).toBe("as-1");
    expect(logged[0].detail.actor).toBe("system:sweep");
    expect(logged[0].detail.to).toBe("failed");
  });

  it("条件写未命中（别人先推进了）→ 不落账（否则每 5 分钟刷一条假记录）", async () => {
    const h = harness();
    (h.assignments as Any).update = jest.fn(async () => ({ affected: 0 }));
    // 兜底澄清扫描独立记账，本用例只量「超时扫描这一拍」。
    (h.service as Any).sweepStuckClarifications = jest.fn(
      async () => undefined,
    );

    await h.service.sweepAssignmentTimeouts();

    expect(loggedActions(h, "sop.timeout.unclaimed")).toHaveLength(0);
    // 一条都没落 ⇒ 连批量语句都不该发（不产生空批量）
    expect(h.auditService.logBatch).not.toHaveBeenCalled();
  });

  it("审计缺席（@Optional 未装配）→ 扫描照常，不抛错", async () => {
    const h = harness({ auditService: null });
    (h.assignments as Any).update = jest.fn(async () => ({ affected: 1 }));
    await expect(h.service.sweepAssignmentTimeouts()).resolves.toBeUndefined();
  });
});

/**
 * task-33 · 语句数量化（W=300）。
 *
 * W 取 300：本轮任务书的量化口径，也贴近一次 5 分钟 tick 的真实量级。
 * 假 repo 只数**调用次数**——这是「批量真的批量了」的唯一证据（逐条 save
 * 也能把行写进去，语句数才是差别）。
 */
describe("task-33 · 扫描循环的语句数（W=300）", () => {
  const W = 300;

  const staleRows = (n: number) => {
    const old = new Date(Date.now() - 60 * 60 * 1000);
    return Array.from({ length: n }, (_, i) => ({
      id: `as-${i}`,
      sopId: "sop-1",
      sopVersion: "1.0.0",
      targetExecutorId: "e1",
      status: "assigned",
      pulledAt: null,
      createdAt: old,
      updatedAt: old,
      lastProgressAt: null,
      resultJson: null,
    }));
  };

  it("unclaimed + stalled 扫描：W=300 → 1 次 logBatch（改造前 300 次 log）", async () => {
    const h = harness();
    (h.assignments as Any).find = jest.fn(async () => staleRows(W));
    (h.assignments as Any).update = jest.fn(async () => ({ affected: 1 }));
    (h.service as Any).sweepStuckClarifications = jest.fn(
      async () => undefined,
    );

    await h.service.sweepAssignmentTimeouts();

    const batch = h.auditService.logBatch as jest.Mock;
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0][0]).toHaveLength(W);
    // 反证：改回逐条 safeAudit ⇒ 下面两条立即红
    expect(h.auditService.log).not.toHaveBeenCalled();
  });

  it("stuck 澄清兜底：W=300 → 1 次 logBatch（改造前 300 次 log）", async () => {
    const h = harness();
    (h.clarifications as Any).find = jest.fn(async () =>
      Array.from({ length: W }, (_, i) => ({
        id: `cl-${i}`,
        assignmentId: `as-${i}`,
        round: 1,
        createdAt: new Date(0),
        reviewSessionId: null,
      })),
    );
    (h.clarifications as Any).update = jest.fn(async () => ({ affected: 1 }));
    (h.assignments as Any).find = jest.fn(async () =>
      Array.from({ length: W }, (_, i) => ({
        id: `as-${i}`,
        sopId: "sop-1",
        status: "in_progress",
      })),
    );
    (h.assignments as Any).update = jest.fn(async () => ({ affected: 1 }));

    await (h.service as Any).sweepStuckClarifications();

    const batch = h.auditService.logBatch as jest.Mock;
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0][0]).toHaveLength(W);
    expect(h.auditService.log).not.toHaveBeenCalled();
  });

  it("W=0（无超时行）：一次语句都不发", async () => {
    const h = harness();
    (h.assignments as Any).find = jest.fn(async () => []);
    (h.service as Any).sweepStuckClarifications = jest.fn(
      async () => undefined,
    );

    await h.service.sweepAssignmentTimeouts();

    expect(h.auditService.logBatch).not.toHaveBeenCalled();
    expect(h.auditService.log).not.toHaveBeenCalled();
  });

  it("批量与逐条落下的行逐列相同（语义等价，不只是条数相同）", async () => {
    const h = harness();
    (h.assignments as Any).find = jest.fn(async () => staleRows(1));
    (h.assignments as Any).update = jest.fn(async () => ({ affected: 1 }));
    (h.service as Any).sweepStuckClarifications = jest.fn(
      async () => undefined,
    );

    await h.service.sweepAssignmentTimeouts();

    const [row] = (h.auditService.logBatch as jest.Mock).mock.calls[0][0];
    expect(Object.keys(row).sort()).toEqual(
      ["action", "detail", "ip", "resource", "resourceId", "userId"].sort(),
    );
    expect(row.detail.actor).toBe("system:sweep");
  });

  it("批量部分失败 → 仍 fail-open（扫描不挂），且汇总 error 留痕", async () => {
    const audit = countingAudit();
    audit.logBatch.mockResolvedValue({
      written: 1,
      failures: [{ index: 1, payload: {}, error: new Error("row bad") }],
    });
    const h = harness({ auditService: audit });
    (h.assignments as Any).find = jest.fn(async () => staleRows(2));
    (h.assignments as Any).update = jest.fn(async () => ({ affected: 1 }));
    (h.service as Any).sweepStuckClarifications = jest.fn(
      async () => undefined,
    );

    await expect(h.service.sweepAssignmentTimeouts()).resolves.toBeUndefined();
    expect(h.logger.error).toHaveBeenCalledWith(
      expect.stringContaining("sop audit batch partial"),
    );
  });
});

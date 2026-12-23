import { Not } from "typeorm";

import { SopService } from "../sop.service";
import { Sop } from "../entities/sop.entity";
import { SopVersion } from "../entities/sop-version.entity";
import { SopAssignment } from "../entities/sop-assignment.entity";

/**
 * R37 A1/A2/A3 — SOP 状态机闸与并发让位定向补测。
 *
 * A1：assign 只允许 status='published'，且同事务 SELECT ... FOR UPDATE 锁住
 *     SOP 行，堵「读 published → 并发 deprecate → 建单」交错。
 * A2：publish 拒绝 deprecated，且状态谓词并入主表 CAS WHERE，affected=0 时
 *     按真实冲突返回 409（而非一律 404 或静默复活）。
 * A3：maxRounds 触顶分支先 CAS 后写澄清；affected=0 时让位，不落孤儿澄清、
 *     不发假升级通知/审计、不回 escalated:true。
 */

type Any = Record<string, any>;

/** FindOperator 语义的最小实现（in / isNull / not），其余报错防假绿。 */
function valueMatches(actual: unknown, expected: unknown): boolean {
  if (expected && typeof expected === "object" && "type" in (expected as Any)) {
    const op = expected as Any;
    if (op.type === "in") return (op.value as unknown[]).includes(actual);
    if (op.type === "isNull") return actual === null || actual === undefined;
    if (op.type === "not") return !valueMatches(actual, op.value ?? op.child);
    throw new Error(`fake 不支持的操作符: ${String(op.type)}`);
  }
  return actual === expected;
}

function whereMatches(row: Any, where: Any): boolean {
  return Object.entries(where ?? {}).every(([k, v]) => valueMatches(row[k], v));
}

const FM = {
  acceptance: [{ kind: "command", run: "echo ok" }],
  capabilities: [],
};

function harness(
  opts: {
    sop?: Any;
    version?: Any | null;
    assignment?: Any;
    /** 初始指派行；null = 空表（归档测试用） */
    initialAssignment?: Any | null;
    /** 真仓储形态：sops.manager.transaction + pessimistic_write 行锁 */
    transactional?: boolean;
    /** 锁查询返回前的并发写者（模拟 deprecate 先提交） */
    concurrentBeforeLock?: () => void;
    /** publish 主表 CAS 求值前的并发写者 */
    concurrentBeforePublishCas?: () => void;
    /** 触顶 CAS 求值前的并发写者 */
    concurrentBeforeEscalationCas?: () => void;
  } = {},
) {
  const now = Date.now();
  const sopRow: Any = {
    id: "sop-1",
    slug: "demo-sop",
    title: "Demo",
    currentVersion: "1.0.0",
    status: "published",
    frontMatterJson: FM,
    bodyMarkdown: "Do the work",
    createdBy: "user:1",
    ...opts.sop,
  };
  const versionRow: Any =
    opts.version === undefined
      ? {
          id: "ver-1",
          sopId: "sop-1",
          version: "1.0.0",
          frontMatterJson: FM,
          bodyMarkdown: "Do the work",
          contentHash: "old-hash",
        }
      : opts.version;

  const assignmentRow: Any = {
    id: "a1",
    sopId: "sop-1",
    sopVersion: "1.0.0",
    targetExecutorId: "e1",
    status: "in_progress",
    clarificationRound: 5,
    maxRounds: 5,
    pulledAt: new Date(now - 60_000),
    lastProgressAt: null,
    attempt: 0,
    resultJson: null,
    targetAgentSessionId: null,
    parentSessionId: null,
    lastReplyDeliveredAt: null,
    createdAt: new Date(now - 60_000),
    updatedAt: new Date(now - 60_000),
    ...opts.assignment,
  };

  let sopDeleted = false;
  let preLock = opts.concurrentBeforeLock;
  let prePublishCas = opts.concurrentBeforePublishCas;
  let preEscalationCas = opts.concurrentBeforeEscalationCas;
  const lockCalls: Any[] = [];
  const versionRows: Any[] = versionRow ? [{ ...versionRow }] : [];
  const assignmentRows: Any[] =
    opts.initialAssignment === undefined
      ? [{ ...assignmentRow }]
      : opts.initialAssignment
        ? [{ ...opts.initialAssignment }]
        : [];
  const clarificationRows: Any[] = [];
  const auditPayloads: Any[] = [];
  const callOrder: string[] = [];

  const findSopRow = () => (sopDeleted ? null : { ...sopRow });
  const runOnce = (fn?: () => void) => {
    const run = fn;
    if (!run) return;
    if (fn === preLock) preLock = undefined;
    if (fn === prePublishCas) prePublishCas = undefined;
    if (fn === preEscalationCas) preEscalationCas = undefined;
    run();
  };

  const versions = {
    findOne: jest.fn(async ({ where }: Any) => {
      const hit = versionRows.find(
        (v) => v.sopId === where.sopId && v.version === where.version,
      );
      return hit ? { ...hit } : null;
    }),
    create: jest.fn((v: Any) => ({ ...v })),
    save: jest.fn(async (v: Any) => {
      callOrder.push("version.save");
      const row = { id: `ver-${versionRows.length + 1}`, ...v };
      versionRows.push(row);
      return row;
    }),
  };

  const assignments = {
    findOne: jest.fn(async ({ where }: Any) => {
      const hit = assignmentRows.find((a) => whereMatches(a, where));
      return hit ? { ...hit } : null;
    }),
    create: jest.fn((v: Any) => ({ id: "as-new", ...v })),
    count: jest.fn(
      async ({ where }: Any) =>
        assignmentRows.filter((a) => whereMatches(a, where)).length,
    ),
    save: jest.fn(async (v: Any) => {
      callOrder.push("assignment.save");
      assignmentRows.push({ ...v });
      return v;
    }),
    update: jest.fn(async (where: Any, patch: Any) => {
      callOrder.push("assignment.update");
      runOnce(preEscalationCas);
      const hit = assignmentRows.find((a) => whereMatches(a, where));
      if (!hit) return { affected: 0 };
      Object.assign(hit, patch);
      return { affected: 1 };
    }),
  };

  const clarifications = {
    findOne: jest.fn(
      async ({ where }: Any) =>
        clarificationRows.find((c) => whereMatches(c, where)) ?? null,
    ),
    create: jest.fn((v: Any) => ({ id: "cl-new", ...v })),
    save: jest.fn(async (v: Any) => {
      callOrder.push("clarification.save");
      clarificationRows.push({ ...v });
      return v;
    }),
    update: jest.fn(async () => ({ affected: 1 })),
  };

  const sops = {
    findOne: jest.fn(async (arg?: Any) => {
      if (arg?.lock) {
        callOrder.push("sop.lockFindOne");
        lockCalls.push(arg.lock);
        runOnce(preLock);
      }
      return findSopRow();
    }),
    update: jest.fn(async (where: Any, patch: Any) => {
      callOrder.push("sop.update");
      runOnce(prePublishCas);
      if (sopDeleted || !whereMatches(sopRow, where)) return { affected: 0 };
      Object.assign(sopRow, patch);
      return { affected: 1 };
    }),
  };

  if (opts.transactional) {
    const em = {
      getRepository: jest.fn((entity: unknown) => {
        if (entity === SopVersion) return versions;
        if (entity === SopAssignment) return assignments;
        if (entity === Sop)
          return { findOne: sops.findOne, update: sops.update };
        throw new Error(`unexpected entity: ${String(entity)}`);
      }),
    };
    (sops as Any).manager = {
      transaction: jest.fn(async (cb: (manager: Any) => Promise<Any>) =>
        cb(em),
      ),
    };
  }

  const auditService = {
    log: jest.fn(async (p: Any) => {
      auditPayloads.push(p);
    }),
    logBatch: jest.fn(async (ps: Any[]) => {
      auditPayloads.push(...ps);
      return { written: ps.length, failures: [] };
    }),
  };
  const notifications = { notify: jest.fn(async () => undefined) };
  const executors = {
    getAgentCapabilities: jest.fn(async () => ["agent:sop"]),
  };

  const service = Object.assign(Object.create(SopService.prototype), {
    sops,
    versions,
    assignments,
    clarifications,
    executors,
    notifications,
    auditService,
    agentSessions: { create: jest.fn(async () => ({ id: "sess-1" })) },
    agentQueue: { add: jest.fn(async () => undefined) },
    scheduler: { getStats: () => ({ isLeader: true }) },
    config: { get: () => undefined },
    logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
  }) as SopService;

  return {
    service,
    sopRow,
    assignmentRows,
    clarificationRows,
    versionRows,
    auditPayloads,
    callOrder,
    lockCalls,
    sops,
    versions,
    assignments,
    clarifications,
    notifications,
    executors,
    setDeleted: (v: boolean) => {
      sopDeleted = v;
    },
    assignInput: {
      sopId: "sop-1",
      executorId: "e1",
      assignedBy: "user:1",
    },
    publishInput: {
      sopId: "sop-1",
      bump: "patch" as const,
      publishedBy: "user:1",
    },
    clarifyInput: {
      assignmentId: "a1",
      executorId: "e1",
      question: "第 5 轮了还能继续吗？",
    },
  };
}

describe("R37-A1 · assign 状态闸与同事务行锁", () => {
  it("deprecated SOP → 409 SOP_ALREADY_DEPRECATED，零指派/零能力查询/零审计", async () => {
    const h = harness({ sop: { status: "deprecated" } });
    await expect(h.service.assign(h.assignInput)).rejects.toMatchObject({
      errorCode: "SOP_ALREADY_DEPRECATED",
    });
    expect(h.assignments.save).not.toHaveBeenCalled();
    expect(h.executors.getAgentCapabilities).not.toHaveBeenCalled();
    expect(h.auditPayloads).toHaveLength(0);
  });

  it("显式 version 也不能绕过 deprecated 闸", async () => {
    const h = harness({ sop: { status: "deprecated" } });
    await expect(
      h.service.assign({ ...h.assignInput, version: "1.0.0" }),
    ).rejects.toMatchObject({ errorCode: "SOP_ALREADY_DEPRECATED" });
    expect(h.assignments.save).not.toHaveBeenCalled();
  });

  it("draft / 未发布 SOP → 400 SOP_NOT_PUBLISHED，零写入", async () => {
    for (const patch of [
      { status: "draft", currentVersion: "1.0.0" },
      { status: "draft", currentVersion: null },
    ]) {
      const h = harness({ sop: patch });
      await expect(h.service.assign(h.assignInput)).rejects.toMatchObject({
        errorCode: "SOP_NOT_PUBLISHED",
      });
      expect(h.assignments.save).not.toHaveBeenCalled();
    }
  });

  it("published SOP 照常建 single assigned 行并落 sop.assign 审计", async () => {
    const h = harness();
    const out = await h.service.assign(h.assignInput);
    expect(out).toMatchObject({
      sopId: "sop-1",
      sopVersion: "1.0.0",
      status: "assigned",
    });
    expect(h.auditPayloads.map((p) => p.action)).toEqual(["sop.assign"]);
  });

  it("事务路径：先 SELECT ... FOR UPDATE 锁行，再判定状态与落指派", async () => {
    const h = harness({ transactional: true });
    const out = await h.service.assign(h.assignInput);
    expect(h.lockCalls).toEqual([{ mode: "pessimistic_write" }]);
    expect(h.callOrder[0]).toBe("sop.lockFindOne");
    expect(h.callOrder.indexOf("sop.lockFindOne")).toBeLessThan(
      h.callOrder.indexOf("assignment.save"),
    );
    expect(out.status).toBe("assigned");
  });

  it("并发 deprecate 在锁读前先提交 → assign 见到 deprecated 并让位，零指派", async () => {
    const h = harness({
      transactional: true,
      concurrentBeforeLock: () => {
        h.sopRow.status = "deprecated";
      },
    });
    await expect(h.service.assign(h.assignInput)).rejects.toMatchObject({
      errorCode: "SOP_ALREADY_DEPRECATED",
    });
    expect(h.lockCalls).toEqual([{ mode: "pessimistic_write" }]);
    expect(h.assignments.save).not.toHaveBeenCalled();
    expect(h.auditPayloads).toHaveLength(0);
  });

  it("deprecate 与 assign 共用行锁：串行化后两种顺序都不破坏归档不变式", async () => {
    // 顺序一：deprecate 先持锁提交 → assign 让位（无新单）
    const h1 = harness({ transactional: true, initialAssignment: null });
    await h1.service.deprecate({ sopId: "sop-1", actor: "user:1" });
    expect(h1.lockCalls).toEqual([{ mode: "pessimistic_write" }]);
    expect(h1.sopRow.status).toBe("deprecated");
    await expect(h1.service.assign(h1.assignInput)).rejects.toMatchObject({
      errorCode: "SOP_ALREADY_DEPRECATED",
    });
    expect(h1.assignments.save).not.toHaveBeenCalled();

    // 顺序二：assign 先持锁落单 → deprecate 锁内计数=1 拒绝归档（409）
    const h2 = harness({ transactional: true, initialAssignment: null });
    await h2.service.assign(h2.assignInput);
    await expect(
      h2.service.deprecate({ sopId: "sop-1", actor: "user:1" }),
    ).rejects.toMatchObject({
      errorCode: "SOP_ARCHIVE_HAS_ACTIVE_ASSIGNMENTS",
    });
    expect(h2.sopRow.status).toBe("published");
    expect(h2.lockCalls).toEqual([
      { mode: "pessimistic_write" },
      { mode: "pessimistic_write" },
    ]);
  });
});

describe("R37-A2 · publish 状态闸与 CAS 状态谓词", () => {
  it("deprecated SOP → 409，零版本行/零主表写/零审计", async () => {
    const h = harness({ sop: { status: "deprecated" } });
    await expect(h.service.publish(h.publishInput)).rejects.toMatchObject({
      errorCode: "SOP_ALREADY_DEPRECATED",
    });
    expect(h.versionRows).toHaveLength(1); // 只有初始 1.0.0
    expect(h.versions.save).not.toHaveBeenCalled();
    expect(h.sops.update).not.toHaveBeenCalled();
    expect(h.auditPayloads).toHaveLength(0);
  });

  it("fake 的 Not 求值按真实语义（防假绿）", () => {
    expect(valueMatches("deprecated", Not("deprecated"))).toBe(false);
    expect(valueMatches("published", Not("deprecated"))).toBe(true);
  });

  it("CAS WHERE 并入 status != deprecated", async () => {
    const h = harness();
    await h.service.publish(h.publishInput);
    const where = (h.sops.update.mock.calls[0] as Any[])[0] as Any;
    expect(where.id).toBe("sop-1");
    expect(where.status).toEqual(Not("deprecated"));
  });

  it("读快照后并发 deprecate 胜出（affected=0）→ 409，而非 404 或假成功", async () => {
    const h = harness({
      concurrentBeforePublishCas: () => {
        h.sopRow.status = "deprecated";
      },
    });
    await expect(h.service.publish(h.publishInput)).rejects.toMatchObject({
      errorCode: "SOP_ALREADY_DEPRECATED",
    });
    expect(h.auditPayloads).toHaveLength(0);
  });

  it("CAS affected=0 且 SOP 已删除 → 404 SOP_NOT_FOUND", async () => {
    const h = harness({ concurrentBeforePublishCas: () => h.setDeleted(true) });
    await expect(h.service.publish(h.publishInput)).rejects.toMatchObject({
      errorCode: "SOP_NOT_FOUND",
    });
  });

  it("published 且有内容变更 → 正常发新版本并落 sop.publish 审计", async () => {
    const h = harness();
    const out = await h.service.publish(h.publishInput);
    expect(out.version.version).toBe("1.0.1");
    expect(out.sop.status).toBe("published");
    expect(h.auditPayloads.map((p) => p.action)).toEqual(["sop.publish"]);
  });

  it("restore 仍是 deprecated 的唯一复活路径，写 sop.restore 审计", async () => {
    const h = harness({ sop: { status: "deprecated" } });
    const out = await h.service.restore({ sopId: "sop-1", actor: "user:1" });
    expect(out.status).toBe("published");
    expect(h.auditPayloads.map((p) => p.action)).toEqual(["sop.restore"]);
    await h.service.assign(h.assignInput);
    expect(h.assignments.save).toHaveBeenCalledTimes(1);
  });
});

describe("R37-A3 · maxRounds 触顶先 CAS 后写澄清", () => {
  it("并发终态胜出（affected=0）→ 让位 400，零澄清/零通知/零审计", async () => {
    const h = harness({
      concurrentBeforeEscalationCas: () => {
        h.assignmentRows[0].status = "completed";
      },
    });
    await expect(
      h.service.ingestClarification(h.clarifyInput),
    ).rejects.toMatchObject({
      errorCode: "SOP_ASSIGNMENT_TERMINAL_CLARIFICATION",
    });
    expect(h.clarificationRows).toHaveLength(0);
    expect(h.notifications.notify).not.toHaveBeenCalled();
    expect(h.auditPayloads).toHaveLength(0);
    expect(h.assignmentRows[0].status).toBe("completed");
  });

  it("affected=0 但非终态（stalled）→ 409 轮次冲突，零澄清/零通知", async () => {
    const h = harness({
      concurrentBeforeEscalationCas: () => {
        h.assignmentRows[0].status = "stalled";
      },
    });
    await expect(
      h.service.ingestClarification(h.clarifyInput),
    ).rejects.toMatchObject({ errorCode: "SOP_CLARIFICATION_ROUND_CONFLICT" });
    expect(h.clarificationRows).toHaveLength(0);
    expect(h.notifications.notify).not.toHaveBeenCalled();
    expect(h.auditPayloads).toHaveLength(0);
  });

  it("affected=1 → 先 CAS 再落 escalated_to_human 澄清、通知与审计（原行为不变）", async () => {
    const h = harness();
    const out = await h.service.ingestClarification(h.clarifyInput);
    expect(out.escalated).toBe(true);
    expect(out.clarification.resolution).toBe("escalated_to_human");
    expect(h.callOrder.indexOf("assignment.update")).toBeLessThan(
      h.callOrder.indexOf("clarification.save"),
    );
    expect(h.notifications.notify).toHaveBeenCalledTimes(1);
    expect(h.auditPayloads.map((p) => p.action)).toEqual(["sop.clarify"]);
    expect(h.auditPayloads[0].detail.escalated).toBe(true);
  });
});

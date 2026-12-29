import { FindOperator } from "typeorm";

import { AgentApprovalsService } from "../agent-approvals.service";
import { AgentSessionService } from "../agent-session.service";
import { WAITING_FOR_APPROVAL_PREFIX } from "../agent-approval-waiting";

/**
 * 周期补唤醒回归：waiting_input + 已过静默窗的 granted once 单 + 无 pending。
 *
 * 修前：`sweepStaleApprovals` 在 `expireStalePending` 返回 expired=0 时直接
 * return 0，granted 单永不过期 ⇒ 会话永久 waiting_input。修后：expired=0 时
 * 按「granted once 且超过静默窗」有界反查会话，满足条件才 probe 既有唤醒端口。
 * 全部内存替身（假仓储逐键求值 TypeORM where），不连 PG / Redis。
 */
const NOW = new Date("2026-06-01T12:00:00.000Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (!(expected instanceof FindOperator)) return row[key] === expected;
    switch (expected.type) {
      case "in":
        return (expected.value as unknown[]).includes(row[key]);
      case "lessThan":
        return (
          row[key] instanceof Date &&
          (row[key] as Date).getTime() < (expected.value as Date).getTime()
        );
      case "isNull":
        return row[key] == null;
      default:
        throw new Error(`unexpected FindOperator: ${expected.type}`);
    }
  });
}

function makeRepo(initial: Row[]) {
  const table = initial.map((row) => ({ ...row }));
  const find = jest.fn(
    async (options: {
      where: Row | Row[];
      order?: Record<string, "ASC" | "DESC">;
      take?: number;
    }) => {
      const wheres = Array.isArray(options.where)
        ? options.where
        : [options.where];
      let rows = table.filter((row) =>
        wheres.some((where) => matches(row, where)),
      );
      if (options.order) {
        const [key, dir] = Object.entries(options.order)[0];
        rows = [...rows].sort((a, b) => {
          const av = a[key] as Date | null | undefined;
          const bv = b[key] as Date | null | undefined;
          if (av == null && bv == null) return 0;
          if (av == null) return 1;
          if (bv == null) return -1;
          return dir === "ASC"
            ? av.getTime() - bv.getTime()
            : bv.getTime() - av.getTime();
        });
      }
      return typeof options.take === "number"
        ? rows.slice(0, options.take)
        : rows;
    },
  );
  return { find };
}

const approvalRow = (over: Row = {}): Row => ({
  id: over.id ?? over.approvalKey,
  approvalKey: "apr-k",
  sessionId: "s-stuck",
  toolName: "stop_deployment",
  reason: "人工审批",
  argsDigest: "a".repeat(64),
  preview: null,
  policyFingerprint: "f".repeat(64),
  status: "granted",
  scope: "once",
  decidedBy: "alice",
  decidedAt: minutesAgo(5),
  createdAt: minutesAgo(10),
  consumedAt: null,
  expiresAt: null,
  ...over,
});

function makeHarness(opts: {
  rows: Row[];
  sessions: Record<string, Row>;
  probe?: jest.Mock;
}) {
  const repo = makeRepo(opts.rows);
  const approvals = new AgentApprovalsService(repo as never);
  const sessionMap = opts.sessions;
  const sessions = {
    findOne: jest.fn(
      async ({ where }: { where: { id: string } }) =>
        sessionMap[where.id] ?? null,
    ),
    find: jest.fn(async () => []),
    update: jest.fn(async () => ({ affected: 1 })),
  };
  const svc = new AgentSessionService(
    sessions as never,
    { find: jest.fn(async () => []) } as never,
    {
      create: jest.fn(),
      save: jest.fn(),
      find: jest.fn(),
      update: jest.fn(),
    } as never,
    { resolveBudget: jest.fn() } as never,
    { sessionFinished: jest.fn() } as never,
    null,
    approvals as never,
  );
  if (opts.probe) svc.attachApprovalWakeupProbe(opts.probe);
  const finish = jest.spyOn(svc, "finish").mockResolvedValue(undefined);
  return { svc, approvals, repo, sessions, finish };
}

const waitingSession = (over: Row = {}): Row => ({
  id: "s-stuck",
  status: "waiting_input",
  waitingFor: `${WAITING_FOR_APPROVAL_PREFIX} apr-k`,
  ...over,
});

describe("AgentApprovalsService · listStaleGrantedSessionIds", () => {
  it("只取 granted once 且超过静默窗的会话（去重、最老优先、排除 fresh/session/pending/consumed）", async () => {
    const repo = makeRepo([
      approvalRow({ approvalKey: "k-old", sessionId: "s-old" }),
      approvalRow({
        approvalKey: "k-old-2",
        sessionId: "s-old",
        decidedAt: minutesAgo(4),
      }),
      approvalRow({
        approvalKey: "k-fresh",
        sessionId: "s-fresh",
        decidedAt: minutesAgo(0.5),
      }),
      approvalRow({
        approvalKey: "k-session",
        sessionId: "s-session",
        scope: "session",
      }),
      approvalRow({
        approvalKey: "k-pending",
        sessionId: "s-pending",
        status: "pending",
        decidedBy: null,
        decidedAt: null,
      }),
      approvalRow({
        approvalKey: "k-consumed",
        sessionId: "s-consumed",
        status: "consumed",
      }),
      approvalRow({
        approvalKey: "k-null-decided",
        sessionId: "s-null",
        decidedAt: null,
        createdAt: minutesAgo(30),
      }),
    ]);
    const approvals = new AgentApprovalsService(repo as never);

    await expect(approvals.listStaleGrantedSessionIds(NOW)).resolves.toEqual([
      "s-old",
      "s-null",
    ]);
  });

  it("take 有界：limit=1 时只返回一个会话", async () => {
    const repo = makeRepo([
      approvalRow({ approvalKey: "k-1", sessionId: "s-1" }),
      approvalRow({ approvalKey: "k-2", sessionId: "s-2" }),
    ]);
    const approvals = new AgentApprovalsService(repo as never);

    await expect(
      approvals.listStaleGrantedSessionIds(NOW, 2 * 60_000, 1),
    ).resolves.toEqual(["s-1"]);
    expect(repo.find).toHaveBeenCalledWith(
      expect.objectContaining({ take: 1 }),
    );
  });

  it("quietMs 可调：静默窗为 0 时刚批准的会话也进入候选", async () => {
    const repo = makeRepo([
      approvalRow({
        approvalKey: "k-fresh",
        sessionId: "s-fresh",
        decidedAt: minutesAgo(0.5),
      }),
    ]);
    const approvals = new AgentApprovalsService(repo as never);

    await expect(approvals.listStaleGrantedSessionIds(NOW, 0)).resolves.toEqual(
      ["s-fresh"],
    );
  });
});

describe("AgentSessionService · sweepStaleApprovals 周期补唤醒 granted 卡死会话", () => {
  it("waiting_input + 已过静默窗的 granted once + 无 pending → 调用 probe（不收敛）", async () => {
    const probe = jest.fn(async (_id: string) => undefined);
    const h = makeHarness({
      rows: [approvalRow()],
      sessions: { "s-stuck": waitingSession() },
      probe,
    });

    await expect(h.svc.sweepStaleApprovals(NOW)).resolves.toBe(0);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith("s-stuck");
    expect(h.finish).not.toHaveBeenCalled();
  });

  it("刚被批准仍在静默窗内 → 不 probe（避免与在途恢复双跑）", async () => {
    const probe = jest.fn(async (_id: string) => undefined);
    const h = makeHarness({
      rows: [approvalRow({ decidedAt: minutesAgo(0.5) })],
      sessions: { "s-stuck": waitingSession() },
      probe,
    });

    await expect(h.svc.sweepStaleApprovals(NOW)).resolves.toBe(0);
    expect(probe).not.toHaveBeenCalled();
    expect(h.finish).not.toHaveBeenCalled();
  });

  it("会话已被恢复离开 waiting_input → 不 probe", async () => {
    const probe = jest.fn(async (_id: string) => undefined);
    const h = makeHarness({
      rows: [approvalRow()],
      sessions: { "s-stuck": waitingSession({ status: "running" }) },
      probe,
    });

    await expect(h.svc.sweepStaleApprovals(NOW)).resolves.toBe(0);
    expect(probe).not.toHaveBeenCalled();
    expect(h.finish).not.toHaveBeenCalled();
  });

  it("会话仍有 pending 审批单 → 不 probe", async () => {
    const probe = jest.fn(async (_id: string) => undefined);
    const h = makeHarness({
      rows: [
        approvalRow(),
        approvalRow({
          approvalKey: "k-pending",
          status: "pending",
          decidedBy: null,
          decidedAt: null,
          createdAt: minutesAgo(1),
        }),
      ],
      sessions: { "s-stuck": waitingSession() },
      probe,
    });

    await expect(h.svc.sweepStaleApprovals(NOW)).resolves.toBe(0);
    expect(probe).not.toHaveBeenCalled();
    expect(h.finish).not.toHaveBeenCalled();
  });

  it("waitingFor 不是审批等待 → 不 probe", async () => {
    const probe = jest.fn(async (_id: string) => undefined);
    const h = makeHarness({
      rows: [approvalRow()],
      sessions: {
        "s-stuck": waitingSession({ waitingFor: "等待澄清 q-1" }),
      },
      probe,
    });

    await expect(h.svc.sweepStaleApprovals(NOW)).resolves.toBe(0);
    expect(probe).not.toHaveBeenCalled();
    expect(h.finish).not.toHaveBeenCalled();
  });

  it("probe 端口缺席时安全 no-op", async () => {
    const h = makeHarness({
      rows: [approvalRow()],
      sessions: { "s-stuck": waitingSession() },
    });

    await expect(h.svc.sweepStaleApprovals(NOW)).resolves.toBe(0);
    expect(h.finish).not.toHaveBeenCalled();
  });
});

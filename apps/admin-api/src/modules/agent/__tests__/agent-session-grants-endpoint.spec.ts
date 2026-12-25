/**
 * R296-A · GET /agent/sessions/:id/grants —— 会话内生效免审授权的只读读面判据钉子。
 *
 * 钉住 brief：
 *  ① 过滤：只出现 scope=session + granted + 未过期 的行；过期 / denied / once 行、
 *     其它会话的 active 行一律不出现；
 *  ② 排序：按 expiresAt 升序；
 *  ③ 投影：只出核对所需 8 字段 + R299-A 两派生状态，`preview` / `policyFingerprint` /
 *     原始参数 / status / scope 不在返回值里；`reason` 原样透传；
 *  ④ 会话不存在：`sessions.requireById` 抛 404 时端点透传；
 *  ⑤ 有界：`take: 100`——101 条 active 只回 100，且查询带 order/where 四键。
 *
 * 装配：真实 `AgentApprovalsService` + 内存假仓储（实现 find 的 where/order/take）；
 * controller 的 approvals 接该真实 service，sessions 接假仓储。
 */
import type { Repository } from "typeorm";

import { AgentController } from "../agent.controller";
import { AgentApprovalsService } from "../runtime/agent-approvals.service";
import type { AgentApproval } from "../entities/agent-approval.entity";
import { AppError } from "../../../common/errors/app-error";

const SESSION_A = "11111111-1111-1111-1111-111111111111";
const SESSION_B = "22222222-2222-2222-2222-222222222222";

// 用相对当前时刻的窗口，避免硬编码日期随时间过期（2026-12-11 曾是"未来"，
// 两天后整组用例变成全过期，CI 无端转红）。EARLY/LATE 都是 active 行。
const NOW = Date.now();
const EARLY = new Date(NOW + 60 * 60 * 1000);
const LATE = new Date(NOW + 6 * 24 * 60 * 60 * 1000);
const EXPIRED = new Date(NOW - 2 * 24 * 60 * 60 * 1000);
const DECIDED_AT = new Date(NOW - 5 * 60 * 1000);

/** 白名单投影字段（与 controller `listSessionGrants` 逐字对齐；R299-A 追加两派生字段）。 */
const PROJECTED_KEYS = [
  "approvalKey",
  "toolName",
  "argsDigest",
  "decidedBy",
  "decidedAt",
  "expiresAt",
  "createdAt",
  "reason",
  "policyState",
  "usable",
];

function makeRow(over: Partial<AgentApproval>): AgentApproval {
  return {
    id: "uuid",
    approvalKey: "aprs-k",
    sessionId: SESSION_A,
    toolName: "stop_deployment",
    reason: "会话级授权（派生自审批单 apr-x）：本会话内同参免审",
    argsDigest: "digest",
    preview: '{"args":{"secret":"hunter2"}}',
    status: "granted",
    scope: "session",
    requiredApprovers: 1,
    cosignStatus: "none",
    policyFingerprint: "fp",
    expiresAt: LATE,
    decidedBy: "alice",
    decidedAt: DECIDED_AT,
    consumedAt: null,
    revokedAt: null,
    revokedBy: null,
    createdAt: DECIDED_AT,
    ...over,
  };
}

interface FakeRepo {
  find: jest.Mock;
  calls: unknown[];
}

function makeRepo(rows: AgentApproval[]): FakeRepo {
  const calls: unknown[] = [];
  const find = jest.fn(async (q: any) => {
    calls.push(q);
    let out = [...rows];
    const w = q?.where ?? {};
    out = out.filter((r) => {
      if (w.sessionId !== undefined && r.sessionId !== w.sessionId)
        return false;
      if (w.scope !== undefined && r.scope !== w.scope) return false;
      if (w.status !== undefined && r.status !== w.status) return false;
      if (w.expiresAt !== undefined) {
        const bound =
          w.expiresAt.value instanceof Date ? w.expiresAt.value : w.expiresAt;
        if (!r.expiresAt || r.expiresAt <= bound) return false;
      }
      return true;
    });
    if (q?.order?.expiresAt) {
      const dir = q.order.expiresAt === "DESC" ? -1 : 1;
      out.sort(
        (a, b) => (a.expiresAt!.getTime() - b.expiresAt!.getTime()) * dir,
      );
    }
    if (q?.take !== undefined) out = out.slice(0, q.take);
    return out;
  });
  return { find, calls };
}

function harness(rows: AgentApproval[]) {
  const repo = makeRepo(rows);
  const svc = new AgentApprovalsService(
    repo as unknown as Repository<AgentApproval>,
  );
  const sessions = { requireById: jest.fn(async () => ({ id: SESSION_A })) };
  const ctl = new AgentController(
    sessions as never,
    {} as never,
    svc as never,
    null as never,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
  );
  return { ctl, repo, sessions, svc };
}

describe("AgentController · GET /agent/sessions/:id/grants 只读读面", () => {
  it("①②③ 只回 active session 行、按 expiresAt 升序、白名单投影（无 preview/指纹）", async () => {
    const rows = [
      makeRow({ approvalKey: "aprs-late", expiresAt: LATE, createdAt: EARLY }),
      makeRow({
        approvalKey: "aprs-early",
        expiresAt: EARLY,
        createdAt: EARLY,
      }),
      makeRow({ approvalKey: "aprs-expired", expiresAt: EXPIRED }),
      makeRow({ approvalKey: "aprs-denied", status: "denied" }),
      makeRow({ approvalKey: "aprs-once", scope: "once" }),
      makeRow({
        approvalKey: "aprs-other",
        sessionId: SESSION_B,
        expiresAt: LATE,
      }),
    ];
    const { ctl, repo } = harness(rows);

    const out = await ctl.listSessionGrants(SESSION_A);

    // ① 只出现 2 条 active；过期 / denied / once / 其它会话均被过滤。
    expect(out).toHaveLength(2);
    expect(out.map((r) => r.approvalKey)).toEqual(["aprs-early", "aprs-late"]);

    // ② 升序（early 在 late 前）已由上面的顺序钉住；查询顺序口径见 ⑤。
    const query = repo.calls[0] as any;
    expect(query.order.expiresAt).toBe("ASC");

    // ③ 投影字段齐全、且不含 preview / policyFingerprint / 原始参数。
    for (const row of out) {
      expect(Object.keys(row).sort()).toEqual([...PROJECTED_KEYS].sort());
      const serialized = JSON.stringify(row);
      expect(serialized).not.toContain("preview");
      expect(serialized).not.toContain("policyFingerprint");
    }
    // reason 原样透传；脱敏后的 preview 串里的秘密不出域。
    expect(out[0].reason).toBe(rows[1].reason);
    expect(JSON.stringify(out)).not.toContain("hunter2");
  });

  it("④ 会话不存在：requireById 抛 404 时端点透传，不吞错", async () => {
    const { ctl, sessions } = harness([]);
    const notFound = new AppError("AGENT_SESSION_NOT_FOUND", {
      sessionId: SESSION_A,
    });
    sessions.requireById.mockRejectedValue(notFound);

    const err = await ctl.listSessionGrants(SESSION_A).catch((e) => e);
    expect(err).toBe(notFound);
    expect((err as AppError).errorCode).toBe("AGENT_SESSION_NOT_FOUND");
  });

  it("⑤ take:100：101 条 active 只回 100，查询带 where 四键 + 升序", async () => {
    const rows = Array.from({ length: 101 }, (_, i) =>
      makeRow({
        approvalKey: `aprs-${i}`,
        expiresAt: new Date(EARLY.getTime() + i * 60_000),
      }),
    );
    const { ctl, repo } = harness(rows);

    const out = await ctl.listSessionGrants(SESSION_A);

    expect(out).toHaveLength(100);
    const query = repo.calls[0] as any;
    expect(query.take).toBe(100);
    expect(query.order.expiresAt).toBe("ASC");
    expect(Object.keys(query.where).sort()).toEqual(
      ["expiresAt", "revokedAt", "scope", "sessionId", "status"].sort(),
    );
    expect(query.where.scope).toBe("session");
    expect(query.where.status).toBe("granted");
    expect(query.where.sessionId).toBe(SESSION_A);
  });
});

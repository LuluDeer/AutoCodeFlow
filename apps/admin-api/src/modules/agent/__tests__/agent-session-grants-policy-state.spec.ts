/**
 * R299-A · GET /agent/sessions/:id/grants —— 每行派生的「策略一致性状态」判据钉子。
 *
 * 钉住 brief：
 *  ① 纯函数三态：指纹相等 → current/true；不等（含 row 为 NULL）→ stale/false；
 *     快照缺席（current=null）→ unknown/null；unknown 绝不落 false。
 *  ② controller 直调（真实 service + 内存假仓储 + fake `policySnapshot` 固定策略）：
 *     命中指纹 → current；哨兵指纹 → stale；`policySnapshot` 传 null → **200 语义**
 *     （不抛）且 unknown / usable=null；返回值不含 `policyFingerprint` 键；既有 8 个
 *     字段一个不少；元素键集**恰好 10 个**（8 + policyState + usable）；过期 / denied
 *     行仍被过滤，与状态字段不冲突。
 *
 * 装配口径与 `agent-session-grants-endpoint.spec.ts` 一致：真实 `AgentApprovalsService`
 * + 内存假仓储；controller 的 approvals 接该真实 service，sessions 接假仓储。
 */
import type { Repository } from "typeorm";

import { AgentController } from "../agent.controller";
import {
  AgentApprovalsService,
  classifyGrantPolicyState,
  computeApprovalPolicyFingerprint,
  type ApprovalPolicySnapshot,
} from "../runtime/agent-approvals.service";
import type { AgentApproval } from "../entities/agent-approval.entity";

const SESSION_A = "11111111-1111-1111-1111-111111111111";

const EARLY = new Date("2026-12-11T00:00:00.000Z");
// 活跃授权有效期：相对当前时间生成（原为固定 2026-12-17T00:00Z，UTC 过点后所有行被
// 判过期 → 用例 ① ② 拿空数组恒红，属时间炸弹）。
const LATE = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
const EXPIRED = new Date("2026-12-01T00:00:00.000Z");

/** 既有 8 个白名单投影字段（与 controller `listSessionGrants` 逐字对齐）。 */
const BASE_KEYS = [
  "approvalKey",
  "toolName",
  "argsDigest",
  "decidedBy",
  "decidedAt",
  "expiresAt",
  "createdAt",
  "reason",
];

/** R299-A 派生两字段；元素键集 = BASE_KEYS + 派生两字段，恰好 10 个。 */
const DERIVED_KEYS = ["policyState", "usable"];
const ALL_KEYS = [...BASE_KEYS, ...DERIVED_KEYS];

/** 固定策略：fake 快照与断言指纹都由它算出（与 boundary / executor 同源函数）。 */
const POLICY: ApprovalPolicySnapshot = {
  writeRequiresApproval: false,
  dangerousRequiresApproval: true,
  allowDangerous: false,
  executableSourceGate: false,
};
const FP = computeApprovalPolicyFingerprint(POLICY);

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
    policyFingerprint: FP,
    expiresAt: LATE,
    decidedBy: "alice",
    decidedAt: EARLY,
    consumedAt: null,
    revokedAt: null,
    revokedBy: null,
    createdAt: EARLY,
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

/**
 * fake 策略快照：`getSnapshot()` 返回固定策略 / 闸门 / source / refreshedAt。
 * 传 `null` 模拟服务缺席（controller 构造尾参 `policySnapshot` 为 null/undefined）。
 */
function makeSnapshot() {
  return {
    getSnapshot: () => ({
      policy: { ...POLICY },
      executableSourceGate: POLICY.executableSourceGate,
      source: "env" as const,
      refreshedAt: new Date(),
    }),
  };
}

function harness(
  rows: AgentApproval[],
  snapshot: ReturnType<typeof makeSnapshot> | null,
) {
  const repo = makeRepo(rows);
  const svc = new AgentApprovalsService(
    repo as unknown as Repository<AgentApproval>,
  );
  const sessions = { requireById: jest.fn(async () => ({ id: SESSION_A })) };
  const ctl = new AgentController(
    sessions as never,
    {} as never,
    svc as never,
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
    snapshot as never,
  );
  return { ctl, repo, sessions, svc };
}

describe("classifyGrantPolicyState · 三态纯函数", () => {
  it("① 指纹相等 → current / usable=true", () => {
    expect(classifyGrantPolicyState(FP, FP)).toEqual({
      policyState: "current",
      usable: true,
    });
  });

  it("② 指纹不等 → stale / usable=false", () => {
    expect(classifyGrantPolicyState("sentinel-stale", FP)).toEqual({
      policyState: "stale",
      usable: false,
    });
  });

  it("③ 行指纹为 NULL（历史旧单）且快照可用 → stale / usable=false", () => {
    expect(classifyGrantPolicyState(null, FP)).toEqual({
      policyState: "stale",
      usable: false,
    });
  });

  it("④ 快照缺席（current=null）→ unknown / usable=null；row 为 null 也不落 false", () => {
    expect(classifyGrantPolicyState(FP, null)).toEqual({
      policyState: "unknown",
      usable: null,
    });
    expect(classifyGrantPolicyState(null, null)).toEqual({
      policyState: "unknown",
      usable: null,
    });
  });
});

describe("AgentController · GET /agent/sessions/:id/grants 派生状态投影", () => {
  it("① 快照可用：命中指纹 → current；哨兵 / NULL 指纹 → stale；键集恰好 10 个、无原始指纹", async () => {
    const rows = [
      makeRow({ approvalKey: "aprs-current", policyFingerprint: FP }),
      makeRow({
        approvalKey: "aprs-stale",
        policyFingerprint: "sentinel-stale",
      }),
      makeRow({ approvalKey: "aprs-nullfp", policyFingerprint: null }),
      makeRow({ approvalKey: "aprs-expired", expiresAt: EXPIRED }),
      makeRow({ approvalKey: "aprs-denied", status: "denied" }),
    ];
    const { ctl } = harness(rows, makeSnapshot());

    const out = await ctl.listSessionGrants(SESSION_A);

    // ⑥ 过期 / denied 行仍被过滤，与状态字段不冲突：只回 3 条 active。
    expect(out).toHaveLength(3);
    const byKey = Object.fromEntries(out.map((r) => [r.approvalKey, r]));

    expect(byKey["aprs-current"].policyState).toBe("current");
    expect(byKey["aprs-current"].usable).toBe(true);
    expect(byKey["aprs-stale"].policyState).toBe("stale");
    expect(byKey["aprs-stale"].usable).toBe(false);
    expect(byKey["aprs-nullfp"].policyState).toBe("stale");
    expect(byKey["aprs-nullfp"].usable).toBe(false);

    for (const row of out) {
      // ④ 返回值不含原始 `policyFingerprint` 键（指纹不出域）。
      expect(row).not.toHaveProperty("policyFingerprint");
      // ⑤ 既有 8 字段一个不少；派生两字段平铺在元素上（非嵌套对象）。
      for (const key of BASE_KEYS) expect(row).toHaveProperty(key);
      // 元素键集恰好 10 个。
      expect(Object.keys(row).sort()).toEqual([...ALL_KEYS].sort());
    }
  });

  it("② 快照服务缺席：列表仍 200（不抛），派生 unknown / usable=null，不伪装可用", async () => {
    const rows = [
      makeRow({ approvalKey: "aprs-current", policyFingerprint: FP }),
      makeRow({
        approvalKey: "aprs-stale",
        policyFingerprint: "sentinel-stale",
      }),
    ];
    const { ctl } = harness(rows, null);

    // 直调返回数组即 200 语义：不抛 DEPENDENCY_UNAVAILABLE，也不回空信封。
    const out = await ctl.listSessionGrants(SESSION_A);
    expect(Array.isArray(out)).toBe(true);
    expect(out).toHaveLength(2);

    for (const row of out) {
      expect(row.policyState).toBe("unknown");
      expect(row.usable).toBeNull();
      expect(row).not.toHaveProperty("policyFingerprint");
      expect(Object.keys(row).sort()).toEqual([...ALL_KEYS].sort());
    }
  });
});

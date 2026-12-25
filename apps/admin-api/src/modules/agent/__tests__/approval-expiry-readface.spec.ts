/**
 * C8：审批时效读面 —— pending 投影与审批历史投影都下发**服务端算好的绝对值**。
 *
 * ## 缺陷（本轮修的那条出域理由的反面）
 *
 * 审批有硬 TTL（`AGENT_APPROVAL_TTL_MS`），`expireStalePending` 把超时单置 `expired`
 * 并收敛会话；但三处员工可读面都没有时间：历史投影明文把 `expiresAt` 列进「出域」，
 * pending 行的 DTO 也没有该字段。于是员工侧要么不知道还能等多久，要么按
 * `createdAt + 7 天` 硬编码去算 —— 后者在口径变更（可配置/可缩窄）那天**静默算错**。
 *
 * ## 本文件断言什么（每条都能红）
 *
 * ① 历史投影：`expiresAt = createdAt + approvalTtlMs`，毫秒级相等；
 * ② 口径**由调用方注入**（换一个 TTL 常量，结果跟着变）⇒ 不是写死的「7 天」；
 * ③ `status='expired'` 才给 `expiredAt`（= `decidedAt`），其它状态恒 null
 *    ——「没被系统关掉」与「不知道」不合并；
 * ④ 白名单不新增管理面列（`policyFingerprint` / `revokedAt` / `revokedBy` /
 *    `requiredApprovers` / `cosignStatus` 一律**不出现**在投影结果里）；
 * ⑤ 投影结果的键集**逐字等于**白名单（以后悄悄加列会红）；
 * ⑥ 纯函数：同一行任何时刻投影出同一个 `expiresAt`（不读时钟）；
 * ⑦ 源行 `createdAt` 缺失/坏值 ⇒ `expiresAt` 为 null（列级降级，**不抛错**、不拿
 *    当前时间兜底——本函数的「不抛错」是写在文件头的约定）；
 * ⑧ pending 面：`GET /agent/approvals/pending` 的行带 `expiresAt`，且**只带绝对值**
 *    （不下发 `ttlMs` / `ttlDays` 这类口径字段）；
 * ⑨ 不同 `createdAt` 的行各有自己的到期时刻（不是同一份快照）。
 *
 * 替身仓储，单测级：不证明 PG 行为，也不证明浏览器路径。
 */
import { AGENT_APPROVAL_TTL_MS } from "../runtime/agent-approvals.service";
import {
  projectApprovalHistoryRow,
  type ApprovalHistorySourceRow,
} from "../approval-history-projection.util";
import { AgentInboxService } from "../runtime/agent-inbox.service";
import type { AgentApproval } from "../entities/agent-approval.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";

const S1 = "11111111-1111-4111-8111-111111111111";
const CREATED_AT = new Date("2026-12-01T00:00:00.000Z");

const OWNER: AuthUser = {
  id: 42,
  username: "owner",
  email: "owner@example.test",
  role: UserRole.USER,
  isActive: true,
} as AuthUser;

/** 历史投影的源行（= `agent_approvals` 的一个结构子集）。 */
function historyRow(
  over: Partial<ApprovalHistorySourceRow> = {},
): ApprovalHistorySourceRow {
  return {
    id: "row-1",
    approvalKey: "apr-1",
    sessionId: S1,
    toolName: "update_task",
    reason: "写入类操作需要人工点头",
    status: "pending",
    scope: "once",
    argsDigest: "a".repeat(64),
    preview: "{}",
    decidedBy: null,
    decidedAt: null,
    consumedAt: null,
    createdAt: CREATED_AT,
    ...over,
  };
}

/** 白名单键集（改这个列表 = 改读面，必须同时改理由注释）。 */
const HISTORY_KEYS = [
  "approvalKey",
  "argsDigest",
  "consumedAt",
  "createdAt",
  "decidedAt",
  "decidedBy",
  "expiredAt",
  "expiresAt",
  "id",
  "preview",
  "reason",
  "scope",
  "sessionGrantEligible",
  "sessionId",
  "status",
  "toolName",
];

/** 取到期时刻的毫秒值，并断言它**确实给了**（null 不是合法结果，除非源行坏）。 */
function expiresMs(view: { expiresAt: Date | null }): number {
  expect(view.expiresAt).toBeInstanceOf(Date);
  return (view.expiresAt as Date).getTime();
}

describe("C8 · 审批历史投影下发服务端算好的 expiresAt", () => {
  it("① expiresAt = createdAt + AGENT_APPROVAL_TTL_MS（毫秒级相等）", () => {
    const view = projectApprovalHistoryRow(
      historyRow(),
      false,
      AGENT_APPROVAL_TTL_MS,
    );

    expect(expiresMs(view)).toBe(CREATED_AT.getTime() + AGENT_APPROVAL_TTL_MS);
    // 直接差值与常量相等：客户端拿到的就是「到点即被扫成 expired」的那一刻。
    expect(expiresMs(view) - view.createdAt.getTime()).toBe(
      AGENT_APPROVAL_TTL_MS,
    );
  });

  it("② 口径由调用方注入：换 TTL，结果跟着变（不是写死的 7 天）", () => {
    const shortLived = projectApprovalHistoryRow(historyRow(), false, 60_000);

    expect(expiresMs(shortLived)).toBe(CREATED_AT.getTime() + 60_000);
    expect(expiresMs(shortLived)).not.toBe(
      CREATED_AT.getTime() + AGENT_APPROVAL_TTL_MS,
    );
  });

  it("③ expiredAt 只在 status='expired' 时给，且等于 decidedAt", () => {
    const decidedAt = new Date("2026-12-08T00:00:01.000Z");
    const expired = projectApprovalHistoryRow(
      historyRow({
        status: "expired",
        decidedAt,
        decidedBy: "system:approval-ttl",
      }),
      false,
      AGENT_APPROVAL_TTL_MS,
    );
    expect(expired.expiredAt).toEqual(decidedAt);

    // 其它状态：即便 decidedAt 有值（人工批准/拒绝），也不得冒充「系统收口时刻」。
    for (const status of [
      "pending",
      "granted",
      "consumed",
      "denied",
      "revoked",
    ]) {
      const view = projectApprovalHistoryRow(
        historyRow({ status, decidedAt }),
        false,
        AGENT_APPROVAL_TTL_MS,
      );
      expect(view.expiredAt).toBeNull();
    }
  });

  it("④ 白名单不新增管理面列（即便源行带着它们）", () => {
    const row = {
      ...historyRow({
        status: "granted",
        decidedAt: new Date("2026-12-02T00:00:00.000Z"),
      }),
      // 管理面列：投影**不得**透出（源行故意给满）。
      policyFingerprint: "f".repeat(64),
      revokedAt: new Date("2026-12-03T00:00:00.000Z"),
      revokedBy: "u-9",
      requiredApprovers: 3,
      cosignStatus: "pending",
    } as ApprovalHistorySourceRow & Record<string, unknown>;

    const view = projectApprovalHistoryRow(row, false, AGENT_APPROVAL_TTL_MS);
    const serialized = JSON.stringify(view);

    for (const key of [
      "policyFingerprint",
      "revokedAt",
      "revokedBy",
      "requiredApprovers",
      "cosignStatus",
    ]) {
      expect(Object.prototype.hasOwnProperty.call(view, key)).toBe(false);
      expect(serialized).not.toContain(`"${key}"`);
    }
  });

  it("⑤ 投影键集逐字等于白名单（悄悄加列会红）", () => {
    const view = projectApprovalHistoryRow(
      historyRow(),
      true,
      AGENT_APPROVAL_TTL_MS,
    );

    expect(Object.keys(view).sort()).toEqual(HISTORY_KEYS);
  });

  it("⑥ 纯函数：同一行任何时刻投影出同一个 expiresAt（不读时钟）", () => {
    const a = projectApprovalHistoryRow(
      historyRow(),
      false,
      AGENT_APPROVAL_TTL_MS,
    );
    const b = projectApprovalHistoryRow(
      historyRow(),
      false,
      AGENT_APPROVAL_TTL_MS,
    );

    expect(expiresMs(a)).toBe(expiresMs(b));
  });

  it("⑦ 源行 createdAt 缺失/坏值 ⇒ expiresAt 为 null（降级，不抛错、不拿当前时间兜底）", () => {
    const missing = projectApprovalHistoryRow(
      historyRow({ createdAt: undefined as unknown as Date }),
      false,
      AGENT_APPROVAL_TTL_MS,
    );
    const invalid = projectApprovalHistoryRow(
      historyRow({ createdAt: new Date(Number.NaN) }),
      false,
      AGENT_APPROVAL_TTL_MS,
    );

    expect(missing.expiresAt).toBeNull();
    expect(invalid.expiresAt).toBeNull();
  });
});

// ── pending 面（`GET /agent/approvals/pending`）──────────────────────────────

function approval(over: Partial<AgentApproval> = {}): AgentApproval {
  return {
    id: "row-1",
    approvalKey: "apr-1",
    sessionId: S1,
    toolName: "update_task",
    reason: "r",
    argsDigest: "a".repeat(64),
    preview: "{}",
    status: "pending",
    scope: "once",
    policyFingerprint: null,
    expiresAt: null,
    decidedBy: null,
    decidedAt: null,
    consumedAt: null,
    createdAt: CREATED_AT,
    ...over,
  } as AgentApproval;
}

/** 替身装配：只建模 `pending()` 消费的面（与既有 inbox spec 同一套替身形状）。 */
function inboxHarness(rows: AgentApproval[]) {
  const approvals = {
    find: jest.fn(async (args: { where?: Record<string, unknown> }) => {
      const w = args?.where ?? {};
      return rows.filter((r) => r.status === w.status && r.scope === w.scope);
    }),
    count: jest.fn(async (args: { where?: Record<string, unknown> }) => {
      const w = args?.where ?? {};
      return rows.filter((r) => r.status === w.status && r.scope === w.scope)
        .length;
    }),
    createQueryBuilder: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawOne: jest.fn(async () => ({ n: "1" })),
    })),
  };
  const sessionRepo = {
    find: jest.fn(async (args: { where?: Record<string, unknown> }) =>
      args?.where?.createdBy ? [{ id: S1, createdBy: "user:owner" }] : [],
    ),
    count: jest.fn(async () => 1),
  };
  const sessionService = {
    list: jest.fn(async () => ({ items: [], total: 0 })),
  };
  const backlog = {
    findBacklogged: jest.fn(async () => ({
      sessionIds: [],
      count: 0,
      probed: 0,
      truncated: false,
    })),
  };
  const queueStall = {
    inspect: jest.fn(async () => ({
      stalled: false,
      reason: null,
      pendingJobs: 0,
      degraded: false,
      degradedCounts: false,
      workersKnown: true,
      snapshot: {},
    })),
  };
  const deployments = {
    findAll: jest.fn(async () => ({ data: [], total: 0 })),
  };
  const svc = new AgentInboxService(
    approvals as never,
    sessionRepo as never,
    sessionService as never,
    backlog as never,
    queueStall as never,
    deployments as never,
    null,
  );
  return { svc };
}

describe("C8 · pending 行带 expiresAt，且只给绝对值", () => {
  it("⑧ 行里 expiresAt = createdAt + TTL（ISO），不额外下发口径字段", async () => {
    const { svc } = inboxHarness([approval()]);

    const res = await svc.pending({ viewer: OWNER });

    expect(res.items).toHaveLength(1);
    const item = res.items[0] as unknown as Record<string, unknown>;
    expect(typeof item.expiresAt).toBe("string");
    expect(Date.parse(item.expiresAt as string)).toBe(
      CREATED_AT.getTime() + AGENT_APPROVAL_TTL_MS,
    );
    // 只给绝对值：口径本身（天数/毫秒）不出域，客户端无从「自己加」。
    for (const leaked of ["ttlMs", "ttlDays", "expiresInMs", "ttl"]) {
      expect(item).not.toHaveProperty(leaked);
    }
  });

  it("⑨ 不同 createdAt ⇒ 各自的到期时刻（不是同一份快照）", async () => {
    const later = new Date("2026-12-03T00:00:00.000Z");
    const { svc } = inboxHarness([
      approval({ approvalKey: "apr-1" }),
      approval({ approvalKey: "apr-2", id: "row-2", createdAt: later }),
    ]);

    const res = await svc.pending({ viewer: OWNER });
    const byKey = new Map(
      res.items.map((row) => [row.approvalKey, Date.parse(row.expiresAt)]),
    );

    expect(byKey.get("apr-1")).toBe(
      CREATED_AT.getTime() + AGENT_APPROVAL_TTL_MS,
    );
    expect(byKey.get("apr-2")).toBe(later.getTime() + AGENT_APPROVAL_TTL_MS);
  });
});

import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { getQueueToken } from "@nestjs/bullmq";
import { AGENT_QUEUE_NAME } from "../../agent/runtime/agent.processor";
import { ApprovalCenterService } from "../approval-center.service";
import { cosignError } from "../approval-cosign.errors";

const QUEUE_TOKEN = getQueueToken(AGENT_QUEUE_NAME);
const KEY = "apr-cosign-1";
const SESSION_ID = "11111111-1111-4111-8111-111111111111";

function user(id: number, username: string, role = UserRole.ADMIN): AuthUser {
  return { id, username, email: `${username}@local`, role, isActive: true };
}

interface DecisionRow {
  id: string;
  approvalKey: string;
  userId: number;
  username: string;
  decision: "approve" | "reject";
  note: string | null;
  createdAt: string;
}

/** 内存替身：只模拟迁移 327 的三条写入路径与唯一约束，供分支逻辑冒烟。 */
function makeCosignHarness(opts?: {
  requiredApprovers?: number;
  cosignStatus?: string;
  approvalStatus?: string;
  selfDecision?: boolean;
}) {
  const approval = {
    approvalKey: KEY,
    sessionId: SESSION_ID,
    toolName: opts?.selfDecision ? "sop_publish" : "update_task",
    status: opts?.approvalStatus ?? "pending",
    requiredApprovers: opts?.requiredApprovers ?? 2,
    cosignStatus: opts?.cosignStatus ?? "none",
    policyFingerprint: null,
    scope: "once",
    argsDigest: "digest",
  };
  const decisions: DecisionRow[] = [];
  const queue = { add: jest.fn(async () => ({})) };
  const approvals = {
    findByKey: jest.fn(async (key: string) => (key === KEY ? approval : null)),
    decide: jest.fn(async (key: string, status: string) => ({
      approvalKey: key,
      status,
    })),
    hasPendingForSession: jest.fn(async () => false),
  };
  const sessions = {
    findById: jest.fn(async () => ({
      id: SESSION_ID,
      status: "waiting_input",
      totalSteps: 3,
      createdBy: opts?.selfDecision ? "user:alice" : "user:requester",
    })),
    settleToolCallByApprovalId: jest.fn(async () => 1),
    listToolCalls: jest.fn(async () => []),
    findEventSeqByRef: jest.fn(async () => null),
    tryAppendEvent: jest.fn(async () => undefined),
  };
  const audit = { log: jest.fn(async () => undefined) };
  const dataSource = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('INSERT INTO "agent_approval_decisions"')) {
        const [key, userId, username, decision, note] = params ?? [];
        if (
          decisions.some(
            (d) => d.approvalKey === key && Number(d.userId) === Number(userId),
          )
        ) {
          return []; // ON CONFLICT DO NOTHING
        }
        decisions.push({
          id: `decision-${decisions.length + 1}`,
          approvalKey: String(key),
          userId: Number(userId),
          username: String(username),
          decision: decision as "approve" | "reject",
          note: note == null ? null : String(note),
          createdAt: new Date().toISOString(),
        });
        return [];
      }
      if (sql.includes('SET "cosignStatus"')) {
        const [toStatus, key, fromStatus] = params ?? [];
        if (
          approval.approvalKey === key &&
          approval.status === "pending" &&
          approval.cosignStatus === fromStatus
        ) {
          approval.cosignStatus = String(toStatus);
          return [{ approvalKey: key }];
        }
        return [];
      }
      if (sql.includes('SET "requiredApprovers"')) {
        const [required, key] = params ?? [];
        if (
          approval.approvalKey === key &&
          approval.status === "pending" &&
          approval.cosignStatus === "none" &&
          decisions.length === 0
        ) {
          approval.requiredApprovers = Number(required);
          return [
            {
              requiredApprovers: approval.requiredApprovers,
              cosignStatus: approval.cosignStatus,
            },
          ];
        }
        return [];
      }
      if (sql.includes('FROM "agent_approval_decisions"')) {
        return decisions.filter((d) => d.approvalKey === params?.[0]);
      }
      if (sql.includes('FROM "agent_sessions"')) {
        return [{ createdBy: "user:requester" }];
      }
      return [];
    }),
  };
  const moduleRef = {
    get: (token: unknown) => {
      const key =
        typeof token === "string"
          ? token
          : (token as { name?: string } | null)?.name;
      return (
        {
          AgentApprovalsService: approvals,
          AgentSessionService: sessions,
          [QUEUE_TOKEN]: queue,
        }[key as string] ?? null
      );
    },
  };
  const service = new ApprovalCenterService(
    {
      find: jest.fn(),
      findOne: jest.fn(),
      save: jest.fn(),
      delete: jest.fn(),
    } as any,
    dataSource as any,
    audit as any,
    null,
    moduleRef as any,
  );
  return { service, approvals, approval, decisions, audit, queue, dataSource };
}

describe("ApprovalCenterService cosign (W16-4)", () => {
  it("首票写轨迹并 pendingSecond，重复 approve 409，第二票才走 approvals.decide", async () => {
    const h = makeCosignHarness();
    const first = await h.service.batchDecide(user(1, "alice"), {
      decision: "approve",
      items: [{ source: "agent_approval", id: KEY }],
    });
    expect(first.succeeded).toBe(1);
    expect(first.results[0]).toMatchObject({
      ok: true,
      pendingSecond: true,
      approvalProgress: { approved: 1, required: 2 },
    });
    expect(h.approvals.decide).not.toHaveBeenCalled();
    expect(h.approval.cosignStatus).toBe("pending_second");
    expect(h.decisions).toHaveLength(1);
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "approval_center.cosign_first" }),
    );

    const duplicate = await h.service.batchDecide(user(1, "alice"), {
      decision: "approve",
      items: [{ source: "agent_approval", id: KEY }],
    });
    expect(duplicate.results[0]).toMatchObject({
      ok: false,
      errorCode: "APPROVAL_COSIGN_DUPLICATE",
    });
    expect(h.decisions).toHaveLength(1);

    const detail = await h.service.getCosignDetail(user(1, "alice"), KEY);
    expect(detail).toMatchObject({
      approvedCount: 1,
      approvalProgress: { approved: 1, required: 2 },
      pendingSecond: true,
      approvedBy: ["alice"],
    });

    const second = await h.service.batchDecide(user(2, "bob"), {
      decision: "approve",
      items: [{ source: "agent_approval", id: KEY }],
    });
    expect(second.results[0]).toMatchObject({ ok: true });
    expect(h.approvals.decide).toHaveBeenCalledWith(
      KEY,
      "granted",
      "bob",
      undefined,
      { deriveSessionGrant: false },
    );
    expect(h.approval.cosignStatus).toBe("complete");
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "approval_center.cosign_complete" }),
    );
    expect(h.queue.add).toHaveBeenCalledTimes(1);
  });

  it("会签读面：ADMIN / 会话创建人 / 已投票人可读，无关用户 403", async () => {
    const h = makeCosignHarness();
    const asCreator = await h.service.getCosignDetail(
      user(9, "requester", UserRole.USER),
      KEY,
    );
    expect(asCreator.approvedCount).toBe(0);
    await expect(
      h.service.getCosignDetail(user(9, "outsider", UserRole.USER), KEY),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_COSIGN_FORBIDDEN" });
    await expect(
      h.service.getCosignDetail(user(1, "admin"), "apr-missing"),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_COSIGN_NOT_FOUND" });
  });

  it("会签模式 reject 立即写决策并 deny，审计 cosign_rejected", async () => {
    const h = makeCosignHarness();
    await h.service.batchDecide(user(1, "alice"), {
      decision: "approve",
      items: [{ source: "agent_approval", id: KEY }],
    });
    const denied = await h.service.batchDecide(user(2, "bob"), {
      decision: "deny",
      items: [{ source: "agent_approval", id: KEY }],
    });
    expect(denied.results[0]).toMatchObject({ ok: true });
    expect(h.decisions).toHaveLength(2);
    expect(h.decisions[1]).toMatchObject({
      decision: "reject",
      username: "bob",
    });
    expect(h.approvals.decide).toHaveBeenCalledWith(
      KEY,
      "denied",
      "bob",
      undefined,
      { deriveSessionGrant: false },
    );
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "approval_center.cosign_rejected" }),
    );
    const retry = await h.service.batchDecide(user(2, "bob"), {
      decision: "deny",
      items: [{ source: "agent_approval", id: KEY }],
    });
    expect(retry.results[0]).toMatchObject({ ok: true });
    expect(h.decisions).toHaveLength(2);
  });

  it("requireCosign 仅 ADMIN 且 pending/无裁决时可调用", async () => {
    const h = makeCosignHarness({ requiredApprovers: 1 });
    await expect(
      h.service.requireCosign(user(3, "plain", UserRole.USER), KEY, {
        requiredApprovers: 2,
      }),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_COSIGN_FORBIDDEN" });

    const result = await h.service.requireCosign(user(1, "admin"), KEY, {
      requiredApprovers: 3,
    });
    expect(result).toEqual({
      approvalKey: KEY,
      requiredApprovers: 3,
      cosignStatus: "none",
    });
    // 仍有 pending 且未裁决时可再次调整门槛。
    await expect(
      h.service.requireCosign(user(1, "admin"), KEY, { requiredApprovers: 2 }),
    ).resolves.toMatchObject({ requiredApprovers: 2 });
    // 已有首票后不允许再改。
    await h.service.batchDecide(user(1, "alice"), {
      decision: "approve",
      items: [{ source: "agent_approval", id: KEY }],
    });
    await expect(
      h.service.requireCosign(user(1, "admin"), KEY, {
        requiredApprovers: 2,
      }),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_COSIGN_INVALID_STATE" });
  });

  it("四眼原则仍生效：会话创建人不可自批（含首票）", async () => {
    const h = makeCosignHarness({ selfDecision: true });
    const result = await h.service.batchDecide(user(1, "alice"), {
      decision: "approve",
      items: [{ source: "agent_approval", id: KEY }],
    });
    expect(result.results[0]).toMatchObject({
      ok: false,
      errorCode: "AGENT_APPROVAL_SELF_DENIED",
    });
    expect(h.decisions).toHaveLength(0);
    expect(
      cosignError("APPROVAL_COSIGN_NOT_FOUND", {
        approvalKey: KEY,
      }).getStatus(),
    ).toBe(404);
  });
});

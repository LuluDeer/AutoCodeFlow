import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import {
  AgentDurableApprovalsService,
  DURABLE_APPROVAL_CONSUME_AUDIT_ACTION,
  DURABLE_APPROVAL_GRANT_AUDIT_ACTION,
  DURABLE_APPROVAL_REVOKE_AUDIT_ACTION,
} from "../agent-durable-approvals.service";
import { buildDurableApprovalPattern } from "../durable-approval-pattern.util";
import type { AgentDurableApproval } from "../entities/agent-durable-approval.entity";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const TICKET_ID = "44444444-4444-4444-8444-444444444444";
const FP_A = "a".repeat(64);
const FP_B = "b".repeat(64);

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const NORMAL_USER: AuthUser = {
  id: 42,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const OTHER_USER: AuthUser = {
  id: 99,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

function makeRepoMock() {
  const qb = {
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
  };
  const repo = {
    create: jest.fn((data: Partial<AgentDurableApproval>) => ({
      id: TICKET_ID,
      createdAt: new Date("2026-12-26T18:00:00.000Z"),
      ...data,
    })),
    save: jest.fn(async (entity: AgentDurableApproval) => entity),
    findOne: jest.fn(),
    query: jest.fn(),
    createQueryBuilder: jest.fn(() => qb),
  };
  return {
    repo: repo as unknown as Repository<AgentDurableApproval>,
    raw: repo,
    qb,
  };
}

describe("AgentDurableApprovalsService", () => {
  it("grants bounded durable approval ticket and writes grant audit", async () => {
    const { repo, raw } = makeRepoMock();
    const audit = {
      log: jest.fn().mockResolvedValue(undefined),
    } as unknown as AuditService;
    const svc = new AgentDurableApprovalsService(repo, null, null, null, audit);

    const view = await svc.grant(
      {
        scopeType: "employee",
        scopeId: EMPLOYEE_ID,
        toolName: "trigger_task",
        args: { taskId: SESSION_ID, env: "staging" },
        maxUses: 25,
        ttlSeconds: 3600,
        policyFingerprint: FP_A,
        reason: "批量触发预发任务",
      },
      ADMIN_USER,
    );

    expect(view.id).toBe(TICKET_ID);
    expect(view.scopeType).toBe("employee");
    expect(view.maxUses).toBe(25);
    expect(view.usedCount).toBe(0);
    expect(view.remainingUses).toBe(25);
    expect(view.status).toBe("active");
    expect(view.grantedBy).toBe(1);
    expect(view.policyFingerprint).toBe(FP_A);
    expect(raw.save).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: DURABLE_APPROVAL_GRANT_AUDIT_ACTION,
        userId: 1,
        resourceId: TICKET_ID,
      }),
    );
  });

  it("enforces max TTL (24h), maxUses (100), dangerous cross-session block, and shell-escape rejection", async () => {
    const { repo } = makeRepoMock();
    const svc = new AgentDurableApprovalsService(repo);

    await expect(
      svc.grant(
        {
          scopeType: "session",
          scopeId: SESSION_ID,
          toolName: "trigger_task",
          ttlSeconds: 24 * 60 * 60 + 1,
        },
        ADMIN_USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      svc.grant(
        {
          scopeType: "session",
          scopeId: SESSION_ID,
          toolName: "trigger_task",
          maxUses: 101,
        },
        ADMIN_USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // dangerous + approvalRequired tool (delete_application): rejected at ALL scopes
    await expect(
      svc.grant(
        {
          scopeType: "employee",
          scopeId: EMPLOYEE_ID,
          toolName: "delete_application",
          args: { id: PROJECT_ID },
        },
        ADMIN_USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      svc.grant(
        {
          scopeType: "session",
          scopeId: SESSION_ID,
          toolName: "delete_application",
          args: { id: PROJECT_ID },
        },
        ADMIN_USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // dangerous tool without per-tool approvalRequired (delete_mutex_group):
    // cross-session rejected, session scope allowed
    await expect(
      svc.grant(
        {
          scopeType: "employee",
          scopeId: EMPLOYEE_ID,
          toolName: "delete_mutex_group",
          args: { id: PROJECT_ID },
        },
        ADMIN_USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    const sessionDangerous = await svc.grant(
      {
        scopeType: "session",
        scopeId: SESSION_ID,
        toolName: "delete_mutex_group",
        args: { id: PROJECT_ID },
      },
      ADMIN_USER,
    );
    expect(sessionDangerous.scopeType).toBe("session");

    // shell metacharacter rejected
    await expect(
      svc.grant(
        {
          scopeType: "session",
          scopeId: SESSION_ID,
          toolName: "trigger_task",
          args: { cmd: "echo ok | sh" },
        },
        ADMIN_USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("atomically consumes matching ticket via conditional UPDATE and logs audit; blocks subagent cross-session", async () => {
    const { repo, raw } = makeRepoMock();
    const audit = {
      log: jest.fn().mockResolvedValue(undefined),
    } as unknown as AuditService;
    const svc = new AgentDurableApprovalsService(repo, null, null, null, audit);

    const pattern = buildDurableApprovalPattern("trigger_task", {
      env: "staging",
    });
    expect(pattern.ok).toBe(true);
    if (!pattern.ok) return;

    // 1. Subagent only queries session scope, never employee/project scope
    raw.query.mockResolvedValueOnce([[], 0]);
    const subagentRes = await svc.tryConsumeMatch({
      sessionId: SESSION_ID,
      employeeId: EMPLOYEE_ID,
      projectId: PROJECT_ID,
      toolName: "trigger_task",
      args: { env: "staging" },
      policyFingerprint: FP_A,
      isSubagent: true,
    });
    expect(subagentRes.matched).toBe(false);
    expect(subagentRes.deniedReason).toBe("subagent_cross_session_blocked");
    expect(raw.query).toHaveBeenCalledTimes(1);
    expect(raw.query.mock.calls[0][1][0]).toBe("session");

    // 2. Non-subagent falls through session -> employee and atomically claims row
    raw.query.mockResolvedValueOnce([[], 0]); // session miss
    raw.query.mockResolvedValueOnce([
      [
        {
          id: TICKET_ID,
          scope_type: "employee",
          scope_id: EMPLOYEE_ID,
          tool_name: "trigger_task",
          pattern_digest: pattern.patternDigest,
          pattern_preview: pattern.patternPreview,
          policy_fingerprint: FP_A,
          max_uses: 20,
          used_count: 1,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          granted_by: 1,
          revoked_at: null,
          revoked_by: null,
          reason: null,
          created_at: new Date().toISOString(),
        },
      ],
      1,
    ]);

    const res = await svc.tryConsumeMatch({
      sessionId: SESSION_ID,
      employeeId: EMPLOYEE_ID,
      projectId: PROJECT_ID,
      toolName: "trigger_task",
      args: { env: "staging" },
      policyFingerprint: FP_A,
      isSubagent: false,
    });

    expect(res.matched).toBe(true);
    expect(res.approval?.usedCount).toBe(1);
    expect(res.approval?.remainingUses).toBe(19);
    const secondSql = raw.query.mock.calls[2][0] as string;
    expect(secondSql).toContain('SET "used_count" = target."used_count" + 1');
    expect(secondSql).toContain('target."used_count" < target."max_uses"');
    expect(secondSql).toContain('target."revoked_at" IS NULL');
    expect(secondSql).toContain('target."expires_at" > NOW()');
    expect(raw.query.mock.calls[2][1]).toEqual([
      "employee",
      EMPLOYEE_ID,
      "trigger_task",
      pattern.patternDigest,
      FP_A,
    ]);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: DURABLE_APPROVAL_CONSUME_AUDIT_ACTION,
        resourceId: TICKET_ID,
      }),
    );

    // 3. Policy fingerprint drift passes FP_B to SQL -> miss
    raw.query.mockResolvedValue([[], 0]);
    const driftRes = await svc.tryConsumeMatch({
      sessionId: SESSION_ID,
      employeeId: EMPLOYEE_ID,
      toolName: "trigger_task",
      args: { env: "staging" },
      policyFingerprint: FP_B,
    });
    expect(driftRes.matched).toBe(false);
    expect(driftRes.deniedReason).toBe("no_active_match");
  });

  it("enforces owner/ADMIN authorization on grant, list, and revoke", async () => {
    const { repo, raw, qb } = makeRepoMock();
    const sessions = {
      findById: jest.fn().mockResolvedValue({
        id: SESSION_ID,
        createdBy: "user:alice",
        assignedToUserId: null,
      }),
    } as unknown as AgentSessionService;
    const audit = {
      log: jest.fn().mockResolvedValue(undefined),
    } as unknown as AuditService;
    const svc = new AgentDurableApprovalsService(
      repo,
      null,
      sessions,
      null,
      audit,
    );

    // Non-owner cannot grant session ticket
    await expect(
      svc.grant(
        { scopeType: "session", scopeId: SESSION_ID, toolName: "trigger_task" },
        OTHER_USER,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Session owner CAN grant session ticket
    const granted = await svc.grant(
      { scopeType: "session", scopeId: SESSION_ID, toolName: "trigger_task" },
      NORMAL_USER,
    );
    expect(granted.grantedBy).toBe(42);

    // Non-ADMIN list narrows strictly to actor.id
    await svc.list({}, OTHER_USER);
    expect(qb.andWhere).toHaveBeenCalledWith("a.grantedBy = :actorId", {
      actorId: OTHER_USER.id,
    });

    // Non-owner cannot revoke alice's ticket
    raw.findOne.mockResolvedValueOnce({
      id: TICKET_ID,
      scopeType: "session",
      scopeId: SESSION_ID,
      toolName: "trigger_task",
      patternDigest: FP_A,
      patternPreview: "trigger_task()",
      policyFingerprint: null,
      maxUses: 20,
      usedCount: 0,
      expiresAt: new Date(Date.now() + 3600_000),
      grantedBy: NORMAL_USER.id,
      revokedAt: null,
      revokedBy: null,
      reason: null,
      createdAt: new Date(),
    });
    await expect(svc.revoke(TICKET_ID, OTHER_USER)).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    // Missing ticket throws 404
    raw.findOne.mockResolvedValueOnce(null);
    await expect(svc.revoke(TICKET_ID, ADMIN_USER)).rejects.toBeInstanceOf(
      NotFoundException,
    );

    // Owner revokes ticket and writes audit
    raw.findOne.mockResolvedValueOnce({
      id: TICKET_ID,
      scopeType: "session",
      scopeId: SESSION_ID,
      toolName: "trigger_task",
      patternDigest: FP_A,
      patternPreview: "trigger_task()",
      policyFingerprint: null,
      maxUses: 20,
      usedCount: 2,
      expiresAt: new Date(Date.now() + 3600_000),
      grantedBy: NORMAL_USER.id,
      revokedAt: null,
      revokedBy: null,
      reason: null,
      createdAt: new Date(),
    });
    raw.query.mockResolvedValueOnce([
      [
        {
          id: TICKET_ID,
          scope_type: "session",
          scope_id: SESSION_ID,
          tool_name: "trigger_task",
          pattern_digest: FP_A,
          pattern_preview: "trigger_task()",
          policy_fingerprint: null,
          max_uses: 20,
          used_count: 2,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          granted_by: NORMAL_USER.id,
          revoked_at: new Date().toISOString(),
          revoked_by: NORMAL_USER.id,
          reason: "done",
          created_at: new Date().toISOString(),
        },
      ],
      1,
    ]);
    const revoked = await svc.revoke(TICKET_ID, NORMAL_USER, "done");
    expect(revoked.revoked).toBe(true);
    expect(revoked.alreadyRevoked).toBe(false);
    expect(revoked.approval.status).toBe("revoked");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: DURABLE_APPROVAL_REVOKE_AUDIT_ACTION,
        resourceId: TICKET_ID,
      }),
    );
  });

  it("blocks approvalRequired, effectBound=persisted, excluded tools, unknown cross-session downgrade, four-eyes self-grant, and pending cosign bypass", async () => {
    const { repo, raw } = makeRepoMock();
    const sessions = {
      findById: jest.fn().mockResolvedValue({
        id: SESSION_ID,
        createdBy: "user:alice",
        assignedToUserId: null,
      }),
    } as unknown as AgentSessionService;
    const dataSource = {
      query: jest.fn().mockResolvedValue([]),
    };
    const config = {
      get: jest.fn((key: string) =>
        key === "agent.policy.blockSelfApproval" ? true : undefined,
      ),
    };
    const svc = new AgentDurableApprovalsService(
      repo,
      dataSource as never,
      sessions,
      null,
      null,
      config as never,
    );

    // 1. approvalRequired / effectBound=persisted / excluded tools blocked in BOTH grant() and tryConsumeMatch()
    for (const blockedTool of [
      "sop_publish",
      "update_task",
      "create_task_from_template",
      "delete_application",
      "sop_draft",
      "remember",
      "dispatch_to_my_node",
    ]) {
      await expect(
        svc.grant(
          { scopeType: "session", scopeId: SESSION_ID, toolName: blockedTool },
          ADMIN_USER,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      const consumeRes = await svc.tryConsumeMatch({
        sessionId: SESSION_ID,
        toolName: blockedTool,
        policyFingerprint: FP_A,
      });
      expect(consumeRes.matched).toBe(false);
      expect(consumeRes.deniedReason).toBe("ineligible_tool");
    }

    // 2. Unknown / MCP tool cannot be downgraded via caller-supplied dto.toolTier to cross-session
    await expect(
      svc.grant(
        {
          scopeType: "employee",
          scopeId: EMPLOYEE_ID,
          toolName: "mcp_custom_write",
          toolTier: "write",
        },
        ADMIN_USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Unknown tool is session-only in tryConsumeMatch() (never queries employee/project scopes)
    raw.query.mockResolvedValueOnce([[], 0]);
    const unknownRes = await svc.tryConsumeMatch({
      sessionId: SESSION_ID,
      employeeId: EMPLOYEE_ID,
      projectId: PROJECT_ID,
      toolName: "mcp_custom_write",
      toolTier: "write",
      policyFingerprint: FP_A,
    });
    expect(unknownRes.matched).toBe(false);
    expect(raw.query).toHaveBeenCalledTimes(1);
    expect(raw.query.mock.calls[0][1][0]).toBe("session");

    // 3. Four-eyes (blockSelfApproval=true): session creator alice CANNOT self-grant session ticket
    await expect(
      svc.grant(
        { scopeType: "session", scopeId: SESSION_ID, toolName: "trigger_task" },
        NORMAL_USER,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Second reviewer (ADMIN, not creator) CAN grant session ticket when no cosign is pending
    const secondEyes = await svc.grant(
      { scopeType: "session", scopeId: SESSION_ID, toolName: "trigger_task" },
      ADMIN_USER,
    );
    expect(secondEyes.grantedBy).toBe(ADMIN_USER.id);

    // 4. Pending cosign (requiredApprovers >= 2) blocks BOTH grant() and tryConsumeMatch()
    dataSource.query.mockResolvedValueOnce([{ "?column?": 1 }]);
    await expect(
      svc.grant(
        { scopeType: "session", scopeId: SESSION_ID, toolName: "trigger_task" },
        ADMIN_USER,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    dataSource.query.mockResolvedValueOnce([{ "?column?": 1 }]);
    const cosignConsume = await svc.tryConsumeMatch({
      sessionId: SESSION_ID,
      employeeId: EMPLOYEE_ID,
      toolName: "trigger_task",
      policyFingerprint: FP_A,
    });
    expect(cosignConsume.matched).toBe(false);
    expect(cosignConsume.deniedReason).toBe("cosign_required");
  });
});

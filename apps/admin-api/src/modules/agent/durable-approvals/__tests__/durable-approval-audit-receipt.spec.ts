import type { Repository } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import {
  AgentDurableApprovalsService,
  DURABLE_APPROVAL_GRANT_AUDIT_ACTION,
} from "../agent-durable-approvals.service";
import type { AgentDurableApproval } from "../entities/agent-durable-approval.entity";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE_ID = "22222222-2222-4222-8222-222222222222";
const TICKET_ID = "44444444-4444-4444-8444-444444444444";
const FP_A = "a".repeat(64);

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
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
  };
}

function grantDto() {
  return {
    scopeType: "employee" as const,
    scopeId: EMPLOYEE_ID,
    toolName: "trigger_task",
    args: { taskId: SESSION_ID, env: "staging" },
    maxUses: 25,
    ttlSeconds: 3600,
    policyFingerprint: FP_A,
    reason: "批量触发预发任务",
  };
}

describe("AgentDurableApprovalsService 前置审计收据（R16 治理要点 3）", () => {
  it("前置审计失败 → failed_pre 阻断签发：抛错且 0 次 save", async () => {
    const { repo, raw } = makeRepoMock();
    const audit = {
      log: jest.fn().mockRejectedValue(new Error("audit down")),
    } as unknown as AuditService;
    const svc = new AgentDurableApprovalsService(repo, null, null, null, audit);
    const warn = jest
      .spyOn((svc as unknown as { logger: { warn: jest.Mock } }).logger, "warn")
      .mockImplementation(() => undefined);

    await expect(svc.grant(grantDto(), ADMIN_USER)).rejects.toThrow(
      "持久化审批审计收据写入失败",
    );
    expect(raw.save).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("Durable approval audit receipt failed"),
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("failed_pre"));
    warn.mockRestore();
  });

  it("前置审计成功 → recorded 后才 save，审计对象含 grant action 与预分配 id", async () => {
    const { repo, raw } = makeRepoMock();
    const audit = {
      log: jest.fn().mockResolvedValue(undefined),
    } as unknown as AuditService;
    const svc = new AgentDurableApprovalsService(repo, null, null, null, audit);

    const view = await svc.grant(grantDto(), ADMIN_USER);
    expect(view.id).toBe(TICKET_ID);
    expect(raw.save).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: DURABLE_APPROVAL_GRANT_AUDIT_ACTION,
        userId: 1,
        resourceId: TICKET_ID,
      }),
    );
    // 先审计后落库：audit.log 的调用顺序早于 save
    const auditOrder = (audit.log as jest.Mock).mock.invocationCallOrder[0];
    const saveOrder = raw.save.mock.invocationCallOrder[0];
    expect(auditOrder).toBeLessThan(saveOrder);
  });

  it("审计未装配（@Optional）保持既有旁路：仍可签发", async () => {
    const { repo, raw } = makeRepoMock();
    const svc = new AgentDurableApprovalsService(repo);
    const view = await svc.grant(grantDto(), ADMIN_USER);
    expect(view.id).toBe(TICKET_ID);
    expect(raw.save).toHaveBeenCalledTimes(1);
  });
});

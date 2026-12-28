/**
 * Wave 41（r77 B-1/B-3）· 会话只读交接、归属读写分离与查询谓词单测（内存替身）。
 */
import type { ModuleRef } from "@nestjs/core";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../../audit/audit.service";
import type { UserNotificationService } from "../../../user-notification/user-notification.service";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentController } from "../../agent.controller";
import type { AgentSession } from "../../entities/agent-session.entity";
import {
  buildSessionVisibilityPredicate,
  resolveSessionQueryAssigneeId,
} from "../../session-query/session-query.util";
import { buildSessionSearchSql } from "../../session-query/session-query.sql";
import {
  AGENT_SESSION_ASSIGNED_NOTIFICATION_KIND,
  AgentSessionAssignCollaborator,
} from "../agent-session-assign.collaborator";
import {
  assertAgentSessionAccess,
  assertAgentSessionOperate,
  canAccessAgentSession,
  canOperateAgentSession,
} from "../agent-session-ownership";

const SID = "11111111-1111-4111-8111-111111111111";

const OWNER = {
  id: 11,
  username: "alice",
  email: "alice@example.test",
  role: UserRole.USER,
  isActive: true,
} as AuthUser;

const ASSIGNEE = {
  id: 22,
  username: "bob",
  email: "bob@example.test",
  role: UserRole.USER,
  isActive: true,
} as AuthUser;

const STRANGER = {
  id: 33,
  username: "carol",
  email: "carol@example.test",
  role: UserRole.USER,
  isActive: true,
} as AuthUser;

const ADMIN = {
  id: 1,
  username: "admin",
  email: "admin@example.test",
  role: UserRole.ADMIN,
  isActive: true,
} as AuthUser;

describe("Wave 41 B-1 · 会话归属读写分离（agent-session-ownership）", () => {
  const session = {
    id: SID,
    createdBy: "user:alice",
    assignedToUserId: 22,
  };

  it("读面放行 ADMIN / 原发起人 / 交接接收人（兼容字符串 id），拒绝无关用户与 null", () => {
    expect(canAccessAgentSession(ADMIN, session)).toBe(true);
    expect(canAccessAgentSession(OWNER, session)).toBe(true);
    expect(canAccessAgentSession(ASSIGNEE, session)).toBe(true);
    expect(
      canAccessAgentSession(ASSIGNEE, {
        createdBy: "user:alice",
        assignedToUserId: "22",
      }),
    ).toBe(true);
    expect(canAccessAgentSession(STRANGER, session)).toBe(false);
    expect(canAccessAgentSession(null, session)).toBe(false);
  });

  it("写/steer 面仅放行 ADMIN 与原发起人，交接接收人不可操控（同形 404）", () => {
    expect(canOperateAgentSession(ADMIN, session)).toBe(true);
    expect(canOperateAgentSession(OWNER, session)).toBe(true);
    expect(canOperateAgentSession(ASSIGNEE, session)).toBe(false);
    expect(canAccessAgentSession(ASSIGNEE, session, { mode: "write" })).toBe(
      false,
    );
    expect(() => assertAgentSessionOperate(ASSIGNEE, session)).toThrow(
      expect.objectContaining({ errorCode: "AGENT_SESSION_NOT_FOUND" }),
    );
    expect(() =>
      assertAgentSessionAccess(ASSIGNEE, session, { mode: "write" }),
    ).toThrow(
      expect.objectContaining({ errorCode: "AGENT_SESSION_NOT_FOUND" }),
    );
  });

  it("AgentController：交接接收人可读 detail，但 steer/grant/deny 均被拒 404 且零副作用", async () => {
    const row = {
      id: SID,
      status: "waiting_input",
      createdBy: "user:alice",
      assignedToUserId: 22,
      totalSteps: 1,
    };
    const sessions = {
      requireById: jest.fn(async () => row),
      listSteps: jest.fn(async () => []),
      listToolCalls: jest.fn(async () => []),
      findChildren: jest.fn(async () => []),
    };
    const approvals = { decide: jest.fn(), findByKey: jest.fn() };
    const steerInbox = { park: jest.fn() };
    const ctl = new AgentController(
      sessions as never,
      {} as never,
      approvals as never,
      { add: jest.fn() } as never,
      null as never,
      ...Array(12).fill(null),
      steerInbox as never,
    );

    await expect(ctl.detail(SID, ASSIGNEE)).resolves.toMatchObject({
      session: { id: SID, assignedToUserId: 22 },
    });
    await expect(
      ctl.steer(SID, { content: "插嘴" }, ASSIGNEE),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    await expect(
      ctl.grantApproval(SID, "apr-1", ASSIGNEE, undefined),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    expect(steerInbox.park).not.toHaveBeenCalled();
    expect(approvals.decide).not.toHaveBeenCalled();
  });
});

describe("Wave 41 B-1 · session-query 可见性谓词", () => {
  it("非 ADMIN 谓词同时包含 createdBy 与 assignedToUserId；ADMIN 为 null", () => {
    expect(resolveSessionQueryAssigneeId(ADMIN)).toBeNull();
    expect(resolveSessionQueryAssigneeId(null)).toBeNull();
    expect(resolveSessionQueryAssigneeId(ASSIGNEE)).toBe(22);

    const pred = buildSessionVisibilityPredicate(["bob", "user:bob"], 22, 2);
    expect(pred.clause).toBe(
      '(s."createdBy" = ANY($2::text[]) OR s."assignedToUserId" = $3)',
    );
    expect(pred.params).toEqual([["bob", "user:bob"], 22]);

    const built = buildSessionSearchSql(
      { pattern: "%交接%", ownerTokens: ["user:bob"], assigneeUserId: 22 },
      10,
    );
    expect(built.sql).toContain(
      '(s."createdBy" = ANY($2::text[]) OR s."assignedToUserId" = $3)',
    );
    expect(built.params).toEqual(["%交接%", ["user:bob"], 22, 11]);
  });
});

function makeAssignHarness(options?: {
  session?: Partial<AgentSession> | null;
  usersById?: Record<
    number,
    { id: number; username: string; isActive: boolean }
  >;
  affected?: number;
  auditFail?: boolean;
  notifyFail?: boolean;
}) {
  const sessionRow =
    options?.session === null
      ? null
      : ({
          id: SID,
          kind: "chat",
          title: "排查线上告警",
          createdBy: "user:alice",
          assignedToUserId: null,
          ...options?.session,
        } as AgentSession);

  const execute = jest.fn(async () => ({
    affected: options?.affected ?? 1,
  }));
  const qb = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    execute,
  };
  const sessions = {
    findOne: jest.fn(async () => sessionRow),
    createQueryBuilder: jest.fn(() => qb),
  };
  const audit = {
    log: jest.fn(async () => {
      if (options?.auditFail) throw new Error("audit db down");
    }),
  };
  const notifications = {
    create: jest.fn(async () => {
      if (options?.notifyFail) throw new Error("notify down");
    }),
  };
  const usersById = options?.usersById ?? {
    22: { id: 22, username: "bob", isActive: true },
    99: { id: 99, username: "offboarded", isActive: false },
  };
  const usersService = {
    findByIdOrNull: jest.fn(async (id: number) => usersById[id] ?? null),
  };
  const moduleRef = {
    get: jest.fn(() => usersService),
  };

  const collaborator = new AgentSessionAssignCollaborator(
    sessions as unknown as Repository<AgentSession>,
    audit as unknown as AuditService,
    notifications as unknown as UserNotificationService,
    moduleRef as unknown as ModuleRef,
  );
  return {
    collaborator,
    sessions,
    qb,
    execute,
    audit,
    notifications,
    usersService,
  };
}

describe("Wave 41 B-1/B-3 · AgentSessionAssignCollaborator", () => {
  it("原发起人交接给已启用同事：条件写落库 + 审计 + 站内通知", async () => {
    const h = makeAssignHarness();
    const res = await h.collaborator.assign(
      SID,
      { assignedToUserId: 22 },
      OWNER,
    );
    expect(res).toEqual({
      id: SID,
      assignedToUserId: 22,
      previousAssignedToUserId: null,
    });
    expect(h.qb.set).toHaveBeenCalledWith({ assignedToUserId: 22 });
    expect(h.qb.andWhere).toHaveBeenCalledWith(
      '"assignedToUserId" IS NOT DISTINCT FROM :prev',
      { prev: null },
    );
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "agent.session.assign",
        resource: "agent_session",
        resourceId: SID,
        userId: OWNER.id,
        username: OWNER.username,
      }),
    );
    expect(h.notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 22,
        kind: AGENT_SESSION_ASSIGNED_NOTIFICATION_KIND,
      }),
    );
  });

  it("B-3：禁止交接给已停用/离职账号，零写库、零审计、零通知", async () => {
    const h = makeAssignHarness();
    await expect(
      h.collaborator.assign(SID, { assignedToUserId: 99 }, ADMIN),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
    expect(h.notifications.create).not.toHaveBeenCalled();
  });

  it("目标用户不存在 → 404 USER_ID_NOT_FOUND", async () => {
    const h = makeAssignHarness();
    await expect(
      h.collaborator.assign(SID, { assignedToUserId: 404 }, ADMIN),
    ).rejects.toMatchObject({ errorCode: "USER_ID_NOT_FOUND" });
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("当前交接接收人与无关用户不可改派会话（同形 404）", async () => {
    const h = makeAssignHarness({ session: { assignedToUserId: 22 } });
    await expect(
      h.collaborator.assign(SID, { assignedToUserId: 33 }, ASSIGNEE),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    await expect(
      h.collaborator.assign(SID, { assignedToUserId: null }, STRANGER),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("传 null 清空交接：落库 + 记审计，不发站内通知", async () => {
    const h = makeAssignHarness({ session: { assignedToUserId: 22 } });
    const res = await h.collaborator.assign(
      SID,
      { assignedToUserId: null },
      OWNER,
    );
    expect(res).toEqual({
      id: SID,
      assignedToUserId: null,
      previousAssignedToUserId: 22,
    });
    expect(h.qb.set).toHaveBeenCalledWith({ assignedToUserId: null });
    expect(h.audit.log).toHaveBeenCalledTimes(1);
    expect(h.notifications.create).not.toHaveBeenCalled();
  });

  it("旁路 fail-open：审计与通知均失败时交接仍然成功返回", async () => {
    const h = makeAssignHarness({ auditFail: true, notifyFail: true });
    const res = await h.collaborator.assign(
      SID,
      { assignedToUserId: 22 },
      ADMIN,
    );
    expect(res.assignedToUserId).toBe(22);
    expect(h.execute).toHaveBeenCalledTimes(1);
  });
});

/**
 * 切片 C · 普通 USER 本人会话放行（单测级 + 内存替身）。
 *
 * 钉住四件事：
 *  ① 归属口径与 approvals/pending 同源（createdBy 的 user:<id> /
 *     user:<username> / 裸值三形，employee-desk 建单为 user:<id>）；
 *  ② USER 本人 detail/grant/deny/steer 放行，他人同形 404 且零副作用；
 *  ③ ADMIN 行为不变（他人会话照常可达）；
 *  ④ interaction 三端点（stream/messages/cancel）方法级放行 USER 并把
 *     viewer 透传给 service 做归属校验；列表/导出仍 ADMIN-only。
 */
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { AgentController } from "../agent.controller";
import { AgentInteractionController } from "../agent-interaction.controller";
import {
  assertAgentSessionAccess,
  canAccessAgentSession,
} from "../runtime/agent-session-ownership";

const SID = "11111111-1111-4111-8111-111111111111";
const OWNER = {
  id: 11,
  username: "u1",
  email: "u1@example.test",
  role: UserRole.USER,
  isActive: true,
} as AuthUser;
const OTHER = { ...OWNER, id: 22, username: "u2" } as AuthUser;
const ADMIN = {
  ...OWNER,
  id: 1,
  username: "admin",
  role: UserRole.ADMIN,
} as AuthUser;

describe("切片 C · 会话归属口径", () => {
  it.each(["user:11", "user:u1", "11", "u1"])(
    "createdBy=%s 归属本人",
    (createdBy) => {
      expect(canAccessAgentSession(OWNER, { createdBy })).toBe(true);
      expect(canAccessAgentSession(OTHER, { createdBy })).toBe(false);
    },
  );

  it("ADMIN 全量；createdBy 为空时 USER 不可达；null 主体拒绝", () => {
    expect(canAccessAgentSession(ADMIN, { createdBy: "user:11" })).toBe(true);
    expect(canAccessAgentSession(OWNER, { createdBy: null })).toBe(false);
    expect(canAccessAgentSession(null, { createdBy: "user:11" })).toBe(false);
    expect(() =>
      assertAgentSessionAccess(OTHER, { id: SID, createdBy: "user:11" }),
    ).toThrow(
      expect.objectContaining({ errorCode: "AGENT_SESSION_NOT_FOUND" }),
    );
  });
});

function controllerHarness(createdBy = "user:11") {
  const session = {
    id: SID,
    status: "waiting_input",
    createdBy,
    totalSteps: 1,
  };
  const approvals = {
    findByKey: jest.fn(async () => ({
      approvalKey: "apr-1",
      sessionId: SID,
      toolName: "update_task",
      status: "pending",
    })),
    decide: jest.fn(async () => ({
      approvalKey: "apr-1",
      status: "granted",
      decidedBy: "u1",
      decidedAt: new Date(),
      toolName: "update_task",
    })),
    hasPendingForSession: jest.fn(async () => true),
  };
  const sessions = {
    requireById: jest.fn(async () => session),
    findById: jest.fn(async () => session),
    listSteps: jest.fn(async () => []),
    listToolCalls: jest.fn(async () => []),
    findChildren: jest.fn(async () => []),
    settleToolCallByApprovalId: jest.fn(async () => 0),
  };
  const steerInbox = {
    park: jest.fn(async () => ({ intent: { id: "i1" }, wake: false })),
  };
  // 定位参数装配：sessions/budget/approvals/queue/config + 12 个 @Optional
  // 占位后 steerInbox 落在既有位置（与 inbox-viewer.spec 同款拼法）。
  const ctl = new AgentController(
    sessions as never,
    {} as never,
    approvals as never,
    { add: jest.fn(async () => undefined) } as never,
    null as never,
    ...Array(12).fill(null),
    steerInbox as never,
  );
  return { ctl, approvals, sessions, steerInbox };
}

describe("切片 C · AgentController 本人会话放行", () => {
  it("USER 本人 detail 放行；他人同形 404 且不读步骤", async () => {
    const h = controllerHarness();
    await expect(h.ctl.detail(SID, OWNER)).resolves.toMatchObject({
      session: { id: SID },
    });
    const h2 = controllerHarness();
    await expect(h2.ctl.detail(SID, OTHER)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    expect(h2.sessions.listSteps).not.toHaveBeenCalled();
  });

  it("USER 本人 grant 放行；他人 grant 404 且 decide 未被调用", async () => {
    const h = controllerHarness();
    await expect(
      h.ctl.grantApproval(SID, "apr-1", OWNER, undefined),
    ).resolves.toMatchObject({ ok: true });
    expect(h.approvals.decide).toHaveBeenCalledTimes(1);

    const h2 = controllerHarness();
    await expect(
      h2.ctl.grantApproval(SID, "apr-1", OTHER, undefined),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    expect(h2.approvals.decide).not.toHaveBeenCalled();
  });

  it("USER 他人 deny 404 且 decide 未被调用；ADMIN 他人会话照常处置", async () => {
    const h = controllerHarness();
    await expect(h.ctl.denyApproval(SID, "apr-1", OTHER)).rejects.toMatchObject(
      { errorCode: "AGENT_SESSION_NOT_FOUND" },
    );
    expect(h.approvals.decide).not.toHaveBeenCalled();

    const h2 = controllerHarness();
    await expect(
      h2.ctl.denyApproval(SID, "apr-1", ADMIN),
    ).resolves.toMatchObject({ ok: true });
  });

  it("USER 本人 steer 放行；他人 steer 404 且不入 inbox", async () => {
    const h = controllerHarness();
    await expect(
      h.ctl.steer(SID, { content: "继续" }, OWNER),
    ).resolves.toMatchObject({ ok: true });
    expect(h.steerInbox.park).toHaveBeenCalledTimes(1);

    const h2 = controllerHarness();
    await expect(
      h2.ctl.steer(SID, { content: "继续" }, OTHER),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    expect(h2.steerInbox.park).not.toHaveBeenCalled();
  });

  it("放行面元数据：detail/grant/deny/phrase/steer/export 为 ADMIN+USER，list 不放", () => {
    for (const handler of [
      AgentController.prototype.detail,
      AgentController.prototype.grantApproval,
      AgentController.prototype.denyApproval,
      AgentController.prototype.decideApprovalByPhrase,
      AgentController.prototype.steer,
      // dccd902d5c：exportSession 恢复归属校验（assertAgentSessionAccess）后
      // 放行给本人会话的 USER 读面；类级 ADMIN 与 list 的 ADMIN-only 不变。
      AgentController.prototype.exportSession,
    ]) {
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([
        UserRole.ADMIN,
        UserRole.USER,
      ]);
    }
    expect(
      Reflect.getMetadata(ROLES_KEY, AgentController.prototype.list),
    ).toBeUndefined();
  });
});

describe("切片 C · AgentInteractionController 放行与 viewer 透传", () => {
  it("stream/messages/cancel 方法级 ADMIN+USER，viewer 透传 service", async () => {
    const stream = {
      streamSession: jest.fn(async () => undefined),
      sendMessageAndResume: jest.fn(async () => ({ action: "enqueued" })),
      requestAbort: jest.fn(async () => ({ aborted: true })),
    };
    // W40-1：第二个依赖是时间线读面（本 spec 只查守卫元数据，不触达它）。
    const ctl = new AgentInteractionController(stream as never, {} as never);
    for (const handler of [
      AgentInteractionController.prototype.streamSession,
      AgentInteractionController.prototype.postMessage,
      AgentInteractionController.prototype.cancel,
    ]) {
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([
        UserRole.ADMIN,
        UserRole.USER,
      ]);
    }
    const req = { on: jest.fn() } as never;
    await ctl.streamSession(SID, {}, req, {} as never, OWNER);
    expect(stream.streamSession).toHaveBeenCalledWith(
      SID,
      expect.objectContaining({ viewer: OWNER }),
    );
    await ctl.postMessage(SID, { content: "hi" } as never, OWNER);
    expect(stream.sendMessageAndResume).toHaveBeenCalledWith(
      SID,
      expect.objectContaining({ viewer: OWNER }),
    );
    await ctl.cancel(SID, OWNER);
    expect(stream.requestAbort).toHaveBeenCalledWith(SID, "u1", OWNER);
  });
});

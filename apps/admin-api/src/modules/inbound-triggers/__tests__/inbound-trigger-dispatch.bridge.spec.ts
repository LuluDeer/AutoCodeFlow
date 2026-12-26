import type { ModuleRef } from "@nestjs/core";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AgentSession } from "../../agent/entities/agent-session.entity";
import { EmployeeDeskService } from "../../employee/employee-desk.service";
import { TaskService } from "../../task/task.service";
import { UserRole } from "../../users/entities/user.entity";
import { UsersService } from "../../users/users.service";
import type { InboundTriggerDispatchContext } from "../inbound-trigger.types";
import {
  InboundTriggerDispatchBridge,
  createInboundTriggerDispatchBridge,
} from "../inbound-trigger-dispatch.bridge";

const TRIGGER_ID = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE_A = "22222222-2222-4222-8222-222222222222";
const EMPLOYEE_B = "33333333-3333-4333-8333-333333333333";
const TASK_ID = "44444444-4444-4444-8444-444444444444";
const SESSION_ACTIVE = "55555555-5555-4555-8555-555555555555";
const SESSION_NEW = "66666666-6666-4666-8666-666666666666";
const DELIVERY_REC_ID = "77777777-7777-4777-8777-777777777777";
const EXEC_ID = "88888888-8888-4888-8888-888888888888";

function activeOwner(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 42,
    username: "ops-owner",
    email: "ops@example.com",
    role: UserRole.USER,
    isActive: true,
    ...overrides,
  };
}

function makeCtx(
  overrides: Partial<InboundTriggerDispatchContext> = {},
): InboundTriggerDispatchContext {
  return {
    triggerId: TRIGGER_ID,
    triggerName: "GitHub 生产告警路由",
    projectId: null,
    sourceType: "github",
    targetKind: "employee",
    targetId: EMPLOYEE_A,
    sessionStrategy: "reuse_active_steer",
    deliveryRecordId: DELIVERY_REC_ID,
    deliveryId: "gh-deliv-001",
    dedupKey: "repo:prod-api",
    activeSessionIdHint: SESSION_ACTIVE,
    renderedPrompt: "请排查 prod-api 最新部署告警",
    payloadSummary: { event: "push" },
    payload: { repository: { name: "prod-api" } },
    createdBy: 42,
    ...overrides,
  };
}

describe("InboundTriggerDispatchBridge", () => {
  describe("InboundTriggerDispatchPort — targetKind === 'employee'", () => {
    it("reuse_active_steer 且活跃会话命中同一员工时走 sendMessageAndResume(mode='steer') 复用", async () => {
      const findById = jest.fn(async () => ({
        id: SESSION_ACTIVE,
        status: "running",
        contextJson: { employeeId: EMPLOYEE_A },
      })) as unknown as (id: string) => Promise<AgentSession | null>;
      const sendMessageAndResume = jest.fn(async () => ({
        sessionId: SESSION_ACTIVE,
        status: "running" as const,
        stepSeq: 3,
        action: "steered" as const,
      }));
      const startSession = jest.fn();

      const bridge = createInboundTriggerDispatchBridge({
        sessions: { findById },
        eventStream: { sendMessageAndResume },
        employeeDesk: { startSession },
        resolveUser: async () => activeOwner(),
      });

      const result = await bridge.dispatch(makeCtx());

      expect(result).toEqual({
        sessionId: SESSION_ACTIVE,
        steered: true,
      });
      expect(sendMessageAndResume).toHaveBeenCalledWith(SESSION_ACTIVE, {
        content: "请排查 prod-api 最新部署告警",
        mode: "steer",
        actor: `trigger:${TRIGGER_ID}`,
        viewer: activeOwner(),
        clientMessageId: DELIVERY_REC_ID,
      });
      expect(startSession).not.toHaveBeenCalled();
    });

    it.each(["succeeded", "failed", "aborted", "budget_exceeded"] as const)(
      "reuse_active_steer 遇到终态会话（%s）时回退新建员工会话",
      async (terminalStatus) => {
        const findById = jest.fn(async () => ({
          id: SESSION_ACTIVE,
          status: terminalStatus,
          contextJson: { employeeId: EMPLOYEE_A },
        })) as unknown as (id: string) => Promise<AgentSession | null>;
        const sendMessageAndResume = jest.fn();
        const startSession = jest.fn(async () => ({
          sessionId: SESSION_NEW,
          threadId: "t-1",
          status: "pending",
          kind: "employee_chat",
          employee: { id: EMPLOYEE_A, name: "值守员", version: 1 },
        }));

        const bridge = createInboundTriggerDispatchBridge({
          sessions: { findById },
          eventStream: { sendMessageAndResume },
          employeeDesk: { startSession },
          resolveUser: async () => activeOwner(),
        });

        const result = await bridge.dispatch(makeCtx());

        expect(result).toEqual({
          sessionId: SESSION_NEW,
          steered: false,
        });
        expect(sendMessageAndResume).not.toHaveBeenCalled();
        expect(startSession).toHaveBeenCalledWith(
          EMPLOYEE_A,
          {
            prompt: "请排查 prod-api 最新部署告警",
            title: "[github] GitHub 生产告警路由",
          },
          activeOwner(),
        );
      },
    );

    it("sendMessageAndResume 并发返回 rejected_terminal 时自动回退新建会话", async () => {
      const findById = jest.fn(async () => ({
        id: SESSION_ACTIVE,
        status: "running",
        contextJson: { employeeId: EMPLOYEE_A },
      })) as unknown as (id: string) => Promise<AgentSession | null>;
      const sendMessageAndResume = jest.fn(async () => ({
        sessionId: SESSION_ACTIVE,
        status: "succeeded" as const,
        stepSeq: 0,
        action: "rejected_terminal" as const,
      }));
      const startSession = jest.fn(async () => ({
        sessionId: SESSION_NEW,
        threadId: "t-2",
        status: "pending",
        kind: "employee_chat",
        employee: { id: EMPLOYEE_A, name: "值守员", version: 1 },
      }));

      const bridge = createInboundTriggerDispatchBridge({
        sessions: { findById },
        eventStream: { sendMessageAndResume },
        employeeDesk: { startSession },
        resolveUser: async () => activeOwner(),
      });

      const result = await bridge.dispatch(makeCtx());

      expect(result).toEqual({ sessionId: SESSION_NEW, steered: false });
      expect(sendMessageAndResume).toHaveBeenCalledTimes(1);
      expect(startSession).toHaveBeenCalledTimes(1);
    });

    it("hint 会话归属其他员工时拒绝误 steer 并回退新建目标员工会话", async () => {
      const findById = jest.fn(async () => ({
        id: SESSION_ACTIVE,
        status: "running",
        contextJson: { employeeId: EMPLOYEE_B },
      })) as unknown as (id: string) => Promise<AgentSession | null>;
      const sendMessageAndResume = jest.fn();
      const startSession = jest.fn(async () => ({
        sessionId: SESSION_NEW,
        threadId: "t-3",
        status: "pending",
        kind: "employee_chat",
        employee: { id: EMPLOYEE_A, name: "值守员", version: 1 },
      }));

      const bridge = createInboundTriggerDispatchBridge({
        sessions: { findById },
        eventStream: { sendMessageAndResume },
        employeeDesk: { startSession },
        resolveUser: async () => activeOwner(),
      });

      const result = await bridge.dispatch(makeCtx({ targetId: EMPLOYEE_A }));

      expect(result).toEqual({ sessionId: SESSION_NEW, steered: false });
      expect(sendMessageAndResume).not.toHaveBeenCalled();
      expect(startSession).toHaveBeenCalledTimes(1);
    });

    it("sessionStrategy === 'isolated' 始终新建会话，不尝试 steer", async () => {
      const findById = jest.fn();
      const sendMessageAndResume = jest.fn();
      const startSession = jest.fn(async () => ({
        sessionId: SESSION_NEW,
        threadId: "t-4",
        status: "pending",
        kind: "employee_chat",
        employee: { id: EMPLOYEE_A, name: "值守员", version: 1 },
      }));

      const bridge = createInboundTriggerDispatchBridge({
        sessions: { findById },
        eventStream: { sendMessageAndResume },
        employeeDesk: { startSession },
        resolveUser: async () => activeOwner(),
      });

      const result = await bridge.dispatch(
        makeCtx({ sessionStrategy: "isolated" }),
      );

      expect(result).toEqual({ sessionId: SESSION_NEW, steered: false });
      expect(findById).not.toHaveBeenCalled();
      expect(sendMessageAndResume).not.toHaveBeenCalled();
      expect(startSession).toHaveBeenCalledTimes(1);
    });
  });

  describe("InboundTriggerDispatchPort — targetKind === 'task'", () => {
    it("按触发器归属用户触发 TaskService.trigger 并返回 executionId", async () => {
      const trigger = jest.fn(async () => ({
        id: EXEC_ID,
      })) as unknown as TaskService["trigger"];
      const bridge = createInboundTriggerDispatchBridge({
        taskService: { trigger },
        resolveUser: async () => activeOwner({ id: 7, role: UserRole.ADMIN }),
      });

      const result = await bridge.dispatch(
        makeCtx({
          targetKind: "task",
          targetId: TASK_ID,
          createdBy: 7,
          sourceType: "alertmanager",
          renderedPrompt: "清理磁盘空间",
        }),
      );

      expect(result).toEqual({
        sessionId: null,
        steered: false,
        executionId: EXEC_ID,
      });
      expect(trigger).toHaveBeenCalledWith(
        TASK_ID,
        {
          params: {
            inboundTriggerId: TRIGGER_ID,
            inboundSourceType: "alertmanager",
            inboundDeliveryId: "gh-deliv-001",
            inboundDedupKey: "repo:prod-api",
            prompt: "清理磁盘空间",
          },
        },
        { id: 7, role: UserRole.ADMIN },
        "webhook",
        {
          source: "webhook",
          actorType: "inbound_trigger",
          actorId: `inbound_trigger:${TRIGGER_ID}`,
          actorLabel: "GitHub 生产告警路由",
          principalId: 7,
          client: "alertmanager",
          correlationId: DELIVERY_REC_ID,
        },
      );
    });

    it("创建者用户被停用或不存在时 fail-closed 拒绝派发", async () => {
      const trigger = jest.fn();
      const bridge = createInboundTriggerDispatchBridge({
        taskService: { trigger: trigger as unknown as TaskService["trigger"] },
        resolveUser: async () => activeOwner({ isActive: false }),
      });

      await expect(
        bridge.dispatch(makeCtx({ targetKind: "task", targetId: TASK_ID })),
      ).rejects.toThrow("not found or inactive");
      expect(trigger).not.toHaveBeenCalled();
    });
  });

  describe("EmployeeChatDispatchPort — IM 双向对话派发", () => {
    it("首轮新建会话 + 次轮复用活跃会话 + 终态后自动轮换新会话", async () => {
      let currentStatus = "running";
      const findById = jest.fn(async () => ({
        id: SESSION_ACTIVE,
        status: currentStatus,
        contextJson: { employeeId: EMPLOYEE_A },
      })) as unknown as (id: string) => Promise<AgentSession | null>;
      const sendMessageAndResume = jest.fn(async () => ({
        sessionId: SESSION_ACTIVE,
        status: "running" as const,
        stepSeq: 2,
        action: "steered" as const,
      }));
      const startSession = jest
        .fn()
        .mockResolvedValueOnce({
          sessionId: SESSION_ACTIVE,
          threadId: "t-im-1",
          status: "pending",
          kind: "employee_chat",
          employee: { id: EMPLOYEE_A, name: "财务助手", version: 1 },
        })
        .mockResolvedValueOnce({
          sessionId: SESSION_NEW,
          threadId: "t-im-2",
          status: "pending",
          kind: "employee_chat",
          employee: { id: EMPLOYEE_A, name: "财务助手", version: 1 },
        });

      const bridge = createInboundTriggerDispatchBridge({
        sessions: { findById },
        eventStream: { sendMessageAndResume },
        employeeDesk: { startSession },
        resolveUser: async () => activeOwner(),
      });

      const turn1 = await bridge.dispatchInboundMessage({
        platform: "feishu",
        externalChatId: "oc_finance",
        externalThreadId: "om_1",
        employeeId: EMPLOYEE_A,
        userId: 42,
        message: "帮我生成本月对账单",
      });
      expect(turn1).toEqual({
        sessionId: SESSION_ACTIVE,
        reusedSession: false,
        status: "pending",
      });

      const turn2 = await bridge.dispatchInboundMessage({
        platform: "feishu",
        externalChatId: "oc_finance",
        externalThreadId: "om_1",
        employeeId: EMPLOYEE_A,
        userId: 42,
        message: "顺便补充异常明细",
        existingSessionId: SESSION_ACTIVE,
      });
      expect(turn2).toEqual({
        sessionId: SESSION_ACTIVE,
        reusedSession: true,
        status: "running",
      });
      expect(sendMessageAndResume).toHaveBeenCalledWith(SESSION_ACTIVE, {
        content: "顺便补充异常明细",
        mode: "followup",
        actor: "im:feishu:42",
        viewer: activeOwner(),
        clientMessageId: undefined,
      });

      // 旧会话进入终态后，自动新建会话
      currentStatus = "succeeded";
      const turn3 = await bridge.dispatchInboundMessage({
        platform: "feishu",
        externalChatId: "oc_finance",
        externalThreadId: "om_1",
        employeeId: EMPLOYEE_A,
        userId: 42,
        message: "开启新一轮汇总",
        existingSessionId: SESSION_ACTIVE,
      });
      expect(turn3).toEqual({
        sessionId: SESSION_NEW,
        reusedSession: false,
        status: "pending",
      });
      expect(startSession).toHaveBeenCalledTimes(2);
    });
  });

  describe("ModuleRef 惰性装配（AgentModule.onModuleInit 模式）", () => {
    it("通过 ModuleRef.get(..., { strict: false }) 解析 EmployeeDeskService / TaskService / UsersService", async () => {
      const startSession = jest.fn(async () => ({
        sessionId: SESSION_NEW,
        threadId: "t-lazy",
        status: "pending",
        kind: "employee_chat",
        employee: { id: EMPLOYEE_A, name: "值守员", version: 1 },
      }));
      const trigger = jest.fn(async () => ({ id: EXEC_ID }));
      const findByIdOrNull = jest.fn(async () => activeOwner());

      const registry = new Map<unknown, unknown>([
        [EmployeeDeskService, { startSession }],
        [TaskService, { trigger }],
        [UsersService, { findByIdOrNull }],
      ]);
      const moduleRef = {
        get: jest.fn((token: unknown) => registry.get(token) ?? null),
      } as unknown as Pick<ModuleRef, "get">;

      const bridge = InboundTriggerDispatchBridge.fromDeps({ moduleRef });

      const empRes = await bridge.dispatch(
        makeCtx({ sessionStrategy: "isolated" }),
      );
      expect(empRes).toEqual({ sessionId: SESSION_NEW, steered: false });

      const taskRes = await bridge.dispatch(
        makeCtx({ targetKind: "task", targetId: TASK_ID }),
      );
      expect(taskRes).toEqual({
        sessionId: null,
        steered: false,
        executionId: EXEC_ID,
      });
      expect(findByIdOrNull).toHaveBeenCalledWith(42);
    });
  });
});

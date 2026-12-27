// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1235 > 900、createHarness@L279 函数体 370 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import {
  type ArgumentsHost,
  BadRequestException,
  ConflictException,
  HttpStatus,
  NotFoundException,
} from "@nestjs/common";
import { PATH_METADATA } from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { HttpExceptionFilter } from "../../../../common/filters/http-exception.filter";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { AgentPlanError } from "../../../agent-plan/agent-plan.errors";
import type { AgentPlanCard } from "../../../agent-plan/entities/agent-plan-card.entity";
import type { PlanChecklistStep } from "../../../agent-plan/step-decisions/step-decisions.util";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentStep } from "../../entities/agent-step.entity";
import type { AgentMindMapEdge } from "../../mind-map/entities/agent-mind-map-edge.entity";
import type { AgentMindMapNode } from "../../mind-map/entities/agent-mind-map-node.entity";
import type {
  AgentMindMapService,
  MindMapGraph,
} from "../../mind-map/mind-map.service";
import {
  applyMindMapOps,
  MIND_MAP_GOAL_NODE_KEY,
  type MindMapState,
} from "../../mind-map/mind-map.util";
import type {
  AgentTeamTaskService,
  CreateTeamTaskInput,
  TeamTaskView,
} from "../../team-task/team-task.service";
import { PlanCrewMindMapController } from "../plan-crew-mindmap.controller";
import {
  MIND_MAP_OPERATOR_OPS_AUDIT_ACTION,
  PLAN_CREW_DISPATCH_AUDIT_ACTION,
  PlanCrewMindMapService,
  SESSION_EDIT_FORK_AUDIT_ACTION,
} from "../plan-crew-mindmap.service";
import {
  buildCrewDispatchPlan,
  clipForkedSessionTitle,
  clipTeamTaskSubject,
  estimateTokenCount,
  renderMindMapLiveFooter,
} from "../plan-crew-mindmap.util";

const OWNER_USER: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const HANDOVER_USER: AuthUser = {
  id: 202,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const OTHER_USER: AuthUser = {
  id: 303,
  username: "eve",
  email: "eve@example.com",
  role: UserRole.USER,
  isActive: true,
};

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const CARD_ID = "22222222-2222-4222-8222-222222222222";

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  const now = new Date("2026-12-27T04:00:00.000Z");
  return {
    id: SESSION_ID,
    createdBy: "user:alice",
    assignedToUserId: HANDOVER_USER.id,
    kind: "chat",
    status: "waiting_input",
    title: "排查生产数据库连接池耗尽",
    titleSource: "auto",
    titleGeneratedAt: now,
    titleMessageSeqs: [1],
    triggerSource: "user:101",
    parentSessionId: null,
    contextJson: {
      topic: "db-pool",
      planGrant: { cardId: CARD_ID, grantHash: "parent-only-hash" },
    },
    reviewKey: null,
    scopeJson: { projectId: "proj-1" },
    budgetJson: null,
    resultJson: null,
    summary: null,
    errorMessage: null,
    totalSteps: 4,
    totalTokensIn: 500,
    totalTokensOut: 300,
    totalToolCalls: 1,
    subagentTimeoutAt: null,
    startedAt: now,
    finishedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as AgentSession;
}

function makePlanCard(overrides: Partial<AgentPlanCard> = {}): AgentPlanCard {
  const now = new Date("2026-12-27T04:05:00.000Z");
  return {
    id: CARD_ID,
    sessionId: SESSION_ID,
    planDigest: "a".repeat(64),
    version: 2,
    status: "approved",
    baseMode: "chat",
    steps: [
      {
        id: "step-1",
        title: "修改认证中间件",
        detail: "检查 token 过期处理",
        status: "approved",
        requiredTools: ["read_file", "edit_file"],
        riskTier: "write",
      },
      {
        id: "step-2",
        title: "补充指标上报",
        detail: "输出连接池水位",
        status: "approved",
        requiredTools: ["read_file", "edit_file"],
        riskTier: "write",
      },
      {
        id: "step-3",
        title: "运行集成回归",
        detail: "验证改动通过",
        status: "approved",
        requiredTools: ["run_tests"],
        riskTier: "read",
      },
      {
        id: "step-4",
        title: "跳过的高危清理",
        detail: "不做生产删表",
        status: "skipped",
        requiredTools: ["drop_table"],
        riskTier: "high_risk",
      },
    ] as unknown as AgentPlanCard["steps"],
    resources: ["apps/admin-api"],
    sideEffects: ["modify files"],
    allowedScope: {
      tools: ["read_file", "edit_file", "run_tests", "drop_table"],
      pathPrefixes: ["apps/admin-api"],
    },
    approvedBy: "user:alice",
    approvedAt: now,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeSteps(): AgentStep[] {
  const now = new Date("2026-12-27T04:01:00.000Z");
  return [
    {
      id: "aaaa0001-0000-4000-8000-000000000001",
      sessionId: SESSION_ID,
      seq: 1,
      role: "user",
      content: "帮我查一下生产数据库为什么超时",
      reasoning: null,
      toolCallsJson: null,
      toolCallId: null,
      tokensIn: 0,
      tokensOut: 0,
      latencyMs: 0,
      provider: null,
      model: null,
      costMicroUsd: null,
      promptVersion: null,
      summary: null,
      clientMessageId: null,
      createdAt: now,
    },
    {
      id: "aaaa0002-0000-4000-8000-000000000002",
      sessionId: SESSION_ID,
      seq: 2,
      role: "assistant",
      content: "正在检查慢查询和连接池指标",
      reasoning: "check pool first",
      toolCallsJson: [{ id: "tc-1", name: "query_metrics" }],
      toolCallId: null,
      tokensIn: 200,
      tokensOut: 120,
      latencyMs: 320,
      provider: "openai",
      model: "gpt-4o",
      costMicroUsd: 100,
      promptVersion: "unversioned",
      summary: null,
      clientMessageId: null,
      createdAt: now,
    },
    {
      id: "aaaa0003-0000-4000-8000-000000000003",
      sessionId: SESSION_ID,
      seq: 3,
      role: "user",
      content: "把阈值调低再查一次",
      reasoning: null,
      toolCallsJson: null,
      toolCallId: null,
      tokensIn: 0,
      tokensOut: 0,
      latencyMs: 0,
      provider: null,
      model: null,
      costMicroUsd: null,
      promptVersion: null,
      summary: null,
      clientMessageId: null,
      createdAt: now,
    },
    {
      id: "aaaa0004-0000-4000-8000-000000000004",
      sessionId: SESSION_ID,
      seq: 4,
      role: "assistant",
      content: "已调整阈值为 100ms",
      reasoning: null,
      toolCallsJson: null,
      toolCallId: null,
      tokensIn: 180,
      tokensOut: 90,
      latencyMs: 210,
      provider: "openai",
      model: "gpt-4o",
      costMicroUsd: 80,
      promptVersion: "unversioned",
      summary: null,
      clientMessageId: null,
      createdAt: now,
    },
  ];
}

interface HarnessOptions {
  withTeamTasks?: boolean;
  withMindMapService?: boolean;
  withMindMapRepos?: boolean;
  mindMapThrows?: boolean;
  withSessionService?: boolean;
  card?: AgentPlanCard | null;
  session?: AgentSession | null;
  steps?: AgentStep[];
}

function createHarness(options: HarnessOptions = {}) {
  const sessions = new Map<string, AgentSession>();
  const stepsBySession = new Map<string, AgentStep[]>();
  const cards = new Map<string, AgentPlanCard>();
  const createdTeamTasks: Array<{
    input: CreateTeamTaskInput;
    view: TeamTaskView;
  }> = [];
  const auditLogs: Array<Record<string, unknown>> = [];

  const initialSession =
    options.session === undefined ? makeSession() : options.session;
  if (initialSession) {
    sessions.set(initialSession.id, { ...initialSession });
  }
  const initialCard =
    options.card === undefined ? makePlanCard() : options.card;
  if (initialCard) {
    cards.set(initialCard.id, { ...initialCard });
  }
  stepsBySession.set(
    SESSION_ID,
    (options.steps ?? makeSteps()).map((s) => ({ ...s })),
  );

  // In-memory Mind-Map storage
  let mindMapState: MindMapState = {
    goal: "定位连接池耗尽根因",
    nodes: [
      {
        nodeKey: "h1",
        title: "连接泄漏未归还",
        body: "异常路径未 release",
        kind: "hypothesis",
        status: "open",
        parentKey: null,
      },
      {
        nodeKey: "h2",
        title: "慢 SQL 占满连接",
        body: "订单聚合查询无索引",
        kind: "hypothesis",
        status: "verified",
        parentKey: null,
      },
      {
        nodeKey: "h3",
        title: "网络抖动误报",
        body: "监控无丢包",
        kind: "hypothesis",
        status: "refuted",
        parentKey: null,
      },
    ],
    edges: [{ fromKey: "h2", toKey: "h1", rel: "relates" }],
  };

  const cardsRepo = {
    findOne: jest.fn(
      async ({ where }: { where: { id: string } }) =>
        cards.get(where.id) ?? null,
    ),
  };

  const sessionsRepo = {
    findOne: jest.fn(
      async ({ where }: { where: { id: string } }) =>
        sessions.get(where.id) ?? null,
    ),
    find: jest.fn(async ({ where }: { where: { parentSessionId?: string } }) =>
      [...sessions.values()].filter(
        (s) =>
          where.parentSessionId === undefined ||
          s.parentSessionId === where.parentSessionId,
      ),
    ),
    create: jest.fn((data: Partial<AgentSession>) => ({
      id: data.id ?? randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    })),
    save: jest.fn(async (entity: AgentSession) => {
      sessions.set(entity.id, entity);
      return entity;
    }),
  };

  const stepsRepo = {
    find: jest.fn(async ({ where }: { where: { sessionId: string } }) =>
      [...(stepsBySession.get(where.sessionId) ?? [])].sort(
        (a, b) => a.seq - b.seq,
      ),
    ),
    create: jest.fn((data: Partial<AgentStep>) => ({
      id: data.id ?? randomUUID(),
      createdAt: new Date(),
      ...data,
    })),
    save: jest.fn(async (entities: AgentStep | AgentStep[]) => {
      const list = Array.isArray(entities) ? entities : [entities];
      for (const item of list) {
        const arr = stepsBySession.get(item.sessionId) ?? [];
        arr.push(item);
        stepsBySession.set(item.sessionId, arr);
      }
      return entities;
    }),
  };

  const mindMapNodesRepo =
    options.withMindMapRepos === false
      ? undefined
      : {
          find: jest.fn(async () => {
            if (options.mindMapThrows) {
              throw new Error("mind_map table unavailable");
            }
            const rows: AgentMindMapNode[] = mindMapState.nodes.map((n) => ({
              id: randomUUID(),
              sessionId: SESSION_ID,
              ...n,
              createdAt: new Date(),
              updatedAt: new Date(),
            }));
            if (mindMapState.goal !== null) {
              rows.push({
                id: randomUUID(),
                sessionId: SESSION_ID,
                nodeKey: MIND_MAP_GOAL_NODE_KEY,
                title: "目标",
                body: mindMapState.goal,
                kind: "goal",
                status: "open",
                parentKey: null,
                createdAt: new Date(),
                updatedAt: new Date(),
              });
            }
            return rows;
          }),
          upsert: jest.fn(async (rows: Array<Partial<AgentMindMapNode>>) => {
            const nextNodes = [...mindMapState.nodes];
            for (const row of rows) {
              if (row.nodeKey === MIND_MAP_GOAL_NODE_KEY) {
                mindMapState.goal = row.body ?? null;
                continue;
              }
              const idx = nextNodes.findIndex((n) => n.nodeKey === row.nodeKey);
              const mapped = {
                nodeKey: row.nodeKey!,
                title: row.title!,
                body: row.body ?? null,
                kind: row.kind ?? null,
                status: row.status ?? ("open" as const),
                parentKey: row.parentKey ?? null,
              };
              if (idx >= 0) nextNodes[idx] = mapped;
              else nextNodes.push(mapped);
            }
            mindMapState = { ...mindMapState, nodes: nextNodes };
          }),
        };

  const mindMapEdgesRepo =
    options.withMindMapRepos === false
      ? undefined
      : {
          find: jest.fn(
            async () =>
              mindMapState.edges.map((e) => ({
                id: randomUUID(),
                sessionId: SESSION_ID,
                ...e,
                createdAt: new Date(),
              })) as AgentMindMapEdge[],
          ),
          insert: jest.fn(async (edge: Partial<AgentMindMapEdge>) => {
            mindMapState = {
              ...mindMapState,
              edges: [
                ...mindMapState.edges,
                {
                  fromKey: edge.fromKey!,
                  toKey: edge.toKey!,
                  rel: edge.rel ?? "relates",
                },
              ],
            };
          }),
          delete: jest.fn(async () => undefined),
        };

  const teamTasks: Pick<AgentTeamTaskService, "create"> | undefined =
    options.withTeamTasks === false
      ? undefined
      : {
          create: jest.fn(async (input: CreateTeamTaskInput) => {
            const now = new Date();
            const view: TeamTaskView = {
              id: randomUUID(),
              rootSessionId: input.rootSessionId,
              subject: input.subject,
              description: input.description ?? null,
              status: "pending",
              ownerSessionId: null,
              blockedBy: [...(input.blockedBy ?? [])],
              writeScopes: [...(input.writeScopes ?? [])],
              revision: 1,
              createdBy: input.createdBy ?? null,
              createdAt: now,
              updatedAt: now,
              ready: (input.blockedBy ?? []).length === 0,
              writeScopeWarnings: [],
              warnings: [],
            };
            createdTeamTasks.push({ input, view });
            return view;
          }),
        };

  const mindMapService:
    Pick<AgentMindMapService, "getGraph" | "applyOps"> | undefined =
    options.withMindMapService === false
      ? undefined
      : {
          getGraph: jest.fn(async (): Promise<MindMapGraph> => {
            if (options.mindMapThrows) {
              throw new Error("mind-map db error");
            }
            return {
              goal: mindMapState.goal,
              nodes: mindMapState.nodes.map((n) => ({ ...n })),
              edges: mindMapState.edges.map((e) => ({ ...e })),
            };
          }),
          applyOps: jest.fn(
            async (_sid: string, ops: unknown): Promise<MindMapGraph> => {
              mindMapState = applyMindMapOps(mindMapState, ops);
              return {
                goal: mindMapState.goal,
                nodes: mindMapState.nodes.map((n) => ({ ...n })),
                edges: mindMapState.edges.map((e) => ({ ...e })),
              };
            },
          ),
        };

  const sessionService =
    options.withSessionService === false
      ? undefined
      : {
          create: jest.fn(
            async (input: {
              kind: AgentSession["kind"];
              title?: string | null;
              triggerSource: string;
              createdBy?: string | null;
              parentSessionId?: string | null;
              context?: Record<string, unknown> | null;
              scope?: Record<string, unknown> | null;
              budget?: AgentSession["budgetJson"];
            }) => {
              const now = new Date();
              const created = {
                id: randomUUID(),
                kind: input.kind,
                status: "pending",
                title: input.title ?? null,
                triggerSource: input.triggerSource,
                createdBy: input.createdBy ?? null,
                assignedToUserId: null,
                parentSessionId: input.parentSessionId ?? null,
                contextJson: input.context ?? null,
                scopeJson: input.scope ?? {},
                budgetJson: input.budget ?? null,
                totalSteps: 0,
                totalTokensIn: 0,
                totalTokensOut: 0,
                totalToolCalls: 0,
                createdAt: now,
                updatedAt: now,
              } as AgentSession;
              sessions.set(created.id, created);
              stepsBySession.set(created.id, []);
              return created;
            },
          ),
          appendStep: jest.fn(
            async (
              sid: string,
              input: {
                role: AgentStep["role"];
                content?: string | null;
                reasoning?: string | null;
                toolCallsJson?: unknown[] | null;
                toolCallId?: string | null;
                tokensIn?: number;
                tokensOut?: number;
                latencyMs?: number;
                provider?: string | null;
                model?: string | null;
                summary?: string | null;
              },
            ) => {
              const list = stepsBySession.get(sid) ?? [];
              const seq = list.length + 1;
              const step = {
                id: randomUUID(),
                sessionId: sid,
                seq,
                role: input.role,
                content: input.content ?? null,
                reasoning: input.reasoning ?? null,
                toolCallsJson: input.toolCallsJson ?? null,
                toolCallId: input.toolCallId ?? null,
                tokensIn: input.tokensIn ?? 0,
                tokensOut: input.tokensOut ?? 0,
                latencyMs: input.latencyMs ?? 0,
                provider: input.provider ?? null,
                model: input.model ?? null,
                summary: input.summary ?? null,
                clientMessageId: null,
                createdAt: new Date(),
                eventSeq: seq,
              } as AgentStep & { eventSeq: number | null };
              list.push(step);
              stepsBySession.set(sid, list);
              return step;
            },
          ),
          listSteps: jest.fn(async (sid: string) =>
            [...(stepsBySession.get(sid) ?? [])].sort((a, b) => a.seq - b.seq),
          ),
          findChildren: jest.fn(async (parentId: string) =>
            [...sessions.values()].filter(
              (s) => s.parentSessionId === parentId,
            ),
          ),
        };

  const audit = {
    log: jest.fn(async (payload: Record<string, unknown>) => {
      auditLogs.push(payload);
    }),
  };

  const service = new PlanCrewMindMapService(
    cardsRepo as never,
    sessionsRepo as never,
    stepsRepo as never,
    mindMapNodesRepo as never,
    mindMapEdgesRepo as never,
    teamTasks as never,
    mindMapService as never,
    sessionService as never,
    audit as never,
  );

  return {
    service,
    sessions,
    stepsBySession,
    createdTeamTasks,
    auditLogs,
    teamTasks,
    mindMapService,
    sessionService,
  };
}

describe("plan-crew-mindmap pure helpers", () => {
  const sampleSteps: PlanChecklistStep[] = [
    {
      id: "step-1",
      title: "API 路由层改造",
      detail: "新增接口",
      status: "approved",
      requiredTools: ["read_file", "edit_file"],
      riskTier: "write",
    },
    {
      id: "step-2",
      title: "前端面板联调",
      detail: "接入展示组件",
      status: "approved",
      requiredTools: ["read_file", "edit_file"],
      riskTier: "write",
    },
    {
      id: "step-3",
      title: "端到端验证",
      detail: "执行冒烟测试",
      status: "approved",
      requiredTools: ["run_tests"],
      riskTier: "read",
    },
    {
      id: "step-4",
      title: "跳过的高危操作",
      detail: "禁止执行",
      status: "skipped",
      requiredTools: ["drop_database"],
      riskTier: "high_risk",
    },
  ];

  it("buildCrewDispatchPlan 按 DAG 拓扑划分有序波次，跳过 skipped 并收窄单步工具白名单", () => {
    const plan = buildCrewDispatchPlan(
      sampleSteps,
      [
        {
          stepId: "step-1",
          assigneeEmployeeId: "emp-be",
          writeScopes: ["./apps/admin-api/src/"],
          allowedTools: ["read_file", "edit_file", "drop_database"], // 不得放宽
        },
        {
          stepId: "step-2",
          assigneeEmployeeId: "emp-fe",
          writeScopes: ["apps/admin-web/src"],
        },
        {
          stepId: "step-3",
          verifierEmployeeId: "emp-qa",
          dependsOnStepIds: ["step-1", "step-2"],
        },
      ],
      {
        baseAllowedTools: [
          "read_file",
          "edit_file",
          "run_tests",
          "drop_database",
        ],
      },
    );

    expect(plan.hasCollisions).toBe(false);
    expect(plan.skippedStepIds).toEqual(["step-4"]);
    expect(plan.tightenedAllowedTools).toEqual([
      "read_file",
      "edit_file",
      "run_tests",
    ]);
    expect(plan.waves.map((w) => w.stepIds)).toEqual([
      ["step-1", "step-2"],
      ["step-3"],
    ]);
    const s1 = plan.steps.find((s) => s.stepId === "step-1")!;
    expect(s1.writeScopes).toEqual(["apps/admin-api/src"]);
    expect(s1.allowedTools).toEqual(["read_file", "edit_file"]);
    const s3 = plan.steps.find((s) => s.stepId === "step-3")!;
    expect(s3.waveIndex).toBe(1);
    expect(s3.allowedTools).toEqual(["run_tests"]);
    expect(s3.verifierEmployeeId).toBe("emp-qa");
  });

  it("buildCrewDispatchPlan 检出循环依赖并抛 400 CREW_DEPENDENCY_CYCLE", () => {
    expect(() =>
      buildCrewDispatchPlan(sampleSteps, [
        { stepId: "step-1", dependsOnStepIds: ["step-3"] },
        { stepId: "step-2", dependsOnStepIds: ["step-1"] },
        { stepId: "step-3", dependsOnStepIds: ["step-2"] },
      ]),
    ).toThrow(BadRequestException);
  });

  it("buildCrewDispatchPlan 检出并发步骤写作用域重叠（含父子前缀），而串行依赖不误报冲突", () => {
    // 并发冲突：step-1 (apps/admin-api) 与 step-2 (apps/admin-api/src/auth) 无依赖关系
    const colliding = buildCrewDispatchPlan(sampleSteps, [
      { stepId: "step-1", writeScopes: ["apps/admin-api"] },
      { stepId: "step-2", writeScopes: ["apps/admin-api/src/auth"] },
    ]);
    expect(colliding.hasCollisions).toBe(true);
    expect(colliding.collisions).toHaveLength(1);
    expect(colliding.collisions[0]).toMatchObject({
      leftStepId: "step-1",
      rightStepId: "step-2",
      leftScope: "apps/admin-api",
      rightScope: "apps/admin-api/src/auth",
    });

    // 加上依赖边 step-2 -> step-1 后为串行执行，不构成并发冲突
    const sequential = buildCrewDispatchPlan(sampleSteps, [
      { stepId: "step-1", writeScopes: ["apps/admin-api"] },
      {
        stepId: "step-2",
        dependsOnStepIds: ["step-1"],
        writeScopes: ["apps/admin-api/src/auth"],
      },
    ]);
    expect(sequential.hasCollisions).toBe(false);
    expect(sequential.waves.map((w) => w.stepIds)).toEqual([
      ["step-1", "step-3"],
      ["step-2"],
    ]);
  });

  it("buildCrewDispatchPlan 拒绝跳过步骤指派、自依赖与路径穿越 writeScopes", () => {
    expect(() =>
      buildCrewDispatchPlan(sampleSteps, [{ stepId: "step-4" }]),
    ).toThrow(BadRequestException);
    expect(() =>
      buildCrewDispatchPlan(sampleSteps, [
        { stepId: "step-1", dependsOnStepIds: ["step-1"] },
      ]),
    ).toThrow(BadRequestException);
    expect(() =>
      buildCrewDispatchPlan(sampleSteps, [
        { stepId: "step-1", writeScopes: ["../etc/passwd"] },
      ]),
    ).toThrow(BadRequestException);
  });

  it("renderMindMapLiveFooter 生成标准调查注脚并严格受 maxTokens 约束且脱敏密钥", () => {
    const nodes = [
      {
        nodeKey: MIND_MAP_GOAL_NODE_KEY,
        title: "目标",
        status: "open" as const,
      },
      {
        nodeKey: "h1",
        title: "检查凭据 sk-live-secret1234567890abcdef",
        status: "open" as const,
      },
      {
        nodeKey: "h2",
        title: "确认慢查询",
        status: "verified" as const,
      },
      {
        nodeKey: "h3",
        title: "已定位索引缺失",
        status: "solved" as const,
      },
      {
        nodeKey: "h4",
        title: "排除网络丢包",
        status: "refuted" as const,
      },
    ];
    const footer = renderMindMapLiveFooter(
      nodes,
      [{ fromKey: "h2", toKey: "h3", rel: "explains" }],
      300,
    );

    expect(footer).toContain(
      "[Investigation Graph: 1 open, 1 verified, 1 solved, 1 refuted",
    );
    expect(footer).toContain("Open: h1(");
    expect(footer).not.toContain("sk-live-secret1234567890abcdef");
    expect(estimateTokenCount(footer)).toBeLessThanOrEqual(300);

    // 压力测试：80 个中英混合节点严格不超 300 tokens，也不超极小 40 token 预算
    const manyNodes = Array.from({ length: 80 }, (_, idx) => ({
      nodeKey: `hyp-${idx + 1}`,
      title: `调查假设分支 ${idx + 1}：排查上游队列积压与超时重试放大现象`,
      status: (["open", "verified", "solved", "refuted"] as const)[idx % 4],
    }));
    const bounded300 = renderMindMapLiveFooter(manyNodes, [], 300);
    expect(estimateTokenCount(bounded300)).toBeLessThanOrEqual(300);
    expect(
      bounded300.startsWith("[Investigation Graph: 20 open, 20 verified"),
    ).toBe(true);
    expect(bounded300.endsWith("]")).toBe(true);

    const bounded40 = renderMindMapLiveFooter(manyNodes, [], 40);
    expect(estimateTokenCount(bounded40)).toBeLessThanOrEqual(40);
  });

  it("clipForkedSessionTitle 与 clipTeamTaskSubject 严格执行长度上限并脱敏", () => {
    const longTitle = `${"超长标题".repeat(90)} Bearer secretTokenValue9876543210`;
    const clipped = clipForkedSessionTitle({
      parentTitle: longTitle,
      fallbackKind: "chat",
      editStepSeq: 7,
    });
    expect(clipped.length).toBeLessThanOrEqual(255);
    expect(clipped.endsWith(" · fork @7")).toBe(true);
    expect(clipped).not.toContain("secretTokenValue9876543210");

    const subject = clipTeamTaskSubject("step-1", "任务标题".repeat(80));
    expect(subject.length).toBeLessThanOrEqual(200);
  });
});

describe("PlanCrewMindMapService — dispatchCrew", () => {
  it("按波次实体化 AgentTeamTask、正确映射 blockedBy UUID 并写入 agent_plan.crew_dispatch 审计", async () => {
    const h = createHarness();
    const res = await h.service.dispatchCrew(
      CARD_ID,
      {
        confirmed: true,
        assignments: [
          {
            stepId: "step-1",
            assigneeEmployeeId: "emp-be",
            writeScopes: ["apps/admin-api/src/auth"],
          },
          {
            stepId: "step-2",
            assigneeEmployeeId: "emp-obs",
            writeScopes: ["apps/admin-api/src/metrics"],
          },
          {
            stepId: "step-3",
            verifierEmployeeId: "emp-qa",
            dependsOnStepIds: ["step-1", "step-2"],
          },
        ],
      },
      OWNER_USER,
    );

    expect(res.dryRun).toBe(false);
    expect(res.dispatched).toBe(true);
    expect(res.hasCollisions).toBe(false);
    expect(res.materializedCount).toBe(3);
    expect(res.waves.map((w) => w.stepIds)).toEqual([
      ["step-1", "step-2"],
      ["step-3"],
    ]);

    const t1 = res.materializedTasks.find((t) => t.stepId === "step-1")!;
    const t2 = res.materializedTasks.find((t) => t.stepId === "step-2")!;
    const t3 = res.materializedTasks.find((t) => t.stepId === "step-3")!;
    expect(t1.blockedBy).toEqual([]);
    expect(t2.blockedBy).toEqual([]);
    expect(t3.blockedBy).toEqual([t1.taskId, t2.taskId]);
    expect(t3.ready).toBe(false);

    expect(h.auditLogs).toHaveLength(1);
    expect(h.auditLogs[0]).toMatchObject({
      action: PLAN_CREW_DISPATCH_AUDIT_ACTION,
      resource: "agent_plan_card",
      resourceId: CARD_ID,
      username: "alice",
    });
  });

  it("并发写作用域冲突时非 dryRun 抛 409 且不建任务；dryRun 返回 200 预览且不落库不审计", async () => {
    const h = createHarness();
    const conflictingDto = {
      confirmed: true,
      assignments: [
        { stepId: "step-1", writeScopes: ["apps/admin-api/src"] },
        { stepId: "step-2", writeScopes: ["apps/admin-api/src/auth"] },
      ],
    };

    await expect(
      h.service.dispatchCrew(CARD_ID, conflictingDto, OWNER_USER),
    ).rejects.toThrow(ConflictException);
    expect(h.createdTeamTasks).toHaveLength(0);
    expect(h.auditLogs).toHaveLength(0);

    const preview = await h.service.dispatchCrew(
      CARD_ID,
      { ...conflictingDto, dryRun: true },
      OWNER_USER,
    );
    expect(preview.dryRun).toBe(true);
    expect(preview.dispatched).toBe(false);
    expect(preview.hasCollisions).toBe(true);
    expect(preview.collisions).toHaveLength(1);
    expect(preview.materializedCount).toBe(0);
    expect(h.createdTeamTasks).toHaveLength(0);
    expect(h.auditLogs).toHaveLength(0);
  });

  it("并发写作用域冲突 409 经全局 HttpExceptionFilter 序列化后保留 params.collisions 与 params.waves", async () => {
    const h = createHarness();
    const conflictingDto = {
      confirmed: true,
      assignments: [
        { stepId: "step-1", writeScopes: ["apps/admin-api/src"] },
        { stepId: "step-2", writeScopes: ["apps/admin-api/src/auth"] },
      ],
    };

    let caught: unknown;
    try {
      await h.service.dispatchCrew(CARD_ID, conflictingDto, OWNER_USER);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ConflictException);
    const rawResponse = (caught as ConflictException).getResponse() as Record<
      string,
      unknown
    >;
    expect(Array.isArray(rawResponse["collisions"])).toBe(true);
    expect(Array.isArray(rawResponse["waves"])).toBe(true);

    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => ({
          url: `/api/agent-plan/cards/${CARD_ID}/dispatch-crew`,
        }),
      }),
    } as unknown as ArgumentsHost;

    new HttpExceptionFilter().catch(caught, host);

    expect(status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(json).toHaveBeenCalledTimes(1);
    const serialized = json.mock.calls[0][0] as {
      code: number;
      errorCode: string | null;
      message: string;
      params: {
        collisions?: Array<{
          leftStepId: string;
          rightStepId: string;
          leftScope: string;
          rightScope: string;
          leftWaveIndex: number;
          rightWaveIndex: number;
        }>;
        waves?: Array<{ waveIndex: number; stepIds: string[] }>;
      } | null;
    };

    expect(serialized.code).toBe(HttpStatus.CONFLICT);
    expect(serialized.errorCode).toBe("CREW_WRITE_SCOPE_COLLISION");
    expect(serialized.message).toContain("1 处并发步骤写作用域冲突");
    expect(serialized.params).not.toBeNull();
    expect(serialized.params?.collisions).toEqual(rawResponse["collisions"]);
    expect(serialized.params?.collisions).toHaveLength(1);
    expect(serialized.params?.collisions?.[0]).toMatchObject({
      leftStepId: "step-1",
      rightStepId: "step-2",
      leftScope: "apps/admin-api/src",
      rightScope: "apps/admin-api/src/auth",
      leftWaveIndex: 0,
      rightWaveIndex: 0,
    });
    expect(serialized.params?.waves).toEqual(rawResponse["waves"]);
    expect(serialized.params?.waves?.length).toBeGreaterThan(0);
  });

  it("校验写归属（他人与交接接收人 404）、confirmed=true（400）与缺失 TeamTaskService 优雅降级", async () => {
    const h = createHarness({ withTeamTasks: false });

    await expect(
      h.service.dispatchCrew(CARD_ID, { confirmed: true }, OTHER_USER),
    ).rejects.toThrow(NotFoundException);
    await expect(
      h.service.dispatchCrew(CARD_ID, { confirmed: true }, HANDOVER_USER),
    ).rejects.toThrow(NotFoundException);
    await expect(
      h.service.dispatchCrew(CARD_ID, { confirmed: false }, OWNER_USER),
    ).rejects.toThrow(BadRequestException);

    // 缺少 AgentTeamTaskService 时优雅降级并返回计划波次与审计
    const degraded = await h.service.dispatchCrew(
      CARD_ID,
      { confirmed: true },
      ADMIN_USER,
    );
    expect(degraded.dispatched).toBe(false);
    expect(degraded.degradedReason).toBe("TEAM_TASK_SERVICE_UNAVAILABLE");
    expect(degraded.steps).toHaveLength(3);
    expect(h.auditLogs).toHaveLength(1);

    // 缺失计划卡返回 AgentPlanError 404
    const missingCard = createHarness({ card: null });
    await expect(
      missingCard.service.dispatchCrew(
        CARD_ID,
        { confirmed: true },
        ADMIN_USER,
      ),
    ).rejects.toThrow(AgentPlanError);
  });
});

describe("PlanCrewMindMapService — mind-map footer & operator ops", () => {
  it("getMindMapFooter 对发起人/交接接收人/ADMIN 放行，对他人 404，返回完整计数与有界注脚", async () => {
    const h = createHarness();
    const res = await h.service.getMindMapFooter(SESSION_ID, {}, HANDOVER_USER);

    expect(res.sessionId).toBe(SESSION_ID);
    expect(res.goal).toBe("定位连接池耗尽根因");
    expect(res.counts).toEqual({
      total: 3,
      open: 1,
      verified: 1,
      solved: 0,
      refuted: 1,
    });
    expect(res.liveFooterText).toContain(
      "[Investigation Graph: 1 open, 1 verified, 0 solved, 1 refuted",
    );
    expect(res.estimatedTokens).toBeLessThanOrEqual(300);

    await expect(
      h.service.getMindMapFooter(SESSION_ID, {}, OTHER_USER),
    ).rejects.toThrow(NotFoundException);
  });

  it("getMindMapFooter 底层存储故障时 fail-open 返回空图（仍坚守会话归属校验）", async () => {
    const h = createHarness({ mindMapThrows: true });
    const res = await h.service.getMindMapFooter(SESSION_ID, {}, OWNER_USER);

    expect(res.degraded).toBe(true);
    expect(res.nodes).toEqual([]);
    expect(res.edges).toEqual([]);
    expect(res.counts).toEqual({
      total: 0,
      open: 0,
      verified: 0,
      solved: 0,
      refuted: 0,
    });
    expect(res.liveFooterText).toBe(
      "[Investigation Graph: 0 open, 0 verified, 0 solved, 0 refuted]",
    );

    await expect(
      h.service.getMindMapFooter(SESSION_ID, {}, OTHER_USER),
    ).rejects.toThrow(NotFoundException);
  });

  it("applyOperatorMindMapOps 支持新增假设分支（自动生成 nodeKey）与更新节点状态并审计，交接接收人 404", async () => {
    const h = createHarness();

    // 交接接收人无写权限
    await expect(
      h.service.applyOperatorMindMapOps(
        SESSION_ID,
        { ops: [{ op: "update_status", nodeKey: "h1", status: "solved" }] },
        HANDOVER_USER,
      ),
    ).rejects.toThrow(NotFoundException);

    const updated = await h.service.applyOperatorMindMapOps(
      SESSION_ID,
      {
        ops: [
          {
            op: "add_node",
            title: "复核连接池配置 DB_PASSWORD=topsecretpass",
            kind: "hypothesis",
            parentKey: "h1",
          },
          { op: "update_status", nodeKey: "h1", status: "solved" },
        ],
      },
      OWNER_USER,
    );

    expect(updated.counts.total).toBe(4);
    expect(updated.counts.solved).toBe(1);
    const added = updated.nodes.find((n) => n.parentKey === "h1")!;
    expect(added.nodeKey).toMatch(/^hyp-[a-f0-9]{8}$/);
    expect(added.title).not.toContain("topsecretpass");
    expect(updated.liveFooterText).toContain("1 solved");
    expect(h.auditLogs[0]).toMatchObject({
      action: MIND_MAP_OPERATOR_OPS_AUDIT_ACTION,
      resource: "agent_session",
      resourceId: SESSION_ID,
    });
  });

  it("mind-map 在无 AgentMindMapService 时通过仓储兜底读写正常工作", async () => {
    const h = createHarness({ withMindMapService: false });
    const initial = await h.service.getMindMapFooter(
      SESSION_ID,
      {},
      OWNER_USER,
    );
    expect(initial.counts.total).toBe(3);

    const after = await h.service.applyOperatorMindMapOps(
      SESSION_ID,
      { ops: [{ op: "update_status", nodeKey: "h1", status: "refuted" }] },
      OWNER_USER,
    );
    expect(after.counts.refuted).toBe(2);
    expect(after.counts.open).toBe(0);
  });
});

describe("PlanCrewMindMapService — editForkSession", () => {
  it("拒绝非 user 步骤（400）、不存在步骤（400）、空内容（400）及无写权限用户（404）", async () => {
    const h = createHarness();

    await expect(
      h.service.editForkSession(
        SESSION_ID,
        { editStepSeq: 2, editedContent: "改写助手回复" },
        OWNER_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      h.service.editForkSession(
        SESSION_ID,
        { editStepSeq: 99, editedContent: "不存在的步骤" },
        OWNER_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      h.service.editForkSession(
        SESSION_ID,
        { editStepSeq: 3, editedContent: "   " },
        OWNER_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      h.service.editForkSession(
        SESSION_ID,
        { editStepSeq: 3, editedContent: "无权分支" },
        HANDOVER_USER,
      ),
    ).rejects.toThrow(NotFoundException);

    await expect(
      h.service.editForkSession(
        SESSION_ID,
        { editStepSeq: 3, editedContent: "他人分支" },
        OTHER_USER,
      ),
    ).rejects.toThrow(NotFoundException);
  });

  it("复制 seq < editStepSeq 步骤、写入 branchOrigin（递增 siblingIndex）、裁剪标题 ≤255、脱敏新用户消息并审计", async () => {
    const veryLongParentTitle = "长会话标题".repeat(70);
    const h = createHarness({
      session: makeSession({ title: veryLongParentTitle }),
    });

    const first = await h.service.editForkSession(
      SESSION_ID,
      {
        editStepSeq: 3,
        editedContent:
          "请改查慢查询并使用临时凭据 Authorization: Bearer secret-jwt-token-12345",
      },
      OWNER_USER,
    );

    expect(first.parentSessionId).toBe(SESSION_ID);
    expect(first.forkedAtStepSeq).toBe(3);
    expect(first.siblingIndex).toBe(1);
    expect(first.copiedStepsCount).toBe(2);
    expect(first.appendedStepSeq).toBe(3);
    expect(first.title.length).toBeLessThanOrEqual(255);
    expect(first.title.endsWith(" · fork @3")).toBe(true);
    expect(first.branchOrigin).toEqual({
      parentSessionId: SESSION_ID,
      forkedAtStepSeq: 3,
      siblingIndex: 1,
    });

    // 验证新会话 contextJson 写入 branchOrigin 且剥离父会话 planGrant
    const forkedSession = h.sessions.get(first.forkedSessionId)!;
    expect(forkedSession.parentSessionId).toBe(SESSION_ID);
    expect(forkedSession.contextJson?.branchOrigin).toEqual({
      parentSessionId: SESSION_ID,
      forkedAtStepSeq: 3,
      siblingIndex: 1,
    });
    expect(forkedSession.contextJson?.planGrant).toBeUndefined();

    // 验证复制步骤 + 新追加脱敏用户消息
    const forkedSteps = h.stepsBySession.get(first.forkedSessionId)!;
    expect(forkedSteps).toHaveLength(3);
    expect(forkedSteps[0].seq).toBe(1);
    expect(forkedSteps[1].seq).toBe(2);
    expect(forkedSteps[2].seq).toBe(3);
    expect(forkedSteps[2].role).toBe("user");
    expect(forkedSteps[2].content).not.toContain("secret-jwt-token-12345");
    expect(forkedSteps[2].content).toContain("请改查慢查询");

    // 验证原会话步骤零改动
    expect(h.stepsBySession.get(SESSION_ID)).toHaveLength(4);

    // 验证审计记录且不含用户原文
    expect(h.auditLogs).toHaveLength(1);
    expect(h.auditLogs[0]).toMatchObject({
      action: SESSION_EDIT_FORK_AUDIT_ACTION,
      resource: "agent_session",
      resourceId: first.forkedSessionId,
    });
    expect(JSON.stringify(h.auditLogs[0])).not.toContain("请改查慢查询");

    // 在同一步再次分叉时 siblingIndex 自动递增为 2
    const second = await h.service.editForkSession(
      SESSION_ID,
      { editStepSeq: 3, editedContent: "另一个排查方向" },
      ADMIN_USER,
    );
    expect(second.siblingIndex).toBe(2);
    expect(second.branchOrigin.siblingIndex).toBe(2);
  });

  it("在无 AgentSessionService 时通过仓储直写兜底同样完整复制并追加步骤", async () => {
    const h = createHarness({ withSessionService: false });
    const forked = await h.service.editForkSession(
      SESSION_ID,
      {
        editStepSeq: 1,
        editedContent: "重新表述首个问题",
        title: "首轮改写分支",
      },
      OWNER_USER,
    );

    expect(forked.copiedStepsCount).toBe(0);
    expect(forked.appendedStepSeq).toBe(1);
    expect(forked.title).toBe("首轮改写分支");
    const steps = h.stepsBySession.get(forked.forkedSessionId)!;
    expect(steps).toHaveLength(1);
    expect(steps[0].role).toBe("user");
    expect(steps[0].content).toBe("重新表述首个问题");
  });
});

describe("PlanCrewMindMapController — metadata & delegation", () => {
  it("声明 @Controller('agent/plan-crew') + @Roles(ADMIN, USER) 且无 @WriteGuard 冲突", () => {
    expect(Reflect.getMetadata(PATH_METADATA, PlanCrewMindMapController)).toBe(
      "agent/plan-crew",
    );
    expect(Reflect.getMetadata(ROLES_KEY, PlanCrewMindMapController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    for (const method of [
      "dispatchCrew",
      "getMindMapFooter",
      "applyMindMapOps",
      "editFork",
    ] as const) {
      expect(
        Reflect.getMetadata(
          WRITE_GUARD_KEY,
          PlanCrewMindMapController.prototype[method],
        ),
      ).toBeUndefined();
    }
  });
});

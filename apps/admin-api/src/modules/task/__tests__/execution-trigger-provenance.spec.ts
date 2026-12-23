import { Logger } from "@nestjs/common";
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import * as dotenv from "dotenv";
import { Client } from "pg";
import { UserRole } from "../../users/entities/user.entity";
import { AddExecutionTriggerProvenance1790000000230 } from "../../../migrations/1790000000230-AddExecutionTriggerProvenance";
import type {
  ApiKeyUser,
  AuthUser,
} from "../../../common/interfaces/auth-user.interface";
import { TaskController } from "../task.controller";
import { TaskService } from "../task.service";
import {
  TaskExecution,
  ExecutionStatus,
  type ExecutionTriggerContext,
} from "../entities/task-execution.entity";
import { Task, TaskStatus } from "../entities/task.entity";
import {
  EXECUTION_TRIGGER_MAX_CHAIN_DEPTH,
  assertExecutionTriggerChainDepth,
  buildAgentSessionTriggerContext,
  buildDependencyTriggerContext,
  buildScheduleTriggerContext,
  buildWebhookTriggerContext,
  prepareExecutionTriggerProvenance,
  resolveHttpTriggerContext,
  saveExecutionWithTriggerProvenance,
  toExecutionTriggerColumns,
} from "../execution-trigger.util";

// 与 task.service.spec 同款：闸门是共享 util，这里用桩把「闸门放行」钉死，
// 只验证 provenance 接线；闸门语义由 block-strategy-gate.spec 全量覆盖。
jest.mock("../block-strategy-gate", () => ({
  applyBlockStrategyGate: jest.fn().mockResolvedValue("proceed"),
  releaseExecutorSlotByAddress: jest.fn().mockResolvedValue(undefined),
  releaseExecutorSlotById: jest.fn().mockResolvedValue(undefined),
  releaseBroadcastSlotByAddress: jest.fn().mockResolvedValue(undefined),
}));

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";

const jwtUser: AuthUser = {
  id: 7,
  username: "u7",
  email: "u7@example.test",
  role: UserRole.ADMIN,
  isActive: true,
};

const apiKeyUser: ApiKeyUser = {
  type: "apiKey",
  userId: 42,
  keyPrefix: "acf_dead",
  apiKeyId: 7,
  scope: "trigger",
};

describe("ADR-048 S0-a: HTTP 触发来源推导", () => {
  it("JWT → human / user / principalId=user.id，client 取 X-ACF-Client，correlation 头透传", () => {
    const resolved = resolveHttpTriggerContext(jwtUser, {
      "x-acf-client": "cli",
      "x-acf-correlation-id": UUID_A,
    });

    expect(resolved.triggerTypeOverride).toBeUndefined();
    expect(resolved.triggerContext).toMatchObject({
      source: "human",
      actorType: "user",
      actorId: "7",
      actorLabel: "u7",
      principalId: 7,
      client: "cli",
      correlationId: UUID_A,
    });
  });

  it("JWT 无 X-ACF-Client → client=web；无 correlation 头 → 服务端生成 UUID", () => {
    const resolved = resolveHttpTriggerContext(jwtUser, {});
    expect(resolved.triggerContext.client).toBe("web");
    expect(resolved.triggerContext.correlationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it("API Key → agent / api_key / apiKeyId / principalId=key 属主；triggerTypeOverride=agent", () => {
    const resolved = resolveHttpTriggerContext(apiKeyUser, {});

    expect(resolved.triggerTypeOverride).toBe("agent");
    expect(resolved.triggerContext).toMatchObject({
      source: "agent",
      actorType: "api_key",
      actorId: "7",
      principalId: 42,
      apiKeyId: 7,
      client: "api",
    });
  });

  it("X-ACF-Correlation-Id 非法 UUID → 400 VALIDATION_FAILED", () => {
    try {
      resolveHttpTriggerContext(jwtUser, {
        "x-acf-correlation-id": "not-a-uuid",
      });
      throw new Error("expected resolveHttpTriggerContext to throw");
    } catch (error: unknown) {
      expect((error as { errorCode?: string }).errorCode).toBe(
        "VALIDATION_FAILED",
      );
      expect((error as { getStatus?: () => number }).getStatus?.()).toBe(400);
    }
  });
});

describe("ADR-048 S0-a: 非 HTTP 入口的上下文构造", () => {
  it("webhook → source=webhook、actorId=webhook:<taskId>、client=webhook", () => {
    const context = buildWebhookTriggerContext("task-1");
    expect(context).toMatchObject({
      source: "webhook",
      actorType: "system",
      actorId: "webhook:task-1",
      client: "webhook",
    });
    expect(context.correlationId).toBeTruthy();
  });

  it("scheduler → source=schedule、actorId=scheduler、client=internal", () => {
    const context = buildScheduleTriggerContext();
    expect(context).toMatchObject({
      source: "schedule",
      actorType: "system",
      actorId: "scheduler",
      client: "internal",
    });
    expect(context.correlationId).toBeTruthy();
  });

  it("dependency → parentExecutionId=父执行、correlationId 继承父", async () => {
    const execRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: "parent-exec",
        correlationId: UUID_A,
      }),
    };
    const context = await buildDependencyTriggerContext(
      execRepo as never,
      "parent-exec",
      jest.fn(),
    );

    expect(context).toMatchObject({
      source: "dependency",
      actorType: "system",
      actorId: "dependency:parent-exec",
      parentExecutionId: "parent-exec",
      correlationId: UUID_A,
      client: "internal",
    });
  });

  it("dependency 无父（或父行无 correlationId）→ 生成新 correlationId", async () => {
    const noParent = await buildDependencyTriggerContext(
      { findOne: jest.fn() } as never,
      undefined,
      jest.fn(),
    );
    expect(noParent.correlationId).toBeTruthy();
    expect(noParent.parentExecutionId).toBeNull();

    const legacyParent = await buildDependencyTriggerContext(
      {
        findOne: jest
          .fn()
          .mockResolvedValue({ id: "legacy", correlationId: null }),
      } as never,
      "legacy",
      jest.fn(),
    );
    expect(legacyParent.correlationId).toBeTruthy();
    expect(legacyParent.correlationId).not.toBeNull();
  });

  it("tool binder → source=agent、actorType=agent_session、actorId/agentSessionId=ctx.sessionId、principalId=ctx.actor.id", () => {
    const context = buildAgentSessionTriggerContext({
      sessionId: "session-1",
      actor: { id: 9 },
    });
    expect(context).toMatchObject({
      source: "agent",
      actorType: "agent_session",
      actorId: "session-1",
      agentSessionId: "session-1",
      principalId: 9,
      client: "internal",
    });
  });
});

describe("ADR-048 S0-a: 链深与失败姿态", () => {
  const chainRepo = () => {
    const parents: Record<string, string | null> = {
      p1: null,
      p2: "p1",
      p3: "p2",
      p4: "p3",
      p5: "p4",
    };
    return {
      findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
        const id = where.id;
        if (!(id in parents)) return null;
        return { id, parentExecutionId: parents[id] };
      }),
    };
  };

  it("恰好 5 层放行；第 6 层拒绝并返回 EXECUTION_TRIGGER_CHAIN_TOO_DEEP", async () => {
    // 新执行(A) + p4/p3/p2/p1 = 5 层 → 放行
    await expect(
      assertExecutionTriggerChainDepth(chainRepo() as never, "p4"),
    ).resolves.toBeUndefined();

    // 新执行 + p5/p4/p3/p2/p1 = 6 层 → 拒绝
    try {
      await assertExecutionTriggerChainDepth(chainRepo() as never, "p5");
      throw new Error("expected chain depth rejection");
    } catch (error: unknown) {
      expect((error as { errorCode?: string }).errorCode).toBe(
        "EXECUTION_TRIGGER_CHAIN_TOO_DEEP",
      );
      expect((error as { params?: Record<string, unknown> }).params).toEqual({
        maxDepth: EXECUTION_TRIGGER_MAX_CHAIN_DEPTH,
      });
    }
  });

  it("prepare：父链超深时拒绝，链深合法时四列完整", async () => {
    await expect(
      prepareExecutionTriggerProvenance(
        chainRepo() as never,
        {
          source: "dependency",
          actorType: "system",
          actorId: "dependency:p5",
          parentExecutionId: "p5",
        },
        jest.fn(),
      ),
    ).rejects.toMatchObject({
      errorCode: "EXECUTION_TRIGGER_CHAIN_TOO_DEEP",
    });

    const columns = await prepareExecutionTriggerProvenance(
      chainRepo() as never,
      {
        source: "dependency",
        actorType: "system",
        actorId: "dependency:p3",
        parentExecutionId: "p3",
        correlationId: UUID_B,
      },
      jest.fn(),
    );
    expect(columns).toEqual({
      triggerSource: "dependency",
      triggerContext: expect.objectContaining({
        source: "dependency",
        actorType: "system",
        actorId: "dependency:p3",
      }),
      correlationId: UUID_B,
      parentExecutionId: "p3",
      agentSessionId: null,
    });
  });

  it("ADR-055: agent 会话上下文 → agentSessionId 独立列落值；非 UUID 降 null", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const columns = toExecutionTriggerColumns(
      buildAgentSessionTriggerContext({ sessionId, actor: { id: 7 } }),
      jest.fn(),
    );
    expect(columns.agentSessionId).toBe(sessionId);
    expect(columns.triggerContext?.agentSessionId).toBe(sessionId);
    const dirty = toExecutionTriggerColumns(
      buildAgentSessionTriggerContext({ sessionId: "session-1" }),
      jest.fn(),
    );
    expect(dirty.agentSessionId).toBeNull();
  });

  it("trigger_context 构造失败 → warn + 回退 {source:'system', actorType:'system'}，不阻断", () => {
    const warn = jest.fn();
    const context = {
      source: "human",
      actorType: "user",
      actorId: "7",
      get actorLabel(): string {
        throw new Error("context boom");
      },
    } as unknown as ExecutionTriggerContext;

    const columns = toExecutionTriggerColumns(context, warn);

    expect(columns.triggerSource).toBe("system");
    expect(columns.triggerContext).toEqual({
      source: "system",
      actorType: "system",
    });
    expect(columns.correlationId).toBeTruthy();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("trigger_context"),
    );
  });

  it("执行行 save 因 trigger_context 失败 → 回退重试，执行主行仍落库", async () => {
    const warn = jest.fn();
    const manager = {
      create: jest.fn((_entity: unknown, data: Record<string, unknown>) => ({
        ...data,
        id: "exec-1",
      })),
      save: jest
        .fn()
        .mockRejectedValueOnce(new Error("jsonb write failed"))
        .mockImplementation(async (row: unknown) => row),
    };

    const row = await saveExecutionWithTriggerProvenance(
      manager as never,
      { taskId: "task-1", taskName: "t", status: ExecutionStatus.PENDING },
      {
        triggerSource: "human",
        triggerContext: {
          source: "human",
          actorType: "user",
          actorId: "7",
        },
        correlationId: UUID_A,
        parentExecutionId: null,
        agentSessionId: "11111111-1111-4111-8111-111111111111",
      },
      warn,
    );

    expect(manager.save).toHaveBeenCalledTimes(2);
    expect(row).toMatchObject({
      taskId: "task-1",
      triggerSource: "system",
      triggerContext: { source: "system", actorType: "system" },
      correlationId: UUID_A,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("写入失败"));
  });
});

/** 最小 TaskService 装配：只覆盖 trigger 主链所需的仓储/队列/事务桩。 */
function makeTaskService(options?: {
  task?: Partial<Task>;
  chainParentByExecution?: Record<string, string | null>;
  saveRejectsOnce?: boolean;
}) {
  const task = {
    id: "task-1",
    name: "task-one",
    params: {},
    maxRetry: 1,
    retryDelay: 0,
    currentVersion: "v1",
    status: TaskStatus.ACTIVE,
    ...(options?.task ?? {}),
  };
  const taskRepo = {
    findOne: jest.fn().mockResolvedValue(task),
  };
  const parents = options?.chainParentByExecution ?? {};
  const execRepo = {
    findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
      const id = where.id;
      if (!(id in parents)) return null;
      return { id, parentExecutionId: parents[id] };
    }),
  };
  const manager = {
    create: jest.fn((_entity: unknown, data: Record<string, unknown>) => ({
      ...data,
      id: "exec-1",
    })),
    save: options?.saveRejectsOnce
      ? jest
          .fn()
          .mockRejectedValueOnce(new Error("context write failed"))
          .mockImplementation(async (row: unknown) => row)
      : jest.fn(async (row: unknown) => row),
  };
  const dataSource = {
    transaction: jest.fn(async (fn: (m: unknown) => Promise<unknown>) =>
      fn(manager),
    ),
  };
  const taskQueue = { add: jest.fn().mockResolvedValue({}) };
  const configService = { get: jest.fn().mockReturnValue(undefined) };
  const secretsCrypto = {
    maskForResponse: (value: unknown) => value,
    decryptValue: (value: unknown) => value,
  };
  const service = new TaskService(
    taskRepo as never,
    execRepo as never,
    {} as never,
    {} as never,
    taskQueue as never,
    dataSource as never,
    {} as never,
    {} as never,
    {} as never,
    configService as never,
    {} as never,
    null,
    secretsCrypto as never,
    null,
    null,
    null,
    null,
    null,
  );
  return { service, taskRepo, execRepo, manager, taskQueue };
}

describe("ADR-048 S0-a: TaskService.trigger 持久化四列", () => {
  it("JWT 上下文 → triggerSource=human、trigger_context、correlationId、parentExecutionId 落执行行", async () => {
    const { service, manager } = makeTaskService();

    const result = await service.trigger("task-1", {}, jwtUser, undefined, {
      source: "human",
      actorType: "user",
      actorId: "7",
      actorLabel: "u7",
      principalId: 7,
      client: "web",
    });

    expect(manager.create).toHaveBeenCalledWith(
      TaskExecution,
      expect.objectContaining({
        triggerType: "manual",
        triggerSource: "human",
        triggerContext: expect.objectContaining({
          source: "human",
          actorType: "user",
          actorId: "7",
          actorLabel: "u7",
          principalId: 7,
          client: "web",
        }),
        correlationId: expect.any(String),
        parentExecutionId: null,
      }),
    );
    expect(result).toMatchObject({
      triggerSource: "human",
      correlationId: expect.any(String),
    });
  });

  it("API Key 上下文 + override=agent → triggerType='agent' 且 apiKeyId/principalId 落 trigger_context", async () => {
    const { service, manager } = makeTaskService();

    await service.trigger("task-1", {}, undefined, "agent", {
      source: "agent",
      actorType: "api_key",
      actorId: "7",
      principalId: 42,
      apiKeyId: 7,
      client: "api",
    });

    expect(manager.create).toHaveBeenCalledWith(
      TaskExecution,
      expect.objectContaining({
        triggerType: "agent",
        triggerSource: "agent",
        triggerContext: expect.objectContaining({
          actorType: "api_key",
          principalId: 42,
          apiKeyId: 7,
          client: "api",
        }),
      }),
    );
  });

  it("父链超深 → 拒绝且不创建执行行/不入队", async () => {
    const { service, manager, taskQueue } = makeTaskService({
      chainParentByExecution: {
        p1: null,
        p2: "p1",
        p3: "p2",
        p4: "p3",
        p5: "p4",
      },
    });

    await expect(
      service.trigger("task-1", {}, undefined, "dependency", {
        source: "dependency",
        actorType: "system",
        actorId: "dependency:p5",
        parentExecutionId: "p5",
      }),
    ).rejects.toMatchObject({
      errorCode: "EXECUTION_TRIGGER_CHAIN_TOO_DEEP",
    });
    expect(manager.create).not.toHaveBeenCalled();
    expect(taskQueue.add).not.toHaveBeenCalled();
  });

  it("trigger_context 写失败 → 回退 system 来源，执行行与入队都不受影响", async () => {
    const { service, manager, taskQueue } = makeTaskService({
      saveRejectsOnce: true,
    });
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);

    try {
      const result = await service.trigger("task-1", {}, undefined, "webhook", {
        source: "webhook",
        actorType: "system",
        actorId: "webhook:task-1",
        client: "webhook",
      });

      expect(manager.save).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({
        triggerSource: "system",
        triggerContext: { source: "system", actorType: "system" },
      });
      expect(taskQueue.add).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("ADR-048 S0-a: TaskController.trigger 接线", () => {
  const makeController = () => {
    const taskService = {
      trigger: jest.fn().mockResolvedValue({
        id: "exec-1",
        correlationId: UUID_A,
      }),
    };
    const controller = new TaskController(
      taskService as never,
      {} as never,
      { log: jest.fn().mockResolvedValue(undefined) } as never,
    );
    return { controller, taskService };
  };

  it("JWT 触发透传 human 上下文（client 头透传），响应回传 correlationId", async () => {
    const { controller, taskService } = makeController();
    const req = {
      ip: "10.0.0.1",
      headers: { "x-acf-client": "cli", "x-acf-correlation-id": UUID_A },
    };

    const result = await controller.trigger(
      "task-1",
      {} as never,
      jwtUser,
      req as never,
    );

    expect(taskService.trigger).toHaveBeenCalledWith(
      "task-1",
      {},
      jwtUser,
      undefined,
      expect.objectContaining({
        source: "human",
        actorType: "user",
        actorId: "7",
        client: "cli",
        correlationId: UUID_A,
      }),
    );
    expect(result).toMatchObject({ correlationId: UUID_A });
  });

  it("API Key 触发透传 agent 上下文与 triggerTypeOverride='agent'", async () => {
    const { controller, taskService } = makeController();
    const req = { ip: "10.0.0.1", headers: {} };

    await controller.trigger("task-1", {} as never, apiKeyUser, req as never);

    expect(taskService.trigger).toHaveBeenCalledWith(
      "task-1",
      {},
      apiKeyUser,
      "agent",
      expect.objectContaining({
        source: "agent",
        actorType: "api_key",
        apiKeyId: 7,
        principalId: 42,
        client: "api",
      }),
    );
  });

  it("X-ACF-Correlation-Id 非法 → 400 且不调用 service", async () => {
    const { controller, taskService } = makeController();
    const req = {
      ip: "10.0.0.1",
      headers: { "x-acf-correlation-id": "bad" },
    };

    await expect(
      controller.trigger("task-1", {} as never, jwtUser, req as never),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(taskService.trigger).not.toHaveBeenCalled();
  });
});

/**
 * 真 PG 进程内集成（gated by DB_HOST，与 config.advisory-lock.real-pg.spec 同款）：
 * 在独立 schema 里建同构 `task_executions` 表 → 真跑迁移 1790000000230 →
 * 五类来源各落一行 → 反查四列与三个索引。不依赖 public schema，结束 DROP
 * SCHEMA CASCADE。无 DB_HOST 的普通 `npm test` 自动 skip。
 */
function readRootEnv(): Record<string, string> {
  try {
    const file = path.resolve(__dirname, "../../../../../../.env");
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}

const FILE_ENV = readRootEnv();
const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;
const PG_SCHEMA = `s0a_prov_${randomUUID().replace(/-/g, "").slice(0, 10)}`;

describeWithPg("ADR-048 S0-a: 真 PG（迁移 + 五类来源行）", () => {
  jest.setTimeout(30_000);
  let client: Client;

  beforeAll(async () => {
    client = new Client({
      host:
        process.env.DB_HOST === "postgres" ||
        process.env.DB_HOST === "localhost"
          ? "127.0.0.1"
          : (process.env.DB_HOST ?? FILE_ENV.DB_HOST ?? "127.0.0.1"),
      port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
      user: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
      password:
        process.env.DB_PASSWORD &&
        process.env.DB_PASSWORD !== "test-db-password"
          ? process.env.DB_PASSWORD
          : (FILE_ENV.DB_PASSWORD ?? process.env.DB_PASSWORD ?? ""),
      database: process.env.DB_DATABASE ?? "autoflow_test",
      connectionTimeoutMillis: 3000,
    });
    await client.connect();
    await client.query(`CREATE SCHEMA "${PG_SCHEMA}"`);
    await client.query(`SET search_path TO "${PG_SCHEMA}"`);
    await client.query(`
      CREATE TABLE "task_executions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "taskId" uuid NOT NULL,
        "taskName" varchar NOT NULL,
        "status" varchar NOT NULL DEFAULT 'pending',
        "triggerType" varchar NULL
      )
    `);
  });

  afterAll(async () => {
    if (!client) return;
    try {
      await client.query(`DROP SCHEMA IF EXISTS "${PG_SCHEMA}" CASCADE`);
    } finally {
      await client.end();
    }
  });

  it("迁移 up 落四列三索引；五类来源各一行，字段与继承关系正确", async () => {
    const migration = new AddExecutionTriggerProvenance1790000000230();
    const runner = { query: (sql: string) => client.query(sql) };
    await migration.up(runner as never);

    const columns = await client.query(
      `SELECT column_name, data_type, is_nullable
         FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'task_executions'
          AND column_name IN ('trigger_source','trigger_context','correlation_id','parent_execution_id')
        ORDER BY column_name`,
      [PG_SCHEMA],
    );
    expect(columns.rows).toEqual([
      { column_name: "correlation_id", data_type: "uuid", is_nullable: "YES" },
      {
        column_name: "parent_execution_id",
        data_type: "uuid",
        is_nullable: "YES",
      },
      {
        column_name: "trigger_context",
        data_type: "jsonb",
        is_nullable: "YES",
      },
      {
        column_name: "trigger_source",
        data_type: "character varying",
        is_nullable: "YES",
      },
    ]);

    const indexes = await client.query(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = $1
          AND indexname IN ('idx_task_executions_trigger_source','idx_task_executions_correlation_id','idx_task_executions_parent_execution_id')
        ORDER BY indexname`,
      [PG_SCHEMA],
    );
    expect(indexes.rows.map((row) => row.indexname)).toEqual([
      "idx_task_executions_correlation_id",
      "idx_task_executions_parent_execution_id",
      "idx_task_executions_trigger_source",
    ]);

    const taskId = randomUUID();
    const insert = async (input: {
      triggerType: string;
      triggerSource: string;
      triggerContext: unknown;
      correlationId: string;
      parentExecutionId: string | null;
    }) => {
      const result = await client.query(
        `INSERT INTO "task_executions"
           ("taskId","taskName","status","triggerType","trigger_source","trigger_context","correlation_id","parent_execution_id")
         VALUES ($1,$2,'pending',$3,$4,$5::jsonb,$6,$7)
         RETURNING "id"`,
        [
          taskId,
          "provenance-task",
          input.triggerType,
          input.triggerSource,
          JSON.stringify(input.triggerContext),
          input.correlationId,
          input.parentExecutionId,
        ],
      );
      return result.rows[0].id as string;
    };

    const human = toExecutionTriggerColumns(
      resolveHttpTriggerContext(jwtUser, {
        "x-acf-correlation-id": UUID_A,
      }).triggerContext,
      jest.fn(),
    );
    const humanId = await insert({
      triggerType: "manual",
      triggerSource: human.triggerSource ?? "human",
      triggerContext: human.triggerContext,
      correlationId: human.correlationId ?? UUID_A,
      parentExecutionId: null,
    });

    const agent = toExecutionTriggerColumns(
      resolveHttpTriggerContext(apiKeyUser, {}).triggerContext,
      jest.fn(),
    );
    await insert({
      triggerType: "agent",
      triggerSource: agent.triggerSource ?? "agent",
      triggerContext: agent.triggerContext,
      correlationId: agent.correlationId ?? UUID_B,
      parentExecutionId: null,
    });

    for (const [triggerType, context] of [
      ["webhook", buildWebhookTriggerContext("task-webhook")],
      ["cron", buildScheduleTriggerContext()],
    ] as const) {
      const columns = toExecutionTriggerColumns(context, jest.fn());
      await insert({
        triggerType,
        triggerSource: columns.triggerSource ?? context.source,
        triggerContext: columns.triggerContext,
        correlationId: columns.correlationId ?? randomUUID(),
        parentExecutionId: null,
      });
    }

    const depRepo = {
      findOne: async ({ where }: { where: { id: string } }) => {
        const row = await client.query(
          `SELECT "id", "correlation_id" AS "correlationId"
             FROM "task_executions" WHERE "id" = $1`,
          [where.id],
        );
        return row.rows[0] ?? null;
      },
    };
    const dependency = await buildDependencyTriggerContext(
      depRepo as never,
      humanId,
      jest.fn(),
    );
    expect(dependency.correlationId).toBe(UUID_A);
    const dependencyColumns = toExecutionTriggerColumns(dependency, jest.fn());
    await insert({
      triggerType: "dependency",
      triggerSource: dependencyColumns.triggerSource ?? "dependency",
      triggerContext: dependencyColumns.triggerContext,
      correlationId: dependencyColumns.correlationId ?? UUID_A,
      parentExecutionId: humanId,
    });

    const rows = await client.query(
      `SELECT "trigger_source" AS "triggerSource",
              "trigger_context" AS "triggerContext",
              "correlation_id" AS "correlationId",
              "parent_execution_id" AS "parentExecutionId"
         FROM "task_executions"
        ORDER BY "trigger_source"`,
    );
    expect(rows.rows.map((row) => row.triggerSource)).toEqual([
      "agent",
      "dependency",
      "human",
      "schedule",
      "webhook",
    ]);
    const bySource = new Map(rows.rows.map((row) => [row.triggerSource, row]));
    expect(bySource.get("human")).toMatchObject({
      triggerContext: expect.objectContaining({
        actorType: "user",
        actorId: "7",
        principalId: 7,
        client: "web",
      }),
      correlationId: UUID_A,
      parentExecutionId: null,
    });
    expect(bySource.get("agent")).toMatchObject({
      triggerContext: expect.objectContaining({
        actorType: "api_key",
        apiKeyId: 7,
        principalId: 42,
      }),
    });
    expect(bySource.get("webhook")).toMatchObject({
      triggerContext: expect.objectContaining({
        actorType: "system",
        actorId: "webhook:task-webhook",
        client: "webhook",
      }),
    });
    expect(bySource.get("schedule")).toMatchObject({
      triggerContext: expect.objectContaining({
        actorId: "scheduler",
        client: "internal",
      }),
    });
    expect(bySource.get("dependency")).toMatchObject({
      triggerContext: expect.objectContaining({
        actorType: "system",
        actorId: `dependency:${humanId}`,
      }),
      correlationId: UUID_A,
      parentExecutionId: humanId,
    });

    // 真 PG 链深查询：父行存在 → 放行（超深分支由单测覆盖构造 6 层）。
    await expect(
      assertExecutionTriggerChainDepth(depRepo as never, humanId),
    ).resolves.toBeUndefined();
  });
});

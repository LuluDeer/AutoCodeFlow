import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import {
  ExecutionFailureReason,
  ExecutionStatus,
  type TaskExecution,
} from "../../entities/task-execution.entity";
import { TaskRuntime, type Task } from "../../entities/task.entity";
import { ExecutionTriageService } from "../execution-triage.service";
import {
  buildSuggestedActions,
  buildTriageFingerprint,
  computeBaselineDiff,
} from "../execution-triage.util";

const TASK_ID = "11111111-1111-4111-8111-111111111111";
const EXEC_ID = "22222222-2222-4222-8222-222222222222";
const PREV_SUCCESS_ID = "33333333-3333-4333-8333-333333333333";
const EMPLOYEE_ID = "44444444-4444-4444-8444-444444444444";
const VERSION_ID = "55555555-5555-4555-8555-555555555555";
const GRANT_ID = "66666666-6666-4666-8666-666666666666";
const SESSION_ID = "77777777-7777-4777-8777-777777777777";
const PROJECT_ID = "88888888-8888-4888-8888-888888888888";

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 101,
    username: "alice",
    email: "alice@example.com",
    role: UserRole.USER,
    isActive: true,
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: TASK_ID,
    name: "daily-billing-sync",
    runtime: TaskRuntime.PYTHON,
    currentVersion: "v3",
    ownerUserId: 101,
    projectId: PROJECT_ID,
    ...overrides,
  } as Task;
}

function makeExec(overrides: Partial<TaskExecution> = {}): TaskExecution {
  const createdAt = new Date("2026-12-26T10:00:00.000Z");
  return {
    id: EXEC_ID,
    taskId: TASK_ID,
    taskName: "daily-billing-sync",
    status: ExecutionStatus.FAILED,
    synthetic: false,
    executorId: "exec-node-2",
    executorAddress: "http://10.0.0.12:8080",
    logs: "",
    params: { batchSize: 500, region: "cn-east", retryFlag: true },
    startTime: new Date("2026-12-26T10:00:01.000Z"),
    endTime: new Date("2026-12-26T10:00:11.000Z"),
    duration: 10_000,
    exitCode: 1,
    errorMessage:
      "HTTP 401 Unauthorized calling https://admin:SuperSecretPass123@api.internal/v1 with Authorization: Bearer sk-live-secret-token-999999 tokens=512",
    failureReason: ExecutionFailureReason.SCRIPT_ERROR,
    taskVersion: "v3",
    resolvedPackageVersion: null,
    createdAt,
    ...overrides,
  } as TaskExecution;
}

interface MockChainBuilder {
  where: jest.Mock;
  andWhere: jest.Mock;
  orderBy: jest.Mock;
  addOrderBy: jest.Mock;
  select: jest.Mock;
  take: jest.Mock;
  getMany: jest.Mock;
  getCount: jest.Mock;
  getOne: jest.Mock;
}

function createQb(results: {
  many?: unknown[];
  count?: number;
  one?: unknown;
}): MockChainBuilder {
  const qb: MockChainBuilder = {
    where: jest.fn(),
    andWhere: jest.fn(),
    orderBy: jest.fn(),
    addOrderBy: jest.fn(),
    select: jest.fn(),
    take: jest.fn(),
    getMany: jest.fn().mockResolvedValue(results.many ?? []),
    getCount: jest.fn().mockResolvedValue(results.count ?? 0),
    getOne: jest.fn().mockResolvedValue(results.one ?? null),
  };
  qb.where.mockReturnValue(qb);
  qb.andWhere.mockReturnValue(qb);
  qb.orderBy.mockReturnValue(qb);
  qb.addOrderBy.mockReturnValue(qb);
  qb.select.mockReturnValue(qb);
  qb.take.mockReturnValue(qb);
  return qb;
}

describe("execution-triage.util (deterministic classifier & baseline diff)", () => {
  it.each([
    {
      name: "OOM by exitCode 137",
      input: { exitCode: 137, logLines: ["Process killed"] },
      expected: "oom",
    },
    {
      name: "Timeout by exitCode 124",
      input: { exitCode: 124, logLines: ["command terminated"] },
      expected: "timeout",
    },
    {
      name: "Timeout by ExecutionStatus.TIMEOUT",
      input: { status: ExecutionStatus.TIMEOUT, exitCode: null },
      expected: "timeout",
    },
    {
      name: "Permission by 403 / EACCES",
      input: {
        exitCode: 1,
        errorMessage: "EACCES: permission denied, open '/etc/shadow'",
      },
      expected: "permission",
    },
    {
      name: "Network by ECONNREFUSED",
      input: {
        exitCode: 1,
        logLines: ["Error: connect ECONNREFUSED 10.0.1.5:5432"],
      },
      expected: "network",
    },
    {
      name: "DNS by ENOTFOUND",
      input: {
        exitCode: 1,
        logLines: ["Error: getaddrinfo ENOTFOUND billing.internal.local"],
      },
      expected: "dns",
    },
    {
      name: "Auth by 401 Unauthorized",
      input: {
        exitCode: 1,
        errorMessage: "Request failed with status code 401 Unauthorized",
      },
      expected: "auth",
    },
    {
      name: "Syntax by SyntaxError",
      input: {
        exitCode: 1,
        logLines: ["SyntaxError: Unexpected token '}' in JSON at position 42"],
      },
      expected: "syntax",
    },
    {
      name: "Runtime by TypeError / non-zero exit",
      input: {
        exitCode: 1,
        logLines: [
          "Traceback (most recent call last):",
          "TypeError: Cannot read properties of undefined",
        ],
      },
      expected: "runtime",
    },
  ])("classifies $name as $expected", ({ input, expected }) => {
    const fp = buildTriageFingerprint(input);
    expect(fp.failureCategory).toBe(expected);
  });

  it("scrubs secrets in signatureLine and errorLogTail while preserving numeric token counts", () => {
    const fp = buildTriageFingerprint({
      exitCode: 1,
      errorMessage:
        "HTTP 401 Unauthorized Authorization: Bearer ghp_1234567890abcdef1234567890abcdef1234 tokens=512",
      logLines: [
        "Connecting to https://svc:MySuperSecret999@db.example.com/app",
        "api_key=sk-secret-value-abcdef123456 failed with 401 Unauthorized",
      ],
    });

    expect(fp.failureCategory).toBe("auth");
    expect(fp.signatureLine).not.toContain("ghp_1234567890");
    expect(fp.signatureLine).not.toContain("sk-secret-value");
    expect(fp.errorLogTail.join("\n")).not.toContain("MySuperSecret999");
    expect(fp.errorLogTail.join("\n")).not.toContain("sk-secret-value");
    expect(fp.signatureLine ?? "").toMatch(/tokens=512|401/);
  });

  it("computes baseline diff without exposing raw parameter values", () => {
    const diff = computeBaselineDiff(
      {
        id: EXEC_ID,
        taskVersion: "v3",
        executorId: "exec-2",
        params: { keep: "same", updated: "new-secret-val", addedKey: 42 },
        duration: 15_000,
      },
      {
        id: PREV_SUCCESS_ID,
        taskVersion: "v2",
        executorId: "exec-1",
        params: { keep: "same", updated: "old-secret-val", removedKey: 1 },
        duration: 8_000,
      },
    );

    expect(diff).toEqual({
      lastSuccessExecutionId: PREV_SUCCESS_ID,
      versionChanged: true,
      executorChanged: true,
      paramKeysDelta: {
        added: ["addedKey"],
        removed: ["removedKey"],
        changed: ["updated"],
      },
      durationDeltaMs: 7_000,
    });
    expect(JSON.stringify(diff)).not.toContain("new-secret-val");
  });

  it("generates prioritized deterministic suggested actions", () => {
    const actions = buildSuggestedActions({
      taskId: TASK_ID,
      executionId: EXEC_ID,
      executorId: "exec-2",
      fingerprint: {
        failureCategory: "auth",
        exitCode: 1,
        signatureLine: "HTTP 401 Unauthorized",
        errorLogTail: ["HTTP 401 Unauthorized"],
      },
      recurrence: {
        consecutiveFailures: 4,
        failuresLast24h: 6,
        lastSuccessAt: "2026-12-25T10:00:00.000Z",
      },
      baselineDiff: {
        lastSuccessExecutionId: PREV_SUCCESS_ID,
        versionChanged: true,
        executorChanged: false,
        paramKeysDelta: { added: [], removed: [], changed: [] },
        durationDeltaMs: 2500,
      },
      relatedKnowledge: [
        {
          source: "postmortem",
          id: "pm-1",
          title: "Billing API 令牌过期复盘",
          snippet: "轮换 OAuth 凭据",
          deepLink: "/incident-postmortems?id=pm-1",
        },
      ],
    });

    const kinds = actions.map((a) => a.kind);
    expect(kinds).toContain("rollback_version");
    expect(kinds).toContain("check_credentials");
    expect(kinds).toContain("view_knowledge");
    expect(kinds).toContain("retry_execution");
    expect(actions[0].priority).toBe("high");
    expect(actions[actions.length - 1].kind).toBe("retry_execution");
  });
});

describe("ExecutionTriageService", () => {
  function buildService(opts?: {
    task?: Task | null;
    exec?: TaskExecution | null;
    logLines?: Array<{ lineNumber: number; content: string }>;
    recentExecs?: Array<{
      id: string;
      status: ExecutionStatus;
      createdAt: Date;
    }>;
    failuresLast24h?: number;
    lastSuccess?: TaskExecution | null;
    roleState?:
      | { status: "role"; role: "viewer" | "editor" | "admin" }
      | { status: "none" }
      | { status: "unavailable" };
    readScope?: "compat" | "owner";
    kbCitations?: Array<{ docId: string; title: string; snippet: string }>;
    kbError?: Error;
    dataSourceQuery?: jest.Mock;
    agentSessions?: { create: jest.Mock; appendStep?: jest.Mock } | null;
  }) {
    const task = opts && "task" in opts ? opts.task : makeTask();
    const exec = opts && "exec" in opts ? opts.exec : makeExec();

    const taskRepo = {
      findOne: jest.fn().mockResolvedValue(task),
    };

    const recentQb = createQb({
      many: opts?.recentExecs ?? [
        {
          id: EXEC_ID,
          status: ExecutionStatus.FAILED,
          createdAt: new Date("2026-12-26T10:00:00.000Z"),
        },
        {
          id: "22222222-2222-4222-8222-222222222221",
          status: ExecutionStatus.TIMEOUT,
          createdAt: new Date("2026-12-26T09:00:00.000Z"),
        },
        {
          id: PREV_SUCCESS_ID,
          status: ExecutionStatus.SUCCESS,
          createdAt: new Date("2026-12-26T08:00:00.000Z"),
        },
      ],
    });
    const count24hQb = createQb({ count: opts?.failuresLast24h ?? 3 });
    const lastSuccessQb = createQb({
      one:
        opts && "lastSuccess" in opts
          ? opts.lastSuccess
          : makeExec({
              id: PREV_SUCCESS_ID,
              status: ExecutionStatus.SUCCESS,
              taskVersion: "v2",
              executorId: "exec-node-1",
              executorAddress: "http://10.0.0.11:8080",
              params: { batchSize: 100, region: "cn-east", legacyKey: 1 },
              duration: 6_000,
              endTime: new Date("2026-12-26T08:00:06.000Z"),
              createdAt: new Date("2026-12-26T08:00:00.000Z"),
            }),
    });

    const execRepo = {
      findOne: jest.fn().mockResolvedValue(exec),
      createQueryBuilder: jest
        .fn()
        .mockReturnValueOnce(recentQb)
        .mockReturnValueOnce(count24hQb)
        .mockReturnValueOnce(lastSuccessQb),
    };

    const logQb = createQb({
      many: opts?.logLines ?? [
        {
          lineNumber: 2,
          content:
            "ERROR HTTP 401 Unauthorized Bearer sk-top-secret-token-abcdef123456",
        },
        { lineNumber: 1, content: "INFO starting daily-billing-sync" },
      ],
    });
    const logLineRepo = {
      createQueryBuilder: jest.fn().mockReturnValue(logQb),
    };

    const dataSource = {
      query:
        opts?.dataSourceQuery ??
        jest.fn().mockImplementation((sql: string) => {
          if (sql.includes(`FROM "incident_postmortems"`)) {
            return Promise.resolve([
              {
                id: "pm-linked-1",
                title: "账单同步 401 故障复盘",
                summary: "上游 API Token 过期导致同步失败",
                rootCauses: [],
                linkedMatch: true,
              },
            ]);
          }
          return Promise.resolve([]);
        }),
    };

    const projectAccess = {
      resolveRoleState: jest
        .fn()
        .mockResolvedValue(opts?.roleState ?? { status: "none" }),
    };

    const configService = {
      get: jest.fn().mockReturnValue(opts?.readScope ?? "compat"),
    };

    const kbRetrieval = opts?.kbError
      ? { query: jest.fn().mockRejectedValue(opts.kbError) }
      : {
          query: jest.fn().mockResolvedValue({
            citations: opts?.kbCitations ?? [
              {
                docId: "kb-doc-1",
                title: "账单任务凭据轮换手册",
                snippet: "更新 Bearer sk-raw-kb-secret-123456 请前往凭据中心",
              },
            ],
          }),
        };

    const service = new ExecutionTriageService(
      taskRepo as never,
      execRepo as never,
      logLineRepo as never,
      dataSource as never,
      projectAccess as never,
      configService as never,
      kbRetrieval as never,
      (opts?.agentSessions ?? null) as never,
    );

    return {
      service,
      taskRepo,
      execRepo,
      logLineRepo,
      dataSource,
      projectAccess,
      kbRetrieval,
    };
  }

  describe("getTriage", () => {
    it("returns full scrubbed triage payload with recurrence, baselineDiff, relatedKnowledge, and suggestedActions", async () => {
      const { service } = buildService();
      const result = await service.getTriage(TASK_ID, EXEC_ID, makeUser());

      expect(result.taskId).toBe(TASK_ID);
      expect(result.executionId).toBe(EXEC_ID);
      expect(result.fingerprint.failureCategory).toBe("auth");
      expect(result.fingerprint.exitCode).toBe(1);
      expect(result.fingerprint.signatureLine).not.toContain("sk-top-secret");
      expect(result.fingerprint.signatureLine).not.toContain(
        "SuperSecretPass123",
      );
      expect(result.fingerprint.errorLogTail.join("\n")).not.toContain(
        "sk-top-secret",
      );

      expect(result.recurrence).toEqual({
        consecutiveFailures: 2,
        failuresLast24h: 3,
        lastSuccessAt: "2026-12-26T08:00:06.000Z",
      });

      expect(result.baselineDiff).toEqual({
        lastSuccessExecutionId: PREV_SUCCESS_ID,
        versionChanged: true,
        executorChanged: true,
        paramKeysDelta: {
          added: ["retryFlag"],
          removed: ["legacyKey"],
          changed: ["batchSize"],
        },
        durationDeltaMs: 4000,
      });

      // 关联复盘优先于知识库文档，且所有 snippet 均已脱敏
      expect(result.relatedKnowledge).toHaveLength(2);
      expect(result.relatedKnowledge[0]).toMatchObject({
        source: "postmortem",
        id: "pm-linked-1",
        deepLink: "/incident-postmortems?id=pm-linked-1",
      });
      expect(result.relatedKnowledge[1]).toMatchObject({
        source: "kb",
        id: "kb-doc-1",
        deepLink: "/knowledge-base?docId=kb-doc-1",
      });
      expect(result.relatedKnowledge[1].snippet).not.toContain(
        "sk-raw-kb-secret",
      );

      const actionKinds = result.suggestedActions.map((a) => a.kind);
      expect(actionKinds).toEqual(
        expect.arrayContaining([
          "rollback_version",
          "check_credentials",
          "check_executor",
          "view_knowledge",
          "retry_execution",
        ]),
      );
    });

    it("fails open when KB retrieval and postmortem lookup both throw", async () => {
      const { service } = buildService({
        kbError: new Error("KB unavailable"),
        dataSourceQuery: jest.fn().mockRejectedValue(new Error("PG timeout")),
      });

      const result = await service.getTriage(TASK_ID, EXEC_ID, makeUser());
      expect(result.relatedKnowledge).toEqual([]);
      expect(result.fingerprint.failureCategory).toBe("auth");
      expect(result.suggestedActions.length).toBeGreaterThan(0);
    });

    it("enforces task read authorization (403 for unrelated user, 403 for viewer in owner mode, 503 when project role unavailable)", async () => {
      const otherUser = makeUser({ id: 202, username: "bob" });

      const nonMember = buildService({ roleState: { status: "none" } });
      await expect(
        nonMember.service.getTriage(TASK_ID, EXEC_ID, otherUser),
      ).rejects.toMatchObject({ errorCode: "TASK_LOG_READ_FORBIDDEN" });

      const viewerCompat = buildService({
        roleState: { status: "role", role: "viewer" },
        readScope: "compat",
      });
      const allowedRes = await viewerCompat.service.getTriage(
        TASK_ID,
        EXEC_ID,
        otherUser,
      );
      expect(allowedRes.executionId).toBe(EXEC_ID);

      const viewerOwnerMode = buildService({
        roleState: { status: "role", role: "viewer" },
        readScope: "owner",
      });
      await expect(
        viewerOwnerMode.service.getTriage(TASK_ID, EXEC_ID, otherUser),
      ).rejects.toMatchObject({ errorCode: "TASK_LOG_READ_FORBIDDEN" });

      const unavailableRole = buildService({
        roleState: { status: "unavailable" },
      });
      await expect(
        unavailableRole.service.getTriage(TASK_ID, EXEC_ID, otherUser),
      ).rejects.toMatchObject({ errorCode: "PROJECT_ROLE_UNAVAILABLE" });
    });
  });

  describe("launchEmployee", () => {
    function makeEmployeeQueryMock(overrides?: {
      employee?: Record<string, unknown> | null;
      version?: Record<string, unknown> | null;
      grant?: Record<string, unknown> | null;
    }) {
      return jest.fn().mockImplementation((sql: string) => {
        if (sql.includes(`FROM "employee"`)) {
          const row =
            overrides && "employee" in overrides
              ? overrides.employee
              : {
                  id: EMPLOYEE_ID,
                  name: "值守排障专家",
                  title: "SRE 助手",
                  status: "published",
                  currentVersionId: VERSION_ID,
                  projectId: PROJECT_ID,
                };
          return Promise.resolve(row ? [row] : []);
        }
        if (sql.includes(`FROM "employee_version"`)) {
          const row =
            overrides && "version" in overrides
              ? overrides.version
              : {
                  id: VERSION_ID,
                  personaPrompt: "你是资深排障数字员工",
                  capabilitySet: ["kb.read", "task.read"],
                  status: "published",
                };
          return Promise.resolve(row ? [row] : []);
        }
        if (sql.includes(`FROM "employee_grant"`)) {
          const row =
            overrides && "grant" in overrides
              ? overrides.grant
              : {
                  id: GRANT_ID,
                  capabilitySubset: [],
                };
          return Promise.resolve(row ? [row] : []);
        }
        if (sql.includes(`FROM "incident_postmortems"`)) {
          return Promise.resolve([]);
        }
        return Promise.resolve([]);
      });
    }

    it("degrades gracefully with scrubbed launchPrompt and workbenchUrl when AgentSessionService is not injected, and records task:write ownership assertion", async () => {
      const { service } = buildService({
        dataSourceQuery: makeEmployeeQueryMock(),
        agentSessions: null,
      });

      let recordedWriteAssertion = false;
      const result = await runOwnershipScope(async () => {
        const res = await service.launchEmployee(
          TASK_ID,
          EXEC_ID,
          {
            employeeId: EMPLOYEE_ID,
            extraNote:
              "请核查凭据 Authorization: Bearer sk-operator-note-secret-123456",
          },
          makeUser(),
        );
        recordedWriteAssertion = hasOwnershipAssertion("task", "write");
        return res;
      });

      expect(recordedWriteAssertion).toBe(true);
      expect(result.degraded).toBe(true);
      expect(result.sessionId).toBeNull();
      expect(result.employeeId).toBe(EMPLOYEE_ID);
      expect(result.workbenchUrl).toContain("/workbench?");
      expect(result.workbenchUrl).toContain(`employeeId=${EMPLOYEE_ID}`);
      expect(result.launchPrompt).toContain("daily-billing-sync");
      expect(result.launchPrompt).not.toContain("sk-top-secret");
      expect(result.launchPrompt).not.toContain("SuperSecretPass123");
      expect(result.launchPrompt).not.toContain("sk-operator-note-secret");
    });

    it("creates workbench AgentSession directly when AgentSessionService is injected", async () => {
      const agentSessions = {
        create: jest.fn().mockResolvedValue({
          id: SESSION_ID,
          status: "pending",
        }),
        appendStep: jest.fn().mockResolvedValue({ id: "step-1", seq: 1 }),
      };
      const { service } = buildService({
        dataSourceQuery: makeEmployeeQueryMock(),
        agentSessions,
      });

      const result = await service.launchEmployee(
        TASK_ID,
        EXEC_ID,
        { employeeId: EMPLOYEE_ID },
        makeUser(),
      );

      expect(result.degraded).toBe(false);
      expect(result.sessionId).toBe(SESSION_ID);
      expect(result.employeeId).toBe(EMPLOYEE_ID);
      expect(result.workbenchUrl).toBe(
        `/workbench?session=${SESSION_ID}&employeeId=${EMPLOYEE_ID}`,
      );
      expect(agentSessions.create).toHaveBeenCalledTimes(1);
      expect(agentSessions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "employee_chat",
          triggerSource: "triage",
          createdBy: "user:101",
          scope: {},
        }),
      );
      expect(agentSessions.appendStep).toHaveBeenCalledWith(
        SESSION_ID,
        expect.objectContaining({
          role: "user",
          content: result.launchPrompt,
        }),
      );
    });

    it("rejects unauthorized task write or missing employee grant / unpublished employee", async () => {
      const otherUser = makeUser({ id: 202, username: "bob" });

      const nonOwnerViewer = buildService({
        roleState: { status: "role", role: "viewer" },
        dataSourceQuery: makeEmployeeQueryMock(),
      });
      await expect(
        nonOwnerViewer.service.launchEmployee(
          TASK_ID,
          EXEC_ID,
          { employeeId: EMPLOYEE_ID },
          otherUser,
        ),
      ).rejects.toMatchObject({ errorCode: "TASK_NOT_OWNER" });

      const missingGrant = buildService({
        dataSourceQuery: makeEmployeeQueryMock({ grant: null }),
      });
      await expect(
        missingGrant.service.launchEmployee(
          TASK_ID,
          EXEC_ID,
          { employeeId: EMPLOYEE_ID },
          makeUser(),
        ),
      ).rejects.toMatchObject({ errorCode: "EMPLOYEE_GRANT_MISSING" });

      const draftEmployee = buildService({
        dataSourceQuery: makeEmployeeQueryMock({
          employee: {
            id: EMPLOYEE_ID,
            name: "草稿员工",
            title: null,
            status: "draft",
            currentVersionId: null,
            projectId: PROJECT_ID,
          },
        }),
      });
      await expect(
        draftEmployee.service.launchEmployee(
          TASK_ID,
          EXEC_ID,
          { employeeId: EMPLOYEE_ID },
          makeUser(),
        ),
      ).rejects.toMatchObject({ errorCode: "EMPLOYEE_NOT_PUBLISHED" });
    });
  });
});

// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 964 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  type ExecutionContext,
  NotFoundException,
  RequestMethod,
} from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { Repository } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type { EmployeeEnvBinding } from "../../../employee/env-bindings/entities/employee-env-binding.entity";
import type { EffectiveSandboxPolicyDto } from "../../../sandbox-policy/dto/sandbox-policy.dto";
import type { SandboxPolicyService } from "../../../sandbox-policy/sandbox-policy.service";
import type { CredentialGrant } from "../../../user-credentials/entities/credential-grant.entity";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentDurableApproval } from "../../durable-approvals/entities/agent-durable-approval.entity";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentToolCall } from "../../entities/agent-tool-call.entity";
import type { AgentHookRun } from "../../hooks/entities/agent-hook-run.entity";
import type { AgentLifecycleHook } from "../../hooks/entities/agent-lifecycle-hook.entity";
import { SessionManifestController } from "../session-manifest.controller";
import {
  classifySandboxConfinement,
  isMissingTableError,
  SessionManifestService,
} from "../session-manifest.service";
import { SessionHookTracesQueryDto } from "../session-manifest.types";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const HOOK_CMD_ID = "44444444-4444-4444-8444-444444444441";
const HOOK_WEBHOOK_ID = "44444444-4444-4444-8444-444444444442";
const HOOK_DELETED_ID = "44444444-4444-4444-8444-444444444443";
const CRED_SHARED_ID = "55555555-5555-4555-8555-555555555551";
const CRED_SESSION_ONLY_ID = "55555555-5555-4555-8555-555555555552";
const CRED_ENV_ONLY_ID = "55555555-5555-4555-8555-555555555553";

const OWNER_USER: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const HANDOVER_USER: AuthUser = {
  id: 202,
  username: "carol",
  email: "carol@example.com",
  role: UserRole.USER,
  isActive: true,
};

const OTHER_USER: AuthUser = {
  id: 303,
  username: "bob",
  email: "bob@example.com",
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

function makeMissingTableErr(table: string): Error & {
  driverError: { code: string; message: string };
} {
  const err = new Error(`relation "${table}" does not exist`) as Error & {
    driverError: { code: string; message: string };
  };
  err.driverError = {
    code: "42P01",
    message: `relation "${table}" does not exist`,
  };
  return err;
}

function makeSandboxDto(
  overrides: Partial<EffectiveSandboxPolicyDto> = {},
): EffectiveSandboxPolicyDto {
  return {
    mode: "strict_confined",
    failClosedWhenUnavailable: true,
    allowedReadPaths: ["/workspace"],
    allowedWritePaths: ["/workspace/tmp", "/workspace/out"],
    deniedCommands: ["rm -rf /"],
    networkMode: "allowlist",
    allowedHosts: ["api.internal.example", "pkg.internal.example"],
    maxMemoryMb: 512,
    maxCpuSeconds: 60,
    hasMatchedPolicy: true,
    primaryPolicyId: "66666666-6666-4666-8666-666666666666",
    matchedScopes: ["employee", "global"],
    appliedPolicies: [
      {
        id: "66666666-6666-4666-8666-666666666666",
        name: "Strict Employee Policy",
        scopeType: "employee",
        scopeId: EMPLOYEE_ID,
        mode: "strict_confined",
        networkMode: "allowlist",
        failClosedWhenUnavailable: true,
      },
    ],
    scopeContext: {
      projectId: PROJECT_ID,
      employeeId: EMPLOYEE_ID,
      capabilityId: null,
    },
    snapshotHash: "a".repeat(64),
    resolvedAt: "2026-12-26T00:00:00.000Z",
    ...overrides,
  };
}

interface HarnessOptions {
  session?: Partial<AgentSession> | null;
  toolCalls?: Array<Partial<AgentToolCall>>;
  durableApprovals?: Array<Partial<AgentDurableApproval>>;
  hookRuns?: Array<Partial<AgentHookRun>>;
  lifecycleHooks?: Array<Partial<AgentLifecycleHook>>;
  credentialGrants?: Array<{ id: string; credentialId: string }>;
  envBindings?: Array<{ id: string; credentialId: string | null }>;
  sandboxEffective?: EffectiveSandboxPolicyDto | null;
  missingTables?: Partial<
    Record<
      | "toolCalls"
      | "durableApprovals"
      | "hookRuns"
      | "lifecycleHooks"
      | "credentialGrants"
      | "envBindings"
      | "sandbox",
      boolean
    >
  >;
  sandboxError?: Error;
  omitSandboxService?: boolean;
}

function createHarness(opts: HarnessOptions = {}) {
  const sessionRow: AgentSession | null =
    opts.session === null
      ? null
      : ({
          id: SESSION_ID,
          createdBy: "user:alice",
          assignedToUserId: HANDOVER_USER.id,
          kind: "employee_chat",
          status: "running",
          title: "Manifest test session",
          triggerSource: "web",
          parentSessionId: null,
          contextJson: {
            employeeId: EMPLOYEE_ID,
            projectId: PROJECT_ID,
            mode: "guarded",
          },
          scopeJson: null,
          budgetJson: null,
          resultJson: null,
          summary: null,
          errorMessage: null,
          totalSteps: 4,
          totalTokensIn: 1000,
          totalTokensOut: 400,
          totalToolCalls: 3,
          autoResumeCount: 0,
          backlogReenqueueCount: 0,
          contextFoldStreak: 0,
          contextFoldLedger: null,
          waitingFor: null,
          subagentTimeoutAt: null,
          startedAt: new Date("2026-12-26T00:00:00.000Z"),
          finishedAt: null,
          createdAt: new Date("2026-12-26T00:00:00.000Z"),
          updatedAt: new Date("2026-12-26T00:01:00.000Z"),
          ...(opts.session ?? {}),
        } as AgentSession);

  const sessionRepo = {
    findOne: jest.fn(async ({ where }: { where: { id: string } }) =>
      sessionRow && sessionRow.id === where.id ? sessionRow : null,
    ),
  } as unknown as Repository<AgentSession>;

  const toolCallsStore = (opts.toolCalls ?? []).map(
    (item, idx) =>
      ({
        id:
          item.id ??
          `77777777-7777-4777-8777-${String(idx + 1).padStart(12, "0")}`,
        sessionId: item.sessionId ?? SESSION_ID,
        toolName: item.toolName ?? "read_file",
        status: item.status ?? "ok",
        approvalId: item.approvalId ?? null,
        createdAt: item.createdAt ?? new Date(`2026-12-26T00:0${idx}:00.000Z`),
      }) as AgentToolCall,
  );

  const toolCallRepo = {
    find: jest.fn(async () => {
      if (opts.missingTables?.toolCalls) {
        throw makeMissingTableErr("agent_tool_calls");
      }
      return [...toolCallsStore].sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
      );
    }),
  } as unknown as Repository<AgentToolCall>;

  const durableStore = (opts.durableApprovals ?? []).map(
    (item, idx) =>
      ({
        id:
          item.id ??
          `88888888-8888-4888-8888-${String(idx + 1).padStart(12, "0")}`,
        scopeType: item.scopeType ?? "session",
        scopeId: item.scopeId ?? SESSION_ID,
        toolName: item.toolName ?? "run_command",
        maxUses: item.maxUses ?? 10,
        usedCount: item.usedCount ?? 0,
        expiresAt: item.expiresAt ?? new Date(Date.now() + 60 * 60 * 1000),
        revokedAt: item.revokedAt ?? null,
        createdAt: item.createdAt ?? new Date("2026-12-26T00:00:00.000Z"),
      }) as AgentDurableApproval,
  );

  const durableApprovalRepo = {
    find: jest.fn(
      async ({
        where,
      }: {
        where: Array<{ scopeType: string; scopeId: string }>;
      }) => {
        if (opts.missingTables?.durableApprovals) {
          throw makeMissingTableErr("agent_durable_approvals");
        }
        return durableStore.filter((row) =>
          where.some(
            (clause) =>
              clause.scopeType === row.scopeType &&
              clause.scopeId === row.scopeId,
          ),
        );
      },
    ),
  } as unknown as Repository<AgentDurableApproval>;

  const hookRunsStore = (opts.hookRuns ?? []).map(
    (item, idx) =>
      ({
        id:
          item.id ??
          `99999999-9999-4999-8999-${String(idx + 1).padStart(12, "0")}`,
        hookId: item.hookId ?? HOOK_CMD_ID,
        event: item.event ?? "PreToolUse",
        decision: item.decision !== undefined ? item.decision : "allow",
        status: item.status ?? "ok",
        durationMs: item.durationMs ?? 12,
        error: item.error ?? null,
        sessionId: item.sessionId ?? SESSION_ID,
        createdAt: item.createdAt ?? new Date(`2026-12-26T01:0${idx}:00.000Z`),
      }) as AgentHookRun,
  );

  const hookRunRepo = {
    count: jest.fn(async () => {
      if (opts.missingTables?.hookRuns) {
        throw makeMissingTableErr("agent_hook_runs");
      }
      return hookRunsStore.length;
    }),
    find: jest.fn(async ({ take }: { take?: number }) => {
      if (opts.missingTables?.hookRuns) {
        throw makeMissingTableErr("agent_hook_runs");
      }
      const sorted = [...hookRunsStore].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      );
      return typeof take === "number" ? sorted.slice(0, take) : sorted;
    }),
    createQueryBuilder: jest.fn(() => {
      const qb = {
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getRawOne: jest.fn(async () => {
          if (opts.missingTables?.hookRuns) {
            throw makeMissingTableErr("agent_hook_runs");
          }
          return {
            total: String(hookRunsStore.length),
            blocked: String(
              hookRunsStore.filter((r) => r.decision === "deny").length,
            ),
            escalated: String(
              hookRunsStore.filter((r) => r.decision === "ask").length,
            ),
          };
        }),
      };
      return qb;
    }),
  } as unknown as Repository<AgentHookRun>;

  const hooksStore = (opts.lifecycleHooks ?? []).map(
    (item) =>
      ({
        id: item.id ?? HOOK_CMD_ID,
        name: item.name ?? "PreTool Policy Gate",
        event: item.event ?? "PreToolUse",
        matcher: item.matcher ?? null,
        handlerType: item.handlerType ?? "command",
        handler: item.handler ?? "/usr/local/bin/check.sh",
        timeoutMs: item.timeoutMs ?? 5000,
        onError: item.onError ?? "allow",
        enabled: item.enabled ?? true,
        priority: item.priority ?? 10,
        createdBy: item.createdBy ?? "user:admin",
        createdAt: item.createdAt ?? new Date("2026-12-25T00:00:00.000Z"),
        updatedAt: item.updatedAt ?? new Date("2026-12-25T00:00:00.000Z"),
      }) as AgentLifecycleHook,
  );

  const lifecycleHookRepo = {
    find: jest.fn(async () => {
      if (opts.missingTables?.lifecycleHooks) {
        throw makeMissingTableErr("agent_lifecycle_hooks");
      }
      return hooksStore;
    }),
  } as unknown as Repository<AgentLifecycleHook>;

  const credentialGrantRepo = {
    createQueryBuilder: jest.fn(() => {
      const qb = {
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawMany: jest.fn(async () => {
          if (opts.missingTables?.credentialGrants) {
            throw makeMissingTableErr("credential_grants");
          }
          return opts.credentialGrants ?? [];
        }),
      };
      return qb;
    }),
  } as unknown as Repository<CredentialGrant>;

  const envBindingRepo = {
    find: jest.fn(async () => {
      if (opts.missingTables?.envBindings) {
        throw makeMissingTableErr("employee_env_bindings");
      }
      return opts.envBindings ?? [];
    }),
  } as unknown as Repository<EmployeeEnvBinding>;

  const sandboxPolicy = opts.omitSandboxService
    ? null
    : ({
        resolveEffectivePolicy: jest.fn(async () => {
          if (opts.missingTables?.sandbox) {
            throw makeMissingTableErr("sandbox_policies");
          }
          if (opts.sandboxError) {
            throw opts.sandboxError;
          }
          return opts.sandboxEffective ?? makeSandboxDto();
        }),
      } as unknown as SandboxPolicyService);

  const service = new SessionManifestService(
    sessionRepo,
    toolCallRepo,
    durableApprovalRepo,
    hookRunRepo,
    lifecycleHookRepo,
    credentialGrantRepo,
    envBindingRepo,
    sandboxPolicy,
    null,
  );

  return {
    service,
    sessionRepo,
    toolCallRepo,
    durableApprovalRepo,
    hookRunRepo,
    lifecycleHookRepo,
    credentialGrantRepo,
    envBindingRepo,
    sandboxPolicy,
  };
}

describe("SessionManifestService & SessionManifestController", () => {
  describe("Controller routing, guards, RBAC (403), and query validation", () => {
    it("declares exact route, JwtAuthGuard, Roles(ADMIN, USER), and NO WriteGuard or Public", () => {
      const controllerPath = Reflect.getMetadata(
        PATH_METADATA,
        SessionManifestController,
      );
      expect(controllerPath).toBe("agent/sessions/:sessionId/manifest");

      const guards = Reflect.getMetadata(
        "__guards__",
        SessionManifestController,
      );
      expect(guards).toEqual([JwtAuthGuard]);

      const roles = Reflect.getMetadata(ROLES_KEY, SessionManifestController);
      expect(roles).toEqual([UserRole.ADMIN, UserRole.USER]);

      expect(
        Reflect.getMetadata(IS_PUBLIC_KEY, SessionManifestController),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, SessionManifestController),
      ).toBeUndefined();

      const manifestProto = SessionManifestController.prototype;
      expect(
        Reflect.getMetadata(METHOD_METADATA, manifestProto.getManifest),
      ).toBe(RequestMethod.GET);
      expect(
        Reflect.getMetadata(PATH_METADATA, manifestProto.getManifest),
      ).toBe("/");
      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, manifestProto.getManifest),
      ).toBeUndefined();

      expect(
        Reflect.getMetadata(METHOD_METADATA, manifestProto.getHookTraces),
      ).toBe(RequestMethod.GET);
      expect(
        Reflect.getMetadata(PATH_METADATA, manifestProto.getHookTraces),
      ).toBe("hook-traces");
      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, manifestProto.getHookTraces),
      ).toBeUndefined();
    });

    it("enforces RolesGuard (403 Forbidden for unauthenticated or unauthorized role)", () => {
      const guard = new RolesGuard(new Reflector());
      const makeCtx = (user: unknown): ExecutionContext =>
        ({
          getClass: () => SessionManifestController,
          getHandler: () => SessionManifestController.prototype.getManifest,
          switchToHttp: () => ({
            getRequest: () => ({ user }),
          }),
        }) as unknown as ExecutionContext;

      expect(guard.canActivate(makeCtx(ADMIN_USER))).toBe(true);
      expect(guard.canActivate(makeCtx(OWNER_USER))).toBe(true);
      expect(guard.canActivate(makeCtx(null))).toBe(false);
      expect(guard.canActivate(makeCtx({ id: 99, role: "guest" }))).toBe(false);
    });

    it("validates SessionHookTracesQueryDto limit bounds (1..100)", async () => {
      const valid = plainToInstance(SessionHookTracesQueryDto, { limit: "50" });
      expect(await validate(valid)).toHaveLength(0);
      expect(valid.limit).toBe(50);

      const empty = plainToInstance(SessionHookTracesQueryDto, {});
      expect(await validate(empty)).toHaveLength(0);

      const tooLow = plainToInstance(SessionHookTracesQueryDto, { limit: "0" });
      expect((await validate(tooLow)).length).toBeGreaterThan(0);

      const tooHigh = plainToInstance(SessionHookTracesQueryDto, {
        limit: "101",
      });
      expect((await validate(tooHigh)).length).toBeGreaterThan(0);
    });
  });

  describe("Session ownership enforcement (404 fail-closed)", () => {
    it("throws AGENT_SESSION_NOT_FOUND (404) when session does not exist", async () => {
      const { service } = createHarness({ session: null });

      await expect(
        service.getManifest(SESSION_ID, ADMIN_USER),
      ).rejects.toMatchObject({
        errorCode: "AGENT_SESSION_NOT_FOUND",
        status: 404,
      });

      await expect(
        service.getHookTraces(SESSION_ID, ADMIN_USER),
      ).rejects.toMatchObject({
        errorCode: "AGENT_SESSION_NOT_FOUND",
        status: 404,
      });
    });

    it("rejects non-owner USER and null/undefined viewer with 404 without touching downstream tables", async () => {
      const harness = createHarness();

      for (const unauthorizedViewer of [OTHER_USER, null, undefined]) {
        await expect(
          harness.service.getManifest(SESSION_ID, unauthorizedViewer),
        ).rejects.toBeInstanceOf(NotFoundException);
        await expect(
          harness.service.getManifest(SESSION_ID, unauthorizedViewer),
        ).rejects.toMatchObject({
          errorCode: "AGENT_SESSION_NOT_FOUND",
          status: 404,
        });

        await expect(
          harness.service.getHookTraces(SESSION_ID, unauthorizedViewer),
        ).rejects.toBeInstanceOf(NotFoundException);
        await expect(
          harness.service.getHookTraces(SESSION_ID, unauthorizedViewer),
        ).rejects.toMatchObject({
          errorCode: "AGENT_SESSION_NOT_FOUND",
          status: 404,
        });
      }

      expect(harness.toolCallRepo.find).not.toHaveBeenCalled();
      expect(harness.durableApprovalRepo.find).not.toHaveBeenCalled();
      expect(harness.hookRunRepo.find).not.toHaveBeenCalled();
      expect(
        harness.credentialGrantRepo.createQueryBuilder,
      ).not.toHaveBeenCalled();
      expect(harness.envBindingRepo.find).not.toHaveBeenCalled();
      expect(
        harness.sandboxPolicy?.resolveEffectivePolicy,
      ).not.toHaveBeenCalled();
    });

    it("allows owner USER, handover recipient USER, and ADMIN to read manifest and hook traces", async () => {
      const { service } = createHarness();

      for (const allowedViewer of [OWNER_USER, HANDOVER_USER, ADMIN_USER]) {
        const manifest = await service.getManifest(SESSION_ID, allowedViewer);
        expect(manifest.session.sessionId).toBe(SESSION_ID);

        const traces = await service.getHookTraces(SESSION_ID, allowedViewer);
        expect(traces.sessionId).toBe(SESSION_ID);
      }
    });
  });

  describe("Manifest aggregation, tool surface, durable grants, and credentials", () => {
    it("aggregates observed tools, active/inactive durable grants, sandbox posture, hooks, and deduplicated credentials", async () => {
      const futureIso = new Date(Date.now() + 3600_000);
      const pastIso = new Date(Date.now() - 3600_000);

      const { service } = createHarness({
        toolCalls: [
          { toolName: "read_file", status: "ok", approvalId: null },
          { toolName: "read_file", status: "ok", approvalId: null },
          {
            toolName: "run_shell",
            status: "awaiting_approval",
            approvalId: "apr-1",
          },
          { toolName: "run_shell", status: "denied", approvalId: null },
          { toolName: "run_shell", status: "ok", approvalId: "apr-2" },
        ],
        durableApprovals: [
          {
            id: "88888888-8888-4888-8888-000000000001",
            scopeType: "session",
            scopeId: SESSION_ID,
            toolName: "run_shell",
            maxUses: 5,
            usedCount: 2,
            expiresAt: futureIso,
            revokedAt: null,
          },
          {
            id: "88888888-8888-4888-8888-000000000002",
            scopeType: "employee",
            scopeId: EMPLOYEE_ID,
            toolName: "git_status",
            maxUses: 5,
            usedCount: 5, // exhausted -> active=false
            expiresAt: futureIso,
            revokedAt: null,
          },
          {
            id: "88888888-8888-4888-8888-000000000003",
            scopeType: "project",
            scopeId: PROJECT_ID,
            toolName: "deploy_preview",
            maxUses: 10,
            usedCount: 0,
            expiresAt: pastIso, // expired -> active=false
            revokedAt: null,
          },
        ],
        credentialGrants: [
          { id: "g-1", credentialId: CRED_SHARED_ID },
          { id: "g-2", credentialId: CRED_SESSION_ONLY_ID },
        ],
        envBindings: [
          { id: "b-1", credentialId: CRED_SHARED_ID }, // deduped with g-1
          { id: "b-2", credentialId: CRED_ENV_ONLY_ID },
        ],
      });

      const manifest = await service.getManifest(SESSION_ID, OWNER_USER);

      expect(manifest.session).toEqual({
        sessionId: SESSION_ID,
        status: "running",
        mode: "guarded",
        employeeId: EMPLOYEE_ID,
        projectId: PROJECT_ID,
        createdAt: "2026-12-26T00:00:00.000Z",
      });

      expect(manifest.toolSurface.observedTools).toEqual([
        {
          toolName: "run_shell",
          callsCount: 3,
          allowedCount: 1,
          deniedCount: 1,
          approvalCount: 2,
          lastStatus: "ok",
        },
        {
          toolName: "read_file",
          callsCount: 2,
          allowedCount: 2,
          deniedCount: 0,
          approvalCount: 0,
          lastStatus: "ok",
        },
      ]);

      expect(manifest.toolSurface.durableGrants).toEqual([
        {
          id: "88888888-8888-4888-8888-000000000001",
          toolName: "run_shell",
          scope: "session",
          expiresAt: futureIso.toISOString(),
          active: true,
        },
        {
          id: "88888888-8888-4888-8888-000000000002",
          toolName: "git_status",
          scope: "employee",
          expiresAt: futureIso.toISOString(),
          active: false,
        },
        {
          id: "88888888-8888-4888-8888-000000000003",
          toolName: "deploy_preview",
          scope: "project",
          expiresAt: pastIso.toISOString(),
          active: false,
        },
      ]);

      // Deduped: CRED_SHARED_ID + CRED_SESSION_ONLY_ID + CRED_ENV_ONLY_ID = 3
      expect(manifest.credentials).toEqual({
        boundCount: 3,
        secretValuesExposed: false,
      });

      // Zero credential IDs or internal hostnames/paths leaked in JSON
      const serialized = JSON.stringify(manifest);
      expect(serialized).not.toContain(CRED_SHARED_ID);
      expect(serialized).not.toContain(CRED_SESSION_ONLY_ID);
      expect(serialized).not.toContain(CRED_ENV_ONLY_ID);
      expect(serialized).not.toContain("api.internal.example");
      expect(serialized).not.toContain("/workspace/tmp");
      expect(manifest.sandbox.allowedHostsCount).toBe(2);
      expect(manifest.sandbox.writablePathsCount).toBe(2);
    });

    it("excludes employee/project durable grants for subagent sessions", async () => {
      const { service } = createHarness({
        session: {
          parentSessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        },
        durableApprovals: [
          {
            id: "88888888-8888-4888-8888-000000000011",
            scopeType: "session",
            scopeId: SESSION_ID,
            toolName: "run_shell",
          },
          {
            id: "88888888-8888-4888-8888-000000000012",
            scopeType: "employee",
            scopeId: EMPLOYEE_ID,
            toolName: "deploy",
          },
        ],
      });

      const manifest = await service.getManifest(SESSION_ID, OWNER_USER);
      expect(manifest.toolSurface.durableGrants).toHaveLength(1);
      expect(manifest.toolSurface.durableGrants[0].scope).toBe("session");
    });
  });

  describe("Non-ADMIN hook handler redaction vs ADMIN visibility", () => {
    const rawCmd =
      "/usr/local/bin/policy-guard.sh --token sk-live-secret1234567890 --strict";
    const rawWebhook =
      "https://svc:topsecret@hooks.internal.corp:8443/v1/guard?env=prod&secret=whsec_999";
    const rawError = `Command failed: ${rawCmd} calling ${rawWebhook} Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.sig`;

    function makeHookHarness() {
      return createHarness({
        lifecycleHooks: [
          {
            id: HOOK_CMD_ID,
            name: "Block Destructive Shell",
            handlerType: "command",
            handler: rawCmd,
          },
          {
            id: HOOK_WEBHOOK_ID,
            name: "Compliance Webhook",
            handlerType: "webhook",
            handler: rawWebhook,
          },
        ],
        hookRuns: [
          {
            id: "99999999-9999-4999-8999-000000000001",
            hookId: HOOK_CMD_ID,
            event: "PreToolUse",
            decision: "deny",
            status: "error",
            durationMs: 42,
            error: rawError,
            createdAt: new Date("2026-12-26T02:00:00.000Z"),
          },
          {
            id: "99999999-9999-4999-8999-000000000002",
            hookId: HOOK_WEBHOOK_ID,
            event: "PermissionRequest",
            decision: "ask",
            status: "ok",
            durationMs: 85,
            error: null,
            createdAt: new Date("2026-12-26T02:01:00.000Z"),
          },
          {
            id: "99999999-9999-4999-8999-000000000003",
            hookId: HOOK_DELETED_ID,
            event: "PostToolUse",
            decision: "allow",
            status: "ok",
            durationMs: 9,
            error: null,
            createdAt: new Date("2026-12-26T02:02:00.000Z"),
          },
        ],
      });
    }

    it("strips raw command and webhook URL handlers for non-ADMIN in both manifest and hook-traces", async () => {
      const { service } = makeHookHarness();

      const manifest = await service.getManifest(SESSION_ID, OWNER_USER);
      expect(manifest.hooks.totalRuns).toBe(3);
      expect(manifest.hooks.blockedCount).toBe(1);
      expect(manifest.hooks.escalatedCount).toBe(1);
      expect(manifest.hooks.recentTraces).toHaveLength(3);

      for (const trace of manifest.hooks.recentTraces) {
        expect("handler" in trace).toBe(false);
      }

      const manifestJson = JSON.stringify(manifest);
      expect(manifestJson).not.toContain("/usr/local/bin/policy-guard.sh");
      expect(manifestJson).not.toContain("hooks.internal.corp");
      expect(manifestJson).not.toContain("sk-live-secret1234567890");
      expect(manifestJson).not.toContain("whsec_999");
      expect(manifestJson).not.toContain("topsecret");

      const traces = await service.getHookTraces(SESSION_ID, OWNER_USER, 25);
      expect(traces.total).toBe(3);
      expect(traces.limit).toBe(25);
      expect(traces.items).toHaveLength(3);

      const cmdItem = traces.items.find((i) => i.hookId === HOOK_CMD_ID);
      const webhookItem = traces.items.find(
        (i) => i.hookId === HOOK_WEBHOOK_ID,
      );
      const deletedItem = traces.items.find(
        (i) => i.hookId === HOOK_DELETED_ID,
      );

      expect(cmdItem?.handler).toBeNull();
      expect(cmdItem?.handlerRedacted).toBe(true);
      expect(webhookItem?.handler).toBeNull();
      expect(webhookItem?.handlerRedacted).toBe(true);
      expect(deletedItem?.hookName).toBe(`hook:${HOOK_DELETED_ID.slice(0, 8)}`);
      expect(deletedItem?.handler).toBeNull();
      expect(deletedItem?.handlerRedacted).toBe(false);

      const tracesJson = JSON.stringify(traces);
      expect(tracesJson).not.toContain("/usr/local/bin/policy-guard.sh");
      expect(tracesJson).not.toContain("hooks.internal.corp");
      expect(tracesJson).not.toContain("sk-live-secret1234567890");
      expect(tracesJson).not.toContain("whsec_999");
      expect(tracesJson).not.toContain("topsecret");
      expect(tracesJson).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    });

    it("provides secret-scrubbed command/URL visibility to ADMIN callers", async () => {
      const { service } = makeHookHarness();

      const manifest = await service.getManifest(SESSION_ID, ADMIN_USER);
      const cmdSummary = manifest.hooks.recentTraces.find(
        (t) => t.id === "99999999-9999-4999-8999-000000000001",
      );
      const webhookSummary = manifest.hooks.recentTraces.find(
        (t) => t.id === "99999999-9999-4999-8999-000000000002",
      );
      expect(cmdSummary?.handlerType).toBe("command");
      expect(cmdSummary?.handler).toContain("/usr/local/bin/policy-guard.sh");
      expect(cmdSummary?.handler).not.toContain("sk-live-secret1234567890");
      expect(webhookSummary?.handlerType).toBe("webhook");
      expect(webhookSummary?.handler).toContain(
        "https://hooks.internal.corp:8443/v1/guard",
      );
      expect(webhookSummary?.handler).toContain("env=prod");
      expect(webhookSummary?.handler).not.toContain("whsec_999");
      expect(webhookSummary?.handler).not.toContain("topsecret");

      const traces = await service.getHookTraces(SESSION_ID, ADMIN_USER);
      expect(traces.limit).toBe(50);

      const cmdItem = traces.items.find((i) => i.hookId === HOOK_CMD_ID);
      const webhookItem = traces.items.find(
        (i) => i.hookId === HOOK_WEBHOOK_ID,
      );

      expect(cmdItem?.handlerRedacted).toBe(false);
      expect(cmdItem?.handler).toContain("/usr/local/bin/policy-guard.sh");
      expect(cmdItem?.handler).not.toContain("sk-live-secret1234567890");

      expect(webhookItem?.handlerRedacted).toBe(false);
      expect(webhookItem?.handler).toContain(
        "https://hooks.internal.corp:8443/v1/guard",
      );
      expect(webhookItem?.handler).not.toContain("whsec_999");
      expect(webhookItem?.handler).not.toContain("topsecret");

      // Embedded secrets inside error must still be scrubbed even for ADMIN
      expect(cmdItem?.error).not.toContain("sk-live-secret1234567890");
      expect(cmdItem?.error).not.toContain("whsec_999");
      expect(cmdItem?.error).not.toContain("topsecret");
      expect(cmdItem?.error).not.toContain(
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      );
    });

    it("clamps hook-traces limit defensively to 1..100", async () => {
      const { service } = makeHookHarness();
      const overMax = await service.getHookTraces(SESSION_ID, OWNER_USER, 999);
      expect(overMax.limit).toBe(100);

      const underMin = await service.getHookTraces(SESSION_ID, OWNER_USER, 0);
      expect(underMin.limit).toBe(1);
      expect(underMin.items).toHaveLength(1);
    });
  });

  describe("Confinement honesty labeling", () => {
    it("rates strict_confined + failClosedWhenUnavailable + restricted network as enforced", () => {
      const result = classifySandboxConfinement(
        makeSandboxDto({
          mode: "strict_confined",
          failClosedWhenUnavailable: true,
          networkMode: "none",
        }),
      );
      expect(result.confinementHonesty).toBe("enforced");
      expect(result.resolvedMode).toBe("strict_confined");
      expect(result.networkMode).toBe("none");
      expect(result.confinementNote).toContain(
        "failClosedWhenUnavailable=true",
      );
    });

    it("downgrades strict_confined to best_effort when failClosedWhenUnavailable=false or networkMode=unrestricted", () => {
      const degradeAllowed = classifySandboxConfinement(
        makeSandboxDto({
          mode: "strict_confined",
          failClosedWhenUnavailable: false,
          networkMode: "none",
        }),
      );
      expect(degradeAllowed.confinementHonesty).toBe("best_effort");
      expect(degradeAllowed.confinementNote).toContain(
        "failClosedWhenUnavailable=false",
      );

      const openNetwork = classifySandboxConfinement(
        makeSandboxDto({
          mode: "strict_confined",
          failClosedWhenUnavailable: true,
          networkMode: "unrestricted",
        }),
      );
      expect(openNetwork.confinementHonesty).toBe("best_effort");
      expect(openNetwork.confinementNote).toContain("networkMode=unrestricted");
    });

    it("rates workspace_only and standard modes honestly as best_effort", () => {
      const baseline = classifySandboxConfinement(
        makeSandboxDto({
          mode: "workspace_only",
          networkMode: "none",
          hasMatchedPolicy: false,
          appliedPolicies: [],
        }),
      );
      expect(baseline.confinementHonesty).toBe("best_effort");
      expect(baseline.confinementNote).toContain("default baseline");

      const standard = classifySandboxConfinement(
        makeSandboxDto({
          mode: "standard",
          networkMode: "allowlist",
          hasMatchedPolicy: true,
        }),
      );
      expect(standard.confinementHonesty).toBe("best_effort");
    });

    it("rates disabled or unavailable sandbox as unconfined", () => {
      const disabled = classifySandboxConfinement(
        makeSandboxDto({ mode: "disabled", networkMode: "unrestricted" }),
      );
      expect(disabled.confinementHonesty).toBe("unconfined");
      expect(disabled.resolvedMode).toBe("disabled");

      const unwired = classifySandboxConfinement(null, "unwired");
      expect(unwired.confinementHonesty).toBe("unconfined");
      expect(unwired.resolvedMode).toBe("unknown");
      expect(unwired.networkMode).toBe("unknown");
    });
  });

  describe("Fail-open on missing/unmigrated tables (PG 42P01)", () => {
    it("detects PG 42P01 and undefined_table variants accurately", () => {
      expect(isMissingTableError(makeMissingTableErr("agent_hook_runs"))).toBe(
        true,
      );
      expect(isMissingTableError({ code: "42P01" })).toBe(true);
      expect(
        isMissingTableError(new Error("SQLITE_ERROR: no such table: foo")),
      ).toBe(true);
      expect(isMissingTableError(new Error("connection refused"))).toBe(false);
    });

    it("returns a safe, complete manifest without crashing when all optional tables return 42P01", async () => {
      const { service } = createHarness({
        missingTables: {
          toolCalls: true,
          durableApprovals: true,
          hookRuns: true,
          lifecycleHooks: true,
          credentialGrants: true,
          envBindings: true,
          sandbox: true,
        },
      });

      const manifest = await service.getManifest(SESSION_ID, OWNER_USER);
      expect(manifest.session.sessionId).toBe(SESSION_ID);
      expect(manifest.toolSurface).toEqual({
        observedTools: [],
        durableGrants: [],
      });
      expect(manifest.sandbox).toMatchObject({
        resolvedMode: "unknown",
        networkMode: "unknown",
        allowedHostsCount: 0,
        writablePathsCount: 0,
        confinementHonesty: "unconfined",
      });
      expect(manifest.hooks).toEqual({
        totalRuns: 0,
        blockedCount: 0,
        escalatedCount: 0,
        recentTraces: [],
      });
      expect(manifest.credentials).toEqual({
        boundCount: 0,
        secretValuesExposed: false,
      });

      const traces = await service.getHookTraces(SESSION_ID, OWNER_USER);
      expect(traces).toEqual({
        sessionId: SESSION_ID,
        total: 0,
        limit: 50,
        items: [],
      });
    });

    it("still returns hook traces with fallback names when only agent_lifecycle_hooks is missing (42P01)", async () => {
      const { service } = createHarness({
        hookRuns: [
          {
            id: "99999999-9999-4999-8999-000000000010",
            hookId: HOOK_CMD_ID,
            event: "PreToolUse",
            decision: "deny",
            status: "ok",
            durationMs: 15,
          },
        ],
        missingTables: {
          lifecycleHooks: true,
        },
      });

      const traces = await service.getHookTraces(SESSION_ID, ADMIN_USER);
      expect(traces.total).toBe(1);
      expect(traces.items[0].hookName).toBe(`hook:${HOOK_CMD_ID.slice(0, 8)}`);
      expect(traces.items[0].handlerType).toBeNull();
      expect(traces.items[0].handler).toBeNull();
    });

    it("degrades sandbox to unconfined when SandboxPolicyService is omitted", async () => {
      const { service } = createHarness({ omitSandboxService: true });
      const manifest = await service.getManifest(SESSION_ID, OWNER_USER);
      expect(manifest.sandbox.confinementHonesty).toBe("unconfined");
      expect(manifest.sandbox.resolvedMode).toBe("unknown");
    });
  });
});

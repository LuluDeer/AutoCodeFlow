/**
 * 工具执行器安全与溢写回归单测（BUG-BE-02 / BUG-BE-03 / BUG-BE-10 / BUG-BE-12）：
 *
 * 1. BUG-BE-02：
 *    - 工具成功且输出超大时，溢写只接收脱敏后的 `finalized.sanitizedSerialized`（明文密钥绝不落盘）；
 *    - 工具返回 `{ isError: true }` 且 `data` 超大时，不触发溢写且绝不覆盖 `【调用失败】...` 观察结果。
 * 2. BUG-BE-03 & BUG-BE-10（工具执行器侧）：
 *    - 先匹配 DurableApproval（仅消费基础策略/边界的 NEED_APPROVAL），再执行 PreToolUse 单向收紧；
 *    - PreToolUse 仅接收一次性人工审批重放键 `approvedKey`，绝不接收 `durable:...`，
 *      确保 PreToolUse 的 `ask`/`deny` 不可被持久化票据绕过；
 *    - `tryConsumeDurableApprovalIfNeeded` 对 `scopeJson.projectId` 与单元素 `scopeJson.projects` 兜底读取。
 * 3. BUG-BE-12：
 *    - 工具返回 `{ isError: true }` 时分派 `PostToolUseFailure` 并携带 `error: result.errorMessage ?? "unknown"`，
 *      不再误触发 `PostToolUse`；成功时仍分派 `PostToolUse`。
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { Repository } from "typeorm";
import { ConfigService } from "@nestjs/config";

import { ToolExecutorService } from "../tool-executor.service";
import {
  applyPreToolLifecycleHooks,
  tryConsumeDurableApprovalIfNeeded,
  createEmptyToolExecutorExtensionPorts,
} from "../tool-executor.extensions.util";
import {
  AgentBoundaryService,
  type BoundaryVerdict,
} from "../../boundary/agent-boundary.service";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { AgentSpillService } from "../../spill/spill.service";
import type { AgentSpillArtifact } from "../../spill/entities/agent-spill-artifact.entity";
import { AGENT_TOOL_BY_NAME } from "../tool-registry";
import { toolLedger } from "./tool-ledger.fixture";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const TASK_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const EMPLOYEE_ID = "44444444-4444-4444-8444-444444444444";

class InMemorySpillArtifactRepo {
  rows: AgentSpillArtifact[] = [];

  create(input: Partial<AgentSpillArtifact>): AgentSpillArtifact {
    return {
      id: input.id ?? randomUUID(),
      sessionId: input.sessionId ?? "",
      toolCallId: input.toolCallId ?? null,
      toolName: input.toolName ?? null,
      path: input.path ?? "",
      bytes: input.bytes ?? 0,
      sha256: input.sha256 ?? "",
      expiresAt: input.expiresAt ?? null,
      createdAt: input.createdAt ?? new Date(),
    } as AgentSpillArtifact;
  }

  async save(row: AgentSpillArtifact): Promise<AgentSpillArtifact> {
    this.rows.push({ ...row });
    return { ...row };
  }
}

function createHarness(opts?: {
  writeRequiresApproval?: boolean;
  apiResult?: { data: unknown; isError: boolean; errorMessage?: string };
  existingApproval?: Record<string, unknown> | null;
}) {
  const boundary = new AgentBoundaryService({
    get: (key: string) => {
      if (key === "agent.policy.writeRequiresApproval") {
        return opts?.writeRequiresApproval ?? true;
      }
      return undefined;
    },
  } as unknown as ConfigService);
  const ledger = toolLedger();
  jest.spyOn(ledger.service, "markWaiting").mockResolvedValue(undefined);
  const api = {
    invoke: jest.fn(
      async () => opts?.apiResult ?? { data: { ok: true }, isError: false },
    ),
  };
  const approvals = {
    request: jest.fn(async (v: unknown) => v),
    buildKey: (sessionId: string, toolName: string, args: unknown) =>
      `apr-${sessionId}-${toolName}-${JSON.stringify(args ?? null)}`,
    findByKey: jest.fn(async () => opts?.existingApproval ?? null),
    findActiveSessionGrant: jest.fn(async () => null),
    consume: jest.fn(async () => true),
    explainConsumeFailure: jest.fn(async () => "not_granted"),
  };
  const svc = new ToolExecutorService(
    boundary,
    ledger.service,
    api as never,
    { approvalRequested: jest.fn(async () => undefined) } as never,
    approvals as never,
    {
      getBySlug: jest.fn(async () => ({ id: "sop-1" })),
      getClarificationScopeInfo: jest.fn(async () => null),
    } as never,
  );
  return { svc, api, approvals, ledger, boundary };
}

function chatSession(patch: Partial<AgentSession> = {}): AgentSession {
  return {
    id: SESSION_ID,
    kind: "chat",
    scopeJson: { unrestricted: true },
    contextJson: {},
    parentSessionId: null,
    ...patch,
  } as unknown as AgentSession;
}

function makeCall(name: string, args: Record<string, unknown>, id = "call-1") {
  return {
    id,
    function: { name, arguments: JSON.stringify(args) },
  };
}

function makeHookSummary(
  decision: "allow" | "ask" | "deny",
  hookName = "sec-hook",
) {
  return {
    decision,
    additionalContext:
      decision === "allow" ? undefined : `hook-${decision}-reason`,
    results: [
      {
        hookId: "h-1",
        hookName,
        decision,
        matched: true,
        failed: false,
      },
    ],
  };
}

describe("ToolExecutorService 安全与溢写回归（BUG-BE-02 / 03 / 10 / 12）", () => {
  describe("BUG-BE-02：溢写只吃脱敏文本 + isError 结果绝不被溢写覆盖", () => {
    let tmpRoot: string;

    beforeEach(() => {
      tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tool-exec-spill-sec-"));
    });

    afterEach(() => {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    });

    it("超大成功结果含密钥时，传给 spillService 的是脱敏后的 sanitizedSerialized 且磁盘文件零明文", async () => {
      const bearerSecret = "live_bearer_secret_9988776655";
      const tokenFieldSecret = "raw_token_field_secret_112233";
      const envSecret = "autoflow_env_secret_445566";
      const largeLogs = Array.from(
        { length: 120 },
        (_, i) => `line-${i}: normal operational log entry padding text`,
      );
      const { svc } = createHarness({
        apiResult: {
          isError: false,
          data: {
            token: tokenFieldSecret,
            authHeader: `Authorization: Bearer ${bearerSecret}`,
            envLine: `AUTOFLOW_TOKEN=${envSecret}`,
            logs: largeLogs,
          },
        },
      });

      const spillRepo = new InMemorySpillArtifactRepo();
      const realSpill = new AgentSpillService(
        spillRepo as unknown as Repository<AgentSpillArtifact>,
        {
          requireById: jest.fn(async (id: string) => ({
            id,
            createdBy: "user:alice",
          })),
        } as unknown as AgentSessionService,
        { baseDir: path.join(tmpRoot, "spill"), maxChars: 100, ttlMs: 60_000 },
      );
      const spillSpy = jest.spyOn(realSpill, "maybeSpillToolOutput");
      svc.setSpillService(realSpill);

      const out = await svc.execute(
        chatSession(),
        makeCall("list_tasks", { page: 1 }),
        "step-1",
      );

      expect(spillSpy).toHaveBeenCalledTimes(1);
      const passedOutput = spillSpy.mock.calls[0][4];
      expect(passedOutput).not.toContain(bearerSecret);
      expect(passedOutput).not.toContain(tokenFieldSecret);
      expect(passedOutput).not.toContain(envSecret);

      expect(out.truncated).toBe(true);
      expect(out.content).toContain("[SPILL:");
      expect(out.content).not.toContain(bearerSecret);
      expect(out.content).not.toContain(tokenFieldSecret);
      expect(out.content).not.toContain(envSecret);

      expect(spillRepo.rows).toHaveLength(1);
      const diskText = fs.readFileSync(spillRepo.rows[0].path, "utf8");
      expect(diskText).not.toContain(bearerSecret);
      expect(diskText).not.toContain(tokenFieldSecret);
      expect(diskText).not.toContain(envSecret);
    });

    it("工具返回 { isError: true } 且 data 超大时，不触发溢写且保留【调用失败】文案", async () => {
      const largeErrorPayload = {
        lines: Array.from(
          { length: 150 },
          (_, i) => `stack-frame-${i}: something failed in upstream gateway`,
        ),
      };
      const { svc } = createHarness({
        apiResult: {
          isError: true,
          errorMessage: "upstream gateway returned 502",
          data: largeErrorPayload,
        },
      });
      const maybeSpillToolOutput = jest.fn(async () => ({
        content: "SPILLED_SUCCESS_OVERWRITE",
        truncated: true,
        spilled: true,
        spillId: "sp-1",
        locator: "[SPILL:sp-1]",
        totalChars: 9999,
      }));
      svc.setSpillService({ maybeSpillToolOutput });

      const out = await svc.execute(
        chatSession(),
        makeCall("list_tasks", { page: 1 }),
        "step-err",
      );

      expect(maybeSpillToolOutput).not.toHaveBeenCalled();
      expect(out.content).toBe("【调用失败】upstream gateway returned 502");
      expect(out.truncated).toBe(false);
    });
  });

  describe("BUG-BE-03 & BUG-BE-10：PreToolUse 单向收紧不可被 DurableApproval 绕过", () => {
    it("基础策略 ALLOW + 存在持久化票据 + PreToolUse 返回 ask ⇒ 仍需人工审批，不执行工具且不消费持久化票据", async () => {
      const { svc, api } = createHarness();
      const tryConsumeMatch = jest.fn(async () => ({
        matched: true as const,
        approval: { id: "dur-1" } as never,
      }));
      const runHooks = jest.fn(async () => makeHookSummary("ask", "guard-ask"));
      svc.setDurableApprovals({ tryConsumeMatch } as never);
      svc.setLifecycleHooks({ runHooks } as never);

      const out = await svc.execute(
        chatSession(),
        makeCall("list_tasks", { page: 1 }),
        null,
      );

      expect(out.needsApproval).toBe(true);
      expect(out.content).toContain("【需人工审批，已提交审批单】");
      expect(api.invoke).not.toHaveBeenCalled();
      expect(tryConsumeMatch).not.toHaveBeenCalled();
      expect(runHooks).toHaveBeenCalledWith(
        "PreToolUse",
        expect.objectContaining({
          sessionId: SESSION_ID,
          toolName: "list_tasks",
        }),
        expect.any(Object),
      );
    });

    it("基础策略 NEED_APPROVAL + 持久化票据命中 + PreToolUse 返回 ask ⇒ 先跑 durable 再跑 PreToolUse（不传 durable 键），仍要求人工审批", async () => {
      const callOrder: string[] = [];
      const { svc, api } = createHarness({ writeRequiresApproval: true });
      const tryConsumeMatch = jest.fn(async () => {
        callOrder.push("durable");
        return {
          matched: true as const,
          approval: { id: "dur-2" } as never,
        };
      });
      const runHooks = jest.fn(async () => {
        callOrder.push("preToolHook");
        return makeHookSummary("ask", "strict-ask-hook");
      });
      svc.setDurableApprovals({ tryConsumeMatch } as never);
      svc.setLifecycleHooks({ runHooks } as never);

      const out = await svc.execute(
        chatSession(),
        makeCall("trigger_task", { taskId: TASK_ID }),
        null,
      );

      expect(callOrder).toEqual(["durable", "preToolHook"]);
      expect(out.needsApproval).toBe(true);
      expect(out.content).toContain("【需人工审批，已提交审批单】");
      expect(out.content).toContain("strict-ask-hook");
      expect(api.invoke).not.toHaveBeenCalled();
    });

    it("基础策略 NEED_APPROVAL + 持久化票据命中 + PreToolUse 返回 deny ⇒ 拒绝执行", async () => {
      const { svc, api } = createHarness({ writeRequiresApproval: true });
      svc.setDurableApprovals({
        tryConsumeMatch: jest.fn(async () => ({
          matched: true as const,
          approval: { id: "dur-3" } as never,
        })),
      } as never);
      svc.setLifecycleHooks({
        runHooks: jest.fn(async () => makeHookSummary("deny", "block-hook")),
      } as never);

      const out = await svc.execute(
        chatSession(),
        makeCall("trigger_task", { taskId: TASK_ID }),
        null,
      );

      expect(out.needsApproval).toBeUndefined();
      expect(out.content).toContain("【调用被拒绝】");
      expect(out.content).toContain("block-hook");
      expect(api.invoke).not.toHaveBeenCalled();
    });

    it("基础策略 NEED_APPROVAL + 持久化票据命中 + PreToolUse 返回 allow ⇒ 正常放行且不触发一次性审批 consume", async () => {
      const { svc, api, approvals } = createHarness({
        writeRequiresApproval: true,
      });
      svc.setDurableApprovals({
        tryConsumeMatch: jest.fn(async () => ({
          matched: true as const,
          approval: { id: "dur-4" } as never,
        })),
      } as never);
      svc.setLifecycleHooks({
        runHooks: jest.fn(async () => makeHookSummary("allow")),
      } as never);

      const out = await svc.execute(
        chatSession(),
        makeCall("trigger_task", { taskId: TASK_ID }),
        null,
      );

      expect(out.needsApproval).toBeUndefined();
      expect(api.invoke).toHaveBeenCalledTimes(1);
      expect(approvals.consume).not.toHaveBeenCalled();
    });

    it("持一次性人工审批重放键（granted）+ PreToolUse 返回 ask ⇒ 满足 ask 并执行工具、消费一次性单", async () => {
      const { svc, api, approvals, boundary } = createHarness({
        writeRequiresApproval: true,
      });
      // 读取与执行器同一套策略指纹，模拟已批准的一次性人工审批单
      const fp = (
        svc as unknown as { currentPolicyFingerprint: () => string | null }
      ).currentPolicyFingerprint();
      expect(fp).toBeTruthy();
      expect(boundary).toBeDefined();
      approvals.findByKey.mockResolvedValue({
        id: "appr-row-1",
        status: "granted",
        policyFingerprint: fp,
      } as never);
      svc.setLifecycleHooks({
        runHooks: jest.fn(async () =>
          makeHookSummary("ask", "manual-ask-hook"),
        ),
      } as never);

      const out = await svc.execute(
        chatSession(),
        makeCall("trigger_task", { taskId: TASK_ID }),
        null,
      );

      expect(out.needsApproval).toBeUndefined();
      expect(api.invoke).toHaveBeenCalledTimes(1);
      expect(approvals.consume).toHaveBeenCalledTimes(1);
    });

    it("applyPreToolLifecycleHooks 防御性过滤 durable:... 前缀键，绝不放行 ask", async () => {
      const ports = createEmptyToolExecutorExtensionPorts();
      ports.lifecycleHooks = {
        runHooks: jest.fn(async () => makeHookSummary("ask", "defense-hook")),
      } as never;
      const spec = AGENT_TOOL_BY_NAME.get("list_tasks")!;
      const allowVerdict: BoundaryVerdict = {
        kind: "ALLOW",
        spec,
        approvedApprovalKey: "durable:dur-99",
      };

      const next = await applyPreToolLifecycleHooks(ports, {
        session: chatSession(),
        toolName: "list_tasks",
        toolArgs: { page: 1 },
        verdict: allowVerdict,
        approvedApprovalKey: "durable:dur-99",
        onWarn: jest.fn(),
      });

      expect(next.kind).toBe("NEED_APPROVAL");
    });

    it("tryConsumeDurableApprovalIfNeeded 兜底读取 scopeJson.projectId 与单元素 scopeJson.projects（BUG-BE-10）", async () => {
      const spec = AGENT_TOOL_BY_NAME.get("trigger_task")!;
      const needApproval: BoundaryVerdict = {
        kind: "NEED_APPROVAL",
        spec,
        message: "需审批",
        approvalCause: "write_policy",
      };

      const runWithSession = async (session: AgentSession) => {
        const tryConsumeMatch = jest.fn(
          async (_ctx: {
            projectId?: string | null;
            employeeId?: string | null;
          }) => ({
            matched: false as const,
            approval: null,
          }),
        );
        const ports = createEmptyToolExecutorExtensionPorts();
        ports.durableApprovals = { tryConsumeMatch } as never;
        await tryConsumeDurableApprovalIfNeeded(ports, {
          session,
          toolName: "trigger_task",
          toolArgs: { taskId: TASK_ID },
          verdict: needApproval,
          approvedKey: null,
          currentPolicyFingerprint: "a".repeat(64),
        });
        const firstArg = tryConsumeMatch.mock.calls[0]?.[0];
        expect(firstArg).toBeDefined();
        return firstArg!;
      };

      // 1) contextJson 缺 projectId，兜底读取 scopeJson.projectId
      const fromScopeProjectId = await runWithSession(
        chatSession({
          contextJson: { employeeId: EMPLOYEE_ID },
          scopeJson: { projectId: PROJECT_ID },
        }),
      );
      expect(fromScopeProjectId.projectId).toBe(PROJECT_ID);
      expect(fromScopeProjectId.employeeId).toBe(EMPLOYEE_ID);

      // 2) contextJson / scopeJson.projectId 皆缺失，兜底读取单元素 scopeJson.projects
      const fromSingleProjects = await runWithSession(
        chatSession({
          contextJson: {},
          scopeJson: { projects: [PROJECT_ID] },
        }),
      );
      expect(fromSingleProjects.projectId).toBe(PROJECT_ID);

      // 3) scopeJson.projects 含多个项目（歧义）⇒ 保守返回 null
      const fromMultiProjects = await runWithSession(
        chatSession({
          contextJson: {},
          scopeJson: { projects: [PROJECT_ID, TASK_ID] },
        }),
      );
      expect(fromMultiProjects.projectId).toBeNull();

      // 4) contextJson.projectId 优先于 scopeJson.projectId
      const fromContextPriority = await runWithSession(
        chatSession({
          contextJson: { projectId: TASK_ID },
          scopeJson: { projectId: PROJECT_ID },
        }),
      );
      expect(fromContextPriority.projectId).toBe(TASK_ID);
    });
  });

  describe("BUG-BE-12：工具返回 { isError: true } 分派 PostToolUseFailure 而非 PostToolUse", () => {
    it("工具返回 { isError: true, errorMessage } ⇒ 触发 PostToolUseFailure 并携带 error", async () => {
      const { svc } = createHarness({
        apiResult: {
          isError: true,
          errorMessage: "permission denied on target",
          data: { code: 403 },
        },
      });
      const runHooks = jest.fn(async (_event: string, _payload: unknown) =>
        makeHookSummary("allow"),
      );
      svc.setLifecycleHooks({ runHooks } as never);

      await svc.execute(
        chatSession(),
        makeCall("list_tasks", { page: 2 }),
        null,
      );

      const postCalls = runHooks.mock.calls.filter(
        ([event]) => event === "PostToolUse" || event === "PostToolUseFailure",
      );
      expect(postCalls).toHaveLength(1);
      expect(postCalls[0][0]).toBe("PostToolUseFailure");
      expect(postCalls[0][1]).toEqual({
        sessionId: SESSION_ID,
        toolName: "list_tasks",
        input: { page: 2 },
        error: "permission denied on target",
      });
    });

    it("工具返回 { isError: true } 且未提供 errorMessage ⇒ PostToolUseFailure 的 error 兜底为 unknown", async () => {
      const { svc } = createHarness({
        apiResult: { isError: true, data: null },
      });
      const runHooks = jest.fn(async (_event: string, _payload: unknown) =>
        makeHookSummary("allow"),
      );
      svc.setLifecycleHooks({ runHooks } as never);

      await svc.execute(
        chatSession(),
        makeCall("list_tasks", { page: 1 }),
        null,
      );

      const postCalls = runHooks.mock.calls.filter(
        ([event]) => event === "PostToolUse" || event === "PostToolUseFailure",
      );
      expect(postCalls).toHaveLength(1);
      expect(postCalls[0][0]).toBe("PostToolUseFailure");
      expect(postCalls[0][1]).toEqual({
        sessionId: SESSION_ID,
        toolName: "list_tasks",
        input: { page: 1 },
        error: "unknown",
      });
    });

    it("工具返回 { isError: false } ⇒ 触发 PostToolUse（不含 error 字段）", async () => {
      const { svc } = createHarness({
        apiResult: { isError: false, data: { items: [] } },
      });
      const runHooks = jest.fn(async (_event: string, _payload: unknown) =>
        makeHookSummary("allow"),
      );
      svc.setLifecycleHooks({ runHooks } as never);

      await svc.execute(
        chatSession(),
        makeCall("list_tasks", { page: 1 }),
        null,
      );

      const postCalls = runHooks.mock.calls.filter(
        ([event]) => event === "PostToolUse" || event === "PostToolUseFailure",
      );
      expect(postCalls).toHaveLength(1);
      expect(postCalls[0][0]).toBe("PostToolUse");
      expect(postCalls[0][1]).toEqual({
        sessionId: SESSION_ID,
        toolName: "list_tasks",
        input: { page: 1 },
      });
    });
  });
});

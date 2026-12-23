/**
 * 工具 schema 保真度（F1，本轮审计）：**声明里没有的键，agent 永远传不进来**。
 *
 * ## 为什么这比"少一个字段"严重
 *
 * MCP SDK 把工具注册时给的原始 shape 归一成 `z.object(shape)` 再 parse，zod 默认
 * **剥掉未声明的键**（strip）。于是：
 *   · `update_application{mutexGroupId}` → 服务端只收到 `PUT … body={}`，而后端
 *     对空 patch 直接跳过写入并返回 200（还落一条 application.update 审计）；
 *   · `create_application{approvalRequired:true}` → 服务端收到 `{name,version,runtime}`，
 *     应用落库时审批门为 false —— 之后每次部署都直接下发，第二人审批被**静默取消**。
 * 两件事在调用方看来都是"成功"。这与「字段名拼错」不同：拼错至少有 400，
 * 剥键是**无声的**，所以必须用「走一遍 SDK 的 parse」来测，而不是直接把 args
 * 塞进 handler（后者会让这个缺陷永远绿——本文件存在的理由）。
 *
 * 反证：从 shape 里删掉任一字段 → 下面的断言立刻红（要么键不在 body 里，
 * 要么变成 NO_UPDATABLE_FIELDS）。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";

type ToolResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
};
type ToolHandler = (args: Record<string, unknown>) => Promise<ToolResult>;
interface RegisteredTool {
  name: string;
  schema: Record<string, z.ZodTypeAny>;
  handler: ToolHandler;
}

import {
  registerTaskTools,
  registerApplicationTools,
  registerMutexTools,
  registerDeploymentTools,
  registerExecutorTools,
  registerObservabilityTools,
  registerAuditTools,
  registerProjectTools,
  registerSopTools,
  registerTurnaroundTools,
} from "../tools";
import { RFC_UUID_ID, UUID_PATH_ID } from "../tools/shared";

function setup() {
  const tools = new Map<string, RegisteredTool>();
  const call = vi.fn().mockResolvedValue({ ok: true });
  const server = {
    tool: (
      name: string,
      _description: string,
      schema: Record<string, z.ZodTypeAny>,
      fourth: unknown,
      fifth?: ToolHandler,
    ) => {
      tools.set(name, {
        name,
        schema,
        handler: (fifth ?? fourth) as ToolHandler,
      });
    },
  };
  for (const fn of [
    registerTaskTools,
    registerApplicationTools,
    registerMutexTools,
    registerDeploymentTools,
    registerExecutorTools,
    registerObservabilityTools,
    registerAuditTools,
    registerProjectTools,
    registerSopTools,
    registerTurnaroundTools,
  ]) {
    fn(server as never, call as never);
  }
  return { tools, call };
}

/**
 * 走一遍 SDK 的解析：`z.object(shape).parse(args)`。
 * 这就是生产里发生的事——未声明的键在这里被剥掉。
 */
async function invoke(
  tools: Map<string, RegisteredTool>,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const tool = tools.get(name);
  if (!tool) throw new Error(`tool not registered: ${name}`);
  const parsed = z.object(tool.schema).parse(args) as Record<string, unknown>;
  return tool.handler(parsed);
}

const bodyOf = (call: ReturnType<typeof vi.fn>, n = 0) =>
  call.mock.calls[n]?.[2] as Record<string, unknown> | undefined;

let tools: Map<string, RegisteredTool>;
let call: ReturnType<typeof vi.fn>;

beforeEach(() => {
  ({ tools, call } = setup());
  call.mockClear();
  call.mockResolvedValue({ ok: true });
});

describe("update_application：声明的字段必须真的到达 HTTP body", () => {
  it("mutexGroupId 能穿过 SDK 解析并进入 PUT body（工具描述就是这么教用户的）", async () => {
    await invoke(tools, "update_application", {
      applicationId: "11111111-1111-4111-8111-111111111111",
      mutexGroupId: "22222222-2222-4222-8222-222222222222",
    });
    expect(call.mock.calls[0][0]).toBe("PUT");
    expect(bodyOf(call)).toEqual({
      mutexGroupId: "22222222-2222-4222-8222-222222222222",
    });
  });

  it("approvalRequired 关掉也要能传（关掉它 = 恢复直接派发，属安全相关变更）", async () => {
    await invoke(tools, "update_application", {
      applicationId: "11111111-1111-4111-8111-111111111111",
      approvalRequired: false,
    });
    // 关键：false 不是 undefined，必须原样发出去（被 strip 会变成"没改"）
    expect(bodyOf(call)).toEqual({ approvalRequired: false });
  });

  it("mutexGroupId: null 表示退出互斥组（显式 null 不能被当成「没传」丢掉）", async () => {
    await invoke(tools, "update_application", {
      applicationId: "11111111-1111-4111-8111-111111111111",
      mutexGroupId: null,
    });
    expect(bodyOf(call)).toEqual({ mutexGroupId: null });
  });

  it("一个可写字段都没传 → isError + NO_UPDATABLE_FIELDS（不再假成功）", async () => {
    const res = await invoke(tools, "update_application", {
      applicationId: "11111111-1111-4111-8111-111111111111",
    });
    expect(res.isError).toBe(true);
    const payload = JSON.parse(res.content[0].text);
    expect(payload.error).toBe("NO_UPDATABLE_FIELDS");
    // 列出可写字段，agent 能自我纠正而不是反复试
    expect(payload.message).toContain("mutexGroupId");
    expect(call).not.toHaveBeenCalled();
  });
});

describe("update_task：CreateTaskDto 的写面字段不能缺", () => {
  const taskId = "33333333-3333-4333-8333-333333333333";

  it("projectId / alarmChannels / runbook / runtimeVersion / retryDelay 全部到达 PATCH body", async () => {
    await invoke(tools, "update_task", {
      taskId,
      projectId: "44444444-4444-4444-8444-444444444444",
      alarmChannels: ["ops@example.com"],
      runbook: "## 处置\n先看日志",
      runtimeVersion: "3.12",
      retryDelay: 30,
    });
    expect(call.mock.calls[0][0]).toBe("PATCH");
    expect(bodyOf(call)).toEqual({
      projectId: "44444444-4444-4444-8444-444444444444",
      alarmChannels: ["ops@example.com"],
      runbook: "## 处置\n先看日志",
      runtimeVersion: "3.12",
      retryDelay: 30,
    });
  });

  it("codeSource / retryableErrors 同批生效（含显式 null 清除声明）", async () => {
    await invoke(tools, "update_task", {
      taskId,
      codeSource: "application_zip",
      retryableErrors: ["ETIMEDOUT", "429"],
    });
    expect(bodyOf(call)).toEqual({
      codeSource: "application_zip",
      retryableErrors: ["ETIMEDOUT", "429"],
    });

    call.mockClear();
    await invoke(tools, "update_task", { taskId, codeSource: null });
    expect(bodyOf(call)).toEqual({ codeSource: null });
  });

  it("runOnUpstreamFailure：失败边开关 create 能设，update 也必须能改", async () => {
    // UpdateTaskDto = PartialType(CreateTaskDto) 继承 runOnUpstreamFailure（G6 失败边），
    // 后端 taskPatchFromDto 会把 DTO 里出现的键逐字写进列级 patch。MCP update_task
    // 若漏声明该键，z.object(shape).parse 会静默剥掉它 → PATCH body={} →
    // NO_UPDATABLE_FIELDS（或改不动列），调用方看到失败/假成功却无从纠正。
    const res = await invoke(tools, "update_task", {
      taskId,
      runOnUpstreamFailure: false,
    });
    expect(res.isError).toBeUndefined();
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0][0]).toBe("PATCH");
    expect(bodyOf(call)).toEqual({ runOnUpstreamFailure: false });

    call.mockClear();
    await invoke(tools, "update_task", {
      taskId,
      runOnUpstreamFailure: true,
    });
    expect(bodyOf(call)).toEqual({ runOnUpstreamFailure: true });
  });

  it("约束与后端 DTO 同口径：runtimeVersion 必须 major.minor、retryDelay 0..86400", async () => {
    await expect(
      invoke(tools, "update_task", { taskId, runtimeVersion: "3" }),
    ).rejects.toThrow();
    await expect(
      invoke(tools, "update_task", { taskId, retryDelay: 86_401 }),
    ).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });

  it("retryableErrors 元素不得含逗号（simple-array 落库会被劈成两条）", async () => {
    await expect(
      invoke(tools, "update_task", { taskId, retryableErrors: ["a,b"] }),
    ).rejects.toThrow();
  });

  it("空 patch → isError + NO_UPDATABLE_FIELDS，不发出 PATCH", async () => {
    const res = await invoke(tools, "update_task", { taskId });
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.content[0].text).error).toBe("NO_UPDATABLE_FIELDS");
    expect(call).not.toHaveBeenCalled();
  });
});

describe("UUID 路径 id 只校验形状，不校验 RFC 4122 版本位（默认项目 version=0）", () => {
  const DEFAULT_PROJECT_ID = "00000000-0000-0000-0000-000000000001";
  const taskId = "33333333-3333-4333-8333-333333333333";

  it("get_project_members 接受默认项目 id 并把原值拼进路径（旧实现 z.string().uuid() 必红）", async () => {
    await invoke(tools, "get_project_members", {
      projectId: DEFAULT_PROJECT_ID,
    });
    expect(call.mock.calls[0][0]).toBe("GET");
    expect(call.mock.calls[0][1]).toBe(`/projects/${DEFAULT_PROJECT_ID}/members`);
  });

  it("update_task.projectId 接受默认项目 id 并进入 PATCH body（旧实现 z.string().uuid() 必红）", async () => {
    await invoke(tools, "update_task", {
      taskId,
      projectId: DEFAULT_PROJECT_ID,
    });
    expect(call.mock.calls[0][0]).toBe("PATCH");
    expect(call.mock.calls[0][1]).toBe(`/tasks/${taskId}`);
    expect(bodyOf(call)).toEqual({ projectId: DEFAULT_PROJECT_ID });
  });

  it("反证：路径穿越 / urn / 花括号 / 空串仍被 SDK 入站拒绝，且不会发起调用", async () => {
    for (const bad of [
      "../etc/passwd",
      "urn:uuid:00000000-0000-0000-0000-000000000001",
      "{00000000-0000-0000-0000-000000000001}",
      "",
    ]) {
      await expect(
        invoke(tools, "get_project_members", { projectId: bad }),
      ).rejects.toThrow();
    }
    expect(call).not.toHaveBeenCalled();
  });
});

/**
 * 后端 DTO 的 `mutexGroupId` / `executorId` 是原生 `@IsUUID()`（不是上面那条
 * `@IsUuidShape`）——形状校验放过去只会在后端吃 400。这里钉死两件事：
 *   ① 怪形状在 **SDK 入站解析层**就拒，不发网络请求；
 *   ② `UUID_PATH_ID` 保持不变，默认项目 version=0 仍走宽松形状。
 */
describe("RFC UUID 入站收紧：mutexGroupId / executorId 对齐后端 @IsUUID()", () => {
  const V0 = "00000000-0000-0000-0000-000000000001"; // 默认项目 id 的形状（version=0）
  const BAD_VARIANT = "aaaa0000-0000-4000-0000-000000000002"; // variant 非 8/9/a/b
  const V4 = "22222222-2222-4222-8222-222222222222";
  const appId = "11111111-1111-4111-8111-111111111111";

  it("共享常量分工：RFC_UUID_ID 拒 v0/非标准 variant，UUID_PATH_ID 仍放行 projectId", () => {
    expect(RFC_UUID_ID.safeParse(V0).success).toBe(false);
    expect(RFC_UUID_ID.safeParse(BAD_VARIANT).success).toBe(false);
    expect(RFC_UUID_ID.safeParse(V4).success).toBe(true);
    expect(UUID_PATH_ID.safeParse(V0).success).toBe(true);
  });

  it("create_application.mutexGroupId: 怪形状入站即拒，不发 POST", async () => {
    for (const bad of [V0, BAD_VARIANT]) {
      await expect(
        invoke(tools, "create_application", {
          name: "payments", version: "1.0.0", runtime: "node", mutexGroupId: bad,
        }),
      ).rejects.toThrow();
    }
    expect(call).not.toHaveBeenCalled();
  });

  it("create_application.mutexGroupId: v4 正常进入 POST body", async () => {
    await invoke(tools, "create_application", {
      name: "payments", version: "1.0.0", runtime: "node", mutexGroupId: V4,
    });
    expect(bodyOf(call)).toMatchObject({ mutexGroupId: V4 });
  });

  it("update_application.mutexGroupId: 同口径——怪形状拒、v4 放行", async () => {
    for (const bad of [V0, BAD_VARIANT]) {
      await expect(
        invoke(tools, "update_application", { applicationId: appId, mutexGroupId: bad }),
      ).rejects.toThrow();
    }
    expect(call).not.toHaveBeenCalled();

    await invoke(tools, "update_application", { applicationId: appId, mutexGroupId: V4 });
    expect(bodyOf(call)).toEqual({ mutexGroupId: V4 });
  });

  it("deploy_application.executorId: 怪形状入站即拒，v4 放行", async () => {
    for (const bad of [V0, BAD_VARIANT]) {
      await expect(
        invoke(tools, "deploy_application", { applicationId: appId, executorId: bad }),
      ).rejects.toThrow();
    }
    expect(call).not.toHaveBeenCalled();

    call.mockResolvedValueOnce({ id: "d1", status: "running", executorId: V4 });
    await invoke(tools, "deploy_application", { applicationId: appId, executorId: V4 });
    expect(bodyOf(call)).toMatchObject({ executorId: V4 });
  });

  it("deploy_app.executorId: 同口径（两条部署工具不能一松一紧）", async () => {
    for (const bad of [V0, BAD_VARIANT]) {
      await expect(
        invoke(tools, "deploy_app", { appName: "payments", executorId: bad }),
      ).rejects.toThrow();
    }
    expect(call).not.toHaveBeenCalled();

    call.mockResolvedValueOnce([{ id: appId, name: "payments" }]);
    call.mockResolvedValueOnce({ id: "d2", status: "running", executorId: V4 });
    await invoke(tools, "deploy_app", { appName: "payments", executorId: V4 });
    expect(bodyOf(call, 1)).toMatchObject({ executorId: V4 });
  });
});

/**
 * 第二批 UUID 收紧：**逐字段核对后端事实源后只收紧真正 @IsUUID() 的字段**。
 * 后端宽松的字段（ParseUuidShapePipe / 裸 @Param / @IsString）刻意不动，
 * 最后一条用例把这些"保持宽松"的决定也钉死，防止后续审计为改而改。
 */
describe("RFC UUID 入站收紧（第二批）：只动后端 @IsUUID() 的字段", () => {
  const V0 = "00000000-0000-0000-0000-000000000001"; // 默认项目 id（version=0）
  const BAD_VARIANT = "aaaa0000-0000-4000-0000-000000000002"; // variant 非 8/9/a/b
  const V4 = "22222222-2222-4222-8222-222222222222";
  const TASK_ID = "33333333-3333-4333-8333-333333333333";
  const APP_ID = "44444444-4444-4444-8444-444444444444";

  it("create_task.executorId：CreateTaskDto @IsUUID() —— v0/非标准 variant 入站即拒，v4 进 POST body", async () => {
    for (const bad of [V0, BAD_VARIANT]) {
      await expect(
        invoke(tools, "create_task", {
          name: "uuid-check", triggerType: "manual", executorId: bad,
        }),
      ).rejects.toThrow();
    }
    expect(call).not.toHaveBeenCalled();

    await invoke(tools, "create_task", {
      name: "uuid-check", triggerType: "manual", executorId: V4,
    });
    expect(bodyOf(call)).toMatchObject({ executorId: V4 });
  });

  it("list_artifacts.taskId / applicationId：ListArtifactRowsDto @IsUUID() —— 怪形状入站即拒，v4 进查询串", async () => {
    for (const key of ["taskId", "applicationId"] as const) {
      for (const bad of [V0, BAD_VARIANT]) {
        await expect(
          invoke(tools, "list_artifacts", { [key]: bad, page: 1, pageSize: 20 }),
        ).rejects.toThrow();
      }
    }
    expect(call).not.toHaveBeenCalled();

    await invoke(tools, "list_artifacts", {
      taskId: TASK_ID, applicationId: APP_ID, page: 1, pageSize: 20,
    });
    expect(call.mock.calls[0][1]).toContain(`taskId=${TASK_ID}`);
    expect(call.mock.calls[0][1]).toContain(`applicationId=${APP_ID}`);
  });

  it("update_task.executorId：继承 @IsUUID() —— 怪形状入站即拒，v4/null 仍进 PATCH body", async () => {
    for (const bad of [V0, BAD_VARIANT]) {
      await expect(
        invoke(tools, "update_task", { taskId: TASK_ID, executorId: bad }),
      ).rejects.toThrow();
    }
    expect(call).not.toHaveBeenCalled();

    await invoke(tools, "update_task", { taskId: TASK_ID, executorId: V4 });
    expect(bodyOf(call)).toEqual({ executorId: V4 });

    // null = 清除钉定：后端 @IsOptional() 对 null 短路，入站必须放行
    await invoke(tools, "update_task", { taskId: TASK_ID, executorId: null });
    expect(bodyOf(call, 1)).toEqual({ executorId: null });
  });

  it("projectId 保持宽松：create_task / update_task 的 projectId 仍接受 v0（守住默认项目）", async () => {
    await invoke(tools, "create_task", {
      name: "default-project", triggerType: "manual", projectId: V0,
    });
    expect(bodyOf(call)).toMatchObject({ projectId: V0 });

    await invoke(tools, "update_task", { taskId: TASK_ID, projectId: V0 });
    expect(bodyOf(call, 1)).toEqual({ projectId: V0 });
  });

  it("后端宽松字段保持 UUID_PATH_ID：v0 仍放行（executor 路径/task 路径/session 路径/executionId/applicationId）", async () => {
    // GET /executors/:id → ParseUuidShapePipe；GET /:id/metrics → 裸 @Param
    await invoke(tools, "get_executor", { executorId: V0 });
    expect(call.mock.calls[0][1]).toBe(`/executors/${V0}`);
    await invoke(tools, "get_executor_metrics", { executorId: V0 });
    expect(call.mock.calls[1][1]).toBe(`/executors/${V0}/metrics`);
    // DELETE /tasks/:id → ParseUuidShapePipe
    await invoke(tools, "delete_task", { taskId: V0 });
    expect(call.mock.calls[2][1]).toBe(`/tasks/${V0}`);
    // GET /tasks/executions/:execId/artifacts → 裸 @Param("execId")
    await invoke(tools, "list_artifacts", { executionId: V0, page: 1, pageSize: 20 });
    expect(call.mock.calls[3][1]).toBe(`/tasks/executions/${V0}/artifacts`);
    // POST /agent/sessions/:id/messages → ParseUuidShapePipe
    await invoke(tools, "send_agent_message", { sessionId: V0, content: "hi" });
    expect(call.mock.calls[4][1]).toBe(`/agent/sessions/${V0}/messages`);
    // POST /agent/sessions/:id/cancel → ParseUuidShapePipe（agent-interaction.controller.ts:133）
    await invoke(tools, "cancel_agent_session", { sessionId: V0 });
    expect(call.mock.calls[5][1]).toBe(`/agent/sessions/${V0}/cancel`);
    // POST /agent/sessions/:id/approvals/:key/grant → 裸 @Param("id")（agent.controller.ts:970）
    await invoke(tools, "decide_agent_approval", {
      sessionId: V0, approvalKey: "k1", decision: "grant",
    });
    expect(call.mock.calls[6][1]).toBe(`/agent/sessions/${V0}/approvals/k1/grant`);
    // CreateTaskDto.applicationId 只有 @IsString() —— 后端本就宽松
    await invoke(tools, "create_task", {
      name: "loose-app-id", triggerType: "manual", applicationId: V0,
    });
    expect(bodyOf(call, 7)).toMatchObject({ applicationId: V0 });
  });
});

describe("decide_agent_approval：scope 穿过 SDK 解析进入 grant body（R349）", () => {
  const SESSION_ID = "33333333-3333-4333-8333-333333333333";

  it("scope:once 进 grant body；无 scope grant 发 {}；deny 不发 body", async () => {
    await invoke(tools, "decide_agent_approval", {
      sessionId: SESSION_ID,
      approvalKey: "k1",
      decision: "grant",
      scope: "once",
    });
    expect(call.mock.calls[0]).toEqual([
      "POST",
      `/agent/sessions/${SESSION_ID}/approvals/k1/grant`,
      { scope: "once" },
    ]);

    await invoke(tools, "decide_agent_approval", {
      sessionId: SESSION_ID,
      approvalKey: "k2",
      decision: "grant",
    });
    expect(bodyOf(call, 1)).toEqual({});

    await invoke(tools, "decide_agent_approval", {
      sessionId: SESSION_ID,
      approvalKey: "k3",
      decision: "deny",
      scope: "session",
    });
    expect(call.mock.calls[2]).toEqual([
      "POST",
      `/agent/sessions/${SESSION_ID}/approvals/k3/deny`,
    ]);
  });

  it("scope 只接受 once|session：枚举外入站即拒，不发请求", async () => {
    await expect(
      invoke(tools, "decide_agent_approval", {
        sessionId: SESSION_ID,
        approvalKey: "k1",
        decision: "grant",
        scope: "always",
      }),
    ).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });
});

describe("create_application：审批门与互斥组在创建时就该可设", () => {
  it("approvalRequired:true 必须发出去（漏了 = 第二人审批被静默取消）", async () => {
    await invoke(tools, "create_application", {
      name: "payments",
      version: "1.0.0",
      runtime: "node",
      approvalRequired: true,
      mutexGroupId: "55555555-5555-4555-8555-555555555555",
    });
    expect(call.mock.calls[0][0]).toBe("POST");
    const body = call.mock.calls[0][2] as Record<string, unknown>;
    expect(body).toMatchObject({
      name: "payments",
      version: "1.0.0",
      runtime: "node",
      approvalRequired: true,
      mutexGroupId: "55555555-5555-4555-8555-555555555555",
    });
  });
});

describe("deploy_application / deploy_app：目标机被静默替换必须说出来（F4）", () => {
  const execA = "66666666-6666-4666-8666-666666666666";
  const execB = "77777777-7777-4777-8777-777777777777";
  const appId = "11111111-1111-4111-8111-111111111111";

  it("后端改投另一台 → executorReassigned=true + 说明实际机器（仍算成功）", async () => {
    call.mockResolvedValueOnce({ id: "d1", status: "running", executorId: execB });
    const res = await invoke(tools, "deploy_application", {
      applicationId: appId,
      executorId: execA,
    });
    const payload = JSON.parse(res.content[0].text);
    expect(res.isError).toBeUndefined();
    expect(payload.executorReassigned).toBe(true);
    expect(payload.requestedExecutorId).toBe(execA);
    expect(payload.actualExecutorId).toBe(execB);
    expect(payload.note).toContain(execB);
    expect(payload.note).toContain("NOT to");
  });

  it("派到指定机器 → 不许多出 reassigned 标记（回归：不误报）", async () => {
    call.mockResolvedValueOnce({ id: "d1", status: "running", executorId: execA });
    const res = await invoke(tools, "deploy_application", {
      applicationId: appId,
      executorId: execA,
    });
    expect(JSON.parse(res.content[0].text).executorReassigned).toBeUndefined();
  });

  it("executorId 不是 uuid → 解析期就拒（不再让后端静默改投）", async () => {
    await expect(
      invoke(tools, "deploy_application", { applicationId: appId, executorId: "MY-LAPTOP" }),
    ).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });

  it("deploy_app 同一条判据（按名字部署时也会改投）", async () => {
    call.mockResolvedValueOnce([{ id: appId, name: "payments" }]);
    call.mockResolvedValueOnce({ id: "d2", status: "running", executorId: execB });
    const res = await invoke(tools, "deploy_app", {
      appName: "payments",
      executorId: execA,
    });
    const payload = JSON.parse(res.content[0].text);
    expect(payload.executorReassigned).toBe(true);
    expect(payload.actualExecutorId).toBe(execB);
  });
});

describe("create_task：CreateTaskDto 写面字段完整性", () => {
  const taskId = "33333333-3333-4333-8333-333333333333";

  it("status / timeout / retry / dispatch 字段穿过 SDK 解析进入 POST body", async () => {
    await invoke(tools, "create_task", {
      name: "nightly-alignment",
      triggerType: "cron",
      cronExpression: "0 2 * * *",
      status: "active",
      timeout: 120,
      timeoutWarnRatio: null,
      timeoutAction: null,
      estimatedDurationSec: 300,
      retryableErrors: ["ETIMEDOUT", "429"],
      alarmChannels: ["ops@example.com"],
      blockStrategy: "discard",
      misfireStrategy: "fire_once",
      executorTags: ["gpu", "a100"],
      executorAffinityTags: ["zone-a"],
      executorAntiAffinityTags: ["zone-b"],
      deploymentPolicy: null,
      runOnUpstreamFailure: true,
    });
    expect(call.mock.calls[0][0]).toBe("POST");
    expect(bodyOf(call)).toEqual({
      name: "nightly-alignment",
      triggerType: "cron",
      cronExpression: "0 2 * * *",
      status: "active",
      timeout: 120,
      timeoutWarnRatio: null,
      timeoutAction: null,
      estimatedDurationSec: 300,
      retryableErrors: ["ETIMEDOUT", "429"],
      alarmChannels: ["ops@example.com"],
      blockStrategy: "discard",
      misfireStrategy: "fire_once",
      executorTags: ["gpu", "a100"],
      executorAffinityTags: ["zone-a"],
      executorAntiAffinityTags: ["zone-b"],
      deploymentPolicy: null,
      runOnUpstreamFailure: true,
    });
  });

  it("simple-array 元素含逗号或 estimatedDurationSec 超 7 天 → 解析期拒绝", async () => {
    await expect(
      invoke(tools, "create_task", {
        name: "bad",
        triggerType: "manual",
        retryableErrors: ["a,b"],
      }),
    ).rejects.toThrow();
    await expect(
      invoke(tools, "create_task", {
        name: "bad",
        triggerType: "manual",
        alarmChannels: ["a,b"],
      }),
    ).rejects.toThrow();
    await expect(
      invoke(tools, "create_task", {
        name: "bad",
        triggerType: "manual",
        estimatedDurationSec: 604801,
      }),
    ).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });

  it("dependencies 的 VALUE 才是上游任务 id，显式 null 语义留给 update_task", async () => {
    await invoke(tools, "create_task", {
      name: "with-deps",
      triggerType: "manual",
      dependencies: { after: taskId },
    });
    expect(bodyOf(call)).toEqual({
      name: "with-deps",
      triggerType: "manual",
      dependencies: { after: taskId },
    });
  });
});

describe("写面拒绝脱敏哨兵回传（F3）", () => {
  const taskId = "33333333-3333-4333-8333-333333333333";

  it("params 里带 [redacted]（读-改-写回传）→ 明确失败，不发 PATCH", async () => {
    const res = await invoke(tools, "update_task", {
      taskId,
      params: { API_KEY: "[redacted]", TIMEOUT: 30 },
    });
    expect(res.isError).toBe(true);
    const payload = JSON.parse(res.content[0].text);
    expect(payload.error).toBe("REDACTION_SENTINEL_IN_PAYLOAD");
    expect(payload.field).toBe("$.params.API_KEY");
    // 提示必须给出下一步动作，而不是只说"错了"
    expect(payload.message).toContain("Re-read");
    expect(call).not.toHaveBeenCalled();
  });

  it("trigger_task 的 params 带 [redacted] → 拒绝，不发 POST（否则执行拿字面量去认证）", async () => {
    // 读任务 → get_task 的 params.API_KEY 变成 [redacted] → 原样 trigger 是常见工作流；
    // 后端对 params 没有掩码语义，字面量会直接进入本次执行的输入。
    const res = await invoke(tools, "trigger_task", {
      taskId,
      params: { API_KEY: "[redacted]", TIMEOUT: 30 },
    });
    expect(res.isError).toBe(true);
    const payload = JSON.parse(res.content[0].text);
    expect(payload.error).toBe("REDACTION_SENTINEL_IN_PAYLOAD");
    expect(payload.field).toBe("$.params.API_KEY");
    expect(call).not.toHaveBeenCalled();
  });

  it("secrets 叶子是 [redacted] → 同样拒绝（后端只把 ****** 当「保留」，[redacted] 会覆盖真实密钥）", async () => {
    const res = await invoke(tools, "update_task", {
      taskId,
      secrets: { DB_PASSWORD: "[redacted]" },
    });
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.content[0].text).field).toBe("$.secrets.DB_PASSWORD");
    expect(call).not.toHaveBeenCalled();
  });

  it("secrets 叶子是 ******（后端「保留原值」约定）→ 放行，原样透传", async () => {
    await invoke(tools, "update_task", {
      taskId,
      secrets: { DB_PASSWORD: "******", NEW_KEY: "v" },
    });
    expect(bodyOf(call)).toEqual({
      secrets: { DB_PASSWORD: "******", NEW_KEY: "v" },
    });
  });

  it("update_application 的 env / manifest 同一条守卫", async () => {
    const res = await invoke(tools, "update_application", {
      applicationId: "11111111-1111-4111-8111-111111111111",
      env: { API_TOKEN: "[redacted]" },
    });
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.content[0].text).field).toBe("$.env.API_TOKEN");

    const res2 = await invoke(tools, "update_application", {
      applicationId: "11111111-1111-4111-8111-111111111111",
      manifest: { healthCheck: { token: "[redacted]" } },
    });
    expect(res2.isError).toBe(true);
    expect(JSON.parse(res2.content[0].text).field).toBe("$.manifest.healthCheck.token");
    expect(call).not.toHaveBeenCalled();
  });

  it("普通值不受影响（回归：不误伤正常写入）", async () => {
    await invoke(tools, "update_task", { taskId, params: { TIMEOUT: 30 } });
    expect(bodyOf(call)).toEqual({ params: { TIMEOUT: 30 } });
  });

  // ---- R35-Q1：F3 守卫此前漏掉的 5 个写入口 --------------------------------
  const applicationId = "11111111-1111-4111-8111-111111111111";
  const retryTaskId = "33333333-3333-4333-8333-333333333333";
  const executionId = "55555555-5555-4555-8555-555555555555";

  const sentinelCases: Array<[string, Record<string, unknown>, string]> = [
    [
      "create_task_from_template",
      {
        template: "health_check",
        name: "from-template",
        overrides: { params: { API_KEY: "[redacted]" } },
      },
      "$.params.API_KEY",
    ],
    [
      "create_application",
      {
        name: "app",
        version: "1.0.0",
        runtime: "node",
        env: { API_KEY: "[redacted]" },
      },
      "$.env.API_KEY",
    ],
    [
      "deploy_application",
      { applicationId, env: { API_KEY: "[redacted]" } },
      "$.env.API_KEY",
    ],
    [
      "deploy_app",
      { appName: "app", env: { API_KEY: "[redacted]" } },
      "$.env.API_KEY",
    ],
    [
      "retry_execution",
      {
        taskId: retryTaskId,
        executionId,
        params: { API_KEY: "[redacted]" },
      },
      "$.params.API_KEY",
    ],
  ];

  it.each(sentinelCases)(
    "%s：嵌套 [redacted] → isError + 零 HTTP（POST 前拒绝）",
    async (name, args, field) => {
      const res = await invoke(tools, name, args);
      expect(res.isError).toBe(true);
      const payload = JSON.parse(res.content[0].text);
      expect(payload.error).toBe("REDACTION_SENTINEL_IN_PAYLOAD");
      expect(payload.field).toBe(field);
      expect(call).not.toHaveBeenCalled();
    },
  );

  it("create_task_from_template：正常 overrides + ****** 保留值原样进 POST", async () => {
    call.mockResolvedValueOnce([{ id: applicationId, key: "health_check" }]);
    await invoke(tools, "create_task_from_template", {
      template: "health_check",
      name: "from-template",
      overrides: { params: { API_KEY: "real-key", DB_PASSWORD: "******" } },
    });
    expect(call.mock.calls.map((c) => c[0])).toEqual(["GET", "POST"]);
    expect(bodyOf(call, 1)).toMatchObject({
      name: "from-template",
      params: { API_KEY: "real-key", DB_PASSWORD: "******" },
    });
  });

  it("create_application：正常 env（含 ****** 保留值）原样进 POST", async () => {
    await invoke(tools, "create_application", {
      name: "app",
      version: "1.0.0",
      runtime: "node",
      env: { API_KEY: "real-key", DB_PASSWORD: "******" },
    });
    expect(call.mock.calls[0][0]).toBe("POST");
    expect(bodyOf(call)).toMatchObject({
      env: { API_KEY: "real-key", DB_PASSWORD: "******" },
    });
  });

  it("deploy_application：正常 env 原样进 POST body", async () => {
    await invoke(tools, "deploy_application", {
      applicationId,
      env: { API_KEY: "real-key" },
    });
    expect(call.mock.calls[0][0]).toBe("POST");
    expect(bodyOf(call)).toEqual({
      runMode: "scheduled",
      env: { API_KEY: "real-key" },
    });
  });

  it("deploy_app：正常 env 原样进 POST body（先解析 app 再部署）", async () => {
    call.mockResolvedValueOnce([{ id: applicationId, name: "app" }]);
    await invoke(tools, "deploy_app", {
      appName: "app",
      env: { API_KEY: "real-key" },
    });
    expect(call.mock.calls.map((c) => c[0])).toEqual(["GET", "POST"]);
    expect(bodyOf(call, 1)).toEqual({
      runMode: "scheduled",
      env: { API_KEY: "real-key" },
    });
  });

  it("retry_execution：正常 params 原样进 trigger body（****** 也不误伤）", async () => {
    await invoke(tools, "retry_execution", {
      taskId: retryTaskId,
      executionId,
      params: { API_KEY: "real-key", DB_PASSWORD: "******" },
    });
    expect(call.mock.calls[0][0]).toBe("POST");
    expect(call.mock.calls[0][1]).toBe(`/tasks/${retryTaskId}/trigger`);
    expect(bodyOf(call)).toEqual({
      params: { API_KEY: "real-key", DB_PASSWORD: "******" },
    });
  });
});

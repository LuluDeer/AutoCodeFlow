import {
  IN_FLIGHT_EXECUTION_STATUSES,
  ORCH_TASK_ERROR_CODES,
  ORCH_TASK_PARAMS_KEY,
  buildOrchestrationExecutionParams,
  buildOrchestrationTriggerContext,
  isScriptSopNodeType,
  mapTaskExecutionTerminal,
  pickTaskConfig,
  resolveExecutionConclusion,
  resolveOrchestrationTaskName,
  resolveTaskAnchor,
} from "../script-sop-support.util";

/**
 * P4-D T2 · script/sop 传输的纯函数单测（AGENTS §4.4 第 2 级）。
 *
 * 只钉**判定语义**：锚点形状、终态映射、触发上下文形状、参数合并顺序。
 * 真实 Task/执行行/队列行为由 `test/orchestration-transport-script.e2e-spec.ts` 覆盖。
 */
const NODE_RUN_ID = "55555555-5555-5555-5555-555555555555";
const TASK_ID = "12121212-1212-1212-1212-121212121212";

describe("script-sop-support · 节点类型分流", () => {
  it("script / sop 走 Task 传输，其余类型不走", () => {
    expect(isScriptSopNodeType("script")).toBe(true);
    expect(isScriptSopNodeType(" SOP ")).toBe(true);
    for (const other of [
      "agent_run",
      "employee_node",
      "human_approval",
      "wait_event",
      "merge_decision",
      "",
      null,
      42,
    ]) {
      expect(isScriptSopNodeType(other)).toBe(false);
    }
  });
});

describe("script-sop-support · 幂等锚点", () => {
  it("只认 UUID 形状的 taskId：脏值当成没有锚点（不拿它去查库）", () => {
    expect(resolveTaskAnchor({ taskId: TASK_ID })).toBe(TASK_ID);
    expect(resolveTaskAnchor({ taskId: ` ${TASK_ID} ` })).toBe(TASK_ID);
    expect(resolveTaskAnchor({ taskId: "not-a-uuid" })).toBeNull();
    expect(resolveTaskAnchor({ taskId: 42 })).toBeNull();
    expect(resolveTaskAnchor({})).toBeNull();
    expect(resolveTaskAnchor(null)).toBeNull();
  });
});

describe("script-sop-support · 触发谱系", () => {
  it("来源固定 system（不新增枚举值），UUID 形状的 run.trace_id 直接继承为 correlationId", () => {
    const trace = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    expect(buildOrchestrationTriggerContext(NODE_RUN_ID, trace)).toEqual({
      source: "system",
      actorType: "orchestration_node",
      actorId: NODE_RUN_ID,
      actorLabel: "orchestration:node_run",
      client: "internal",
      correlationId: trace,
    });
  });

  it("非 UUID 的 trace_id 不塞进 uuid 列：交给 TaskService 生成新链（trace 仍在 params 谱系里）", () => {
    // task_executions.correlation_id 是 uuid 列，编排 trace 是自由文本
    expect(
      buildOrchestrationTriggerContext(NODE_RUN_ID, "trace-t2-abc-123")
        .correlationId,
    ).toBeNull();
    expect(
      buildOrchestrationTriggerContext(NODE_RUN_ID, null).correlationId,
    ).toBeNull();
  });

  it("执行参数：任务默认 → 节点覆盖 → 谱系键（后者不被覆盖）", () => {
    const params = buildOrchestrationExecutionParams(
      { order: "A", region: "cn" },
      { region: "us" },
      {
        runId: "66666666-6666-6666-6666-666666666666",
        nodeRunId: NODE_RUN_ID,
        nodeId: "77777777-7777-7777-7777-777777777777",
        attempt: 2,
        traceId: "trace-1",
      },
    );
    expect(params).toMatchObject({ order: "A", region: "us" });
    expect(params._dagRunId).toBe("66666666-6666-6666-6666-666666666666");
    expect(params[ORCH_TASK_PARAMS_KEY]).toEqual({
      runId: "66666666-6666-6666-6666-666666666666",
      nodeRunId: NODE_RUN_ID,
      nodeId: "77777777-7777-7777-7777-777777777777",
      attempt: 2,
      traceId: "trace-1",
    });
  });
});

describe("script-sop-support · 终态映射", () => {
  it("success ⇒ succeeded", () => {
    expect(mapTaskExecutionTerminal("success")).toEqual({
      nodeState: "succeeded",
      agentRunState: "succeeded",
      errorCode: null,
    });
  });

  it("failed / timeout / killed / cancelled 都是 failed，但 error_code 可区分", () => {
    const cases: Array<[string, string]> = [
      ["failed", ORCH_TASK_ERROR_CODES.taskFailed],
      ["timeout", ORCH_TASK_ERROR_CODES.taskTimeout],
      ["killed", ORCH_TASK_ERROR_CODES.taskKilled],
      ["cancelled", ORCH_TASK_ERROR_CODES.taskCancelled],
    ];
    for (const [status, code] of cases) {
      expect(mapTaskExecutionTerminal(status)).toEqual({
        nodeState: "failed",
        agentRunState: "failed",
        errorCode: code,
      });
    }
  });

  it("在途与未知状态 ⇒ null（节点保持 running）", () => {
    for (const status of IN_FLIGHT_EXECUTION_STATUSES) {
      expect(mapTaskExecutionTerminal(status)).toBeNull();
    }
    expect(mapTaskExecutionTerminal("mystery")).toBeNull();
    expect(mapTaskExecutionTerminal(undefined)).toBeNull();
  });

  it("结论从执行的 result 里取常见键，空值不算结论", () => {
    expect(resolveExecutionConclusion({ conclusion: " 完成 " })).toBe("完成");
    expect(resolveExecutionConclusion({ summary: "摘要" })).toBe("摘要");
    expect(resolveExecutionConclusion({ output: "out" })).toBe("out");
    expect(resolveExecutionConclusion({ conclusion: "   " })).toBeNull();
    expect(resolveExecutionConclusion({})).toBeNull();
    expect(resolveExecutionConclusion(null)).toBeNull();
  });
});

describe("script-sop-support · 任务派生", () => {
  it("缺省任务名带 nodeRun 短前缀（任务名全局唯一，重试靠锚点复用）", () => {
    expect(resolveOrchestrationTaskName({}, "onboard", NODE_RUN_ID)).toBe(
      `编排·onboard·${NODE_RUN_ID.slice(0, 8)}`,
    );
    expect(
      resolveOrchestrationTaskName(
        { taskName: "显式名" },
        "onboard",
        NODE_RUN_ID,
      ),
    ).toBe("显式名");
    // 没有 nodeKey 也不炸
    expect(resolveOrchestrationTaskName(null, null, NODE_RUN_ID)).toContain(
      "编排·node·",
    );
  });

  it("只把白名单字段透传给 Task（编排私有键不外泄）", () => {
    expect(
      pickTaskConfig({
        runtime: "python",
        entrypoint: "main.py",
        timeout: 30,
        taskId: TASK_ID,
        employeeId: "x",
        params: { a: 1 },
        unknownKey: true,
      }),
    ).toEqual({
      runtime: "python",
      entrypoint: "main.py",
      timeout: 30,
      params: { a: 1 },
    });
  });
});

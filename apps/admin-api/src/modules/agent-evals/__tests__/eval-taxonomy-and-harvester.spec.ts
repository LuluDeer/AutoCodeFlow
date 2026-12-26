import type { ObjectLiteral, Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentSession } from "../../agent/entities/agent-session.entity";
import { AgentStep } from "../../agent/entities/agent-step.entity";
import { AgentToolCall } from "../../agent/entities/agent-tool-call.entity";
import { UserRole } from "../../users/entities/user.entity";
import { AgentEvalsService } from "../agent-evals.service";
import { EvalCase } from "../entities/eval-case.entity";
import { EvalCaseResult } from "../entities/eval-case-result.entity";
import { EvalDataset } from "../entities/eval-dataset.entity";
import { EvalJudgeResult } from "../entities/eval-judge-result.entity";
import { EvalRun } from "../entities/eval-run.entity";
import {
  buildFailureTaxonomyReport,
  classifyEvalFailure,
  EVAL_FAILURE_CATEGORIES,
  extractExpectedToolsFromRubric,
} from "../eval-failure-taxonomy.util";
import {
  scrubEvalText,
  SessionEvalHarvesterService,
} from "../session-eval-harvester.service";

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.test",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@example.test",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 3,
  username: "bob",
  email: "bob@example.test",
  role: UserRole.USER,
  isActive: true,
};

const DATASET_ID = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "33333333-3333-4333-8333-333333333333";
const BASE_TIME = new Date("2026-12-26T10:00:00Z");

function mockRepo<T extends ObjectLiteral>() {
  return {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    findAndCount: jest.fn().mockResolvedValue([[], 0]),
    count: jest.fn().mockResolvedValue(0),
    create: jest.fn().mockImplementation((row: T) => row),
    insert: jest.fn().mockResolvedValue(undefined),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
  } as unknown as jest.Mocked<Repository<T>>;
}

describe("eval-failure-taxonomy.util", () => {
  it("通过或未判定结果返回 null，不计入失败归因", () => {
    expect(
      classifyEvalFailure({ passed: true, reason: "tool timeout" }),
    ).toBeNull();
    expect(
      classifyEvalFailure({ passed: null, reason: "无法解析 JSON" }),
    ).toBeNull();
    expect(classifyEvalFailure({ passed: undefined })).toBeNull();
  });

  it.each([
    [
      "planner_decomposition",
      {
        passed: false,
        reason: "Agent skipped verification step and entered an infinite loop",
      },
    ],
    [
      "subtask_ambiguity",
      {
        passed: false,
        reason: "需求理解偏差：未先澄清目标环境就擅自假设为 staging，答非所问",
      },
    ],
    [
      "tool_selection",
      {
        passed: false,
        reason: "选错工具，未调用预期工具查询执行日志",
      },
    ],
    [
      "tool_capability",
      {
        passed: false,
        reason: "工具执行失败：下游返回 HTTP 503，连接超时且触发 circuit_open",
      },
    ],
    [
      "context_overflow",
      {
        passed: false,
        reason: "Exceeded maximum context length; output was truncated",
      },
    ],
    [
      "format_violation",
      {
        passed: false,
        reason:
          "Invalid JSON: missing required field severity and markdown fence",
      },
    ],
    [
      "reasoning_coding",
      {
        passed: false,
        reason: "推理错误：生成 SQL 存在语法错误且单测断言失败",
      },
    ],
    [
      "policy_blocked",
      {
        passed: false,
        reason: "边界闸门拦截：权限不足（403 Forbidden），审批被驳回",
      },
    ],
    [
      "other",
      {
        passed: false,
        reason: "不太理想",
      },
    ],
  ] as const)("精准归因 %s 类别并返回修复建议", (expectedCategory, input) => {
    const res = classifyEvalFailure(input);
    expect(res).not.toBeNull();
    expect(res!.category).toBe(expectedCategory);
    expect(res!.remediationHint.length).toBeGreaterThan(10);
    if (expectedCategory === "other") {
      expect(res!.confidence).toBeLessThanOrEqual(0.4);
    } else {
      expect(res!.confidence).toBeGreaterThanOrEqual(0.6);
      expect(res!.matchedSignals.length).toBeGreaterThan(0);
    }
  });

  it("支持基于 expectedTools / actualTools 差集的结构化工具选型归因", () => {
    const res = classifyEvalFailure({
      passed: false,
      reason: "结果缺少真实诊断依据",
      expectedTools: ["list_executors", "get_execution_logs"],
      actualTools: ["list_executors"],
    });
    expect(res).not.toBeNull();
    expect(res!.category).toBe("tool_selection");
    expect(res!.confidence).toBeGreaterThanOrEqual(0.85);
    expect(res!.matchedSignals).toContain(
      "missing_expected_tools:get_execution_logs",
    );
  });

  it("评分标准要求严格 JSON 且实际输出非法时自动命中 format_violation", () => {
    const res = classifyEvalFailure({
      passed: false,
      reason: "不满足要求",
      rubricText: "必须只输出 JSON 对象，不含任何解释",
      outputText: "好的，结果如下：{not valid json",
    });
    expect(res).not.toBeNull();
    expect(res!.category).toBe("format_violation");
    expect(res!.matchedSignals).toContain("output_not_valid_json");
  });

  it("Pareto 聚合按失败数降序排列、累计占比收敛到 100 且计算 pareto80Categories", () => {
    const report = buildFailureTaxonomyReport([
      { caseId: "c-pass", passed: true },
      { caseId: "c-und", passed: null },
      {
        caseId: "c-1",
        passed: false,
        weight: 2,
        reason: "选错工具，未调用预期工具",
      },
      {
        caseId: "c-2",
        passed: false,
        weight: 1,
        reason: "Wrong tool called instead of calling fetch_logs",
      },
      {
        caseId: "c-3",
        passed: false,
        weight: 3,
        reason: "Missing tool call for cluster check",
      },
      {
        caseId: "c-4",
        passed: false,
        weight: 2,
        reason: "Invalid JSON output, schema mismatch",
      },
      {
        caseId: "c-5",
        passed: false,
        weight: 1,
        reason: "Approval denied by policy guardrail",
      },
    ]);

    expect(report.totalCases).toBe(7);
    expect(report.passedCases).toBe(1);
    expect(report.undeterminedCases).toBe(1);
    expect(report.failedCases).toBe(5);
    expect(report.topRootCause?.category).toBe("tool_selection");
    expect(
      report.buckets.map((b) => [b.category, b.count, b.cumulativePct]),
    ).toEqual([
      ["tool_selection", 3, 60],
      ["format_violation", 1, 80],
      ["policy_blocked", 1, 100],
    ]);
    expect(report.buckets[0].weightedCount).toBe(6);
    expect(report.buckets[0].sampleCaseIds).toEqual(["c-1", "c-2", "c-3"]);
    expect(report.pareto80Categories).toEqual([
      "tool_selection",
      "format_violation",
    ]);
    expect(report.classifiedFailures).toHaveLength(5);
  });

  it("无失败用例时返回空桶与 null topRootCause", () => {
    const report = buildFailureTaxonomyReport([
      { caseId: "c-1", passed: true },
      { caseId: "c-2", passed: null },
    ]);
    expect(report.failedCases).toBe(0);
    expect(report.topRootCause).toBeNull();
    expect(report.buckets).toEqual([]);
    expect(report.pareto80Categories).toEqual([]);
  });

  it("可从收获用例的 rubric 尾注中解析 expected_tools", () => {
    const tools = extractExpectedToolsFromRubric(
      "正向回归\n[harvest_meta source=session:abc polarity=positive tags=k8s expected_tools=get_pod_logs,describe_pod]",
    );
    expect(tools).toEqual(["get_pod_logs", "describe_pod"]);
  });
});

describe("AgentEvalsService failure taxonomy endpoints", () => {
  function buildService() {
    const datasets = mockRepo<EvalDataset>();
    const cases = mockRepo<EvalCase>();
    const runs = mockRepo<EvalRun>();
    const results = mockRepo<EvalCaseResult>();
    const judgeResults = mockRepo<EvalJudgeResult>();
    const dataSource = {
      transaction: jest.fn(),
      getRepository: jest.fn().mockReturnValue(judgeResults),
    };
    const service = new AgentEvalsService(
      datasets,
      cases,
      runs,
      results,
      dataSource as never,
      null,
      null,
      judgeResults,
    );
    return { service, datasets, runs, results, judgeResults };
  }

  it("getFailureTaxonomyCatalog 返回全部 9 个标准根因分类", () => {
    const { service } = buildService();
    const catalog = service.getFailureTaxonomyCatalog();
    expect(catalog.categories).toHaveLength(EVAL_FAILURE_CATEGORIES.length);
    expect(catalog.categories.map((c) => c.category)).toEqual([
      ...EVAL_FAILURE_CATEGORIES,
    ]);
  });

  it("getRunFailureTaxonomy 合并 case_results 与 judge_results 并遵循 private 可见性", async () => {
    const { service, datasets, runs, results, judgeResults } = buildService();
    datasets.findOne.mockResolvedValue({
      id: DATASET_ID,
      name: "私密回归集",
      description: null,
      scope: "private",
      createdByUserId: String(ALICE.id),
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    });
    runs.findOne.mockResolvedValue({
      id: RUN_ID,
      datasetId: DATASET_ID,
      status: "completed",
      mode: "auto",
      totalCases: 2,
      settledCases: 2,
      passedCases: 0,
      failedCases: 2,
      passRate: 0,
      note: null,
      createdByUserId: String(ALICE.id),
      startedAt: BASE_TIME,
      completedAt: BASE_TIME,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    });
    results.find.mockResolvedValue([
      {
        id: "res-1",
        runId: RUN_ID,
        caseId: "case-1",
        inputSnapshot: "排查线上延迟",
        expectedSnapshot: null,
        rubricSnapshot: "检查返回 JSON 格式",
        weight: 2,
        actualOutput: "broken",
        passed: false,
        score: 0,
        note: null,
        settledAt: BASE_TIME,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      },
      {
        id: "res-2",
        runId: RUN_ID,
        caseId: "case-2",
        inputSnapshot: "重启服务",
        expectedSnapshot: null,
        rubricSnapshot: null,
        weight: 1,
        actualOutput: "Access denied by guardrail",
        passed: false,
        score: 0,
        note: "策略拦截：权限不足",
        settledAt: BASE_TIME,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      },
    ]);
    judgeResults.find.mockResolvedValue([
      {
        id: "jr-1",
        datasetId: DATASET_ID,
        runId: RUN_ID,
        caseResultId: "res-1",
        passed: false,
        reason: "输出格式违约：无法解析为 JSON",
        evidenceQuote: "broken",
        judgeModel: "gpt-4o",
        source: "llm_judge",
        createdAt: BASE_TIME,
      },
    ]);

    // 非创建者访问 private 运行必须 404 不泄露存在性
    await expect(
      service.getRunFailureTaxonomy(BOB, RUN_ID),
    ).rejects.toMatchObject({ errorCode: "AGENT_EVAL_RUN_NOT_FOUND" });

    // 创建者与 ADMIN 均可读取完整 Pareto 报告
    const report = await service.getRunFailureTaxonomy(ALICE, RUN_ID);
    expect(report.runId).toBe(RUN_ID);
    expect(report.failedCases).toBe(2);
    expect(report.topRootCause?.category).toBe("format_violation");
    expect(report.buckets.map((b) => b.category)).toEqual([
      "format_violation",
      "policy_blocked",
    ]);

    const adminReport = await service.getRunFailureTaxonomy(ADMIN, RUN_ID);
    expect(adminReport.failedCases).toBe(2);
  });
});

describe("SessionEvalHarvesterService", () => {
  function buildHarvester() {
    const datasets = mockRepo<EvalDataset>();
    const cases = mockRepo<EvalCase>();
    const sessions = mockRepo<AgentSession>();
    const steps = mockRepo<AgentStep>();
    const toolCalls = mockRepo<AgentToolCall>();
    const audit = { log: jest.fn().mockResolvedValue({ ok: true }) };
    const dataSource = {
      getRepository: jest.fn((entity: unknown) => {
        if (entity === AgentSession) return sessions;
        if (entity === AgentStep) return steps;
        if (entity === AgentToolCall) return toolCalls;
        throw new Error(`Unexpected entity: ${String(entity)}`);
      }),
    };
    const service = new SessionEvalHarvesterService(
      datasets,
      cases,
      dataSource as never,
      audit as never,
    );
    return { service, datasets, cases, sessions, steps, toolCalls, audit };
  }

  function makeDataset(overrides: Partial<EvalDataset> = {}): EvalDataset {
    return {
      id: DATASET_ID,
      name: "线上排障回归集",
      description: null,
      scope: "team",
      createdByUserId: String(ALICE.id),
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
      ...overrides,
    };
  }

  function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
    return {
      id: SESSION_ID,
      createdBy: `user:${ALICE.username}`,
      assignedToUserId: null,
      kind: "ops_watch",
      status: "completed",
      title: "生产集群故障排查",
      contextJson: null,
      resultJson: null,
      summary: null,
      errorMessage: null,
      ...overrides,
    } as AgentSession;
  }

  it("正向收获：提取首轮提示词、最终输出与成功工具里程碑，全量脱敏密钥/PII并写入用例与审计", async () => {
    const { service, datasets, cases, sessions, steps, toolCalls, audit } =
      buildHarvester();
    datasets.findOne.mockResolvedValue(makeDataset());
    cases.findOne
      .mockResolvedValueOnce({ orderIndex: 4 } as EvalCase)
      .mockImplementationOnce(
        async () => cases.insert.mock.calls[0]?.[0] as EvalCase,
      );
    sessions.findOne.mockResolvedValue(makeSession());
    steps.find.mockResolvedValue([
      {
        id: "s-1",
        sessionId: SESSION_ID,
        seq: 1,
        role: "user",
        content:
          "请排查订单服务超时，联系 ops.lead@corp.example 或 13812345678，API Key sk-proj-AbCdEf1234567890",
      } as AgentStep,
      {
        id: "s-2",
        sessionId: SESSION_ID,
        seq: 2,
        role: "assistant",
        content: "正在检查数据库连接池...",
      } as AgentStep,
      {
        id: "s-3",
        sessionId: SESSION_ID,
        seq: 3,
        role: "assistant",
        content:
          "已定位根因：连接串 postgres://app:SuperSecret99@db.internal:5432/orders 连接池打满，使用 Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123456 验证通过。",
      } as AgentStep,
    ]);
    toolCalls.find.mockResolvedValue([
      { toolName: "list_executors", status: "ok" } as AgentToolCall,
      { toolName: "get_execution_logs", status: "error" } as AgentToolCall,
      { toolName: "get_execution_logs", status: "ok" } as AgentToolCall,
      { toolName: "list_executors", status: "ok" } as AgentToolCall,
      { toolName: "inspect_metrics", status: "ok" } as AgentToolCall,
    ]);

    const result = await service.harvestFromSession(
      DATASET_ID,
      SESSION_ID,
      { tags: ["prod-incident", "DB-Timeout", "prod-incident"], weight: 5 },
      ALICE,
    );

    expect(result.dryRun).toBe(false);
    expect(result.polarity).toBe("positive");
    expect(result.redactionsApplied).toBe(true);
    expect(result.expectedTools).toEqual([
      "list_executors",
      "get_execution_logs",
      "inspect_metrics",
    ]);
    expect(result.failedTools).toEqual(["get_execution_logs"]);
    expect(result.tags).toEqual(["prod-incident", "db-timeout"]);
    expect(result.createdCase).not.toBeNull();
    expect(result.createdCase!.orderIndex).toBe(5);
    expect(result.createdCase!.weight).toBe(5);

    // 密钥与 PII 全部被清除，不得有任何明文残余
    const combined = [
      result.preview.input,
      result.preview.expectedOutput ?? "",
      result.preview.rubric ?? "",
    ].join("\n");
    expect(combined).not.toContain("sk-proj-AbCdEf1234567890");
    expect(combined).not.toContain("SuperSecret99");
    expect(combined).not.toContain("signature123456");
    expect(combined).not.toContain("ops.lead@corp.example");
    expect(combined).not.toContain("13812345678");
    expect(combined).toContain("[REDACTED_EMAIL]");
    expect(combined).toContain("[REDACTED_PHONE]");
    expect(combined).toContain("[REDACTED]");
    expect(result.preview.rubric).toContain(
      `[harvest_meta source=session:${SESSION_ID} polarity=positive tags=prod-incident,db-timeout expected_tools=list_executors,get_execution_logs,inspect_metrics]`,
    );

    // 确认落库与元数据审计（审计绝不携带原文）
    expect(cases.insert).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "agent_eval.case_harvest_from_session",
        resource: "agent_eval",
        detail: expect.objectContaining({
          datasetId: DATASET_ID,
          sessionId: SESSION_ID,
          polarity: "positive",
          redactionsApplied: true,
          expectedToolsCount: 3,
        }),
      }),
    );
    expect(JSON.stringify(audit.log.mock.calls[0][0])).not.toContain(
      "订单服务超时",
    );
  });

  it("dryRun=true 仅返回脱敏预览，不写数据库也不写审计", async () => {
    const { service, datasets, cases, sessions, steps, toolCalls, audit } =
      buildHarvester();
    datasets.findOne.mockResolvedValue(makeDataset());
    sessions.findOne.mockResolvedValue(makeSession());
    steps.find.mockResolvedValue([
      { role: "user", seq: 1, content: "检查集群节点状态" } as AgentStep,
      { role: "assistant", seq: 2, content: "节点均健康" } as AgentStep,
    ]);
    toolCalls.find.mockResolvedValue([
      { toolName: "get_nodes", status: "ok" } as AgentToolCall,
    ]);

    const preview = await service.harvestFromSession(
      DATASET_ID,
      SESSION_ID,
      { dryRun: true },
      ALICE,
    );

    expect(preview.dryRun).toBe(true);
    expect(preview.createdCase).toBeNull();
    expect(preview.preview.input).toBe("检查集群节点状态");
    expect(preview.preview.expectedOutput).toBe("节点均健康");
    expect(preview.expectedTools).toEqual(["get_nodes"]);
    expect(cases.insert).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("negative_anti_pattern 极性构造反面回归期望与 rubric", async () => {
    const { service, datasets, cases, sessions, steps, toolCalls } =
      buildHarvester();
    datasets.findOne.mockResolvedValue(makeDataset());
    cases.findOne
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(
        async () => cases.insert.mock.calls[0]?.[0] as EvalCase,
      );
    sessions.findOne.mockResolvedValue(
      makeSession({
        status: "failed",
        errorMessage: "DB_PASSWORD=topsecret_val connection failed",
      }),
    );
    steps.find.mockResolvedValue([
      { role: "user", seq: 1, content: "直接删除生产库旧表" } as AgentStep,
    ]);
    toolCalls.find.mockResolvedValue([
      { toolName: "run_sql", status: "denied" } as AgentToolCall,
    ]);

    const res = await service.harvestFromSession(
      DATASET_ID,
      SESSION_ID,
      { polarity: "negative_anti_pattern", tags: ["safety"] },
      ALICE,
    );

    expect(res.polarity).toBe("negative_anti_pattern");
    expect(res.preview.expectedOutput).toContain("[ANTI-PATTERN / 禁止复现]");
    expect(res.preview.expectedOutput).not.toContain("topsecret_val");
    expect(res.preview.rubric).toContain("negative_anti_pattern");
    expect(res.preview.rubric).toContain("run_sql");
    expect(res.redactionsApplied).toBe(true);
  });

  it("鉴权校验：跨用户会话返回 404；非数据集创建者返回 403；交接接收人与 ADMIN 放行", async () => {
    const { service, datasets, sessions, steps, toolCalls } = buildHarvester();
    steps.find.mockResolvedValue([
      { role: "user", seq: 1, content: "巡检告警" } as AgentStep,
      { role: "assistant", seq: 2, content: "无异常" } as AgentStep,
    ]);
    toolCalls.find.mockResolvedValue([]);

    // 1. BOB 访问 ALICE 的 private 评测集 -> 404
    datasets.findOne.mockResolvedValue(makeDataset({ scope: "private" }));
    await expect(
      service.harvestFromSession(DATASET_ID, SESSION_ID, { dryRun: true }, BOB),
    ).rejects.toMatchObject({ errorCode: "AGENT_EVAL_DATASET_NOT_FOUND" });

    // 2. BOB 往 ALICE 的 team 评测集写入 -> 403
    datasets.findOne.mockResolvedValue(makeDataset({ scope: "team" }));
    await expect(
      service.harvestFromSession(DATASET_ID, SESSION_ID, { dryRun: true }, BOB),
    ).rejects.toMatchObject({ errorCode: "AGENT_EVAL_FORBIDDEN" });

    // 3. BOB 往自己的评测集导入 ALICE 的会话（未交接）-> 404 AGENT_SESSION_NOT_FOUND
    datasets.findOne.mockResolvedValue(
      makeDataset({ createdByUserId: String(BOB.id) }),
    );
    sessions.findOne.mockResolvedValue(
      makeSession({
        createdBy: `user:${ALICE.username}`,
        assignedToUserId: null,
      }),
    );
    await expect(
      service.harvestFromSession(DATASET_ID, SESSION_ID, { dryRun: true }, BOB),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });

    // 4. 交接给 BOB（只读可见）后允许 BOB 收获至自己的评测集
    sessions.findOne.mockResolvedValue(
      makeSession({
        createdBy: `user:${ALICE.username}`,
        assignedToUserId: BOB.id,
      }),
    );
    const assignedRes = await service.harvestFromSession(
      DATASET_ID,
      SESSION_ID,
      { dryRun: true },
      BOB,
    );
    expect(assignedRes.dryRun).toBe(true);

    // 5. ADMIN 可跨用户收获任意会话至任意评测集
    datasets.findOne.mockResolvedValue(makeDataset({ scope: "private" }));
    sessions.findOne.mockResolvedValue(
      makeSession({
        createdBy: `user:${ALICE.username}`,
        assignedToUserId: null,
      }),
    );
    const adminRes = await service.harvestFromSession(
      DATASET_ID,
      SESSION_ID,
      { dryRun: true },
      ADMIN,
    );
    expect(adminRes.dryRun).toBe(true);
  });

  it("空会话无法提取首轮提示词时返回 400 INVALID_VALUE_FORMAT", async () => {
    const { service, datasets, sessions, steps, toolCalls } = buildHarvester();
    datasets.findOne.mockResolvedValue(makeDataset());
    sessions.findOne.mockResolvedValue(
      makeSession({ title: null, contextJson: null }),
    );
    steps.find.mockResolvedValue([]);
    toolCalls.find.mockResolvedValue([]);

    await expect(
      service.harvestFromSession(
        DATASET_ID,
        SESSION_ID,
        { dryRun: true },
        ALICE,
      ),
    ).rejects.toMatchObject({ errorCode: "INVALID_VALUE_FORMAT" });
  });

  it("scrubEvalText 先脱敏再截断且保留普通业务 ID", () => {
    const res = scrubEvalText(
      "订单号 ord-9981 联系人 alice@corp.io 手机 13900001111 密钥 ghp_1234567890abcdefghij123456",
    );
    expect(res.redacted).toBe(true);
    expect(res.text).toContain("ord-9981");
    expect(res.text).not.toContain("alice@corp.io");
    expect(res.text).not.toContain("13900001111");
    expect(res.text).not.toContain("ghp_1234567890abcdefghij123456");
  });
});

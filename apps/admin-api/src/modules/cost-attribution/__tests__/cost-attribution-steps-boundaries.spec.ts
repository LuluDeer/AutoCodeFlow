import { Logger } from "@nestjs/common";
import { DataSource } from "typeorm";
import {
  collectAgentStepBuckets,
  resolveAgentSessionUserId,
  type AttributionLookupContext,
} from "../cost-attribution-steps.util";
import { CostAttributionService } from "../cost-attribution.service";
import type { CostAttributionGroupBy } from "../cost-attribution.types";

const window = { from: new Date("2026-01-01"), to: new Date("2026-02-01") };
const users = new Map([
  [7, "alice"],
  [8, "42"],
  [9, "7"],
]);
const lookup: AttributionLookupContext = {
  usernameById: users,
  userIdByUsername: new Map(
    [...users].map(([id, name]) => [name, id] as const),
  ),
  departmentByUserId: new Map([[7, "研发"]]),
  projectNameById: new Map(Object.entries({ a: "Atlas", b: "Beacon" })),
  projectsByUserId: new Map([
    [7, ["a"]],
    [8, []],
  ]),
  taskProjectsByUserId: new Map([
    [7, ["b"]],
    [8, ["b"]],
    [9, []],
  ]),
};

interface Step {
  costMicroUsd: bigint | string | number | null | boolean;
  createdBy?: string | null;
  tokensIn?: number | string | null;
  tokensOut?: number | string | null;
  scopeJson?: Record<string, unknown>;
  contextJson?: Record<string, unknown>;
}

// 不 initialize；所有查询均由本地替身响应。
function memorySource() {
  const ds = new DataSource({ type: "postgres" });
  const query = jest.spyOn(ds, "query");
  return { ds, query };
}

async function collect(group: CostAttributionGroupBy, steps: Step[]) {
  const { ds, query } = memorySource();
  query.mockResolvedValue(steps);
  return collectAgentStepBuckets(ds, window, group, lookup);
}

describe("Agent 步骤计费边界", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ["gateway", 1, "500", undefined, undefined],
    ["agent_step", 2, "701", "701", "0"],
    ["both", 1, "500", "701", "-201"],
  ] as const)("%s：不重复计费", async (source, calls, cost, steps, delta) => {
    const { ds, query } = memorySource();
    const model = "test";
    const log = { apiKeyId: 1, modelResolved: model, createdAt: window.from };
    const price = { model, inputMicroUsdPer1k: 500, outputMicroUsdPer1k: 100 };
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM "agent_steps"')) {
        return [{ costMicroUsd: 700n }, { costMicroUsd: "1" }];
      }
      if (sql.includes('FROM "llm_gateway_call_logs"')) {
        return [{ ...log, promptTokens: 1000, completionTokens: 0 }];
      }
      if (sql.includes('FROM "model_prices"')) {
        return [{ ...price, effectiveFrom: window.from }];
      }
      return [];
    });
    const service = new CostAttributionService(ds);
    const { summary, items } = await service.aggregate({
      source,
      from: window.from.toISOString(),
      to: window.to.toISOString(),
    });
    expect(summary).toMatchObject({
      totalCalls: calls,
      totalCostMicroUsd: cost,
      unpricedCalls: 0,
    });
    expect(summary.totalAgentStepCostMicroUsd).toBe(steps);
    expect(summary.reconciliationDeltaMicroUsd).toBe(delta);
    expect(items).toMatchObject([
      { key: "unassigned", calls, costMicroUsd: cost },
    ]);
    expect(items[0].agentStepCount).toBe(source === "gateway" ? undefined : 2);
    const reads = query.mock.calls.map(([sql]) => sql).join(" ");
    expect(reads.includes('FROM "agent_steps"')).toBe(source !== "gateway");
    expect(reads.includes('FROM "llm_gateway_call_logs"')).toBe(
      source !== "agent_step",
    );
  });

  it("仅非负整额计步，零价保留 token；超安全范围的十进制串不丢精度", async () => {
    const invalid = [null, false, -1n, -1, 0.5, 2 ** 53, "1.2", " "];
    const result = await collect("employee", [
      ...invalid.map((costMicroUsd) => ({ costMicroUsd, tokensIn: 100 })),
      { costMicroUsd: " 9007199254740993 ", tokensIn: "3", tokensOut: -2 },
      { costMicroUsd: 0, tokensIn: 2, tokensOut: "4" },
      { costMicroUsd: 2n, tokensIn: 1.5, tokensOut: 2 ** 53 },
    ]);
    expect(result).toMatchObject({
      ok: true,
      totalCostMicroUsd: 9007199254740995n,
      totalSteps: 3,
    });
    expect(result.buckets.get("unassigned")).toMatchObject({
      stepCount: 3,
      tokensIn: 5,
      tokensOut: 4,
      costMicroUsd: 9007199254740995n,
    });
  });

  it.each([
    ["user: 7", 7],
    ["42", 8],
    [" alice ", 7],
    ["user:99", 99],
    ["0", 0],
    ["9007199254740992", 0],
    ["user: ", 0],
    ["unknown", 0],
  ] as const)("%s：按 ID、用户名、安全正整数顺序解析为 %i", (raw, id) => {
    expect(resolveAgentSessionUserId(raw, lookup)).toBe(id);
  });

  it("显式项目去重排序后分配余数，先 scope 后 context，再回退成员、任务和无项目", async () => {
    const result = await collect("project", [
      {
        costMicroUsd: 5,
        tokensIn: 4,
        tokensOut: 2,
        createdBy: "alice",
        scopeJson: {
          projectId: " c ",
          projects: ["a", "", 7],
          projectIds: ["a", " b "],
        },
        contextJson: { projectId: "ignored" },
      },
      {
        costMicroUsd: 10,
        createdBy: "alice",
        scopeJson: { projectId: " " },
        contextJson: { projectId: "b" },
      },
      { costMicroUsd: 20, createdBy: "user:7" },
      { costMicroUsd: 40, createdBy: "user:8" },
      { costMicroUsd: 80, createdBy: "user:9" },
      { costMicroUsd: 160, createdBy: "system:sync" },
    ]);
    expect(result).toMatchObject({ totalSteps: 6, totalCostMicroUsd: 315n });
    expect(result.buckets.size).toBe(4);
    expect(Object.fromEntries(result.buckets)).toMatchObject({
      a: { label: "Atlas", costMicroUsd: 22n, tokensIn: 2, tokensOut: 1 },
      b: { stepCount: 3, costMicroUsd: 52n, tokensIn: 1, tokensOut: 1 },
      c: { label: "无项目", costMicroUsd: 1n, tokensIn: 1, tokensOut: 0 },
      unassigned: { label: "无项目", stepCount: 2, costMicroUsd: 240n },
    });
  });

  it("团队合并缺部门与未知主体，员工维度仍区分历史 ID、系统主体和空值", async () => {
    const rows = ["user:alice", "99", " system:sync ", null, " "].map(
      (createdBy, i) => ({ createdBy, costMicroUsd: 2 ** i }),
    );
    const teams = await collect("team", rows);
    expect(Object.fromEntries(teams.buckets)).toMatchObject({
      "team:研发": { label: "研发", stepCount: 1, costMicroUsd: 1n },
      "team:unassigned": { label: "未分组", stepCount: 4, costMicroUsd: 30n },
    });
    const employees = await collect("employee", rows);
    expect(Object.fromEntries(employees.buckets)).toMatchObject({
      "user:7": { label: "alice", costMicroUsd: 1n },
      "user:99": { label: "未分组", costMicroUsd: 2n },
      "principal:system:sync": { label: "system:sync", costMicroUsd: 4n },
      unassigned: { label: "未分组", stepCount: 2, costMicroUsd: 24n },
    });
  });

  it("非数组结果视为空集，读取失败则标记降级并记录原因", async () => {
    const { ds, query } = memorySource();
    const logger = new Logger();
    const warn = jest.spyOn(logger, "warn").mockImplementation(() => {});
    const read = () =>
      collectAgentStepBuckets(ds, window, "team", lookup, logger);
    const empty = { buckets: new Map(), totalCostMicroUsd: 0n, totalSteps: 0 };
    query.mockResolvedValueOnce(null);
    await expect(read()).resolves.toEqual({ ...empty, ok: true });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('FROM "agent_steps"'),
      [window.from, window.to],
    );
    expect(warn).not.toHaveBeenCalled();
    for (const error of [new Error("missing column"), "timeout"]) {
      query.mockRejectedValueOnce(error);
      await expect(read()).resolves.toEqual({ ...empty, ok: false });
      expect(warn).toHaveBeenLastCalledWith(
        expect.stringContaining(error instanceof Error ? error.message : error),
      );
    }
    query.mockRejectedValueOnce(new Error("offline"));
    await expect(
      collectAgentStepBuckets(ds, window, "team", lookup),
    ).resolves.toEqual({ ...empty, ok: false });
  });

  it("PERF-01：SQL 先按 sessionId 聚合再 JOIN，project 仅提取项目键，team/employee 不读取大 JSONB", async () => {
    const { ds, query } = memorySource();
    query.mockResolvedValue([
      {
        costMicroUsd: "1001",
        tokensIn: "501",
        tokensOut: "251",
        stepCount: 5,
        createdBy: "user:alice",
        scopeJson: { projectIds: ["a", "b"] },
        contextJson: null,
      },
    ]);

    const projectRes = await collectAgentStepBuckets(
      ds,
      window,
      "project",
      lookup,
    );
    const projectSql = String(query.mock.calls[0]?.[0] ?? "");
    expect(projectSql).toContain('GROUP BY s."sessionId"');
    expect(projectSql).toContain('SUM(s."costMicroUsd")');
    expect(projectSql).toContain('COUNT(*)::int AS "stepCount"');
    expect(projectSql).toContain("jsonb_build_object");
    expect(projectSql).not.toContain('sess."scopeJson" AS "scopeJson"');
    expect(projectRes).toMatchObject({
      ok: true,
      totalCostMicroUsd: 1001n,
      totalSteps: 5,
    });
    expect(Object.fromEntries(projectRes.buckets)).toMatchObject({
      a: {
        label: "Atlas",
        stepCount: 5,
        tokensIn: 251,
        tokensOut: 126,
        costMicroUsd: 501n,
      },
      b: {
        label: "Beacon",
        stepCount: 5,
        tokensIn: 250,
        tokensOut: 125,
        costMicroUsd: 500n,
      },
    });

    query.mockClear();
    await collectAgentStepBuckets(ds, window, "team", lookup);
    const teamSql = String(query.mock.calls[0]?.[0] ?? "");
    expect(teamSql).toContain('GROUP BY s."sessionId"');
    expect(teamSql).not.toContain("scopeJson");
    expect(teamSql).not.toContain("contextJson");

    query.mockClear();
    await collectAgentStepBuckets(ds, window, "employee", lookup);
    const empSql = String(query.mock.calls[0]?.[0] ?? "");
    expect(empSql).toContain('GROUP BY s."sessionId"');
    expect(empSql).not.toContain("scopeJson");
    expect(empSql).not.toContain("contextJson");
  });
});

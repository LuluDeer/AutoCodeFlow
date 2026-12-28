import { ApiKeyScope } from "../entities/api-key.entity";
import {
  TRIGGER_PATHS,
  isExecutionLogReadPath,
  isMcpHubRpcPath,
  isTaskTriggerPath,
  scopeAllows,
} from "../api-key-scope.util";

/**
 * AUTH-03: scope enforcement matrix — pure decision layer.
 * readonly = all reads; trigger = reads + POST task trigger; manage = all.
 */
describe("AUTH-03 api-key-scope.util", () => {
  describe("isTaskTriggerPath", () => {
    it("matches tasks/<id>/trigger for uuid/numeric ids", () => {
      expect(isTaskTriggerPath("tasks/abc-123/trigger")).toBe(true);
      expect(isTaskTriggerPath("tasks/42/trigger")).toBe(true);
    });

    it("rejects non-trigger and lookalike paths", () => {
      expect(isTaskTriggerPath("tasks/abc-123/pause")).toBe(false);
      expect(isTaskTriggerPath("tasks/batch/trigger")).toBe(false);
      expect(isTaskTriggerPath("tasks/trigger")).toBe(false);
      expect(isTaskTriggerPath("tasks/abc/trigger/extra")).toBe(false);
      expect(isTaskTriggerPath("api-keys")).toBe(false);
    });
  });

  describe("isExecutionLogReadPath（E-01 / D-35）", () => {
    it.each([
      "tasks/abc-123/executions/exec-9/logs",
      "tasks/42/executions/7/logs",
      "tasks/executions/exec-9/logs",
      "tasks/abc-123/executions/exec-9/logs/stream",
      "tasks/executions/exec-9/logs/stream",
      // 归一化：大小写 + 首尾斜杠 + 查询串（调用方 normalizeApiPath 已剥离
      // api 前缀；这里对查询串再做一次防御性剥离，避免原始 URL 直调时绕过）
      "TASKS/ABC/EXECUTIONS/EXEC/LOGS",
      "/tasks/abc/executions/exec/logs",
      "tasks/abc/executions/exec/logs/",
      "/TASKS/EXECUTIONS/EXEC/LOGS/STREAM/",
      "tasks/abc/executions/exec/logs?fromLine=0&limit=10",
      "tasks/executions/exec/logs/stream?ticket=abc",
    ])("matches %s", (path) => {
      expect(isExecutionLogReadPath(path)).toBe(true);
    });

    it.each([
      // 缺段 / 多段（不得误匹配其它 GET）
      "tasks/logs",
      "tasks/executions/logs",
      "tasks/abc/logs",
      "tasks/abc/executions/exec",
      "tasks/abc/executions/exec/logs/extra",
      "tasks/abc/executions/exec/logs/stream/extra",
      "tasks/executions/exec/extra/logs",
      "tasks/abc/executions/exec/logs/extra?fromLine=0",
      // 其它任务读面/近名路径
      "tasks",
      "tasks/abc",
      "tasks/abc/executions",
      "tasks/abc/executions/exec",
      "tasks/abc/executions/exec/report",
      "tasks/abc/trigger",
      "task-templates/abc/executions/exec/logs",
      "api-keys",
    ])("rejects %s", (path) => {
      expect(isExecutionLogReadPath(path)).toBe(false);
    });
  });

  describe("readonly scope", () => {
    const scope: ApiKeyScope = "readonly";
    it.each([
      ["GET", "tasks"],
      ["GET", "tasks/abc/executions"],
      ["HEAD", "metrics"],
      ["OPTIONS", "anything"],
    ])("allows %s %s", (method, path) => {
      expect(scopeAllows(scope, { method, path }).allowed).toBe(true);
    });

    it("blocks every write with a scope-naming 403 message", () => {
      const cases: Array<[string, string]> = [
        ["POST", "tasks/abc/trigger"],
        ["POST", "tasks"],
        ["PUT", "config/foo"],
        ["PATCH", "tasks/abc"],
        ["DELETE", "api-keys/3"],
      ];
      for (const [method, path] of cases) {
        const v = scopeAllows(scope, { method, path });
        expect(v.allowed).toBe(false);
        expect(v.reason).toContain("readonly");
      }
    });
  });

  describe("trigger scope", () => {
    const scope: ApiKeyScope = "trigger";
    it("allows POST tasks/<id>/trigger and batch/trigger", () => {
      expect(
        scopeAllows(scope, { method: "POST", path: "tasks/abc-1/trigger" })
          .allowed,
      ).toBe(true);
      for (const p of TRIGGER_PATHS) {
        expect(scopeAllows(scope, { method: "POST", path: p }).allowed).toBe(
          true,
        );
      }
    });

    it("allows reads", () => {
      expect(scopeAllows(scope, { method: "GET", path: "tasks" }).allowed).toBe(
        true,
      );
    });

    it("blocks other writes with a manage-naming message", () => {
      const cases: Array<[string, string]> = [
        ["POST", "tasks"],
        ["POST", "task-templates"],
        ["PUT", "config/foo"],
        ["DELETE", "tasks/abc"],
        ["POST", "tasks/batch/pause"],
      ];
      for (const [method, path] of cases) {
        const v = scopeAllows(scope, { method, path });
        expect(v.allowed).toBe(false);
        expect(v.reason).toContain("trigger");
        expect(v.reason).toContain("manage");
      }
    });
  });

  describe("manage scope", () => {
    const scope: ApiKeyScope = "manage";
    it("allows all writes (JWT-only surfaces are excluded at guard level, not here)", () => {
      const cases: Array<[string, string]> = [
        ["POST", "tasks"],
        ["DELETE", "tasks/abc"],
        ["PUT", "config/foo"],
        ["PATCH", "executors/1"],
        ["POST", "tasks/abc/trigger"],
      ];
      for (const [method, path] of cases) {
        expect(scopeAllows(scope, { method, path }).allowed).toBe(true);
      }
    });

    it("still allows reads", () => {
      expect(
        scopeAllows(scope, { method: "GET", path: "metrics" }).allowed,
      ).toBe(true);
    });
  });

  it("normalizes leading/trailing slashes and case of method", () => {
    expect(
      scopeAllows("readonly", { method: "post", path: "/tasks/1/trigger/" })
        .allowed,
    ).toBe(false);
    expect(
      scopeAllows("trigger", { method: "post", path: "/tasks/1/trigger/" })
        .allowed,
    ).toBe(true);
  });

  describe("isMcpHubRpcPath & MCP Hub RPC POST allowance (P1-2)", () => {
    it.each([
      "mcp-hub/rpc/ops-readonly",
      "/mcp-hub/rpc/ops-readonly/",
      "MCP-HUB/RPC/Default-Hub",
      "mcp-hub/rpc/ops-readonly?foo=bar",
    ])("matches %s", (path) => {
      expect(isMcpHubRpcPath(path)).toBe(true);
    });

    it.each([
      "mcp-hub/rpc",
      "mcp-hub/rpc/",
      "mcp-hub/rpc/ops/extra",
      "mcp-hub/profiles",
      "mcp-hub/profiles/ops/tools-preview",
      "tasks/mcp-hub/rpc/ops",
    ])("rejects %s", (path) => {
      expect(isMcpHubRpcPath(path)).toBe(false);
    });

    it.each<ApiKeyScope>(["readonly", "trigger", "manage"])(
      "allows POST mcp-hub/rpc/<slug> for %s scope",
      (scope) => {
        expect(
          scopeAllows(scope, {
            method: "POST",
            path: "mcp-hub/rpc/ops-readonly",
          }).allowed,
        ).toBe(true);
        expect(
          scopeAllows(scope, {
            method: "post",
            path: "/mcp-hub/rpc/ops-readonly/",
          }).allowed,
        ).toBe(true);
      },
    );

    it.each<ApiKeyScope>(["readonly", "trigger"])(
      "still blocks non-RPC MCP Hub writes and non-POST RPC methods for %s scope",
      (scope) => {
        expect(
          scopeAllows(scope, { method: "POST", path: "mcp-hub/profiles" })
            .allowed,
        ).toBe(false);
        expect(
          scopeAllows(scope, {
            method: "DELETE",
            path: "mcp-hub/rpc/ops-readonly",
          }).allowed,
        ).toBe(false);
        expect(
          scopeAllows(scope, {
            method: "PATCH",
            path: "mcp-hub/rpc/ops-readonly",
          }).allowed,
        ).toBe(false);
      },
    );
  });
});

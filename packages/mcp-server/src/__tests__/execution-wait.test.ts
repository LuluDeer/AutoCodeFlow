/**
 * S0-b（ADR-048 §6）：`get_execution` 的等待与进度扩展。
 *
 * 覆盖：
 *  ① 三个新参数都不传时，响应与扩展前逐字节一致（logs 剥离 / 原样透传）；
 *  ② waitSeconds>0 每 1s 轮询，直到终态；
 *  ③ waitSeconds 超时返回 timedOut=true + retryAfterMs，并带当前状态；
 *  ④ includeProgress 的 phase / elapsedMs / logLineCount / nextFromLine（无百分比）；
 *  ⑤ fromLine 透传给日志分页端点。
 *
 * 这里沿用 `task-operations-roundtrip.test.ts` 的 mock 方式：用假 McpServer
 * 捕获注册的 schema/handler，用 vi.fn() 替代 ApiCall，不起真实 HTTP。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

import { registerTaskExecutionTools } from "../tools/task-execution";

type ToolHandler = (
  args: Record<string, unknown>,
  extra?: Record<string, unknown>,
) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

interface RegisteredTool {
  name: string;
  description: string;
  schema: Record<string, z.ZodTypeAny>;
  handler: ToolHandler;
}

const EXECUTION_ID = "11111111-1111-4111-8111-111111111111";
const STRIPPED_NOTE =
  "The full log payload was stripped from this response (it can reach 512 KB). Page through it with get_execution_logs (fromLine/limit).";

const parse = (result: { content: Array<{ text: string }> }) =>
  JSON.parse(result.content[0].text);

let tools: Map<string, RegisteredTool>;
let call: ReturnType<typeof vi.fn>;

beforeEach(() => {
  const registered = new Map<string, RegisteredTool>();
  call = vi.fn().mockResolvedValue({ ok: true });
  const fakeServer = {
    tool: (
      name: string,
      description: string,
      schema: Record<string, z.ZodTypeAny>,
      fourth: ToolAnnotations | ToolHandler,
      fifth?: ToolHandler,
    ) => {
      registered.set(name, {
        name,
        description,
        schema,
        handler: (fifth ?? fourth) as ToolHandler,
      });
    },
  };
  registerTaskExecutionTools(fakeServer as never, call as never);
  tools = registered;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("get_execution 兼容性（不传新参数）", () => {
  it("带 logs 列时逐字节保持旧的剥离结果（logsStripped + note）", async () => {
    const payload = {
      id: "e1",
      status: "failed",
      aiAnalysis: "check network",
      params: { url: "http://example.test" },
      logs: "x".repeat(1000),
    };
    call.mockResolvedValueOnce(payload);

    const result = await tools
      .get("get_execution")!
      .handler({ executionId: "e1" });

    const expected = {
      id: "e1",
      status: "failed",
      aiAnalysis: "check network",
      params: { url: "http://example.test" },
      logsStripped: true,
      note: STRIPPED_NOTE,
    };
    // 逐字节：连键顺序与缩进都要与旧实现一致。
    expect(result.content[0].text).toBe(JSON.stringify(expected, null, 2));
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith("GET", "/tasks/executions/e1");
  });

  it("无 logs 列时原样透传，且不额外调用日志端点", async () => {
    const payload = { id: "e2", status: "pending" };
    call.mockResolvedValueOnce(payload);

    const result = await tools
      .get("get_execution")!
      .handler({ executionId: "e2" });

    expect(result.content[0].text).toBe(JSON.stringify(payload, null, 2));
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("空载荷仍是 EXECUTION_NOT_FOUND（旧错误面不变）", async () => {
    call.mockResolvedValueOnce(null);
    const result = await tools
      .get("get_execution")!
      .handler({ executionId: "e-missing" });
    expect(result.isError).toBe(true);
    expect(parse(result).errorCode).toBe("EXECUTION_NOT_FOUND");
    expect(parse(result).executionId).toBe("e-missing");
  });
});

describe("get_execution waitSeconds", () => {
  it("每 1s 轮询，直到终态后返回当前执行", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    call
      .mockResolvedValueOnce({ id: "e1", status: "pending" })
      .mockResolvedValueOnce({ id: "e1", status: "running" })
      .mockResolvedValueOnce({ id: "e1", status: "success", duration: 2000 });

    const pendingResult = tools
      .get("get_execution")!
      .handler({ executionId: "e1", waitSeconds: 5 });
    // 让首次 GET 的 promise 落地，再推进两次 1s 定时器。
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pendingResult;
    const body = parse(result);

    expect(call).toHaveBeenCalledTimes(3);
    expect(call.mock.calls.map((c) => c[1])).toEqual([
      "/tasks/executions/e1",
      "/tasks/executions/e1",
      "/tasks/executions/e1",
    ]);
    expect(body.status).toBe("success");
    expect(body.timedOut).toBeUndefined();
    expect(body.retryAfterMs).toBeUndefined();
  });

  it("等待超时返回 timedOut=true + retryAfterMs，并带当前状态", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    call.mockResolvedValue({ id: "e1", status: "running" });

    const pendingResult = tools
      .get("get_execution")!
      .handler({ executionId: "e1", waitSeconds: 2 });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    const body = parse(await pendingResult);

    // 首次 GET + 1s、2s 两次轮询；2s 预算用尽后不再多打一次。
    expect(call).toHaveBeenCalledTimes(3);
    expect(body.timedOut).toBe(true);
    expect(body.retryAfterMs).toBe(1000);
    expect(body.status).toBe("running");
  });

  it("waitSeconds=0（默认）不进入轮询", async () => {
    call.mockResolvedValueOnce({ id: "e1", status: "running" });
    const body = parse(
      await tools.get("get_execution")!.handler({ executionId: "e1" }),
    );
    expect(call).toHaveBeenCalledTimes(1);
    expect(body.timedOut).toBeUndefined();
  });
});

describe("get_execution includeProgress", () => {
  it("返回 status/phase/elapsedMs/logLineCount/nextFromLine，不伪造百分比", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:10.000Z"));
    call
      .mockResolvedValueOnce({
        id: "e1",
        status: "running",
        startTime: "2026-01-01T00:00:00.000Z",
      })
      .mockResolvedValueOnce({
        lines: ["a", "b"],
        lineNumbers: [0, 1],
        nextCursor: 2,
        totalLines: 7,
        hasMore: true,
      });

    const body = parse(
      await tools
        .get("get_execution")!
        .handler({ executionId: "e1", includeProgress: true }),
    );

    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1]).toEqual([
      "GET",
      "/tasks/executions/e1/logs?fromLine=0&limit=500",
    ]);
    expect(body.progress).toEqual({
      status: "running",
      phase: "running",
      elapsedMs: 10_000,
      logLineCount: 7,
      nextFromLine: 2,
    });
    expect(body.progress).not.toHaveProperty("percent");
    expect(body.progress).not.toHaveProperty("percentage");
    // 日志页字段按后端真实响应透传（额外带 hasMore 也不改写）。
    expect(body.lines).toEqual(["a", "b"]);
    expect(body.lineNumbers).toEqual([0, 1]);
    expect(body.nextCursor).toBe(2);
    expect(body.totalLines).toBe(7);
  });

  it.each([
    ["pending", "queued", 0],
    ["waiting", "queued", 0],
    ["success", "terminal", 30_000],
    ["failed", "terminal", 30_000],
    ["timeout", "terminal", 30_000],
    ["killed", "terminal", 30_000],
    ["cancelled", "terminal", 30_000],
  ])("status=%s → phase=%s", async (status, phase, expectedElapsed) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:30.000Z"));
    call
      .mockResolvedValueOnce({
        id: "e1",
        status,
        // 终态用 duration；queued 没有 startTime。
        ...(expectedElapsed > 0
          ? { startTime: "2026-01-01T00:00:00.000Z", duration: expectedElapsed }
          : {}),
      })
      .mockResolvedValueOnce({
        lines: [],
        lineNumbers: [],
        nextCursor: 0,
        totalLines: 0,
      });

    const body = parse(
      await tools
        .get("get_execution")!
        .handler({ executionId: "e1", includeProgress: true }),
    );
    expect(body.progress.phase).toBe(phase);
    expect(body.progress.elapsedMs).toBe(expectedElapsed);
    expect(body.progress.status).toBe(status);
  });
});

describe("get_execution fromLine", () => {
  it("fromLine>0 时透传到日志分页端点并返回真实字段", async () => {
    call
      .mockResolvedValueOnce({ id: "e1", status: "success" })
      .mockResolvedValueOnce({
        lines: ["line-8"],
        lineNumbers: [8],
        nextCursor: 9,
        totalLines: 9,
        hasMore: false,
      });

    const body = parse(
      await tools.get("get_execution")!.handler({ executionId: "e1", fromLine: 7 }),
    );

    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1]).toEqual([
      "GET",
      "/tasks/executions/e1/logs?fromLine=7&limit=500",
    ]);
    expect(body.lines).toEqual(["line-8"]);
    expect(body.lineNumbers).toEqual([8]);
    expect(body.nextCursor).toBe(9);
    expect(body.totalLines).toBe(9);
    // fromLine 单独出现不产生 progress。
    expect(body.progress).toBeUndefined();
  });
});

describe("get_execution schema（三个可选参数）", () => {
  it("默认值：waitSeconds=0 / fromLine=0 / includeProgress=false", () => {
    const schema = z.object(tools.get("get_execution")!.schema);
    const parsed = schema.parse({ executionId: EXECUTION_ID }) as Record<
      string,
      unknown
    >;
    expect(parsed.waitSeconds).toBe(0);
    expect(parsed.fromLine).toBe(0);
    expect(parsed.includeProgress).toBe(false);
  });

  it("waitSeconds 是 0–60 的整数，fromLine 是 ≥0 的整数", () => {
    const schema = z.object(tools.get("get_execution")!.schema);
    expect(() =>
      schema.parse({ executionId: EXECUTION_ID, waitSeconds: 60 }),
    ).not.toThrow();
    for (const bad of [-1, 61, 1.5, "5"]) {
      expect(() =>
        schema.parse({ executionId: EXECUTION_ID, waitSeconds: bad }),
        String(bad),
      ).toThrow();
    }
    expect(() =>
      schema.parse({ executionId: EXECUTION_ID, fromLine: 0 }),
    ).not.toThrow();
    for (const bad of [-1, 1.5, "3"]) {
      expect(() =>
        schema.parse({ executionId: EXECUTION_ID, fromLine: bad }),
        String(bad),
      ).toThrow();
    }
  });
});

describe("get_execution MCP notifications/progress (SDK 1.32)", () => {
  it("waitSeconds>0 且存在 _meta.progressToken 时，每个轮询 tick 发出 notifications/progress", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    call
      .mockResolvedValueOnce({
        id: EXECUTION_ID,
        status: "pending",
      })
      .mockResolvedValueOnce({
        id: EXECUTION_ID,
        status: "running",
        startTime: "2026-01-01T00:00:00.000Z",
      })
      .mockResolvedValueOnce({
        id: EXECUTION_ID,
        status: "success",
        duration: 2000,
      });

    const sendNotification = vi.fn().mockResolvedValue(undefined);
    const pendingResult = tools.get("get_execution")!.handler(
      { executionId: EXECUTION_ID, waitSeconds: 5 },
      { _meta: { progressToken: "tok-42" }, sendNotification },
    );

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    const body = parse(await pendingResult);

    expect(body.status).toBe("success");
    expect(sendNotification).toHaveBeenCalledTimes(2);
    expect(sendNotification.mock.calls[0][0]).toEqual({
      method: "notifications/progress",
      params: {
        progressToken: "tok-42",
        progress: 1,
        total: 5,
        message: "status=running phase=running elapsedMs=1000",
      },
    });
    expect(sendNotification.mock.calls[1][0]).toEqual({
      method: "notifications/progress",
      params: {
        progressToken: "tok-42",
        progress: 2,
        total: 5,
        message: "status=success phase=terminal elapsedMs=2000",
      },
    });
  });

  it("sendNotification 抛错时静默降级，不影响 get_execution 正常返回", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    call
      .mockResolvedValueOnce({ id: EXECUTION_ID, status: "running" })
      .mockResolvedValueOnce({ id: EXECUTION_ID, status: "success", duration: 1000 });

    const sendNotification = vi
      .fn()
      .mockRejectedValue(new Error("client does not support progress"));
    const pendingResult = tools.get("get_execution")!.handler(
      { executionId: EXECUTION_ID, waitSeconds: 3 },
      { _meta: { progressToken: 99 }, sendNotification },
    );

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);
    const body = parse(await pendingResult);

    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(body.status).toBe("success");
  });

  it("真实 MCP 协议往返：Client.callTool 带 onprogress 收到实时进度通知", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const liveCall = vi
      .fn()
      .mockResolvedValueOnce({ id: EXECUTION_ID, status: "running" })
      .mockResolvedValueOnce({ id: EXECUTION_ID, status: "running" })
      .mockResolvedValueOnce({ id: EXECUTION_ID, status: "success", duration: 2000 });

    const server = new McpServer({ name: "exec-progress-e2e", version: "0.0.0" });
    registerTaskExecutionTools(server, liveCall as never);
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    await server.connect(serverT);
    const client = new Client({ name: "exec-progress-client", version: "0.0.0" });
    await client.connect(clientT);

    const progressEvents: Array<{ progress: number; total?: number; message?: string }> = [];
    const callPromise = client.callTool(
      {
        name: "get_execution",
        arguments: { executionId: EXECUTION_ID, waitSeconds: 5 },
      },
      undefined,
      {
        onprogress: (p) => {
          progressEvents.push(p);
        },
      },
    );

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    const res: any = await callPromise;

    expect(JSON.parse(res.content[0].text).status).toBe("success");
    expect(progressEvents).toHaveLength(2);
    expect(progressEvents[0]).toMatchObject({ progress: 1, total: 5 });
    expect(progressEvents[0].message).toContain("status=running");
    expect(progressEvents[1]).toMatchObject({ progress: 2, total: 5 });
    expect(progressEvents[1].message).toContain("status=success");
  });
});

/**
 * W45-2（F1）· ReadSpillToolHandler 单测：
 * 验证 locator / spillId、offset / limit 分页、grep 关键词与正则过滤（含非法与高危正则安全降级），
 * 以及严格绑定 ctx.sessionId 杜绝跨会话读取。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Repository } from "typeorm";

import type { AgentSessionService } from "../../runtime/agent-session.service";
import type { ToolInvokeContext } from "../../tools/agent-api.client";
import { AgentSpillArtifact } from "../entities/agent-spill-artifact.entity";
import { AgentSpillService } from "../spill.service";
import {
  READ_SPILL_TOOL_NAME,
  ReadSpillToolHandler,
  bindReadSpillTool,
} from "../spill-tool-handler";

const SESSION_A = "11111111-1111-4111-8111-111111111111";
const SESSION_B = "22222222-2222-4222-8222-222222222222";

class InMemorySpillRepo {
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
      createdAt: input.createdAt ?? new Date("2026-06-01T00:00:00.000Z"),
    } as AgentSpillArtifact;
  }

  async save(row: AgentSpillArtifact): Promise<AgentSpillArtifact> {
    this.rows.push({ ...row });
    return { ...row };
  }

  async findOne(options: {
    where?: Record<string, unknown>;
  }): Promise<AgentSpillArtifact | null> {
    const where = options?.where ?? {};
    return (
      this.rows.find((row) =>
        Object.entries(where).every(
          ([k, v]) => (row as unknown as Record<string, unknown>)[k] === v,
        ),
      ) ?? null
    );
  }
}

describe("ReadSpillToolHandler", () => {
  let tmpRoot: string;
  let service: AgentSpillService;
  let handler: ReadSpillToolHandler;
  let spillId: string;
  let locator: string;

  const sampleLog = [
    "2026-06-01 INFO boot sequence started",
    "2026-06-01 WARN retry connection attempt=1",
    "2026-06-01 ERROR timeout waiting for db pool",
    "2026-06-01 info heartbeat ok",
    "2026-06-01 FATAL unclosed[bracket literal line",
    "2026-06-01 DEBUG (a+)+$ redos literal line",
  ].join("\n");

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "spill-handler-spec-"));
    const repo = new InMemorySpillRepo();
    const sessions = {
      requireById: jest.fn(async (id: string) => ({
        id,
        createdBy: "user:alice",
      })),
    } as unknown as AgentSessionService;
    service = new AgentSpillService(
      repo as unknown as Repository<AgentSpillArtifact>,
      sessions,
      {
        baseDir: path.join(tmpRoot, "store"),
        maxChars: 10,
        ttlMs: 60_000,
      },
    );
    handler = new ReadSpillToolHandler(service);

    const saved = await service.maybeSpillToolOutput(
      SESSION_A,
      "step-1",
      "call-1",
      "get_execution_logs",
      sampleLog,
      20,
    );
    expect(saved.spilled).toBe(true);
    spillId = saved.spillId!;
    locator = saved.locator!;
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("支持 locator 与 spillId 分页回读当前会话溢写内容", async () => {
    const ctx: ToolInvokeContext = { sessionId: SESSION_A };
    const page1 = await handler.handle({ locator, offset: 0, limit: 35 }, ctx);
    expect(page1.id).toBe(spillId);
    expect(page1.locator).toBe(locator);
    expect(page1.toolName).toBe("get_execution_logs");
    expect(page1.text).toBe(sampleLog.slice(0, 35));
    expect(page1.nextOffset).toBe(35);
    expect(page1.total).toBe(sampleLog.length);

    const page2 = await handler.handle(
      { spillId, offset: 35, limit: 1000 },
      ctx,
    );
    expect(page2.text).toBe(sampleLog.slice(35));
    expect(page2.nextOffset).toBeNull();
  });

  it("支持 grep 关键词、正则交替、/pattern/i 忽略大小写，以及非法/高危正则安全降级", async () => {
    const ctx: ToolInvokeContext = { sessionId: SESSION_A };

    // 关键词匹配
    const kw = await handler.handle({ locator, grep: "heartbeat" }, ctx);
    expect(kw.matchLines).toEqual([4]);
    expect(kw.text).toContain("heartbeat ok");

    // 正则交替匹配
    const alt = await handler.handle({ locator, grep: "ERROR|FATAL" }, ctx);
    expect(alt.matchLines).toEqual([3, 5]);
    expect(alt.text).toContain("ERROR timeout");
    expect(alt.text).toContain("FATAL unclosed");

    // /pattern/i 忽略大小写正则
    const ci = await handler.handle({ locator, grep: "/info/i" }, ctx);
    expect(ci.matchLines).toEqual([1, 4]);

    // 语法非法正则 → 自动安全降级字面量子串包含
    const badRe = await handler.handle(
      { locator, grep: "unclosed[bracket" },
      ctx,
    );
    expect(badRe.matchLines).toEqual([5]);

    // 嵌套量词 ReDoS 形态 → 安全降级字面量子串包含
    const redos = await handler.handle({ locator, grep: "(a+)+$" }, ctx);
    expect(redos.matchLines).toEqual([6]);
  });

  it("严格绑定 ctx.sessionId：跨会话读取同形 404，拒收伪造 sessionId 参数与缺失上下文", async () => {
    // 跨会话读取
    await expect(
      handler.handle({ locator }, { sessionId: SESSION_B }),
    ).rejects.toMatchObject({ errorCode: "SPILL_NOT_FOUND" });

    // 参数里塞入 sessionId 或未知字段 → 参数闸立即拒绝
    await expect(
      handler.handle(
        { locator, sessionId: SESSION_A },
        { sessionId: SESSION_B },
      ),
    ).rejects.toThrow(/不接受参数 sessionId/);

    // 缺少 ctx.sessionId → 内部装配错误
    await expect(handler.handle({ locator })).rejects.toThrow(/缺少 sessionId/);

    // locator 与 spillId 冲突 → 拒绝
    await expect(
      handler.handle(
        {
          locator,
          spillId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        },
        { sessionId: SESSION_A },
      ),
    ).rejects.toThrow(/指向不同溢写记录/);
  });

  it("bindReadSpillTool 可直接注册到 AgentApiClient 并经 ctx.sessionId 路由", async () => {
    const handlers = new Map<
      string,
      (
        args: Record<string, unknown>,
        ctx?: ToolInvokeContext,
      ) => Promise<unknown>
    >();
    const fakeApi = {
      register: jest.fn(
        (
          name: string,
          fn: (
            args: Record<string, unknown>,
            ctx?: ToolInvokeContext,
          ) => Promise<unknown>,
        ) => {
          handlers.set(name, fn);
        },
      ),
    };

    bindReadSpillTool(fakeApi, () => service);
    expect(fakeApi.register).toHaveBeenCalledWith(
      READ_SPILL_TOOL_NAME,
      expect.any(Function),
    );

    const fn = handlers.get(READ_SPILL_TOOL_NAME)!;
    const res = (await fn(
      { spillId, grep: "WARN" },
      { sessionId: SESSION_A },
    )) as { matchLines: number[]; text: string };
    expect(res.matchLines).toEqual([2]);
    expect(res.text).toContain("WARN retry connection");
  });
});

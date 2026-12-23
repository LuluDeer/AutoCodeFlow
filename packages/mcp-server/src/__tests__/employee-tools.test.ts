/**
 * 数字员工工具组单测（employee_list / employee_chat_start /
 * employee_sessions / employee_task_board）。
 *
 * 覆盖：
 * 1. 路由与参数转发：desk / directory 两条列表路由、q 编码、分页
 *    缺省不传 pageSize（后端按路由取默认）、sessions / task-board 路径；
 * 2. employee_chat_start 的 message → 后端 prompt 字段映射、title
 *    可选键省略、[redacted] 哨兵拦截（不发 HTTP）；
 * 3. q 不带 directory 的用法错误（结构化 isError，不发 HTTP）；
 * 4. 入参值域走 SDK 的 z.object(shape).parse 路径钉住：message ≤4000
 *    码点 / title ≤120 / q ≤100 / 分页界 / employeeId UUID 形状
 *    （与后端 DTO @MaxLength、ParseUuidShapePipe 同口径）；
 * 5. 分级：三只读 + 一 mutating，注解与 TOOL_TIERS 一致。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

import { registerEmployeeTools } from "../tools";
import { TOOL_TIERS } from "../access-policy";

type ToolHandler = (
  args: Record<string, unknown>,
) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

interface RegisteredTool {
  name: string;
  description: string;
  schema: Record<string, z.ZodTypeAny>;
  annotations?: ToolAnnotations;
  handler: ToolHandler;
}

const EMPLOYEE_ID = "123e4567-e89b-42d3-a456-426614174000";

function setup() {
  const tools = new Map<string, RegisteredTool>();
  const call = vi.fn().mockResolvedValue({ ok: true });
  const fakeServer = {
    tool: (
      name: string,
      description: string,
      schema: Record<string, z.ZodTypeAny>,
      fourth: ToolAnnotations | ToolHandler,
      fifth?: ToolHandler,
    ) => {
      tools.set(name, {
        name,
        description,
        schema,
        annotations: fifth ? (fourth as ToolAnnotations) : undefined,
        handler: (fifth ?? fourth) as ToolHandler,
      });
    },
  };
  registerEmployeeTools(fakeServer as never, call as never);
  return { tools, call };
}

let tools: Map<string, RegisteredTool>;
let call: ReturnType<typeof vi.fn>;

beforeEach(() => {
  ({ tools, call } = setup());
  call.mockReset();
  call.mockResolvedValue({ ok: true });
});

const parse = (r: { content: Array<{ text: string }> }) =>
  JSON.parse(r.content[0].text);

/** 走一遍 SDK 入站解析再调 handler（生产路径，未声明键会被剥）。 */
async function invoke(name: string, args: Record<string, unknown>) {
  const tool = tools.get(name)!;
  const parsed = z.object(tool.schema).parse(args) as Record<string, unknown>;
  return tool.handler(parsed);
}

describe("employee 工具组注册面与分级", () => {
  it("恰好注册 4 个工具，分级为 3 只读 + 1 mutating", () => {
    expect([...tools.keys()].sort()).toEqual([
      "employee_chat_start",
      "employee_list",
      "employee_sessions",
      "employee_task_board",
    ]);
    expect(TOOL_TIERS.employee_list).toBe("readonly");
    expect(TOOL_TIERS.employee_sessions).toBe("readonly");
    expect(TOOL_TIERS.employee_task_board).toBe("readonly");
    expect(TOOL_TIERS.employee_chat_start).toBe("mutating");
  });

  it("注解与分级一致：只读带 readOnlyHint，chat_start 非破坏性", () => {
    for (const name of [
      "employee_list",
      "employee_sessions",
      "employee_task_board",
    ]) {
      expect(tools.get(name)!.annotations?.readOnlyHint, name).toBe(true);
    }
    const chat = tools.get("employee_chat_start")!.annotations;
    expect(chat?.readOnlyHint).not.toBe(true);
    expect(chat?.destructiveHint).toBe(false);
  });

  it("描述不冒充 ADMIN only（后端 @Roles(ADMIN, USER) + grant 门控）", () => {
    for (const t of tools.values()) {
      expect(t.description.startsWith("ADMIN only"), t.name).toBe(false);
      expect(t.description.trim().length, t.name).toBeGreaterThan(0);
    }
  });
});

describe("employee_list", () => {
  it("缺省走我的员工 desk 路由，只带 page（pageSize 交后端默认 50）", async () => {
    await invoke("employee_list", {});
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith("GET", "/employee-desk?page=1");
  });

  it("显式分页原样转发", async () => {
    await invoke("employee_list", { page: 3, pageSize: 10 });
    expect(call).toHaveBeenCalledWith(
      "GET",
      "/employee-desk?page=3&pageSize=10",
    );
  });

  it("directory=true 走目录路由，q 做 URL 编码", async () => {
    await invoke("employee_list", { directory: true, q: "财务 助手" });
    // URLSearchParams 的 application/x-www-form-urlencoded 编码（空格 → +）。
    const qs = new URLSearchParams({ page: "1", q: "财务 助手" });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/employee-desk/directory?${qs}`,
    );
  });

  it("directory=true 不带 q 也不带 pageSize（后端默认 20）", async () => {
    await invoke("employee_list", { directory: true, page: 2 });
    expect(call).toHaveBeenCalledWith(
      "GET",
      "/employee-desk/directory?page=2",
    );
  });

  it("q 不带 directory 是结构化用法错误且不发 HTTP", async () => {
    const r = await invoke("employee_list", { q: "财务" });
    expect(r.isError).toBe(true);
    expect(parse(r).error).toBe("Q_REQUIRES_DIRECTORY");
    expect(parse(r).message).toContain("directory=true");
    expect(call).not.toHaveBeenCalled();
  });
});

describe("employee_chat_start", () => {
  it("message 映射为后端 prompt，title 缺省不带键", async () => {
    await invoke("employee_chat_start", {
      employeeId: EMPLOYEE_ID,
      message: "帮我核对本月发票",
    });
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith(
      "POST",
      `/employee-desk/${EMPLOYEE_ID}/sessions`,
      { prompt: "帮我核对本月发票" },
    );
  });

  it("title 提供时一并转发", async () => {
    await invoke("employee_chat_start", {
      employeeId: EMPLOYEE_ID,
      message: "hi",
      title: "发票核对",
    });
    expect(call).toHaveBeenCalledWith(
      "POST",
      `/employee-desk/${EMPLOYEE_ID}/sessions`,
      { prompt: "hi", title: "发票核对" },
    );
  });

  it("[redacted] 哨兵被拦截且不发 HTTP", async () => {
    const r = await invoke("employee_chat_start", {
      employeeId: EMPLOYEE_ID,
      message: "key is [redacted]",
    });
    expect(r.isError).toBe(true);
    expect(parse(r).error).toBe("REDACTION_SENTINEL_IN_PAYLOAD");
    expect(call).not.toHaveBeenCalled();
  });
});

describe("employee_sessions / employee_task_board", () => {
  it("sessions 路径与分页转发", async () => {
    await invoke("employee_sessions", { employeeId: EMPLOYEE_ID });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/employee-desk/${EMPLOYEE_ID}/sessions?page=1`,
    );
    await invoke("employee_sessions", {
      employeeId: EMPLOYEE_ID,
      page: 2,
      pageSize: 5,
    });
    expect(call).toHaveBeenLastCalledWith(
      "GET",
      `/employee-desk/${EMPLOYEE_ID}/sessions?page=2&pageSize=5`,
    );
  });

  it("task-board 路径与分页转发", async () => {
    await invoke("employee_task_board", {
      employeeId: EMPLOYEE_ID,
      pageSize: 100,
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/employee-desk/${EMPLOYEE_ID}/task-board?page=1&pageSize=100`,
    );
  });
});

describe("入参值域（SDK parse 层，对齐后端 DTO）", () => {
  const schemaOf = (name: string) => z.object(tools.get(name)!.schema);

  it("message 上限 4000 码点：4000 过、4001 拒；emoji 按码点计", () => {
    const s = schemaOf("employee_chat_start");
    expect(
      s.safeParse({ employeeId: EMPLOYEE_ID, message: "x".repeat(4000) })
        .success,
    ).toBe(true);
    expect(
      s.safeParse({ employeeId: EMPLOYEE_ID, message: "x".repeat(4001) })
        .success,
    ).toBe(false);
    // 4000 个增补平面字符 = 4000 码点 / 8000 UTF-16 码元，后端接受。
    expect(
      s.safeParse({ employeeId: EMPLOYEE_ID, message: "😀".repeat(4000) })
        .success,
    ).toBe(true);
  });

  it("message 空串 / 纯空白被拒（后端 @IsNotEmpty）", () => {
    const s = schemaOf("employee_chat_start");
    expect(s.safeParse({ employeeId: EMPLOYEE_ID, message: "" }).success).toBe(
      false,
    );
    expect(
      s.safeParse({ employeeId: EMPLOYEE_ID, message: "   " }).success,
    ).toBe(false);
  });

  it("title 上限 120 码点、q 上限 100 码点", () => {
    const chat = schemaOf("employee_chat_start");
    expect(
      chat.safeParse({
        employeeId: EMPLOYEE_ID,
        message: "hi",
        title: "t".repeat(120),
      }).success,
    ).toBe(true);
    expect(
      chat.safeParse({
        employeeId: EMPLOYEE_ID,
        message: "hi",
        title: "t".repeat(121),
      }).success,
    ).toBe(false);
    const list = schemaOf("employee_list");
    expect(
      list.safeParse({ directory: true, q: "q".repeat(100) }).success,
    ).toBe(true);
    expect(
      list.safeParse({ directory: true, q: "q".repeat(101) }).success,
    ).toBe(false);
  });

  it("分页界：page 1..10000、pageSize 1..100、整数", () => {
    const s = schemaOf("employee_sessions");
    expect(s.safeParse({ employeeId: EMPLOYEE_ID, page: 0 }).success).toBe(
      false,
    );
    expect(
      s.safeParse({ employeeId: EMPLOYEE_ID, page: 10001 }).success,
    ).toBe(false);
    expect(
      s.safeParse({ employeeId: EMPLOYEE_ID, pageSize: 101 }).success,
    ).toBe(false);
    expect(
      s.safeParse({ employeeId: EMPLOYEE_ID, pageSize: 1.5 }).success,
    ).toBe(false);
    expect(
      s.safeParse({ employeeId: EMPLOYEE_ID, page: 10000, pageSize: 100 })
        .success,
    ).toBe(true);
  });

  it("employeeId 只收 UUID 形状：穿越/斜杠拒，v0 形状过（ParseUuidShapePipe 同口径）", () => {
    const s = schemaOf("employee_task_board");
    expect(s.safeParse({ employeeId: "../sessions" }).success).toBe(false);
    expect(s.safeParse({ employeeId: "not-a-uuid" }).success).toBe(false);
    expect(
      s.safeParse({ employeeId: "00000000-0000-0000-0000-000000000001" })
        .success,
    ).toBe(true);
  });
});

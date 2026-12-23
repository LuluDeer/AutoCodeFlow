/**
 * 数字员工工具组（4 个工具）：employee_list / employee_chat_start /
 * employee_sessions / employee_task_board。
 *
 * 此前 MCP 面只有 agent 会话的通用面（agent_session_list/get、
 * send_agent_message、cancel_agent_session、审批两件，见
 * turnaround-tools.ts 与 tools.ts 的 SOP/Agent 组），**没有数字员工 desk
 * 面**：agent 既列不出「我能用哪些员工」，也无法以员工身份开新会话——
 * 只能对已有会话发消息。本组接后端 employee-desk 读/写面
 * （apps/admin-api/src/modules/employee/employee-desk.controller.ts，
 * 类级 @Roles(ADMIN, USER)，逐员工 grant 门控在 service 层）：
 *
 *   - employee_list       GET  /employee-desk（我的可用员工）
 *                         GET  /employee-desk/directory?q=（已发布目录）
 *   - employee_chat_start POST /employee-desk/:employeeId/sessions
 *   - employee_sessions   GET  /employee-desk/:employeeId/sessions
 *   - employee_task_board GET  /employee-desk/:employeeId/task-board
 *
 * 入参约束逐字对齐后端 DTO（本包不可 import admin-api，约束在此重述，
 * 由 __tests__/employee-tools.test.ts 的值域断言钉住）：
 *   - prompt ≤4000 码点、title ≤120 码点
 *     （dto/employee-desk.dto.ts EmployeeDeskStartSessionRequestDto
 *     @IsNotEmpty @MaxLength(4000) / @MaxLength(120)）；
 *   - q ≤100 码点（dto/employee-grant-request.dto.ts
 *     EmployeeDirectoryQueryDto @MaxLength(100)，且仅 directory 路由收）；
 *   - 分页 page 1..10000 / pageSize 1..100（directory DTO 带
 *     @Min/@Max；desk / sessions / task-board 三个 query DTO 只有
 *     @IsInt + ApiProperty maximum，真实钳制在 service 的
 *     clampPage/clampPageSize——MCP 侧按文档契约收窄，非法值入站即拒，
 *     不白跑一趟往返；pageSize 缺省不传，让后端用各自默认
 *     desk=50 / directory=20 / sessions=20 / task-board=20）。
 *   - employeeId 走 UUID_PATH_ID（后端 ParseUuidShapePipe 同口径：
 *     只校验 8-4-4-4-12 形状，防路径穿越）。
 *
 * 刻意不暴露 EmployeeDeskStartSessionRequestDto.nodeId：它是 personal
 * 节点配额的内部参与字段，MCP 调用方没有可发现 nodeId 的读面，
 * 暴露了也只能瞎填；需要时再按真实场景补。
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  JSON_CONTENT,
  JSON_ERROR,
  UUID_PATH_ID,
  rejectRedactionSentinel,
  textWithin,
} from "./shared";
import type { ApiCall } from "./shared";

// 分页入参在各工具内联展开（不抽工厂函数）：DTO 对账守卫按 schema 文本
// 解析 .min/.max，工厂/常量引用会让上限对账静默失效（BOUND_MISSING）。
// pageSize 缺省不传，后端按路由取默认（desk=50 / 其余=20）。

export function registerEmployeeTools(server: McpServer, call: ApiCall): void {
  // ---- employee_list --------------------------------------------------------
  server.tool(
    "employee_list",
    "List digital employees. Default (directory omitted/false): employees granted to the current user (GET /employee-desk — name/title/avatar, current version, grant expiry, effective capabilities, thread count, remaining daily runs, favorite flag). directory=true: the published employee directory including my grant/access-request status (GET /employee-desk/directory), optionally filtered by q (name/title substring, case-insensitive). Returns { data, total, page, pageSize }. Use the returned employeeId with employee_chat_start / employee_sessions / employee_task_board.",
    {
      directory: z
        .boolean()
        .optional()
        .describe(
          "false/omitted = my granted employees; true = published directory with my access status",
        ),
      // 上限对齐 EmployeeDirectoryQueryDto.q 的 @MaxLength(100)
      // （employee-grant-request.dto.ts:60）；desk 路由不收 q，见 handler。
      q: textWithin(100)
        .optional()
        .describe(
          "Directory search substring over employee name/title (max 100 chars; only valid with directory=true)",
        ),
      page: z
        .number()
        .int()
        .min(1)
        .max(10000)
        .default(1)
        .describe("Page number (default 1)"),
      pageSize: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe(
          "Items per page, max 100 (backend default 50 for my employees, 20 for directory)",
        ),
    },
    { readOnlyHint: true, idempotentHint: true },
    async ({ directory, q, page, pageSize }) => {
      // q 只在 directory 路由有语义；desk 路由的 query DTO 不声明 q，
      // 全局 ValidationPipe forbidNonWhitelisted 会 400。静默丢弃更糟
      // （调用方以为过滤生效了）——明确报错并指路。
      if (q !== undefined && directory !== true) {
        return JSON_ERROR({
          error: "Q_REQUIRES_DIRECTORY",
          message:
            "employee_list: q only filters the published directory. " +
            "Pass directory=true together with q, or omit q to list your granted employees.",
        });
      }
      const params = new URLSearchParams({
        page: String(page),
        ...(pageSize !== undefined ? { pageSize: String(pageSize) } : {}),
        ...(q ? { q } : {}),
      });
      // 路径字面量内联（consumer-routes 守卫只识别调用点直接内联的
      // 字面量，存变量会让路由静默脱离扫描；同 delete_mutex_group 先例）。
      if (directory === true) {
        const data = await call<unknown>(
          "GET",
          `/employee-desk/directory?${params}`,
        );
        return JSON_CONTENT(data);
      }
      const data = await call<unknown>("GET", `/employee-desk?${params}`);
      return JSON_CONTENT(data);
    },
  );

  // ---- employee_chat_start --------------------------------------------------
  server.tool(
    "employee_chat_start",
    "Start a new chat session with a digital employee (POST /employee-desk/:employeeId/sessions). Requires an active grant for that employee (see employee_list); quota/grant failures come back as structured backend errors. Returns { sessionId, threadId, status, kind, employee } — follow up with agent_session_get to read progress and send_agent_message to continue the conversation.",
    {
      employeeId: UUID_PATH_ID.describe(
        "Digital employee ID (UUID, from employee_list)",
      ),
      // 参数名与后端 DTO 逐字同名（prompt）：DTO 对账守卫按名对账，
      // 改名映射（message→prompt）会让必填/上限对账整片失效。
      // 上限对齐 EmployeeDeskStartSessionRequestDto.prompt 的
      // @IsNotEmpty @MaxLength(4000)（employee-desk.dto.ts:119-122）；
      // 码点计数口径同 textWithin（validator.js isLength）。
      prompt: textWithin(4000)
        .refine((v) => v.trim().length > 0, {
          message: "prompt must not be empty",
        })
        .describe(
          "First message to the employee (non-empty, max 4000 chars — backend prompt @MaxLength)",
        ),
      // 上限对齐同 DTO 的 title @MaxLength(120)（employee-desk.dto.ts:129）。
      title: textWithin(120)
        .optional()
        .describe("Optional session title (max 120 chars)"),
    },
    { destructiveHint: false },
    async ({ employeeId, prompt, title }) => {
      const body = {
        prompt,
        ...(title !== undefined ? { title } : {}),
      };
      // 与 send_agent_message 同口径：读面回传的 [redacted] 哨兵不许
      // 作为首轮提问/标题写进去。
      const blocked = rejectRedactionSentinel(body, "employee_chat_start");
      if (blocked) return blocked;
      const data = await call<unknown>(
        "POST",
        `/employee-desk/${employeeId}/sessions`,
        body,
      );
      return JSON_CONTENT(data);
    },
  );

  // ---- employee_sessions ----------------------------------------------------
  server.tool(
    "employee_sessions",
    "List my chat sessions with one digital employee, newest first (GET /employee-desk/:employeeId/sessions). Returns { data, total, page, pageSize }; each row has sessionId/threadId/title/status/createdAt/lastActiveAt. Use agent_session_get with a sessionId for the full transcript.",
    {
      employeeId: UUID_PATH_ID.describe(
        "Digital employee ID (UUID, from employee_list)",
      ),
      page: z
        .number()
        .int()
        .min(1)
        .max(10000)
        .default(1)
        .describe("Page number (default 1)"),
      pageSize: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("Items per page, max 100 (backend default 20)"),
    },
    { readOnlyHint: true, idempotentHint: true },
    async ({ employeeId, page, pageSize }) => {
      const params = new URLSearchParams({
        page: String(page),
        ...(pageSize !== undefined ? { pageSize: String(pageSize) } : {}),
      });
      const data = await call<unknown>(
        "GET",
        `/employee-desk/${employeeId}/sessions?${params}`,
      );
      return JSON_CONTENT(data);
    },
  );

  // ---- employee_task_board --------------------------------------------------
  server.tool(
    "employee_task_board",
    "List a digital employee's task-board facts for the current user (GET /employee-desk/:employeeId/task-board) — structured work-state snapshots the employee maintains per entity. Returns { data, total, page, pageSize }. Read-only here; writes go through the employee's own tools / admin surfaces.",
    {
      employeeId: UUID_PATH_ID.describe(
        "Digital employee ID (UUID, from employee_list)",
      ),
      page: z
        .number()
        .int()
        .min(1)
        .max(10000)
        .default(1)
        .describe("Page number (default 1)"),
      pageSize: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("Items per page, max 100 (backend default 20)"),
    },
    { readOnlyHint: true, idempotentHint: true },
    async ({ employeeId, page, pageSize }) => {
      const params = new URLSearchParams({
        page: String(page),
        ...(pageSize !== undefined ? { pageSize: String(pageSize) } : {}),
      });
      const data = await call<unknown>(
        "GET",
        `/employee-desk/${employeeId}/task-board?${params}`,
      );
      return JSON_CONTENT(data);
    },
  );
}

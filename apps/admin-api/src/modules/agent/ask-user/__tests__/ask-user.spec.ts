import { BadRequestException, ConflictException } from "@nestjs/common";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { AddEmployeeInputSchemaAndAskUser1790000000406 } from "../../../../migrations/1790000000406-AddEmployeeInputSchemaAndAskUser";
import { UserRole } from "../../../users/entities/user.entity";
import { AskUserController } from "../ask-user.controller";
import { AskUserService } from "../ask-user.service";
import {
  ASK_USER_TOOL_NAME,
  ASK_USER_TOOL_SPEC,
  ASK_USER_WAITING_HINT,
  executeAskUserTool,
} from "../ask-user.tool-handler";
import type { AskUserQuestion } from "../ask-user.types";
import {
  EmployeeInputSchemaAdminController,
  EmployeeInputSchemaController,
} from "../employee-input-schema.controller";
import { EmployeeInputSchemaService } from "../employee-input-schema.service";
import type { AgentAskUserPrompt } from "../entities/agent-ask-user-prompt.entity";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const PROMPT_ID = "22222222-2222-4222-8222-222222222222";
const EMPLOYEE_ID = "33333333-3333-4333-8333-333333333333";
const VERSION_ID = "44444444-4444-4444-8444-444444444444";

const OWNER_USER: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};
const ASSIGNEE_USER: AuthUser = {
  id: 202,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};
const STRANGER_USER: AuthUser = {
  id: 303,
  username: "eve",
  email: "eve@example.com",
  role: UserRole.USER,
  isActive: true,
};
const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const SAMPLE_QUESTIONS: AskUserQuestion[] = [
  {
    key: "env",
    label: "目标环境",
    kind: "single_select",
    required: true,
    options: [
      { value: "staging", label: "预发" },
      { value: "prod", label: "生产" },
    ],
  },
  {
    key: "regions",
    label: "生效地域",
    kind: "multi_select",
    required: true,
    options: [
      { value: "cn-east", label: "华东" },
      { value: "cn-north", label: "华北" },
    ],
  },
  {
    key: "dry_run",
    label: "仅演练",
    kind: "boolean",
    required: true,
  },
  {
    key: "note",
    label: "备注",
    kind: "text",
    required: false,
  },
];

describe("W47-5 AskUser & EmployeeInputSchema", () => {
  describe("Migration 1790000000406", () => {
    it("up/down 语句幂等且包含目标表、列与索引", async () => {
      const queries: string[] = [];
      const runner = {
        query: jest.fn(async (sql: string) => {
          queries.push(sql);
        }),
      };

      const migration = new AddEmployeeInputSchemaAndAskUser1790000000406();
      expect(migration.name).toBe(
        "AddEmployeeInputSchemaAndAskUser1790000000406",
      );

      await migration.up(runner as never);
      const upSql = queries.join("\n");
      expect(upSql).toContain('ALTER TABLE "employee_version"');
      expect(upSql).toContain(
        'ADD COLUMN IF NOT EXISTS "input_schema" jsonb NULL',
      );
      expect(upSql).toContain(
        'CREATE TABLE IF NOT EXISTS "agent_ask_user_prompts"',
      );
      expect(upSql).toContain('"answered_by" integer NULL');
      expect(upSql).toContain(
        'CREATE INDEX IF NOT EXISTS "idx_agent_ask_user_prompts_session_id"',
      );

      queries.length = 0;
      await migration.down(runner as never);
      const downSql = queries.join("\n");
      expect(downSql).toContain(
        'DROP TABLE IF EXISTS "agent_ask_user_prompts"',
      );
      expect(downSql).toContain('DROP COLUMN IF EXISTS "input_schema"');
    });
  });

  describe("Controller guard invariants", () => {
    it("AskUserController.answer 使用 @WriteGuard('agent-session', ownership) 且无 @Roles 共存", () => {
      const classRoles = Reflect.getMetadata(ROLES_KEY, AskUserController);
      const methodRoles = Reflect.getMetadata(
        ROLES_KEY,
        AskUserController.prototype.answer,
      );
      const wg = Reflect.getMetadata(
        WRITE_GUARD_KEY,
        AskUserController.prototype.answer,
      );

      expect(classRoles).toBeUndefined();
      expect(methodRoles).toBeUndefined();
      expect(wg).toEqual({ resource: "agent-session", scope: "ownership" });
    });

    it("EmployeeInputSchemaAdminController 类级 @Roles(ADMIN) 且无 @WriteGuard", () => {
      const adminRoles = Reflect.getMetadata(
        ROLES_KEY,
        EmployeeInputSchemaAdminController,
      );
      const adminWg = Reflect.getMetadata(
        WRITE_GUARD_KEY,
        EmployeeInputSchemaAdminController.prototype.updateInputSchema,
      );
      const readerRoles = Reflect.getMetadata(
        ROLES_KEY,
        EmployeeInputSchemaController,
      );

      expect(adminRoles).toEqual([UserRole.ADMIN]);
      expect(adminWg).toBeUndefined();
      expect(readerRoles).toEqual([UserRole.ADMIN, UserRole.USER]);
    });
  });

  describe("AskUserService", () => {
    function buildService(initialPrompts: AgentAskUserPrompt[]) {
      const prompts = new Map<string, AgentAskUserPrompt>(
        initialPrompts.map((p) => [p.id, { ...p }]),
      );

      const promptRepo = {
        create: jest.fn((data: Partial<AgentAskUserPrompt>) => ({
          id: PROMPT_ID,
          createdAt: new Date("2026-12-26T18:00:00Z"),
          ...data,
        })),
        save: jest.fn(async (entity: AgentAskUserPrompt) => {
          prompts.set(entity.id, { ...entity });
          return entity;
        }),
        find: jest.fn(async ({ where }: { where: { sessionId: string } }) =>
          [...prompts.values()].filter((p) => p.sessionId === where.sessionId),
        ),
        findOne: jest.fn(
          async ({ where }: { where: { id: string; sessionId: string } }) => {
            const hit = prompts.get(where.id);
            return hit && hit.sessionId === where.sessionId ? { ...hit } : null;
          },
        ),
      };

      const dataSource = {
        query: jest.fn(async (sql: string, params: unknown[]) => {
          if (sql.includes(`SET "status" = 'answered'`)) {
            const [id, answersJson, answeredBy, sessionId] = params as [
              string,
              string,
              number | null,
              string,
            ];
            const row = prompts.get(id);
            if (
              !row ||
              row.sessionId !== sessionId ||
              row.status !== "pending"
            ) {
              return [[], 0];
            }
            row.status = "answered";
            row.answers = JSON.parse(answersJson);
            row.answeredBy = answeredBy;
            row.answeredAt = new Date("2026-12-26T18:10:00Z");
            return [
              [
                {
                  id: row.id,
                  session_id: row.sessionId,
                  tool_call_id: row.toolCallId,
                  title: row.title,
                  description: row.description,
                  questions: row.questions,
                  status: row.status,
                  answers: row.answers,
                  answered_by: row.answeredBy,
                  answered_at: row.answeredAt,
                  expires_at: row.expiresAt,
                  created_at: row.createdAt,
                },
              ],
              1,
            ];
          }
          return [[], 0];
        }),
      };

      const sessions = {
        requireById: jest.fn(async (id: string) => ({
          id,
          status: "waiting_input",
          createdBy: "user:alice",
          assignedToUserId: 202,
        })),
      };

      const eventStream = {
        sendMessageAndResume: jest.fn(async () => ({
          sessionId: SESSION_ID,
          status: "pending",
          stepSeq: 5,
          action: "enqueued",
        })),
      };

      const service = new AskUserService(
        promptRepo as never,
        dataSource as never,
        sessions as never,
        eventStream as never,
        null,
      );

      return {
        service,
        promptRepo,
        dataSource,
        sessions,
        eventStream,
        prompts,
      };
    }

    const basePrompt: AgentAskUserPrompt = {
      id: PROMPT_ID,
      sessionId: SESSION_ID,
      toolCallId: "tc-1",
      title: "发布参数确认",
      description: "请确认本次发布的环境与范围",
      questions: SAMPLE_QUESTIONS,
      status: "pending",
      answers: null,
      answeredBy: null,
      answeredAt: null,
      expiresAt: null,
      createdAt: new Date("2026-12-26T18:00:00Z"),
    };

    it("listPrompts 允许发起人/交接人/ADMIN 读取，拒绝他人同形 404", async () => {
      const { service } = buildService([basePrompt]);

      const ownerRes = await service.listPrompts(SESSION_ID, OWNER_USER);
      expect(ownerRes.total).toBe(1);
      expect(ownerRes.pendingCount).toBe(1);

      const assigneeRes = await service.listPrompts(SESSION_ID, ASSIGNEE_USER);
      expect(assigneeRes.total).toBe(1);

      await expect(
        service.listPrompts(SESSION_ID, STRANGER_USER),
      ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    });

    it("answerPrompt 校验必填与枚举、落属主断言、原子冻结防并发双答并触发恢复", async () => {
      const { service, eventStream } = buildService([basePrompt]);

      // 交接接收人不可写（同形 404）
      await expect(
        service.answerPrompt(
          SESSION_ID,
          PROMPT_ID,
          { answers: { env: "staging", regions: ["cn-east"], dry_run: true } },
          ASSIGNEE_USER,
        ),
      ).rejects.toThrow();

      // 缺少必填项 -> 400
      await expect(
        service.answerPrompt(
          SESSION_ID,
          PROMPT_ID,
          { answers: { env: "staging" } },
          OWNER_USER,
        ),
      ).rejects.toThrow(BadRequestException);

      // 非法枚举值 -> 400
      await expect(
        service.answerPrompt(
          SESSION_ID,
          PROMPT_ID,
          {
            answers: {
              env: "invalid_env",
              regions: ["cn-east"],
              dry_run: false,
            },
          },
          OWNER_USER,
        ),
      ).rejects.toThrow(BadRequestException);

      // 正常提交：必须在 ownership 作用域内留下 agent-session:write 证据
      let asserted = false;
      const result = await runOwnershipScope(async () => {
        const res = await service.answerPrompt(
          SESSION_ID,
          PROMPT_ID,
          {
            answers: {
              env: "staging",
              regions: ["cn-east", "cn-east"],
              dry_run: true,
              note: "  先灰度  ",
            },
          },
          OWNER_USER,
        );
        asserted = hasOwnershipAssertion("agent-session", "write");
        return res;
      });

      expect(asserted).toBe(true);
      expect(result.prompt.status).toBe("answered");
      expect(result.prompt.answeredBy).toBe(101);
      expect(result.prompt.answers).toEqual({
        env: "staging",
        regions: ["cn-east"],
        dry_run: true,
        note: "先灰度",
      });
      expect(result.resumed).toBe(true);
      expect(result.resumeAction).toBe("enqueued");
      expect(eventStream.sendMessageAndResume).toHaveBeenCalledWith(
        SESSION_ID,
        expect.objectContaining({
          clientMessageId: `ask-user-answer:${PROMPT_ID}`,
          mode: "followup",
        }),
      );

      // 二次提交同一卡片 -> 409 Conflict
      await expect(
        service.answerPrompt(
          SESSION_ID,
          PROMPT_ID,
          {
            answers: {
              env: "prod",
              regions: ["cn-north"],
              dry_run: false,
            },
          },
          OWNER_USER,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it("answerPrompt 支持自定义 resumeHook", async () => {
      const { service, eventStream } = buildService([basePrompt]);
      const hook = jest.fn(async () => ({
        resumed: true,
        action: "custom_hook",
      }));
      service.attachResumeHook(hook);

      const res = await service.answerPrompt(
        SESSION_ID,
        PROMPT_ID,
        {
          answers: {
            env: "prod",
            regions: ["cn-north"],
            dry_run: false,
          },
        },
        ADMIN_USER,
      );

      expect(hook).toHaveBeenCalledTimes(1);
      expect(eventStream.sendMessageAndResume).not.toHaveBeenCalled();
      expect(res.resumed).toBe(true);
      expect(res.resumeAction).toBe("custom_hook");
    });
  });

  describe("EmployeeInputSchemaService", () => {
    it("支持读写最新/指定版本 input_schema 并对非 ADMIN 强制 grant 鉴权", async () => {
      let storedSchema: unknown = null;
      const dataSource = {
        query: jest.fn(async (sql: string, params: unknown[]) => {
          if (sql.includes('FROM "employee"')) {
            return [{ id: EMPLOYEE_ID, current_version_id: VERSION_ID }];
          }
          if (sql.includes('FROM "employee_grant"')) {
            const [, userId] = params as [string, number];
            return userId === OWNER_USER.id ? [{ id: "grant-1" }] : [];
          }
          if (sql.includes('UPDATE "employee_version"')) {
            const [schemaJson] = params as [string | null];
            storedSchema = schemaJson ? JSON.parse(schemaJson) : null;
            return [
              [
                {
                  id: VERSION_ID,
                  employee_id: EMPLOYEE_ID,
                  version: 2,
                  status: "published",
                  input_schema: storedSchema,
                },
              ],
              1,
            ];
          }
          if (sql.includes('FROM "employee_version"')) {
            return [
              {
                id: VERSION_ID,
                employee_id: EMPLOYEE_ID,
                version: 2,
                status: "published",
                input_schema: storedSchema,
              },
            ];
          }
          return [];
        }),
      };

      const service = new EmployeeInputSchemaService(dataSource as never, null);

      const saved = await service.updateInputSchema(
        EMPLOYEE_ID,
        {
          inputSchema: {
            title: "巡检参数",
            fields: [
              {
                key: "env",
                label: "环境",
                kind: "single_select",
                required: true,
                options: [
                  { value: "staging", label: "预发" },
                  { value: "prod", label: "生产" },
                ],
                defaultValue: "staging",
              },
              {
                key: "target_date",
                label: "巡检日期",
                kind: "date",
                required: true,
              },
            ],
          },
        },
        ADMIN_USER,
      );

      expect(saved.versionId).toBe(VERSION_ID);
      expect(saved.inputSchema?.fields).toHaveLength(2);

      // 持 grant 用户可读
      const readable = await service.getInputSchema(EMPLOYEE_ID, OWNER_USER);
      expect(readable.inputSchema?.title).toBe("巡检参数");

      // 无 grant 用户被拒 404
      await expect(
        service.getInputSchema(EMPLOYEE_ID, STRANGER_USER),
      ).rejects.toThrow();
    });
  });

  describe("executeAskUserTool", () => {
    it("创建 pending 提问卡并返回结构化等待提示，拒绝模型传入 sessionId", async () => {
      expect(ASK_USER_TOOL_SPEC.name).toBe(ASK_USER_TOOL_NAME);
      expect(ASK_USER_TOOL_SPEC.tier).toBe("read");
      expect(ASK_USER_TOOL_SPEC.effectBound).toBe("call");

      const createPromptFromTool = jest.fn(async (input) => ({
        id: PROMPT_ID,
        sessionId: input.sessionId,
        toolCallId: input.toolCallId ?? null,
        title: input.title,
        description: input.description ?? null,
        questions: input.questions,
        status: "pending" as const,
        answers: null,
        answeredBy: null,
        answeredAt: null,
        expiresAt: null,
        createdAt: "2026-12-26T18:00:00.000Z",
      }));

      await expect(
        executeAskUserTool(
          {
            sessionId: "other-session",
            title: "非法",
            questions: SAMPLE_QUESTIONS,
          },
          {
            sessionId: SESSION_ID,
            resolveService: () => ({ createPromptFromTool }),
          },
        ),
      ).rejects.toThrow(/不允许的参数 sessionId/);

      const result = await executeAskUserTool(
        {
          title: "请选择发布策略",
          description: "执行前请确认目标环境",
          questions: SAMPLE_QUESTIONS,
        },
        {
          sessionId: SESSION_ID,
          idempotencyKey: `${SESSION_ID}:call_abc123`,
          resolveService: () => ({ createPromptFromTool }),
        },
      );

      expect(createPromptFromTool).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: SESSION_ID,
          toolCallId: "call_abc123",
          title: "请选择发布策略",
        }),
      );
      expect(result).toEqual({
        promptId: PROMPT_ID,
        sessionId: SESSION_ID,
        toolCallId: "call_abc123",
        title: "请选择发布策略",
        status: "pending",
        questionCount: 4,
        expiresAt: null,
        waiting: true,
        hint: ASK_USER_WAITING_HINT,
      });
    });
  });
});

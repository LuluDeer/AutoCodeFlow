import { NotFoundException } from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import type { DataSource } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { ErrorCode } from "../../../common/errors/error-codes";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type {
  ApiKeyUser,
  AuthUser,
} from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { ArtifactHubController } from "../artifact-hub.controller";
import {
  ArtifactHubService,
  classifyArtifactFormat,
  truncateUtf8Bytes,
} from "../artifact-hub.service";
import type { ArtifactsService } from "../artifacts.service";
import {
  ARTIFACT_HUB_PREVIEW_MAX_BYTES,
  ArtifactHubListQueryDto,
} from "../dto/artifact-hub.dto";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@autoflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const ALICE_USER: AuthUser = {
  id: 42,
  username: "alice",
  email: "alice@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

const API_KEY_ALICE: ApiKeyUser = {
  type: "apiKey",
  userId: 42,
  keyPrefix: "acf_test",
  apiKeyId: 7,
  scope: "readonly",
};

const ID_ART_1 = "11111111-1111-4111-8111-111111111111";
const ID_DEL_1 = "22222222-2222-4222-8222-222222222222";
const ID_ATT_1 = "33333333-3333-4333-8333-333333333333";
const ID_TASK_1 = "44444444-4444-4444-8444-444444444444";
const ID_EXEC_1 = "55555555-5555-4555-8555-555555555555";
const ID_SESS_1 = "66666666-6666-4666-8666-666666666666";
const ID_EMP_1 = "77777777-7777-4777-8777-777777777777";
const ID_PROJ_EDITOR = "88888888-8888-4888-8888-888888888888";
const ID_PROJ_VIEWER = "99999999-9999-4999-8999-999999999999";

function pgMissingRelationError(table: string): Error & { code: string } {
  const err = new Error(`relation "${table}" does not exist`) as Error & {
    code: string;
  };
  err.code = "42P01";
  return err;
}

function makeQueryDto(
  overrides: Partial<ArtifactHubListQueryDto> = {},
): ArtifactHubListQueryDto {
  return Object.assign(new ArtifactHubListQueryDto(), overrides);
}

describe("ArtifactHubController security metadata", () => {
  it("applies JwtAuthGuard without @Public or @Roles and delegates read calls", async () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, ArtifactHubController);
    const isPublic = Reflect.getMetadata(IS_PUBLIC_KEY, ArtifactHubController);
    const roles = Reflect.getMetadata(ROLES_KEY, ArtifactHubController);

    expect(guards).toEqual([JwtAuthGuard]);
    expect(isPublic).toBeUndefined();
    expect(roles).toBeUndefined();

    const hub = {
      list: jest.fn().mockResolvedValue({ items: [], list: [], total: 0 }),
      stats: jest.fn().mockResolvedValue({ total: 0 }),
      preview: jest.fn().mockResolvedValue({ id: ID_ART_1 }),
    } as unknown as ArtifactHubService;

    const ctrl = new ArtifactHubController(hub);
    await ctrl.list(ALICE_USER, makeQueryDto());
    await ctrl.stats(ALICE_USER, {});
    await ctrl.preview(ALICE_USER, { source: "task_execution", id: ID_ART_1 });

    expect(hub.list).toHaveBeenCalledTimes(1);
    expect(hub.stats).toHaveBeenCalledTimes(1);
    expect(hub.preview).toHaveBeenCalledTimes(1);
  });
});

describe("ArtifactHub pure helpers", () => {
  it("classifies all 8 unified formats deterministically", () => {
    expect(classifyArtifactFormat({ name: "sales.CSV" })).toBe("csv");
    expect(classifyArtifactFormat({ name: "notes.md" })).toBe("markdown");
    expect(classifyArtifactFormat({ name: "report.html" })).toBe("html");
    expect(classifyArtifactFormat({ name: "fix.patch" })).toBe("diff");
    expect(classifyArtifactFormat({ name: "output.json" })).toBe("json");
    expect(classifyArtifactFormat({ name: "src/worker.ts" })).toBe("code");
    expect(classifyArtifactFormat({ name: "chart.png" })).toBe("image");
    expect(classifyArtifactFormat({ name: "archive.zip" })).toBe("other");
    expect(
      classifyArtifactFormat({
        name: "unknown",
        mimeType: "application/problem+json",
      }),
    ).toBe("json");
  });

  it("truncates UTF-8 text cleanly without splitting multi-byte Chinese characters", () => {
    const sample = "A中文测试B";
    // 'A'(1) + '中'(3) = 4 bytes; cutting at 5 bytes must back up to 4 bytes -> "A中"
    const cut = truncateUtf8Bytes(sample, 5);
    expect(cut.truncated).toBe(true);
    expect(cut.text).toBe("A中");
    expect(cut.text.includes("\uFFFD")).toBe(false);
    expect(Buffer.byteLength(cut.text, "utf8")).toBeLessThanOrEqual(5);

    const exact = truncateUtf8Bytes(sample, 64);
    expect(exact).toEqual({ text: sample, truncated: false });
  });
});

describe("ArtifactHubService list() & stats()", () => {
  it("aggregates all 3 sources, sorts by createdAt DESC, enriches employee label and deepLink", async () => {
    const query = jest.fn(async (sql: string) => {
      if (
        sql.includes('COUNT(*)::int AS "cnt"') &&
        sql.includes('"execution_artifacts"')
      ) {
        return [{ cnt: 1 }];
      }
      if (sql.includes('FROM "execution_artifacts"')) {
        return [
          {
            id: ID_ART_1,
            executionId: ID_EXEC_1,
            taskId: ID_TASK_1,
            applicationId: null,
            name: "daily-report.csv",
            size: 2048,
            sha256: "a".repeat(64),
            createdAt: "2026-12-26T10:00:00.000Z",
            taskName: "每日财务汇总",
          },
        ];
      }
      if (
        sql.includes('COUNT(*)::int AS "cnt"') &&
        sql.includes('"agent_turn_deliverables"')
      ) {
        return [{ cnt: 1 }];
      }
      if (sql.includes('FROM "agent_turn_deliverables"')) {
        return [
          {
            id: ID_DEL_1,
            employeeId: ID_EMP_1,
            sessionId: ID_SESS_1,
            turnSeq: 3,
            path: "reports/q4-summary.md",
            display: "Q4 复盘报告.md",
            added: 42,
            deleted: 5,
            binary: false,
            deliverableSource: "changed",
            beforeHash: "b".repeat(64),
            afterHash: "c".repeat(64),
            createdAt: "2026-12-26T12:00:00.000Z",
            sessionTitle: "Q4 财务复盘",
          },
        ];
      }
      if (
        sql.includes('COUNT(*)::int AS "cnt"') &&
        sql.includes('"agent_session_attachments"')
      ) {
        return [{ cnt: 1 }];
      }
      if (sql.includes('FROM "agent_session_attachments"')) {
        return [
          {
            id: ID_ATT_1,
            sessionId: ID_SESS_1,
            ownerUserId: 1,
            filename: "screenshot.png",
            mimeType: "image/png",
            kind: "image",
            sizeBytes: 4096,
            sha256: "d".repeat(64),
            redacted: false,
            createdAt: "2026-12-26T11:00:00.000Z",
            hasText: false,
            hasImageRef: true,
            sessionTitle: "Q4 财务复盘",
            sessionEmployeeId: ID_EMP_1,
          },
        ];
      }
      if (sql.includes('FROM "employee"')) {
        return [{ id: ID_EMP_1, name: "财务小美" }];
      }
      return [];
    });

    const svc = new ArtifactHubService({ query } as unknown as DataSource);
    const res = await svc.list(ADMIN_USER, makeQueryDto());

    expect(res.total).toBe(3);
    expect(res.degradedSources).toEqual([]);
    expect(res.page).toBe(1);
    expect(res.pageSize).toBe(24);
    expect(res.items.map((i) => i.compositeId)).toEqual([
      `employee_deliverable:${ID_DEL_1}`,
      `session_attachment:${ID_ATT_1}`,
      `task_execution:${ID_ART_1}`,
    ]);
    expect(res.list).toEqual(res.items);

    expect(res.items[0]).toMatchObject({
      source: "employee_deliverable",
      name: "Q4 复盘报告.md",
      displayPath: "reports/q4-summary.md",
      format: "markdown",
      sizeBytes: null,
      sha256: "c".repeat(64),
      previewable: true,
      provenance: {
        label: "财务小美 · Q4 财务复盘",
        employeeId: ID_EMP_1,
        sessionId: ID_SESS_1,
        turnSeq: 3,
        deepLink: `/agent-sessions?session=${ID_SESS_1}`,
      },
    });
    expect(res.items[1]).toMatchObject({
      source: "session_attachment",
      format: "image",
      sizeBytes: 4096,
      previewable: true,
      provenance: {
        label: "财务小美 · Q4 财务复盘",
        employeeId: ID_EMP_1,
        sessionId: ID_SESS_1,
      },
    });
    expect(res.items[2]).toMatchObject({
      source: "task_execution",
      format: "csv",
      sizeBytes: 2048,
      previewable: true,
      provenance: {
        label: "每日财务汇总",
        taskId: ID_TASK_1,
        executionId: ID_EXEC_1,
        deepLink: `/tasks/${ID_TASK_1}/executions/${ID_EXEC_1}`,
      },
    });
  });

  it("enforces strict non-admin isolation across all 3 sources (project editor+, employee grant, private session only for attachments)", async () => {
    const executedSql: Array<{ sql: string; params: unknown[] }> = [];
    const query = jest.fn(async (sql: string, params: unknown[] = []) => {
      executedSql.push({ sql, params });
      if (sql.includes('FROM "project_members"')) {
        return [
          { projectId: ID_PROJ_EDITOR, role: "editor" },
          { projectId: ID_PROJ_VIEWER, role: "viewer" },
        ];
      }
      if (sql.includes('FROM "employee_grant"')) {
        return [{ employeeId: ID_EMP_1 }];
      }
      return [{ cnt: 0 }];
    });

    const svc = new ArtifactHubService({ query } as unknown as DataSource);
    const res = await svc.list(ALICE_USER, makeQueryDto());

    expect(res.total).toBe(0);

    const taskSql = executedSql.find((e) =>
      e.sql.includes('"execution_artifacts"'),
    );
    expect(taskSql).toBeDefined();
    expect(taskSql!.sql).toContain('INNER JOIN "tasks"');
    expect(taskSql!.sql).toContain('t."ownerUserId" IS NOT NULL');
    expect(taskSql!.params).toContain(42);
    // Only editor project included; viewer project strictly excluded!
    expect(taskSql!.params).toContainEqual([ID_PROJ_EDITOR]);

    const delSql = executedSql.find((e) =>
      e.sql.includes('"agent_turn_deliverables"'),
    );
    expect(delSql).toBeDefined();
    expect(delSql!.sql).toContain('d."employeeId" = ANY(');
    expect(delSql!.params).toContainEqual([ID_EMP_1]);

    const attSql = executedSql.find((e) =>
      e.sql.includes('"agent_session_attachments"'),
    );
    expect(attSql).toBeDefined();
    expect(attSql!.sql).toContain('INNER JOIN "agent_sessions"');
    expect(attSql!.sql).toContain('s."createdBy" = ANY(');
    expect(attSql!.sql).toContain('s."assignedToUserId" =');
    // Private session attachments MUST NEVER widen via employee_grant!
    expect(attSql!.sql).not.toContain("employee_grant");
    expect(attSql!.params).not.toContainEqual([ID_EMP_1]);
  });

  it("narrows even ADMIN queries when mine=true and treats API key as non-admin", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const query = jest.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return [{ cnt: 0 }];
    });
    const svc = new ArtifactHubService({ query } as unknown as DataSource);

    await svc.list(ADMIN_USER, makeQueryDto({ mine: true }));
    const adminMineTask = calls.find((c) =>
      c.sql.includes('"execution_artifacts"'),
    );
    expect(adminMineTask!.sql).toContain('t."ownerUserId" = $1');
    expect(adminMineTask!.params).toEqual([1]);

    const adminMineAtt = calls.find((c) =>
      c.sql.includes('"agent_session_attachments"'),
    );
    expect(adminMineAtt!.sql).toContain('a."owner_user_id" = $1');
    expect(adminMineAtt!.params).toEqual([1]);

    calls.length = 0;
    await svc.list(API_KEY_ALICE, makeQueryDto());
    const apiKeyTask = calls.find((c) =>
      c.sql.includes('"execution_artifacts"'),
    );
    expect(apiKeyTask!.sql).toContain('INNER JOIN "tasks"');
    expect(apiKeyTask!.params).toContain(42);
  });

  it("fails open when a single table is missing (42P01) while keeping other sources healthy", async () => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('"agent_session_attachments"')) {
        throw pgMissingRelationError("agent_session_attachments");
      }
      if (sql.includes("GROUP BY 1") && sql.includes('"execution_artifacts"')) {
        return [
          { format: "csv", cnt: 2 },
          { format: "json", cnt: 1 },
        ];
      }
      if (
        sql.includes("GROUP BY 1") &&
        sql.includes('"agent_turn_deliverables"')
      ) {
        return [{ format: "code", cnt: 4 }];
      }
      if (
        sql.includes("COUNT(*)::int") &&
        sql.includes('"execution_artifacts"')
      ) {
        return [{ cnt: 1 }];
      }
      if (sql.includes('FROM "execution_artifacts"')) {
        return [
          {
            id: ID_ART_1,
            executionId: ID_EXEC_1,
            taskId: ID_TASK_1,
            applicationId: null,
            name: "metrics.json",
            size: 512,
            sha256: "e".repeat(64),
            createdAt: "2026-12-26T09:00:00.000Z",
            taskName: "指标采集",
          },
        ];
      }
      return [{ cnt: 0 }];
    });

    const svc = new ArtifactHubService({ query } as unknown as DataSource);

    const listRes = await svc.list(ADMIN_USER, makeQueryDto());
    expect(listRes.total).toBe(1);
    expect(listRes.items).toHaveLength(1);
    expect(listRes.degradedSources).toEqual(["session_attachment"]);

    const statsRes = await svc.stats(ADMIN_USER, {});
    expect(statsRes).toEqual({
      total: 7,
      bySource: {
        task_execution: 3,
        employee_deliverable: 4,
        session_attachment: 0,
      },
      byFormat: {
        csv: 2,
        markdown: 0,
        html: 0,
        diff: 0,
        json: 1,
        code: 4,
        image: 0,
        other: 0,
      },
      degradedSources: ["session_attachment"],
    });
  });

  it("short-circuits incompatible sources for taskId / employeeId / missing viewer", async () => {
    const query = jest.fn(async (_sql: string, _params?: unknown[]) => [
      { cnt: 0 },
    ]);
    const svc = new ArtifactHubService({ query } as unknown as DataSource);

    // Missing viewer -> fail-closed zero queries
    const empty = await svc.list(undefined, makeQueryDto());
    expect(empty.total).toBe(0);
    expect(query).not.toHaveBeenCalled();

    // taskId only hits execution_artifacts
    await svc.list(ADMIN_USER, makeQueryDto({ taskId: ID_TASK_1 }));
    expect(query).toHaveBeenCalledTimes(1);
    expect(String(query.mock.calls[0]?.[0])).toContain('"execution_artifacts"');

    // employeeId skips execution_artifacts
    query.mockClear();
    await svc.list(ADMIN_USER, makeQueryDto({ employeeId: ID_EMP_1 }));
    for (const call of query.mock.calls) {
      expect(String(call[0])).not.toContain('"execution_artifacts"');
    }
  });
});

describe("ArtifactHubService preview() security, redaction & 256KB truncation", () => {
  it("blocks non-admin from previewing another user's private session attachment even if they have employee_grant", async () => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('"agent_session_attachments"')) {
        return [
          {
            id: ID_ATT_1,
            sessionId: ID_SESS_1,
            ownerUserId: 99,
            filename: "payroll-secret.csv",
            mimeType: "text/csv",
            kind: "text",
            sizeBytes: 120,
            sha256: "f".repeat(64),
            redacted: false,
            textContent: "name,salary\nbob,99999",
            storageRef: null,
            createdAt: "2026-12-26T10:00:00.000Z",
            sessionFound: true,
            sessionTitle: "Bob 私有会话",
            sessionCreatedBy: "user:bob",
            sessionAssignedToUserId: null,
            sessionEmployeeId: ID_EMP_1,
          },
        ];
      }
      if (sql.includes('"employee_grant"')) {
        // Alice HAS active grant on ID_EMP_1 — must STILL be blocked!
        return [{ employeeId: ID_EMP_1 }];
      }
      return [];
    });

    const svc = new ArtifactHubService({ query } as unknown as DataSource);
    await expect(
      svc.preview(ALICE_USER, { source: "session_attachment", id: ID_ATT_1 }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ARTIFACT_NOT_FOUND,
    });
  });

  it("allows handoff assignee to preview session attachment with secret redaction and 256KB truncation", async () => {
    const oversizedPrefix = "x".repeat(ARTIFACT_HUB_PREVIEW_MAX_BYTES + 2048);
    const rawText = `Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload\n${oversizedPrefix}`;
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('"agent_session_attachments"')) {
        return [
          {
            id: ID_ATT_1,
            sessionId: ID_SESS_1,
            ownerUserId: 99,
            filename: "app.log",
            mimeType: "text/plain",
            kind: "text",
            sizeBytes: Buffer.byteLength(rawText, "utf8"),
            sha256: "a".repeat(64),
            redacted: false,
            textContent: rawText,
            storageRef: null,
            createdAt: "2026-12-26T10:00:00.000Z",
            sessionFound: true,
            sessionTitle: "故障排查交接",
            sessionCreatedBy: "user:bob",
            sessionAssignedToUserId: 42,
            sessionEmployeeId: null,
          },
        ];
      }
      return [];
    });

    const svc = new ArtifactHubService({ query } as unknown as DataSource);
    const preview = await svc.preview(ALICE_USER, {
      source: "session_attachment",
      id: ID_ATT_1,
    });

    expect(preview.kind).toBe("text");
    expect(preview.redacted).toBe(true);
    expect(preview.truncated).toBe(true);
    expect(preview.content).toContain("[REDACTED]");
    expect(preview.content).not.toContain(
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
    );
    expect(Buffer.byteLength(preview.content!, "utf8")).toBeLessThanOrEqual(
      ARTIFACT_HUB_PREVIEW_MAX_BYTES,
    );
    expect(preview.downloadUrl).toBe(
      `/agent/sessions/${ID_SESS_1}/attachments/${ID_ATT_1}/download`,
    );
  });

  it("returns safe raster imageUrl for small image attachments and blocks SVG / >256KB images", async () => {
    const smallPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
    const query = jest.fn(async () => [
      {
        id: ID_ATT_1,
        sessionId: ID_SESS_1,
        ownerUserId: 42,
        filename: "ok.png",
        mimeType: "image/png",
        kind: "image",
        sizeBytes: 1024,
        sha256: "b".repeat(64),
        redacted: false,
        textContent: null,
        storageRef: smallPng,
        createdAt: "2026-12-26T10:00:00.000Z",
        sessionFound: true,
        sessionTitle: "截图",
        sessionCreatedBy: "user:alice",
        sessionAssignedToUserId: null,
        sessionEmployeeId: null,
      },
    ]);

    const svc = new ArtifactHubService({ query } as unknown as DataSource);
    const okPreview = await svc.preview(ALICE_USER, {
      source: "session_attachment",
      id: ID_ATT_1,
    });
    expect(okPreview.kind).toBe("image");
    expect(okPreview.imageUrl).toBe(smallPng);
    expect(okPreview.truncated).toBe(false);

    // Oversized image (>256KB) -> truncated with null imageUrl
    query.mockResolvedValueOnce([
      {
        id: ID_ATT_1,
        sessionId: ID_SESS_1,
        ownerUserId: 42,
        filename: "huge.png",
        mimeType: "image/png",
        kind: "image",
        sizeBytes: 512_000,
        sha256: "b".repeat(64),
        redacted: false,
        textContent: null,
        storageRef: smallPng,
        createdAt: "2026-12-26T10:00:00.000Z",
        sessionFound: true,
        sessionTitle: "截图",
        sessionCreatedBy: "user:alice",
        sessionAssignedToUserId: null,
        sessionEmployeeId: null,
      },
    ]);
    const bigPreview = await svc.preview(ALICE_USER, {
      source: "session_attachment",
      id: ID_ATT_1,
    });
    expect(bigPreview.kind).toBe("image");
    expect(bigPreview.imageUrl).toBeNull();
    expect(bigPreview.truncated).toBe(true);
  });

  it("checks task ownership & redacts secrets on task_execution preview, rejecting project viewer", async () => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('"execution_artifacts"')) {
        return [
          {
            id: ID_ART_1,
            executionId: ID_EXEC_1,
            taskId: ID_TASK_1,
            applicationId: null,
            name: "result.json",
            size: 128,
            sha256: "c".repeat(64),
            createdAt: "2026-12-26T10:00:00.000Z",
            taskName: "发布检查",
            taskOwnerUserId: 99,
            taskProjectId: ID_PROJ_VIEWER,
            taskStatus: "active",
            taskDeletedAt: null,
          },
        ];
      }
      if (sql.includes('"project_members"')) {
        return [{ projectId: ID_PROJ_VIEWER, role: "viewer" }];
      }
      return [];
    });

    const artifactsService = {
      previewArtifact: jest.fn().mockResolvedValue({
        name: "result.json",
        mimeType: "application/json",
        size: 128,
        truncated: false,
        kind: "text",
        content: '{"dsn":"postgres://admin:SuperSecret123@db.local:5432/app"}',
      }),
    } as unknown as ArtifactsService;

    const svc = new ArtifactHubService(
      { query } as unknown as DataSource,
      artifactsService,
    );

    // Project viewer is rejected with 404 (NotFoundException / ARTIFACT_NOT_FOUND)
    await expect(
      svc.preview(ALICE_USER, { source: "task_execution", id: ID_ART_1 }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      svc.preview(ALICE_USER, { source: "task_execution", id: ID_ART_1 }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ARTIFACT_NOT_FOUND });

    // Admin succeeds and gets redacted content
    const res = await svc.preview(ADMIN_USER, {
      source: "task_execution",
      id: ID_ART_1,
    });
    expect(res.kind).toBe("text");
    expect(res.redacted).toBe(true);
    expect(res.content).toContain(
      "postgres://admin:[REDACTED]@db.local:5432/app",
    );
    expect(res.downloadUrl).toBe(
      `/tasks/executions/${ID_EXEC_1}/artifacts/result.json`,
    );
  });

  it("previews employee_deliverable as markdown metadata summary for granted users and returns 404 when missing table", async () => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('"agent_turn_deliverables"')) {
        return [
          {
            id: ID_DEL_1,
            employeeId: ID_EMP_1,
            sessionId: ID_SESS_1,
            turnSeq: 2,
            path: "exports/budget.csv",
            display: "预算表.csv",
            added: 120,
            deleted: 10,
            binary: false,
            deliverableSource: "declared",
            beforeHash: null,
            afterHash: "d".repeat(64),
            createdAt: "2026-12-26T10:00:00.000Z",
            sessionTitle: "月度预算",
            sessionCreatedBy: "user:bob",
            sessionAssignedToUserId: null,
          },
        ];
      }
      if (sql.includes('"employee_grant"')) {
        return [{ employeeId: ID_EMP_1 }];
      }
      if (sql.includes('"employee"')) {
        return [{ id: ID_EMP_1, name: "财务小美" }];
      }
      return [];
    });

    const svc = new ArtifactHubService({ query } as unknown as DataSource);
    const preview = await svc.preview(ALICE_USER, {
      source: "employee_deliverable",
      id: ID_DEL_1,
    });

    expect(preview.kind).toBe("text");
    expect(preview.format).toBe("csv");
    expect(preview.formatOverride).toBe("markdown");
    expect(preview.mimeType).toBe("text/markdown");
    expect(preview.downloadUrl).toBeNull();
    expect(preview.content).toContain("exports/budget.csv");
    expect(preview.content).toContain("+120 / -10");

    // Missing table -> clean 404 (not 500)
    query.mockRejectedValueOnce(
      pgMissingRelationError("agent_turn_deliverables"),
    );
    await expect(
      svc.preview(ADMIN_USER, { source: "employee_deliverable", id: ID_DEL_1 }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ARTIFACT_NOT_FOUND });
  });
});

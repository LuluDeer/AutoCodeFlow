import { Controller, Get, INestApplication, UseGuards } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import passport from "passport";
import request from "supertest";
import {
  API_KEY_AUTH_FACADE,
  JwtAuthGuard,
} from "../../../common/guards/jwt-auth.guard";
import { HttpExceptionFilter } from "../../../common/filters/http-exception.filter";
import { ApiKeyAuth } from "../api-key-auth.helper";
import { ApiKeysService } from "../api-keys.service";
import { ApiKey, ApiKeyScope } from "../entities/api-key.entity";
import { hashApiKey } from "../api-key.util";

/**
 * E-01（D-35）：API-Key 执行日志读面的 **真实 Nest + supertest HTTP** 验收。
 *
 * 单测直接调用 `ApiKeyAuth.authenticate` 只能证明判定分支；本 spec 把
 * `JwtAuthGuard`（真）+ `ApiKeyAuth`（真）+ 全局异常过滤器（真）装进真实
 * Nest HTTP 应用，走真实 Express 路由匹配与 Authorization 头解析：
 *   - readonly + `task:logs` → 三条日志读路径 200；
 *   - readonly 无 `task:logs` → 403 `API_KEY_SCOPE_DENIED`（文案含 task:logs）；
 *   - manage 无词表 → 200（宽 credential）；
 *   - 普通执行详情 GET 不被日志读 scope 误伤。
 *
 * 依赖边界：`ApiKeysService` 用内存替身（不依赖 PG/Redis），guard 之前的
 * 认证链是真实实现；这属于 AGENTS §4.4 的「真实进程内集成（假传输/假仓储）」
 * 基线，而不是只有内存替身的纯单测。
 */
// passport-jwt 的桩策略：本 spec 只验证「JWT 凭证不走 task:logs 认证层闸门」，
// 不重复测 passport-jwt 本身（jwt.strategy.spec / auth.e2e 已有覆盖）。
// jest 每文件独立模块注册表，不会污染其它测试。
(passport as unknown as { use: (name: string, strategy: unknown) => void }).use(
  "jwt",
  {
    name: "jwt",
    authenticate(this: {
      success: (user: unknown) => void;
      fail: (challenge: unknown, status: number) => void;
    }) {
      this.success({ id: 42, username: "jwt-user" });
    },
  },
);

const rows: Record<string, ApiKey> = {
  acf_readonly: {
    id: 1,
    userId: 42,
    name: "readonly",
    keyPrefix: "acf_read",
    keyHash: hashApiKey("acf_readonly"),
    scope: "readonly",
    scopes: null,
    principalKind: "user",
    agentRef: null,
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    createdAt: new Date(),
  },
  acf_readonly_logs: {
    id: 2,
    userId: 42,
    name: "readonly-logs",
    keyPrefix: "acf_rlog",
    keyHash: hashApiKey("acf_readonly_logs"),
    scope: "readonly",
    scopes: "task:logs",
    principalKind: "user",
    agentRef: null,
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    createdAt: new Date(),
  },
  acf_trigger: {
    id: 3,
    userId: 42,
    name: "trigger",
    keyPrefix: "acf_trig",
    keyHash: hashApiKey("acf_trigger"),
    scope: "trigger" as ApiKeyScope,
    scopes: null,
    principalKind: "user",
    agentRef: null,
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    createdAt: new Date(),
  },
  acf_manage: {
    id: 4,
    userId: 42,
    name: "manage",
    keyPrefix: "acf_mng",
    keyHash: hashApiKey("acf_manage"),
    scope: "manage" as ApiKeyScope,
    scopes: null,
    principalKind: "user",
    agentRef: null,
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    createdAt: new Date(),
  },
};

@Controller()
@UseGuards(JwtAuthGuard)
class ExecutionLogProbeController {
  @Get("tasks/executions/:execId/logs")
  alias() {
    return { ok: "alias" };
  }

  @Get("tasks/:id/executions/:execId/logs")
  byTask() {
    return { ok: "by-task" };
  }

  @Get("tasks/:id/executions/:execId/logs/stream")
  stream() {
    return { ok: "stream" };
  }

  /** 对照组：普通执行详情读面，不应要求 task:logs。 */
  @Get("tasks/:id/executions/:execId")
  execution() {
    return { ok: "execution" };
  }
}

describe("E-01 API-Key 执行日志读面（真 Nest + supertest HTTP）", () => {
  let app: INestApplication;
  const svc = {
    authenticate: jest.fn(async (credential: string) => {
      const apiKey = rows[credential] ?? null;
      return apiKey
        ? { apiKey }
        : { apiKey: null, failure: "unknown" as const };
    }),
    auditAuthFailure: jest.fn(async () => undefined),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ExecutionLogProbeController],
      providers: [
        JwtAuthGuard,
        ApiKeyAuth,
        { provide: API_KEY_AUTH_FACADE, useExisting: ApiKeyAuth },
        { provide: ApiKeysService, useValue: svc },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const hit = (path: string, token: string) =>
    request(app.getHttpServer())
      .get(path)
      .set("Authorization", `Bearer ${token}`);

  const LOG_PATHS = [
    "tasks/task-1/executions/exec-1/logs",
    "tasks/executions/exec-1/logs",
    "tasks/task-1/executions/exec-1/logs/stream",
  ];

  it.each(LOG_PATHS)("readonly + task:logs → GET /%s 200", async (path) => {
    const res = await hit(`/${path}`, "acf_readonly_logs");
    expect(res.status).toBe(200);
  });

  it.each(LOG_PATHS)(
    "readonly 无 task:logs → GET /%s 403 API_KEY_SCOPE_DENIED",
    async (path) => {
      const res = await hit(`/${path}`, "acf_readonly");
      expect(res.status).toBe(403);
      expect(res.body.errorCode).toBe("API_KEY_SCOPE_DENIED");
      expect(String(res.body.message)).toContain("task:logs");
    },
  );

  it("trigger 无 task:logs → 403；manage 无词表 → 200（宽 credential）", async () => {
    const denied = await hit(
      "/tasks/task-1/executions/exec-1/logs",
      "acf_trigger",
    );
    expect(denied.status).toBe(403);
    expect(denied.body.errorCode).toBe("API_KEY_SCOPE_DENIED");

    const allowed = await hit(
      "/tasks/task-1/executions/exec-1/logs",
      "acf_manage",
    );
    expect(allowed.status).toBe(200);
  });

  it("查询串被真实路由归一化：readonly+logs 200 / readonly 403", async () => {
    const ok = await hit(
      "/tasks/task-1/executions/exec-1/logs?fromLine=0&limit=10",
      "acf_readonly_logs",
    );
    expect(ok.status).toBe(200);
    const denied = await hit(
      "/tasks/executions/exec-1/logs?fromLine=0",
      "acf_readonly",
    );
    expect(denied.status).toBe(403);
  });

  it("不误伤普通执行详情 GET：readonly 无 task:logs 仍 200", async () => {
    const res = await hit("/tasks/task-1/executions/exec-1", "acf_readonly");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: "execution" });
  });

  it("无效 key 仍 401（统一文案防枚举）", async () => {
    const res = await hit("/tasks/task-1/executions/exec-1/logs", "acf_nope");
    expect(res.status).toBe(401);
  });

  it("JWT 路径行为不变：JWT 凭证读日志 200（不需要 task:logs）", async () => {
    const res = await request(app.getHttpServer())
      .get("/tasks/task-1/executions/exec-1/logs")
      .set("Authorization", "Bearer test-jwt-token");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: "by-task" });
  });
});

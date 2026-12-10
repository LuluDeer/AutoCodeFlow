/**
 * E-02（D-33 / D-34）：执行日志读面开关 `TASK_LOG_READ_SCOPE` 的**真 PG + 真
 * Nest + 真 HTTP** 进程内集成（AGENTS §4.4 第 3 级）。
 *
 * ## 为什么必须是真栈
 *
 * 第 279 轮真栈验收发现的是「非属主 JWT 读他人执行日志返回 200」——这个缺口
 * 恰恰只在**真实路由 + 真实守卫 + 真实仓储**组合下才成立（单测里 service 被
 * mock 掉，越权路径根本不存在）。本 spec 因此：
 *   · 真 `AppModule`（真 JwtAuthGuard / 真 TypeORM / 真 PG / 真 Redis）；
 *   · 真用户（owner / other / editor）、真项目成员关系、真任务（owner 落库）；
 *   · 直接向真 PG 种执行行 + 日志行（无创建执行的 HTTP 面），断言经真 HTTP。
 *
 * ## 两个 app 实例 = 两次真实启动（不是运行时改配置）
 *
 * `TASK_LOG_READ_SCOPE` 是**启动期配置**（configuration 工厂 + Joi）。这里先以
 * `compat`（默认，env 不设置）启动一个实例跑完默认行为断言，`app.close()` 后
 * 设置 `TASK_LOG_READ_SCOPE=owner` **重新启动**第二个实例——证明运维真实的
 * 「改 env 重启」路径，而不是在进程内改内存配置。
 *
 * ## 指标断言用「真 metric 输出」
 *
 * ① 进程内 `getRuntimeCountersSnapshot()`（与 /metrics 渲染同源的事实源）；
 * ② 真 `GET /metrics` 文本 exposition（断言 counter 行与快照值一致）。
 *
 * ## 环境
 *
 * CI 由 workflow 提供 DB_* 与 REDIS_*；本地跑请显式传 DB_HOST/DB_PORT/DB_USERNAME/
 * DB_PASSWORD/DB_DATABASE/REDIS_HOST/REDIS_PORT（本 spec 只补必填夹具，不读
 * 开发者 `.env`）。
 */
process.env.SELFTEST_SKIP_ENV_FILE = "1";
process.env.DB_PASSWORD ||= "test-db-password";
process.env.JWT_SECRET ||= "test-jwt-secret-0123456789abcdef0123";
process.env.JWT_REFRESH_SECRET ||= "test-jwt-refresh-secret-0123456789ab";
process.env.EXECUTOR_SECRET ||= "test-executor-secret-16";
process.env.INITIAL_ADMIN_PASSWORD ||= "admin123";
process.env.AI_PROVIDER ||= "disabled";

import type { INestApplication } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { DataSource } from "typeorm";

import { createTestApp, loginAsAdmin } from "./helpers/app.helper";
import {
  ExecutionStatus,
  TaskExecution,
} from "../src/modules/task/entities/task-execution.entity";
import { ExecutionLogLine } from "../src/modules/task/entities/execution-log-line.entity";
import { Task } from "../src/modules/task/entities/task.entity";
import { Project } from "../src/modules/project/project.entity";
import { User } from "../src/modules/users/entities/user.entity";
import {
  getRuntimeCountersSnapshot,
  resetRuntimeMetrics,
} from "../src/modules/metrics/runtime-metrics-entry";

jest.setTimeout(240_000);

const STAMP = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
const PASSWORD = "R282!User#2026";
const COUNTER = "autoflow_task_log_cross_subject_read_total" as const;

const counterValue = (outcome: "compat_allowed" | "owner_denied"): number =>
  getRuntimeCountersSnapshot().get(COUNTER)?.get(JSON.stringify({ outcome })) ??
  0;

type HitResult = { status: number; body: any; text: string; headers: any };

describe("E-02 · 执行日志读面 TASK_LOG_READ_SCOPE（真 PG / 真 Nest / 真 HTTP）", () => {
  let compatApp: INestApplication | undefined;
  let ownerApp: INestApplication | undefined;
  let adminToken = "";
  let ownerToken = "";
  let otherToken = "";
  let editorToken = "";
  let ownerId = 0;
  let otherId = 0;
  let editorId = 0;
  let projectId = "";
  let taskId = "";
  let execId = "";
  let ownerApiKey = "";
  let otherApiKey = "";

  const unwrap = (body: any) => body?.data ?? body;

  const hit = async (
    app: INestApplication,
    method: "get" | "post" | "delete",
    path: string,
    token?: string,
    body?: any,
  ): Promise<HitResult> => {
    let req = (request(app.getHttpServer()) as any)[method](path);
    if (token) req = req.set("Authorization", `Bearer ${token}`);
    if (body !== undefined) req = req.send(body);
    const res = await req;
    return {
      status: res.status,
      body: res.body,
      text: res.text ?? "",
      headers: res.headers,
    };
  };

  const login = async (
    app: INestApplication,
    username: string,
  ): Promise<string> => {
    const res = await hit(app, "post", "/auth/login", undefined, {
      username,
      password: PASSWORD,
    });
    expect(res.status).toBe(201);
    const token = unwrap(res.body)?.accessToken;
    expect(typeof token).toBe("string");
    return token as string;
  };

  const expectDenied = (res: HitResult) => {
    expect(res.status).toBe(403);
    expect(unwrap(res.body)?.errorCode).toBe("TASK_LOG_READ_FORBIDDEN");
    // 拒绝文案必须说清放行条件与兼容档（E-02 错误码目录契约）。
    expect(String(unwrap(res.body)?.message)).toContain("TASK_LOG_READ_SCOPE");
  };

  /** 读日志 REST（任务作用域） */
  const logsByTask = (app: INestApplication, token?: string) =>
    hit(app, "get", `/tasks/${taskId}/executions/${execId}/logs`, token);

  /** 读日志 REST（compat alias，只有 execId） */
  const logsByExec = (app: INestApplication, token?: string) =>
    hit(app, "get", `/tasks/executions/${execId}/logs`, token);

  /** SSE 建流（supertest 会等响应结束；执行行是终态，流会自行 [DONE]） */
  const sseLogs = (app: INestApplication, token?: string) =>
    hit(app, "get", `/tasks/${taskId}/executions/${execId}/logs/stream`, token);

  beforeAll(async () => {
    resetRuntimeMetrics();
    // ── ① 默认档（不设置 TASK_LOG_READ_SCOPE）→ compat
    delete process.env.TASK_LOG_READ_SCOPE;
    delete process.env.TASK_LOG_READ_SCOPE_SUNSET;
    compatApp = await createTestApp();
    adminToken = await loginAsAdmin(compatApp);

    const mkUser = async (tag: string) => {
      const username = `r282-${tag}-${STAMP}`;
      const res = await hit(compatApp, "post", "/users", adminToken, {
        username,
        email: `${username}@e2e.local`,
        password: PASSWORD,
        role: "user",
      });
      expect([200, 201]).toContain(res.status);
      const id = Number(unwrap(res.body)?.id);
      expect(Number.isFinite(id)).toBe(true);
      return { id, token: await login(compatApp, username) };
    };
    const owner = await mkUser("owner");
    const other = await mkUser("other");
    const editor = await mkUser("editor");
    ownerId = owner.id;
    otherId = other.id;
    editorId = editor.id;
    ownerToken = owner.token;
    otherToken = other.token;
    editorToken = editor.token;

    // 项目 + 成员：owner 与 editor 都是项目 editor（owner 需要它才能在项目
    // 下建任务；editor 用它证明「项目 editor+ 放行」）。
    const proj = await hit(compatApp, "post", "/projects", adminToken, {
      name: `r282-proj-${STAMP}`,
    });
    expect([200, 201]).toContain(proj.status);
    projectId = String(unwrap(proj.body)?.id ?? "");
    expect(projectId).not.toBe("");
    for (const userId of [ownerId, editorId]) {
      const member = await hit(
        compatApp,
        "post",
        `/projects/${projectId}/members`,
        adminToken,
        { userId, role: "editor" },
      );
      expect([200, 201]).toContain(member.status);
    }

    // 真任务：owner 创建（ownerUserId 落库 = owner）。
    const task = await hit(compatApp, "post", "/tasks", ownerToken, {
      name: `r282-task-${STAMP}`,
      description: "E-02 log read scope e2e",
      triggerType: "manual",
      runtime: "shell",
      projectId,
    });
    expect(task.status).toBe(201);
    taskId = String(unwrap(task.body)?.id ?? "");
    expect(taskId).not.toBe("");
    const taskRow = await compatApp
      .get(DataSource)
      .getRepository(Task)
      .findOne({ where: { id: taskId } });
    expect(taskRow?.ownerUserId).toBe(ownerId);
    expect(taskRow?.projectId).toBe(projectId);

    // 真执行行 + 真日志行（无「创建执行」HTTP 面，只能直插；随后全部断言经 HTTP）。
    const ds = compatApp.get(DataSource);
    const execRepo = ds.getRepository(TaskExecution);
    const lineRepo = ds.getRepository(ExecutionLogLine);
    const exec = await execRepo.save(
      execRepo.create({
        taskId,
        taskName: `r282-task-${STAMP}`,
        status: ExecutionStatus.SUCCESS,
        startTime: new Date(Date.now() - 60_000),
        endTime: new Date(),
        logStorage: "db",
        triggerType: "manual",
      }),
    );
    execId = exec.id;
    await lineRepo.save([
      lineRepo.create({
        executionId: execId,
        lineNumber: 0,
        content: "[INFO] e2e L0",
        level: "INFO",
      }),
      lineRepo.create({
        executionId: execId,
        lineNumber: 1,
        content: "[INFO] e2e L1",
        level: "INFO",
      }),
    ]);
  });

  afterAll(async () => {
    // 清理（best-effort）：硬删任务（级联执行行）、项目、用户、API Key。
    const app = ownerApp ?? compatApp;
    if (app) {
      const ds = app.get(DataSource);
      try {
        if (taskId) {
          await ds
            .getRepository(ExecutionLogLine)
            .delete({ executionId: execId });
          await ds.getRepository(TaskExecution).delete({ taskId });
          await ds.getRepository(Task).delete({ id: taskId });
        }
        if (projectId) {
          await ds.query(`DELETE FROM project_members WHERE "projectId" = $1`, [
            projectId,
          ]);
          await ds.getRepository(Project).delete({ id: projectId });
        }
        for (const id of [ownerId, otherId, editorId].filter((x) => x > 0)) {
          await ds.query(`DELETE FROM api_keys WHERE "userId" = $1`, [id]);
          await ds.getRepository(User).delete({ id });
        }
      } catch {
        /* 清理失败不掩盖测试结论（专用/CI 库，随机后缀无碰撞） */
      }
    }
    if (ownerApp) await ownerApp.close();
    if (compatApp) await compatApp.close();
  });

  // ══════════════════════════════════════════════════════════════════════
  // ① compat（默认档）：逐字节保持现状 200 + 跨主体读取计数 + 真 /metrics
  // ══════════════════════════════════════════════════════════════════════
  describe("compat 默认档（未设置 TASK_LOG_READ_SCOPE）", () => {
    it("非属主 other 读任务作用域日志：200（现状不变）+ compat_allowed +1", async () => {
      const before = counterValue("compat_allowed");
      const res = await logsByTask(compatApp!, otherToken);
      expect(res.status).toBe(200);
      expect(unwrap(res.body)?.lines).toEqual([
        "[INFO] e2e L0",
        "[INFO] e2e L1",
      ]);
      expect(counterValue("compat_allowed")).toBe(before + 1);
    });

    it("非属主 other 读 compat alias：200（现状不变）+ compat_allowed +1", async () => {
      const before = counterValue("compat_allowed");
      const res = await logsByExec(compatApp!, otherToken);
      expect(res.status).toBe(200);
      expect(unwrap(res.body)?.lines).toEqual([
        "[INFO] e2e L0",
        "[INFO] e2e L1",
      ]);
      expect(counterValue("compat_allowed")).toBe(before + 1);
    });

    it("属主 / ADMIN / 项目 editor 读取：200 且**不计**跨主体", async () => {
      const before = counterValue("compat_allowed");
      for (const token of [ownerToken, adminToken, editorToken]) {
        const res = await logsByTask(compatApp!, token);
        expect(res.status).toBe(200);
        const alias = await logsByExec(compatApp!, token);
        expect(alias.status).toBe(200);
      }
      expect(counterValue("compat_allowed")).toBe(before);
    });

    it("SSE 非属主建流：200 + text/event-stream（现状不变）+ compat_allowed +1", async () => {
      const before = counterValue("compat_allowed");
      const res = await sseLogs(compatApp!, otherToken);
      expect(res.status).toBe(200);
      expect(String(res.headers["content-type"])).toContain(
        "text/event-stream",
      );
      expect(res.text).toContain("[DONE]");
      expect(counterValue("compat_allowed")).toBe(before + 1);
    });

    it("真 GET /metrics 文本输出含该 counter 且值与进程内快照一致", async () => {
      const expected = counterValue("compat_allowed");
      expect(expected).toBeGreaterThan(0);
      const res = await hit(compatApp!, "get", "/metrics", adminToken);
      expect(res.status).toBe(200);
      expect(res.text).toContain(
        `autoflow_task_log_cross_subject_read_total{outcome="compat_allowed"} ${expected}`,
      );
      // 0 值基线也必须在 exposition 里（series 集合稳定）。
      expect(res.text).toContain(
        `autoflow_task_log_cross_subject_read_total{outcome="owner_denied"} 0`,
      );
      expect(res.text).toContain(
        "autoflow_task_log_read_scope_sunset_expired 0",
      );
    });

    it("读日志的响应体与既有契约一致（lines/lineNumbers/totalLines/hasMore）", async () => {
      const res = await logsByTask(compatApp!, ownerToken);
      expect(res.status).toBe(200);
      expect(unwrap(res.body)).toMatchObject({
        lines: ["[INFO] e2e L0", "[INFO] e2e L1"],
        lineNumbers: [0, 1],
        totalLines: 2,
        hasMore: false,
        logsPurged: false,
        logsPurgedAt: null,
      });
    });
  });

  // ══════════════════════════════════════════════════════════════════════
  // ② owner 档：真实重启（改 env → 新 app 实例）后的拒绝/放行矩阵
  // ══════════════════════════════════════════════════════════════════════
  describe("owner 档（TASK_LOG_READ_SCOPE=owner 真实重启）", () => {
    beforeAll(async () => {
      await compatApp!.close();
      compatApp = undefined;
      process.env.TASK_LOG_READ_SCOPE = "owner";
      ownerApp = await createTestApp();
    });

    it("非属主 other 读任务作用域日志：403 TASK_LOG_READ_FORBIDDEN + owner_denied +1", async () => {
      const before = counterValue("owner_denied");
      const res = await logsByTask(ownerApp!, otherToken);
      expectDenied(res);
      expect(counterValue("owner_denied")).toBe(before + 1);
    });

    it("非属主 other 读 compat alias：403（同一判定入口）", async () => {
      const before = counterValue("owner_denied");
      const res = await logsByExec(ownerApp!, otherToken);
      expectDenied(res);
      expect(counterValue("owner_denied")).toBe(before + 1);
    });

    it("SSE 非属主建流：**写响应头之前**拒绝 → 403 JSON（不是半开的 text/event-stream）", async () => {
      const before = counterValue("owner_denied");
      const res = await sseLogs(ownerApp!, otherToken);
      expectDenied(res);
      expect(String(res.headers["content-type"])).toContain("application/json");
      expect(res.text).not.toContain("[DONE]");
      expect(counterValue("owner_denied")).toBe(before + 1);
    });

    it("属主 / ADMIN / 项目 editor 读取：200（owner 档放行矩阵）", async () => {
      for (const token of [ownerToken, adminToken, editorToken]) {
        const res = await logsByTask(ownerApp!, token);
        expect(res.status).toBe(200);
        expect(unwrap(res.body)?.lines).toEqual([
          "[INFO] e2e L0",
          "[INFO] e2e L1",
        ]);
      }
    });

    it("alias：属主 200、非属主 403", async () => {
      const ok = await logsByExec(ownerApp!, ownerToken);
      expect(ok.status).toBe(200);
      expect(unwrap(ok.body)?.lines).toHaveLength(2);
      const denied = await logsByExec(ownerApp!, otherToken);
      expectDenied(denied);
    });

    it("SSE 属主建流：200 + text/event-stream + [DONE]", async () => {
      const res = await sseLogs(ownerApp!, ownerToken);
      expect(res.status).toBe(200);
      expect(String(res.headers["content-type"])).toContain(
        "text/event-stream",
      );
      expect(res.text).toContain("[DONE]");
    });

    it("API-Key 主体按 key 属主 userId 判定：属主 key 200 / 非属主 key 403", async () => {
      const mkKey = async (token: string, name: string, scopes?: string) => {
        const res = await hit(ownerApp!, "post", "/api-keys", token, {
          name,
          scope: "readonly",
          // E-01（D-35）：readonly 读执行日志需要显式 task:logs 扩展域——
          // 本用例断言的是 E-02 主体归属，故两把 key 都先过认证层 scope 闸。
          ...(scopes ? { scopes } : {}),
        });
        expect([200, 201]).toContain(res.status);
        const plaintext = String(unwrap(res.body)?.plaintext ?? "");
        expect(plaintext.startsWith("acf_")).toBe(true);
        return plaintext;
      };
      ownerApiKey = await mkKey(
        ownerToken,
        `r282-owner-key-${STAMP}`,
        "task:logs",
      );
      otherApiKey = await mkKey(
        otherToken,
        `r282-other-key-${STAMP}`,
        "task:logs",
      );

      const ownerKeyRead = await logsByTask(ownerApp!, ownerApiKey);
      expect(ownerKeyRead.status).toBe(200);

      const before = counterValue("owner_denied");
      const otherKeyRead = await logsByTask(ownerApp!, otherApiKey);
      expectDenied(otherKeyRead);
      expect(counterValue("owner_denied")).toBe(before + 1);
    });

    it("E-01：readonly key 无 task:logs → 三条日志读路径在认证层 403 API_KEY_SCOPE_DENIED", async () => {
      const res = await hit(ownerApp!, "post", "/api-keys", ownerToken, {
        name: `r282-nologs-key-${STAMP}`,
        scope: "readonly",
      });
      expect([200, 201]).toContain(res.status);
      const noLogsKey = String(unwrap(res.body)?.plaintext ?? "");
      expect(noLogsKey.startsWith("acf_")).toBe(true);

      for (const read of [logsByTask, logsByExec, sseLogs]) {
        const denied = await read(ownerApp!, noLogsKey);
        expect(denied.status).toBe(403);
        expect(unwrap(denied.body)?.errorCode).toBe("API_KEY_SCOPE_DENIED");
        expect(String(unwrap(denied.body)?.message)).toContain("task:logs");
      }
    });

    it("真 GET /metrics：owner_denied 与 compat_allowed 两档计数都在（切档后可观测）", async () => {
      const denied = counterValue("owner_denied");
      const compatAllowed = counterValue("compat_allowed");
      expect(denied).toBeGreaterThan(0);
      expect(compatAllowed).toBeGreaterThan(0);
      const res = await hit(ownerApp!, "get", "/metrics", adminToken);
      expect(res.status).toBe(200);
      expect(res.text).toContain(
        `autoflow_task_log_cross_subject_read_total{outcome="owner_denied"} ${denied}`,
      );
      expect(res.text).toContain(
        `autoflow_task_log_cross_subject_read_total{outcome="compat_allowed"} ${compatAllowed}`,
      );
    });
  });
});

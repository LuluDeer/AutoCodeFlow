/**
 * R18 · task-70：执行器 ↔ admin 三处数值契约的**真 PG / 真 Nest** e2e。
 *
 * 单测（`src/common/utils/__tests__/executor-numeric-contract.spec.ts`）读源码
 * 文本钉契约；本文件证明运行时行为确实按契约走：
 *
 *   ① `POST /executions/callback`：`logs` 恰好 512,000 字符通过 DTO 校验
 *      （落到 token 缺失的 401），512,001 字符在 `ParseArrayPipe` 整批 400；
 *      同批一条超限即整批拒绝（这就是「终态静默丢」的触发形态）。
 *   ② `POST /executions/:id/logs`：单行 512,000 字符通过 DTO（落到 401），
 *      512,001 字符整片 400。
 *   ③ `GET /executors/:address/terminal-states`：`since=1999` 被 `parseTerminalSince`
 *      钳到 `now-30d`；31 天前的终态行不返回、29 天前的返回——窗口真钳位，
 *      不是只写在注释里。
 *
 * 隔离：真 PG `autoflow_test` + 唯一 executor address；afterAll 精确删本 spec
 * 造的执行行 / 任务行 / 执行器行（audit_logs 走仓内既有 bypass 开关）。
 */
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import request from "supertest";
import { createTestApp } from "./helpers/app.helper";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("R18/task-70：执行器数值契约 e2e", () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let address: string;
  let executorId: string;
  let token: string;
  let sharedToken: string;
  const taskIds: string[] = [];
  const executionIds: string[] = [];

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    sharedToken =
      app.get(ConfigService).get<string>("executor.sharedToken") ?? "";
    if (!sharedToken) {
      throw new Error(
        "R18/task-70 e2e 需要 EXECUTOR_SECRET/EXECUTOR_SHARED_TOKEN（真 PG 执行器注册面）",
      );
    }
    address = `e2e-numeric-contract-${Date.now()}-${Math.floor(Math.random() * 10_000)}:19070`;

    const registered = await request(app.getHttpServer())
      .post("/executors/register")
      .set("Authorization", `Bearer ${sharedToken}`)
      .send({
        address,
        appName: "numeric-contract-e2e",
        version: "2.0.0",
        protocolVersion: 2,
        dispatchMode: "pull",
        startupId: `numeric-contract-e2e-${Date.now()}`,
        maxConcurrentTasks: 2,
      })
      .expect(201);
    const registeredBody = registered.body?.data ?? registered.body;
    executorId = registeredBody.id;
    token = registeredBody.perExecutorToken;
    if (!token) {
      const issued = await request(app.getHttpServer())
        .post("/executors/token")
        .set("Authorization", `Bearer ${sharedToken}`)
        .send({
          address,
          appName: "numeric-contract-e2e",
          startupId: `numeric-contract-e2e-token-${Date.now()}`,
        })
        .expect(201);
      token = (issued.body?.data ?? issued.body).token;
    }
    expect(typeof token).toBe("string");
    expect(token.length).toBeGreaterThan(0);
  });

  afterAll(async () => {
    if (dataSource) {
      for (const id of executionIds) {
        await dataSource
          .query(`DELETE FROM "task_executions" WHERE id = $1`, [id])
          .catch(() => undefined);
      }
      for (const id of taskIds) {
        await dataSource
          .query(`DELETE FROM "tasks" WHERE id = $1`, [id])
          .catch(() => undefined);
      }
      if (executorId) {
        await dataSource
          .transaction(async (manager) => {
            await manager.query(`SET LOCAL app.bypass_audit_guard = 'on'`);
            await manager.query(
              `DELETE FROM "audit_logs" WHERE "resourceId" = $1`,
              [executorId],
            );
          })
          .catch(() => undefined);
      }
      await dataSource
        .query(`DELETE FROM "executors" WHERE "address" = $1`, [address])
        .catch(() => undefined);
    }
    await app?.close();
  });

  describe("① POST /executions/callback：logs 512k 接收边界", () => {
    function callbackItem(logs: string) {
      return {
        executionId: randomUUID(),
        status: "success",
        executorAddress: address,
        logs,
      };
    }

    it("logs=512,000 字符：DTO 通过（无令牌 ⇒ 401，不是 400）", async () => {
      const res = await request(app.getHttpServer())
        .post("/executions/callback")
        .send([callbackItem("x".repeat(512_000))]);
      // 401 = 已进入 handler（token 检查），证明 ParseArrayPipe 没有拒收。
      expect(res.status).toBe(401);
    });

    it("logs=512,001 字符：整批 400（ParseArrayPipe 在 handler 之前拒绝）", async () => {
      const res = await request(app.getHttpServer())
        .post("/executions/callback")
        .send([callbackItem("x".repeat(512_001))]);
      expect(res.status).toBe(400);
    });

    it("同批混入一条超限：整批 400（同批其它合法条目一起丢 ⇒ 死信毒丸化）", async () => {
      const res = await request(app.getHttpServer())
        .post("/executions/callback")
        .send([
          callbackItem("ok"),
          callbackItem("x".repeat(512_001)),
          callbackItem("also-ok"),
        ]);
      expect(res.status).toBe(400);
    });
  });

  describe("② POST /executions/:id/logs：单行 512k 接收边界", () => {
    it("单行 512,000 字符：DTO 通过（无令牌 ⇒ 401，不是 400）", async () => {
      const res = await request(app.getHttpServer())
        .post(`/executions/${randomUUID()}/logs`)
        .send({ fromLine: 0, lines: ["x".repeat(512_000)] });
      expect(res.status).toBe(401);
    });

    it("单行 512,001 字符：整片 400（同片其它行一起丢实时视图）", async () => {
      const res = await request(app.getHttpServer())
        .post(`/executions/${randomUUID()}/logs`)
        .send({
          fromLine: 0,
          lines: ["ok-1", "x".repeat(512_001), "ok-2"],
        });
      expect(res.status).toBe(400);
    });
  });

  describe("③ GET /executors/:address/terminal-states：since 30 天钳位", () => {
    let oldExecutionId: string;
    let recentExecutionId: string;

    beforeAll(async () => {
      const taskId = randomUUID();
      taskIds.push(taskId);
      await dataSource.query(
        `INSERT INTO tasks (id, name, status, "triggerType", runtime, timeout, "maxRetry", "blockStrategy", "misfireStrategy", "retryDelay", priority, "executeMode", "runOnUpstreamFailure", "ownerUserId", "projectId", "createdAt", "updatedAt")
         VALUES ($1, $2, 'active', 'manual', 'node', 30000, 0, 'discard', 'ignore', 1000, 'normal', 'single', false, NULL, NULL, now(), now())`,
        [taskId, `e2e-numeric-contract-${taskId}`],
      );

      const now = Date.now();
      oldExecutionId = randomUUID();
      recentExecutionId = randomUUID();
      executionIds.push(oldExecutionId, recentExecutionId);
      await dataSource.query(
        `INSERT INTO task_executions (id, "taskId", "taskName", status, "executorId", "executorAddress", "endTime", "createdAt")
         VALUES ($1, $2, $3, 'success', $4, $5, $6, now())`,
        [
          oldExecutionId,
          taskId,
          "e2e-numeric-contract-old",
          executorId,
          address,
          new Date(now - 31 * DAY_MS),
        ],
      );
      await dataSource.query(
        `INSERT INTO task_executions (id, "taskId", "taskName", status, "executorId", "executorAddress", "endTime", "createdAt")
         VALUES ($1, $2, $3, 'success', $4, $5, $6, now())`,
        [
          recentExecutionId,
          taskId,
          "e2e-numeric-contract-recent",
          executorId,
          address,
          new Date(now - 29 * DAY_MS),
        ],
      );
    });

    it("since=1999 被钳到 30d：31 天前的行不返回，29 天前的行返回", async () => {
      const res = await request(app.getHttpServer())
        .get(`/executors/${encodeURIComponent(address)}/terminal-states`)
        .set("Authorization", `Bearer ${token}`)
        .query({ since: "1999-01-01T00:00:00.000Z", limit: 500 })
        .expect(200);
      const body = res.body?.data ?? res.body;
      const ids = (body.items as Array<{ executionId: string }>).map(
        (item) => item.executionId,
      );
      expect(ids).toContain(recentExecutionId);
      expect(ids).not.toContain(oldExecutionId);
    });
  });
});

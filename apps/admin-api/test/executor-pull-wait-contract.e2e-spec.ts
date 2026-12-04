/**
 * R17 · task-67：**真 PG / 真 Nest 服务**下的 pull 长轮询等待窗口 e2e。
 *
 * 单测（`executor-pull-wait-contract.spec.ts`）读源码文本定契约；本文件证明
 * 运行时行为与契约一致：
 *   ① 空队列 + `waitMs=1500`：服务端真的阻塞 ~1.5s（不是立即返回），
 *      随后 HTTP **200** + `{task:null, commands:[]}`——**不是 204**，也不是
 *      空数组以外的形状；
 *   ② `waitMs=0`：立即取一次即返回（不空等），响应形状同上。
 *
 * 服务端返回的 `waitMs` 上限/默认值由 `executor-pull-wait-contract.util.ts`
 * 统一持有；本 spec 使用远小于默认值的 1.5s 只做「阻塞语义」验证，避免把
 * e2e 拖成 25s（默认值/钳位由 executor.controller.spec 的单测覆盖，真实
 * 25s hold 由 task-67 交付说明中的本机实测记录覆盖）。
 *
 * 隔离：使用 `autoflow_test` 库 + 唯一地址；afterAll 按 address 删掉本 spec
 * 造的执行器行（子表 `executor_app_versions` 是 ON DELETE CASCADE）。
 */
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import request from "supertest";
import { createTestApp } from "./helpers/app.helper";

describe("Executor pull wait contract e2e", () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let address: string;
  let executorId: string;
  let token: string;

  const sharedToken =
    process.env.EXECUTOR_SECRET ||
    process.env.EXECUTOR_SHARED_TOKEN ||
    "test-executor-secret-16";

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    address = `e2e-pull-wait-${Date.now()}-${Math.floor(Math.random() * 10_000)}:19001`;

    const registered = await request(app.getHttpServer())
      .post("/executors/register")
      .set("Authorization", `Bearer ${sharedToken}`)
      .send({
        address,
        appName: "pull-wait-contract-e2e",
        version: "2.0.0",
        protocolVersion: 2,
        dispatchMode: "pull",
        startupId: `pull-wait-e2e-${Date.now()}`,
        maxConcurrentTasks: 2,
      })
      .expect(201);
    const registeredBody = registered.body?.data ?? registered.body;
    executorId = registeredBody.id;
    token = registeredBody.perExecutorToken;
    // 共享令牌被服务端判为「只引导」时 register 不下发 per-executor 令牌，
    // 走正式 /token 换发路径（真实执行器同样先 register 再 fetchToken）。
    if (!token) {
      const issued = await request(app.getHttpServer())
        .post("/executors/token")
        .set("Authorization", `Bearer ${sharedToken}`)
        .send({
          address,
          appName: "pull-wait-contract-e2e",
          startupId: `pull-wait-e2e-token-${Date.now()}`,
        })
        .expect(201);
      token = (issued.body?.data ?? issued.body).token;
    }
    expect(typeof token).toBe("string");
    expect(token.length).toBeGreaterThan(0);
  });

  afterAll(async () => {
    if (dataSource && address) {
      // audit_logs 是 append-only（写入由触发器守护）；本 spec 只清理自己
      // 造的那条 register/rotate 审计，走仓内既有官方豁免开关。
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

  it("默认配置 executor.pullWaitMs = 25000ms（契约 util 的默认值真正接到配置面）", () => {
    const config = app.get(ConfigService);
    expect(config.get<number>("executor.pullWaitMs")).toBe(25_000);
  });

  it("空队列 waitMs=1500：服务端真实阻塞后返回 200 + task=null + commands=[]（不是 204）", async () => {
    const waitMs = 1_500;
    const startedAt = Date.now();
    const res = await request(app.getHttpServer())
      .post("/executors/pull")
      .set("Authorization", `Bearer ${token}`)
      .send({ address, waitMs, freeSlots: 2 })
      .expect(200);
    const elapsedMs = Date.now() - startedAt;

    // 服务端从 pullWork 开始计时；总耗时 = 鉴权/HTTP + hold + 轮询粒度。
    expect(elapsedMs).toBeGreaterThanOrEqual(waitMs);
    expect(elapsedMs).toBeLessThan(waitMs + 3_000);

    const body = res.body?.data ?? res.body;
    expect(body.task).toBeNull();
    expect(body.commands).toEqual([]);
    expect(body.dispatchMode).toBe("pull");
    // 反向证据：本端点显式 @HttpCode(200)，不会落成 POST 默认的 201，
    // 也不会像 204 那样没有响应体。
    expect(res.status).toBe(200);
    expect(res.body).toBeDefined();
  });

  it("waitMs=0：立即取一次即返回，不进入轮询空等", async () => {
    const startedAt = Date.now();
    const res = await request(app.getHttpServer())
      .post("/executors/pull")
      .set("Authorization", `Bearer ${token}`)
      .send({ address, waitMs: 0, freeSlots: 2 })
      .expect(200);
    const elapsedMs = Date.now() - startedAt;

    expect(elapsedMs).toBeLessThan(1_000);
    const body = res.body?.data ?? res.body;
    expect(body.task).toBeNull();
    expect(body.commands).toEqual([]);
  });
});

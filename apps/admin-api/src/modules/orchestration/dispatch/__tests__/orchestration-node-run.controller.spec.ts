/**
 * P4-B 节点运行时 HTTP 面单测（真 Nest + supertest + 假 runtime）。
 *
 * 覆盖 ADMIN 写面、JWT 门禁、UUID 管道、class-validator 与四个端点的
 * 委托契约。真实 PG 约束与事实行由 dispatch.real-pg.spec.ts 覆盖。
 */
import { randomUUID } from "node:crypto";

import { APP_GUARD } from "@nestjs/core";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import request from "supertest";

import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { HttpExceptionFilter } from "../../../../common/filters/http-exception.filter";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import { OrchestrationNodeRunController } from "../../orchestration-node-run.controller";
import { NodeRuntimeService } from "../node-runtime.service";

const ID = randomUUID();
const WORK_ITEM = randomUUID();

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    req.user = {
      id: Number(rawId),
      username: `dispatch-u${rawId}`,
      email: `dispatch-u${rawId}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
    };
    return true;
  },
};

function auth<T extends request.Test>(test: T, role = "admin"): T {
  return test.set("x-test-user", "991").set("x-test-role", role) as T;
}

describe("OrchestrationNodeRunController（ADMIN 写面 / JWT 读面）", () => {
  let app: INestApplication;
  let runtime: {
    claim: jest.Mock;
    start: jest.Mock;
    recover: jest.Mock;
    complete: jest.Mock;
  };

  beforeAll(async () => {
    runtime = {
      claim: jest.fn(async () => ({ nodeRunId: ID, state: "queued" })),
      start: jest.fn(async () => ({ nodeRunId: ID, state: "running" })),
      recover: jest.fn(async () => ({ nodeRunId: ID, state: "queued" })),
      complete: jest.fn(async () => ({ nodeRunId: ID, state: "succeeded" })),
    };
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [OrchestrationNodeRunController],
      providers: [
        { provide: NodeRuntimeService, useValue: runtime },
        { provide: APP_GUARD, useValue: jwtGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(jwtGuard)
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("api");
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    for (const mock of Object.values(runtime)) mock.mockClear();
  });

  it("POST claim：admin 200，actor 从 JWT 提取（不信任 body）", async () => {
    const res = await auth(
      request(app.getHttpServer()).post(
        `/api/orchestration-node-runs/${ID}/claim`,
      ),
    )
      .send({ actor: { userId: 1 } })
      .expect(200);
    expect(res.body.nodeRunId).toBe(ID);
    expect(runtime.claim).toHaveBeenCalledWith(ID, {
      userId: 991,
      username: "dispatch-u991",
      employeeId: undefined,
    });
  });

  it("非 admin 写 403 且 runtime 零调用；无 JWT 401", async () => {
    await auth(
      request(app.getHttpServer()).post(
        `/api/orchestration-node-runs/${ID}/claim`,
      ),
      "user",
    )
      .send({})
      .expect(403);
    await request(app.getHttpServer())
      .post(`/api/orchestration-node-runs/${ID}/claim`)
      .send({})
      .expect(401);
    expect(runtime.claim).not.toHaveBeenCalled();
  });

  it("POST start：admin 200 且 DTO 透传；缺 workItemId 400", async () => {
    const body = {
      workItemId: WORK_ITEM,
      grantSnapshot: { tools: ["read"] },
      fencingToken: 7,
    };
    await auth(
      request(app.getHttpServer()).post(
        `/api/orchestration-node-runs/${ID}/start`,
      ),
    )
      .send(body)
      .expect(200);
    expect(runtime.start).toHaveBeenCalledWith(
      ID,
      expect.objectContaining(body),
    );

    await auth(
      request(app.getHttpServer()).post(
        `/api/orchestration-node-runs/${ID}/start`,
      ),
    )
      .send({})
      .expect(400);
    expect(runtime.start).toHaveBeenCalledTimes(1);
  });

  it("非法 id 形状 400（ParseUuidShapePipe）", async () => {
    await auth(
      request(app.getHttpServer()).post(
        "/api/orchestration-node-runs/nope/claim",
      ),
    )
      .send({})
      .expect(400);
    expect(runtime.claim).not.toHaveBeenCalled();
  });

  it("POST recover / complete：admin 200 且委托正确", async () => {
    await auth(
      request(app.getHttpServer()).post(
        `/api/orchestration-node-runs/${ID}/recover`,
      ),
    )
      .send({})
      .expect(200);
    expect(runtime.recover).toHaveBeenCalledWith(ID, {
      userId: 991,
      username: "dispatch-u991",
      employeeId: undefined,
    });

    await auth(
      request(app.getHttpServer()).post(
        `/api/orchestration-node-runs/${ID}/complete`,
      ),
    )
      .send({ state: "failed", errorCode: "X" })
      .expect(200);
    expect(runtime.complete).toHaveBeenCalledWith(ID, {
      state: "failed",
      errorCode: "X",
    });
  });
});

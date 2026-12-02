import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { ModuleRef } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { ApplicationService } from "../application.service";
import { Application } from "../entities/application.entity";
import { ApplicationController } from "../application.controller";
import { AiService } from "../../ai/ai.service";
// ARCH-30：AiAnalysisService 在 ApplicationService 的 DI 面上（findAll 路径
// 不触达，仅补齐 provider 解析）。
import { AiAnalysisService } from "../../ai/ai-analysis.service";
import { AppDeploymentService } from "../app-deployment.service";
import { DEFAULT_PROJECT_ID } from "../../project/project.entity";
import {
  appEntityMetadata,
  makeQueryBuilderFake,
  newRecorder,
} from "./list-query-fixture";

/**
 * AUTH-01: application.service.findAll 的可选 projectId 过滤——
 * 语义："default" → 未分配(NULL) 行并入默认项目视图；具体 uuid → 精确匹配；
 * 不传 → 不带该谓词。controller 把 @Query("projectId") 透传给 service 的接线
 * 也一并断言。
 *
 * R1（api-runtime-round2）起 findAll 走 QueryBuilder（列投影 + 可见性下推），
 * 故这里的断言锚点从「repo.find 的 find-options」改为**这条查询实际发出的
 * WHERE 形态**（同语义、同参数），并额外钉住排序与上限。
 */
describe("ApplicationService.findAll — projectId 过滤（AUTH-01）", () => {
  let service: ApplicationService;
  let controller: ApplicationController;
  let repo: Record<string, jest.Mock>;
  let fake: ReturnType<typeof makeQueryBuilderFake>;

  beforeEach(async () => {
    fake = makeQueryBuilderFake({ apps: [], recorder: newRecorder() });
    repo = {
      metadata: appEntityMetadata as never,
      createQueryBuilder: jest.fn(() => fake.createQueryBuilder()),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      save: jest.fn(),
      findOne: jest.fn(),
    };
    const module = await Test.createTestingModule({
      controllers: [ApplicationController],
      providers: [
        ApplicationService,
        { provide: getRepositoryToken(Application), useValue: repo },
        // ApplicationService 构造器依赖（findAll 路径不触达，给空桩）
        { provide: ModuleRef, useValue: { get: jest.fn() } },
        { provide: AiService, useValue: {} },
        {
          provide: AiAnalysisService,
          useValue: { analyzeFailure: jest.fn().mockResolvedValue("") },
        },
        // ApplicationController 构造器依赖（接线断言仅透传 projectId）
        { provide: AppDeploymentService, useValue: {} },
        { provide: ConfigService, useValue: {} },
      ],
    }).compile();
    service = module.get(ApplicationService);
    controller = module.get(ApplicationController);
  });

  it("projectId='default' → IS NULL OR = 默认项目（一整组，自带括号）", async () => {
    await service.findAll("default");
    const [where] = fake.lastQuery().wheres;
    expect(where.sql).toBe(
      "(app.projectId IS NULL OR app.projectId = :defaultProjectId)",
    );
    expect(where.params).toEqual({ defaultProjectId: DEFAULT_PROJECT_ID });
    // 排序与上限随投影一起下发（与 executor.findAll 同款 take 语义）。
    // R1-2：上限是 500 行，但为了**判定**是否真的触顶，查询多取 1 行
    // （take(501)）——恰 500 行不算截断，见 findAllWithTruncation 头注。
    expect(fake.lastQuery().orderBy).toEqual(["app.createdAt:DESC"]);
    expect(fake.lastQuery().take).toEqual([501]);
  });

  it("具体 uuid → 精确等值过滤", async () => {
    const pid = "33333333-3333-4333-8333-333333333333";
    await service.findAll(pid);
    expect(fake.lastQuery().wheres).toEqual([
      { sql: "app.projectId = :projectId", params: { projectId: pid } },
    ]);
  });

  it("不传 projectId → 无 WHERE（既有行为零变化）", async () => {
    await service.findAll();
    expect(fake.lastQuery().wheres).toEqual([]);
    // 投影依旧生效：不走 find()，也不读部署表。
    expect(repo.find).not.toHaveBeenCalled();
    expect(fake.lastQuery().projected).toContain("name");
  });

  // R1-2：controller 直调 service 的**带截断元数据**版本（响应体仍是裸数组，
  // 元数据只进响应头）。spy 目标随之从 findAll 换成 findAllWithTruncation。
  const emptyList = { rows: [], truncated: false, limit: 500 };

  it("controller 把 @Query projectId 透传给 service.findAllWithTruncation", async () => {
    const spy = jest
      .spyOn(service, "findAllWithTruncation")
      .mockResolvedValue(emptyList);
    await controller.findAll("default");
    expect(spy).toHaveBeenCalledWith("default");
  });

  it("controller 不带 query → service 收到 undefined", async () => {
    const spy = jest
      .spyOn(service, "findAllWithTruncation")
      .mockResolvedValue(emptyList);
    await controller.findAll();
    expect(spy).toHaveBeenCalledWith(undefined);
  });

  it("常量默认项目 uuid 与迁移回填值一致（契约锚定）", () => {
    expect(DEFAULT_PROJECT_ID).toBe("00000000-0000-0000-0000-000000000001");
  });
});

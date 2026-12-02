import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { ModuleRef } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import type { Response } from "express";
import { ApplicationService } from "../application.service";
import { Application } from "../entities/application.entity";
import { ApplicationController } from "../application.controller";
import { AiService } from "../../ai/ai.service";
import { AiAnalysisService } from "../../ai/ai-analysis.service";
import { AppDeploymentService } from "../app-deployment.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  AppRow,
  appEntityMetadata,
  makeQueryBuilderFake,
  newRecorder,
} from "./list-query-fixture";

/**
 * R1-2：`GET /applications` 的**截断信号**验收。
 *
 * 背景：R1 给列表加了 `take(500)` 静默截断——超过 500 条时用户看到的是「较少的
 * 应用」，而界面上没有任何「这不是全部」的痕迹。本轮的处置是**不动响应体**
 * （信封里仍是裸数组，前端 20+ 调用点按数组消费），把截断事实外带在响应头：
 *   · `X-Result-Truncated: 1`（命中上限才有；缺头 = 全量）
 *   · `X-Result-Limit: 500`（命中时的上限值，UI 直出「仅显示前 N 条」不抄常量）
 *
 * ## 边界为什么是 500/501 两例
 *
 * 「返回 500 行」既可能是「库里正好 500 行」（没截断）也可能是「截断了」。
 * 生产代码用 `take(limit + 1)` 探测：501 → 截到 500 且 truncated=true；
 * 500 → 原样、truncated=false。两个用例分别钉住这两侧，防止实现退化成
 * `rows.length === 500` 那种假警报。
 *
 * ## 覆盖级别
 *
 * 内存替身（QueryBuilder 替身 + 假仓储），非真 PG。断言的是「服务/控制器在这
 * 两侧边界上产出的元数据与响应头」，SQL 全文形态由
 * application-list-query-pushdown.spec.ts（离线元数据）另行覆盖。
 */

const ADMIN = { id: 1, role: UserRole.ADMIN } as const;

/** n 行应用夹具（createdAt 递减，模拟 `orderBy createdAt DESC` 的真实顺序）。 */
function rows(n: number): AppRow[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `app-${String(i).padStart(4, "0")}`,
    name: `app-${i}`,
    createdAt: new Date(Date.UTC(2026, 0, 1) + (n - i) * 1000).toISOString(),
  }));
}

async function build(appRows: AppRow[]) {
  const fake = makeQueryBuilderFake({
    apps: appRows,
    deployments: [],
    recorder: newRecorder(),
  });
  const repo = {
    metadata: appEntityMetadata as never,
    createQueryBuilder: jest.fn(() => fake.createQueryBuilder()),
    find: jest.fn().mockResolvedValue([]),
    create: jest.fn(),
    save: jest.fn(),
    findOne: jest.fn(),
  };
  const moduleRef = await Test.createTestingModule({
    controllers: [ApplicationController],
    providers: [
      ApplicationService,
      { provide: getRepositoryToken(Application), useValue: repo },
      // ApplicationService 构造器依赖（列表路径不触达，给空桩）
      { provide: ModuleRef, useValue: { get: jest.fn() } },
      { provide: AiService, useValue: {} },
      {
        provide: AiAnalysisService,
        useValue: { analyzeFailure: jest.fn().mockResolvedValue("") },
      },
      // ApplicationController 构造器依赖
      { provide: AppDeploymentService, useValue: {} },
      { provide: ConfigService, useValue: {} },
    ],
  }).compile();
  return {
    fake,
    svc: moduleRef.get(ApplicationService),
    ctrl: moduleRef.get(ApplicationController),
  };
}

/** express Response 的最小替身：只关心 setHeader 被写了什么。 */
function fakeRes() {
  const headers = new Map<string, string>();
  const res = {
    setHeader: jest.fn((name: string, value: string) => {
      headers.set(String(name).toLowerCase(), String(value));
      return res;
    }),
  };
  return { res: res as unknown as Response, headers, spy: res.setHeader };
}

describe("GET /applications 截断信号（R1-2）", () => {
  describe("service.findAllWithTruncation — 500/501 边界", () => {
    it("恰好 500 行：全量返回，truncated=false（不假报截断）", async () => {
      const { svc, fake } = await build(rows(500));
      const result = await svc.findAllWithTruncation(undefined, ADMIN);
      expect(result.truncated).toBe(false);
      expect(result.limit).toBe(500);
      expect(result.rows).toHaveLength(500);
      // 501 是探测上限（500 返回 + 1 行判定），不是新的返回上限。
      expect(fake.lastQuery().take).toEqual([501]);
      // 探测行没有把返回集撑大：最后一个 id 就是第 500 条。
      expect(result.rows[result.rows.length - 1].id).toBe("app-0499");
    });

    it("501 行：截到 500 行，truncated=true（第 501 行不返回）", async () => {
      const { svc } = await build(rows(501));
      const result = await svc.findAllWithTruncation(undefined, ADMIN);
      expect(result.truncated).toBe(true);
      expect(result.limit).toBe(500);
      expect(result.rows).toHaveLength(500);
      expect(result.rows.map((r) => r.id)).not.toContain("app-0500");
    });

    it("findAll（内部调用面）仍返回裸数组，行数与元数据版本一致", async () => {
      const { svc } = await build(rows(501));
      const list = await svc.findAll(undefined, ADMIN);
      // 形状不变是本轮的硬约束：内部 20+ 调用点按数组消费。
      expect(Array.isArray(list)).toBe(true);
      expect(list).toHaveLength(500);
    });
  });

  describe("ApplicationController.findAll — 响应头", () => {
    it("触顶（501 行）→ 写 X-Result-Truncated: 1 与 X-Result-Limit: 500，响应体仍是数组", async () => {
      const { ctrl } = await build(rows(501));
      const { res, headers } = fakeRes();
      const body = await ctrl.findAll(undefined, ADMIN, res);
      expect(headers.get("x-result-truncated")).toBe("1");
      expect(headers.get("x-result-limit")).toBe("500");
      // 响应体形状零变化：仍是裸数组（否则前端/ SDK 的 .map/Array.isArray 全红）。
      expect(Array.isArray(body)).toBe(true);
      expect((body as unknown[]).length).toBe(500);
    });

    it("未触顶（500 行）→ 两个头都不写（缺头 = 全量）", async () => {
      const { ctrl } = await build(rows(500));
      const { res, spy } = fakeRes();
      const body = await ctrl.findAll(undefined, ADMIN, res);
      expect(spy).not.toHaveBeenCalled();
      expect((body as unknown[]).length).toBe(500);
    });

    it("直调不带 res（存量单测/内部调用）不抛错，仍返回数组", async () => {
      const { ctrl } = await build(rows(501));
      const body = await ctrl.findAll();
      expect(Array.isArray(body)).toBe(true);
      expect((body as unknown[]).length).toBe(500);
    });
  });
});

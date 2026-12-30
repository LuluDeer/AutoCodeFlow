import { getRepositoryToken } from "@nestjs/typeorm";
import { ModuleRef } from "@nestjs/core";
import { EventEmitter } from "events";
import { ApplicationService } from "../application.service";
import { APPLICATION_SERVICE_OPTIONAL_DEPS } from "../application-service-optional-deps";
import { Application } from "../entities/application.entity";
import { AppDeployment } from "../entities/app-deployment.entity";
import { AiService } from "../../ai/ai.service";
import { AiAnalysisService } from "../../ai/ai-analysis.service";
import { ExecutorService } from "../../executor/executor.service";
import { AuditService } from "../../audit/audit.service";
import { NotificationService } from "../../notification/notification.service";

/** R88-B3: app-deployment.spec 的共享夹具搬出（R88-B3 收尾也把本文件的夹具搬到此处）。 */

/**
 * R4: the service now uses async child_process.spawn wrapped in a Promise.
 * The fake mimics the real child surface the wrapper consumes: stdout/stderr
 * streams that emit buffered data, plus error/close events. The `result`
 * option preloads the stream payload and exit code; an `error` option
 * simulates a spawn failure (ENOENT). Timing is async so the wrapper's
 * promise path is exercised.
 */
export const fakeSpawn = (opts: {
  status?: number;
  stdout?: string;
  stderr?: string;
  error?: Error;
}) => {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: jest.Mock;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = jest.fn();
  setImmediate(() => {
    if (opts.error) {
      child.emit("error", opts.error);
      child.emit("close", null);
      return;
    }
    if (opts.stdout) child.stdout.emit("data", Buffer.from(opts.stdout));
    if (opts.stderr) child.stderr.emit("data", Buffer.from(opts.stderr));
    child.emit("close", opts.status ?? 0);
  });
  return child;
};

export const makeRepo = (
  overrides: Partial<Record<string, jest.Mock>> = {},
) => ({
  findOne: jest.fn(),
  find: jest.fn(),
  create: jest.fn((d: any) => d),
  save: jest.fn((e: any) => Promise.resolve(e)),
  // R54：deployFromGit 的部署头/收尾改为列级 update（ADR-026 规则 4）——假仓储必须
  // 提供 update，否则这条路径在测试里等于不存在（ADR-027 的同一教训）。
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  remove: jest.fn(),
  delete: jest.fn().mockResolvedValue({ affected: 0 }),
  // R5a：remove() 的包清理引用计数走 createQueryBuilder——缺省计数 0
  //（无其他引用，允许 unlink）；需要「仍被引用/查询失败」语义的用例用
  // overrides 覆盖。链式桩与 A-7 describe 的 versionRepo 同构。
  createQueryBuilder: jest.fn(() => ({
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getCount: jest.fn().mockResolvedValue(0),
  })),
  ...overrides,
});

/**
 * R54：deployFromGit 的部署头/收尾改用**列级 update**（ADR-026 规则 4），因此
 * 「最后一次状态写入」要从 update 的 patch 读（save 的实参里已经没有它了）。
 * 没有 update 记录时回落到 save 实参，兼容尚未改写的路径。
 */
export const lastStatusPatch = (
  appRepo: ReturnType<typeof makeRepo>,
): Record<string, any> => {
  const updates = (appRepo.update as jest.Mock).mock.calls;
  if (updates.length > 0) return updates[updates.length - 1]?.[1] ?? {};
  const saves = (appRepo.save as jest.Mock).mock.calls;
  return saves[saves.length - 1]?.[0] ?? {};
};

/** R88-B3: APPLICATION_SERVICE_OPTIONAL_DEPS 的 provider 简写（收 5 处内联块为一处）。 */
export const optionalDeps = (deps: Record<string, unknown>) => ({
  provide: APPLICATION_SERVICE_OPTIONAL_DEPS,
  useValue: deps,
});

/** R88-B3: remove/fanout 用例的装配 provider 表（从 assemble 抽出，缩短函数体）。 */
export function buildAppServiceModuleProviders(deps: {
  appRepo: unknown;
  deploymentRepo: unknown;
  executorService: unknown;
  audit: unknown;
  notifier: unknown;
}): unknown[] {
  return [
    ApplicationService,
    { provide: getRepositoryToken(Application), useValue: deps.appRepo },
    {
      provide: getRepositoryToken(AppDeployment),
      useValue: deps.deploymentRepo,
    },
    { provide: ExecutorService, useValue: deps.executorService },
    { provide: ModuleRef, useValue: { get: jest.fn() } },
    {
      provide: AiService,
      useValue: { analyzeAppHealth: jest.fn().mockResolvedValue("") },
    },
    {
      provide: AiAnalysisService,
      useValue: { analyzeFailure: jest.fn().mockResolvedValue("") },
    },
    { provide: AuditService, useValue: deps.audit },
    { provide: NotificationService, useValue: deps.notifier },
    optionalDeps({
      deploymentRepo: deps.deploymentRepo,
      executorService: deps.executorService,
      audit: deps.audit,
      notificationService: deps.notifier,
    }),
  ];
}

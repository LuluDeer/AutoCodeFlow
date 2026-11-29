import { ApplicationService } from "../application.service";
import { ApplicationController } from "../application.controller";
import { ExecutorBindingService } from "../../executor/executor-binding.service";
import { UserRole } from "../../users/entities/user.entity";
import { ErrorCode } from "../../../common/errors/error-codes";
import { DEFAULT_PROJECT_ID } from "../../project/project.entity";

/**
 * Round6：applications 读面按绑定设备收口的内存替身测试（不连真 PG）。
 *
 * 可见性判据：
 *   可见 ⇔ 自己绑定设备上有 deployment，或该应用**完全没有** deployment。
 * 后者刻意保留：任务表单下拉（useTaskFormReferenceData → applicationsApi.list）
 * 是所有登录用户共用的入口，纯定义应用必须仍能选，否则无法建任务。
 */
const ADMIN = { id: 1, role: UserRole.ADMIN } as any;
const USER = { id: 7, role: UserRole.USER } as any;

type AppRow = { id: string; name: string; projectId?: string | null };
type DeploymentRow = { applicationId: string; executorId: string | null };

const APPS: AppRow[] = [
  { id: "own", name: "own-app", projectId: "P1" },
  { id: "foreign", name: "foreign-app", projectId: "P1" },
  { id: "public", name: "public-app", projectId: "P2" },
  { id: "default-app", name: "default-app", projectId: null },
];

const DEPLOYMENTS: DeploymentRow[] = [
  { applicationId: "own", executorId: "dev-me" },
  { applicationId: "foreign", executorId: "dev-other" },
  // executorId=null 的历史行：不算任何人的设备，但让所属应用成为「有部署」。
  { applicationId: "orphan", executorId: null },
];

const makeAppRepo = (apps: AppRow[]) => ({
  find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
    let rows = apps.map((a) => ({ ...a }));
    const w = opts?.where;
    if (w?.projectId) {
      if (typeof w.projectId === "string") {
        rows = rows.filter((a) => a.projectId === w.projectId);
      } else if ((w.projectId as { type?: string }).type === "or") {
        // "default" ⇒ Or(IsNull(), In([DEFAULT_PROJECT_ID]))
        rows = rows.filter(
          (a) => a.projectId == null || a.projectId === DEFAULT_PROJECT_ID,
        );
      }
    }
    return rows;
  }),
  findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
    return apps.find((a) => a.id === where.id) ?? null;
  }),
});

const makeDeploymentRepo = (rows: DeploymentRow[]) => ({
  find: jest.fn(async () => rows.map((r) => ({ ...r }))),
});

function build(opts?: {
  apps?: AppRow[];
  deployments?: DeploymentRow[];
  bound?: string[];
}) {
  const apps = opts?.apps ?? APPS;
  const deployments = opts?.deployments ?? DEPLOYMENTS;
  const bound = opts?.bound ?? ["dev-me"];
  const appRepo = makeAppRepo(apps);
  const deploymentRepo = makeDeploymentRepo(deployments);
  const bindings = {
    // 两个方法都给：listBoundExecutorIds 在生产复用 listUserExecutors，
    // 替身保留同一张绑定表快照。
    listUserExecutors: jest.fn(async () =>
      bound.map((executorId) => ({
        executorId,
        userId: USER.id,
        source: "auto",
      })),
    ),
    listBoundExecutorIds: jest.fn(async () => bound),
  };
  const svc = new ApplicationService(
    appRepo as any,
    { get: jest.fn() } as any,
    { analyzeAppHealth: jest.fn() } as any,
    deploymentRepo as any,
    null,
    null,
    null,
    null,
    bindings as any,
  );
  return { svc, appRepo, deploymentRepo, bindings };
}

const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

describe("Round6 applications 读面按绑定设备过滤", () => {
  it("① ADMIN 列表全量零过滤：不查绑定、不查部署", async () => {
    const { svc, bindings, deploymentRepo } = build();
    expect(ids(await svc.findAll(undefined, ADMIN))).toEqual([
      "own",
      "foreign",
      "public",
      "default-app",
    ]);
    expect(bindings.listBoundExecutorIds).not.toHaveBeenCalled();
    expect(deploymentRepo.find).not.toHaveBeenCalled();
  });

  it("② 缺省 user（内部 service 调用）保持原行为：全量、零查询", async () => {
    const { svc, bindings, deploymentRepo } = build();
    expect(ids(await svc.findAll())).toEqual([
      "own",
      "foreign",
      "public",
      "default-app",
    ]);
    await expect(svc.findById("foreign")).resolves.toMatchObject({
      id: "foreign",
    });
    expect(bindings.listBoundExecutorIds).not.toHaveBeenCalled();
    expect(deploymentRepo.find).not.toHaveBeenCalled();
  });

  it("③ 非 ADMIN 列表 = 自己设备上的应用 + 无部署公共应用（隐藏仅他人设备应用）", async () => {
    const { svc, bindings } = build();
    const result = ids(await svc.findAll(undefined, USER));
    expect(result).toContain("own");
    expect(result).toContain("public");
    expect(result).toContain("default-app");
    expect(result).not.toContain("foreign");
    expect(bindings.listBoundExecutorIds).toHaveBeenCalledWith(USER.id);
  });

  it("④ 有部署但 executorId=null 的历史应用对其他用户不可见", async () => {
    const apps = [...APPS, { id: "orphan", name: "orphan-app" }];
    const { svc } = build({ apps });
    expect(ids(await svc.findAll(undefined, USER))).not.toContain("orphan");
  });

  it("⑤ 详情：仅他人设备上有部署的应用 → 404，且与不存在同形", async () => {
    const { svc } = build();
    const forbidden = await svc.findById("foreign", USER).catch((e) => e);
    const missing = await svc.findById("nope", USER).catch((e) => e);
    // AppError 构造时把原型挂到 NotFoundException（见 app-error.ts），
    // 故用 errorCode + HTTP 状态断言，不用 instanceof AppError。
    expect(forbidden.errorCode).toBe(ErrorCode.APPLICATION_NOT_FOUND);
    expect(forbidden.getStatus()).toBe(404);
    expect({
      code: forbidden.errorCode,
      status: forbidden.getStatus(),
    }).toEqual({ code: missing.errorCode, status: missing.getStatus() });
  });

  it("⑥ 详情：自己绑定设备上的应用可见", async () => {
    const { svc } = build();
    await expect(svc.findById("own", USER)).resolves.toMatchObject({
      id: "own",
    });
  });

  it("⑦ 详情：无任何部署的公共应用对所有用户可见", async () => {
    const { svc } = build();
    await expect(svc.findById("public", USER)).resolves.toMatchObject({
      id: "public",
    });
    await expect(svc.findById("default-app", USER)).resolves.toMatchObject({
      id: "default-app",
    });
  });

  it("⑧ projectId 过滤与设备过滤叠加（交集，不是并集）", async () => {
    const { svc } = build();
    expect(ids(await svc.findAll("P1", USER))).toEqual(["own"]);
    // ADMIN 侧 projectId 语义不变
    expect(ids(await svc.findAll("P1", ADMIN))).toEqual(["own", "foreign"]);
  });

  it("⑨ " + '"default" projectId 与设备过滤叠加', async () => {
    const { svc } = build();
    expect(ids(await svc.findAll("default", USER))).toEqual(["default-app"]);
  });

  it("⑩ 绑定为空的用户只看见无部署公共应用", async () => {
    const { svc } = build({ bound: [] });
    expect(ids(await svc.findAll(undefined, USER))).toEqual([
      "public",
      "default-app",
    ]);
    const forbidden = await svc.findById("foreign", USER).catch((e) => e);
    expect(forbidden.errorCode).toBe(ErrorCode.APPLICATION_NOT_FOUND);
  });

  it("⑪ 绑定服务缺席时退化为空绑定：普通用户只看见无部署公共应用，ADMIN 不受影响", async () => {
    // 用一个没有 bindings 的新实例模拟存量装配（构造尾参省略）
    const noBindings = new ApplicationService(
      makeAppRepo(APPS) as any,
      { get: jest.fn() } as any,
      { analyzeAppHealth: jest.fn() } as any,
      makeDeploymentRepo(DEPLOYMENTS) as any,
      null,
      null,
      null,
      null,
    );
    expect(ids(await noBindings.findAll(undefined, USER))).toEqual([
      "public",
      "default-app",
    ]);
    expect(ids(await noBindings.findAll(undefined, ADMIN))).toHaveLength(4);
  });

  it("⑫ controller 现有调用方签名兼容：不传 user 时透传 undefined，传 user 时原样透传", async () => {
    const svcStub = {
      findAll: jest.fn().mockResolvedValue([]),
      findById: jest.fn().mockResolvedValue({ id: "x" }),
    };
    const controller = new ApplicationController(
      svcStub as any,
      {} as any,
      { get: jest.fn() } as any,
    );
    await controller.findAll("P1");
    expect(svcStub.findAll).toHaveBeenCalledWith("P1");
    await controller.findAll("P1", ADMIN);
    expect(svcStub.findAll).toHaveBeenCalledWith("P1", ADMIN);
    await controller.findById("id-1");
    expect(svcStub.findById).toHaveBeenCalledWith("id-1");
    await controller.findById("id-1", USER);
    expect(svcStub.findById).toHaveBeenCalledWith("id-1", USER);
  });

  it("⑬ ExecutorBindingService.listBoundExecutorIds 复用 listUserExecutors 的查询条件", async () => {
    const repo = {
      find: jest.fn().mockResolvedValue([
        { executorId: "dev-a", source: "auto" },
        { executorId: "dev-b", source: "manual" },
      ]),
    };
    const svc = new ExecutorBindingService(repo as any);
    expect(await svc.listBoundExecutorIds(42)).toEqual(["dev-a", "dev-b"]);
    expect(repo.find).toHaveBeenCalledWith({
      where: { userId: 42 },
      order: { createdAt: "ASC" },
    });
  });
});

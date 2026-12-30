import { ApplicationController } from "../application.controller";
import { UserRole } from "../../users/entities/user.entity";

// ARCH-27: apiBase 经 ConfigService 读取；spec 注入桩 ConfigService。
const stubConfig = (apiBase?: string) => ({
  get: (key: string) => (key === "app.apiBaseUrl" ? apiBase : undefined),
});

// R1（2026-10-24 部署模型评审 §4.2）：回滚拆分端点的控制器映射——
// set-current-version / deploy-version / 旧 rollback alias 均透传 JWT 用户
// 上下文（operator + 属主守卫 actor，P0-1：快照恢复写 applications 表必须
// 携带身份，否则 ApplicationService.update 的属主守卫恒 403）；旧 rollback
// alias 行为不变。
describe("ApplicationController version actions (R1 §4.2)", () => {
  let svc: {
    findByNameWithSecret: jest.Mock;
    update: jest.Mock;
    recordUploadVersion: jest.Mock;
  };
  let deploymentSvc: {
    findRunningByApp: jest.Mock;
    upgrade: jest.Mock;
    setCurrentVersion: jest.Mock;
    deployVersion: jest.Mock;
    rollbackApplication: jest.Mock;
    upgradeAllWithRollout: jest.Mock;
  };
  let controller: ApplicationController;

  beforeEach(() => {
    svc = {
      findByNameWithSecret: jest.fn(),
      update: jest.fn(),
      recordUploadVersion: jest.fn().mockResolvedValue(undefined),
    };
    deploymentSvc = {
      findRunningByApp: jest.fn().mockResolvedValue([]),
      upgrade: jest.fn(),
      setCurrentVersion: jest.fn().mockResolvedValue({
        ok: true,
        dispatched: false,
        version: "1.0.0",
        versionId: "ver-1",
        updatedApp: { id: "app-1" },
      }),
      deployVersion: jest.fn().mockResolvedValue({
        ok: true,
        dispatched: true,
        version: "1.0.0",
        versionId: "ver-1",
        upgraded: [],
        skipped: [],
        updatedApp: { id: "app-1" },
      }),
      rollbackApplication: jest.fn().mockResolvedValue({ ok: true }),
      upgradeAllWithRollout: jest.fn().mockResolvedValue({
        ok: true,
        total: 0,
        succeeded: 0,
        failed: 0,
        coverage: {
          running: 0,
          scheduled: 0,
          stopped: 0,
          failed: 0,
          inFlight: 0,
        },
        skipped: [],
      }),
    };
    controller = new ApplicationController(
      svc as any,
      deploymentSvc as any,
      stubConfig() as any,
    );
  });

  // P0-1（2026-10-25 审计）：契约修正——旧用例把「不携带用户上下文」钉成契约，
  // 但快照恢复写 applications 表经 ApplicationService.update 的属主守卫，
  // 无 actor 时守卫对 undefined user 恒 403，整条链路功能不可用。该契约本身
  // 是 bug 的固化；修复后 controller 必须把 @CurrentUser 转成 {id, role} actor
  // 透传（@Roles(ADMIN) 之下 principal 恒为 JWT AuthUser）。
  it("setCurrentVersion 透传 appId + versionId + 属主守卫 actor（P0-1）", async () => {
    const result = await controller.setCurrentVersion(
      "app-1",
      { versionId: "ver-1" },
      { id: 7, role: UserRole.ADMIN },
    );
    expect(deploymentSvc.setCurrentVersion).toHaveBeenCalledWith(
      "app-1",
      "ver-1",
      { id: 7, role: UserRole.ADMIN },
    );
    expect(result.dispatched).toBe(false);
  });

  // R2（部署模型评审 §4.4）：includeStopped 透传——缺省必须显式落 false
  // （服务层第 5 参缺省值只对 undefined 生效，控制器这里收口缺省语义）。
  // P0-1：末位 actor 透传属主守卫（快照恢复写面）。
  it("upgradeAll 缺省 includeStopped=false；=true 时透传（R2 §4.4）", async () => {
    await controller.upgradeAll(
      "app-1",
      {},
      { id: 7, username: "alice", role: UserRole.ADMIN },
    );
    expect(deploymentSvc.upgradeAllWithRollout).toHaveBeenCalledWith(
      "app-1",
      null,
      { operator: "alice", triggerType: "upgrade" },
      undefined,
      false,
      { id: 7, role: UserRole.ADMIN },
    );

    await controller.upgradeAll(
      "app-1",
      { rollout: { strategy: "canary", percentage: 30 }, includeStopped: true },
      { id: 7, username: "alice", role: UserRole.ADMIN },
    );
    expect(deploymentSvc.upgradeAllWithRollout).toHaveBeenLastCalledWith(
      "app-1",
      { strategy: "canary", percentage: 30 },
      { operator: "alice", triggerType: "upgrade" },
      undefined,
      true,
      { id: 7, role: UserRole.ADMIN },
    );
  });

  it("deployVersion 透传 executorIds 与 JWT 用户名（rollback 语义）", async () => {
    await controller.deployVersion(
      "app-1",
      { versionId: "ver-1", executorIds: ["exec-1", "exec-2"] },
      { id: 7, username: "alice", role: UserRole.ADMIN },
    );
    expect(deploymentSvc.deployVersion).toHaveBeenCalledWith(
      "app-1",
      "ver-1",
      ["exec-1", "exec-2"],
      { operator: "alice", triggerType: "rollback" },
      { id: 7, role: UserRole.ADMIN },
    );
  });

  it("deployVersion 无 executorIds 时透传 undefined（= 全部 RUNNING 的缺省语义）", async () => {
    await controller.deployVersion(
      "app-1",
      { versionId: "ver-1" },
      { id: 7, username: "alice", role: UserRole.ADMIN },
    );
    expect(deploymentSvc.deployVersion).toHaveBeenCalledWith(
      "app-1",
      "ver-1",
      undefined,
      { operator: "alice", triggerType: "rollback" },
      { id: 7, role: UserRole.ADMIN },
    );
  });

  it("旧 rollback alias 仍走 rollbackApplication（deprecated 但行为不变）", async () => {
    await controller.rollback("app-1", "ver-1", {
      id: 7,
      username: "alice",
      role: UserRole.ADMIN,
    });
    expect(deploymentSvc.rollbackApplication).toHaveBeenCalledWith(
      "app-1",
      "ver-1",
      { operator: "alice", triggerType: "rollback" },
      { id: 7, role: UserRole.ADMIN },
    );
  });
});

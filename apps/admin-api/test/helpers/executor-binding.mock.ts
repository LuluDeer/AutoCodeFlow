/**
 * 共享测试替身：ExecutorOwnershipGuard 的构造依赖 ExecutorBindingService。
 *
 * 凡是 `Test.createTestingModule({ controllers: [ExecutorController |
 * AppDeploymentController] })` 装配 HTTP harness 的 spec，Nest 都会从
 * `@UseGuards(JwtAuthGuard, ExecutorOwnershipGuard)` 元数据自动实例化 guard；
 * 即便该 spec 的用例只验证路由/角色，也必须让构造参数可解析。
 *
 * 本替身把 guard 与 controller 实际调用的方法全部显式列出，默认行为沿用
 * `executor.controller.spec.ts` 既有 mock 的「放行」语义（Coverage/ID 形态
 * 用例不应被归属判定拦住）；需要验证归属分支的 spec 用 overrides 覆盖。
 *
 * 生产 guard 的 ADMIN 短路 / 非 owner fail-closed 404 语义不在这里改动。
 */
import { getRepositoryToken } from "@nestjs/typeorm";
import { AppDeployment } from "../../src/modules/application/entities/app-deployment.entity";
import { ExecutorBindingService } from "../../src/modules/executor/executor-binding.service";

export interface ExecutorBindingMockOverrides {
  isBound?: (userId: number, executorId: string) => Promise<boolean>;
  listBoundExecutorIds?: (userId: number) => Promise<string[]>;
  listUserExecutors?: (userId: number) => Promise<any[]>;
  listExecutorUsers?: (executorId: string) => Promise<any[]>;
  assertUserCanManage?: (
    userId: number,
    executorId: string,
    isAdmin: boolean,
  ) => Promise<void>;
  bind?: (executorId: string, userId: number, source: any) => Promise<any>;
  unbind?: (executorId: string, userId: number) => Promise<boolean>;
}

/** 返回 spy 齐全、可逐方法覆盖的可控替身。 */
export function makeExecutorBindingServiceMock(
  overrides: ExecutorBindingMockOverrides = {},
) {
  const mock = {
    /** guard.canActivate 的归属判定；默认 true 保持既有 HTTP harness 语义。 */
    isBound: jest.fn(async () => true),
    /** /executors/mine 与 application 读面过滤。 */
    listBoundExecutorIds: jest.fn(async () => [] as string[]),
    /** binding 行（含 source/createdAt）列表，guard 注册审批与部署详情用。 */
    listUserExecutors: jest.fn(async () => [] as any[]),
    /** 按 executorId 反查绑定行。 */
    listExecutorUsers: jest.fn(async () => [] as any[]),
    /** D1 管理权判定；ADMIN 由调用方短路，替身默认放行。 */
    assertUserCanManage: jest.fn(async () => undefined),
    /** 幂等绑定；返回带主键的行对象供上层继续读取。 */
    bind: jest.fn(
      async (executorId: string, userId: number, source: any) => ({
        id: "binding-fixture",
        executorId,
        userId,
        source,
      }),
    ),
    unbind: jest.fn(async () => false),
  };

  for (const [name, impl] of Object.entries(overrides)) {
    if (impl) (mock as any)[name].mockImplementation(impl);
  }
  return mock;
}

/** 直接塞进 Test.createTestingModule({ providers: [...] }) 的 provider。 */
export function executorBindingServiceProvider(
  overrides: ExecutorBindingMockOverrides = {},
) {
  return {
    provide: ExecutorBindingService,
    useValue: makeExecutorBindingServiceMock(overrides),
  };
}

/**
 * guard 第三参数 `@InjectRepository(AppDeployment)` 的装配点。
 * 只有 deployment 场景（按 deploymentId 反查 executorId）才会读到；
 * 纯路由/RBAC harness 给空对象即可。
 */
export function appDeploymentRepositoryProvider() {
  return { provide: getRepositoryToken(AppDeployment), useValue: {} };
}

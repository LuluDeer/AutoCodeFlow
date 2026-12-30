/** R88-B3: app-deployment.service.spec.ts 的共享夹具（从 spec 原样搬出，纯搬迁）。 */
export const makeUniqueViolation = (constraint: string | null) =>
  Object.assign(
    new Error(
      `duplicate key value violates unique constraint "${constraint ?? "other_constraint"}"`,
    ),
    constraint
      ? {
          code: "23505",
          constraint,
          driverError: { code: "23505", constraint },
        }
      : { code: "23505" },
  );

export const makeRepo = (
  overrides: Partial<Record<string, jest.Mock>> = {},
) => ({
  find: jest.fn(),
  findOne: jest.fn(),
  findAndCount: jest.fn(),
  create: jest.fn((d: any) => ({ ...d, id: "deploy-1" })),
  save: jest.fn((e: any) => Promise.resolve({ ...e, id: e.id ?? "deploy-1" })),
  // 用户报障回归：removeDeployment 删除终态部署行（repo.delete({ id })）。
  delete: jest.fn().mockResolvedValue({ affected: 1 }),
  // E-P1-R2：心跳走轻量条件 UPDATE（不经 @VersionColumn save，避免每跳互撞）。
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  // O-5: 批量 UPDATE 走 createQueryBuilder 链（scheduler spec 同款链式 mock）。
  createQueryBuilder: jest.fn(() => ({
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    // E-P1-R3: sweep UPDATE 现在追加 andWhere 状态守卫，mock 链需补齐该方法。
    andWhere: jest.fn().mockReturnThis(),
    // A-9: sweep UPDATE 以 RETURNING 取回实际命中的 id（默认无 raw ——
    // 模拟「行已被并发推进，affected=0」的保守形态）。
    returning: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ affected: 1 }),
  })),
  ...overrides,
});

export const mockApp = {
  id: "app-1",
  name: "my-app",
  gitRepo: "https://github.com/org/repo",
  gitBranch: "main",
  gitCommit: "abc123",
  runtime: "node",
  entrypoint: "node dist/main.js",
  version: "1.0.0",
  env: { NODE_ENV: "production" },
};

export const mockExecutor = {
  id: "exec-1",
  address: "http://executor:3001",
};

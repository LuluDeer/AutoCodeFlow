import { ExecutorController } from "../executor.controller";
import { ExecutorService } from "../executor.service";
import { UserRole } from "../../users/entities/user.entity";

/**
 * Round16 红队缺陷修复：GET /executors 读面按「绑定设备」归属收口。
 * 内存替身级：断言 controller 注入的身份 → service 收到的过滤集合，
 * 以及 service 缺省参数（内部调用）的逐字节兼容。
 */
const ADMIN = {
  id: 1,
  username: "root",
  email: "root@local",
  role: UserRole.ADMIN,
  isActive: true,
};
const USER = {
  id: 2,
  username: "alice",
  email: "alice@local",
  role: UserRole.USER,
  isActive: true,
};
const ROWS = [
  { id: "dev-me", appName: "app-me", address: "10.0.0.1" },
  { id: "dev-other", appName: "app-other", address: "10.0.0.2" },
  { id: "dev-free", appName: "app-free", address: "10.0.0.3" },
];

function build(bound: string[] = ["dev-me"]) {
  const svc = {
    findAll: jest.fn(async (ids?: readonly string[] | null) =>
      ids == null
        ? ROWS.map((r) => ({ ...r }))
        : ROWS.filter((r) => ids.includes(r.id)).map((r) => ({ ...r })),
    ),
  };
  const bindings = {
    listBoundExecutorIds: jest.fn(async () => [...bound]),
  };
  const ctl = new ExecutorController(
    svc as never,
    { get: jest.fn() } as never,
    {} as never,
    null,
    null,
    bindings as never,
  );
  return { ctl, svc, bindings };
}

const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

describe("Round16 executor 读面按绑定设备过滤", () => {
  it("① ADMIN 全量零过滤：不查绑定，service 收到 null", async () => {
    const { ctl, svc, bindings } = build();
    expect(ids(await ctl.findAll(ADMIN))).toEqual([
      "dev-me",
      "dev-other",
      "dev-free",
    ]);
    expect(svc.findAll).toHaveBeenCalledWith(null);
    expect(bindings.listBoundExecutorIds).not.toHaveBeenCalled();
  });

  it("② 非 ADMIN 只看自己绑定设备，跨用户设备不可见", async () => {
    const { ctl, svc, bindings } = build(["dev-me"]);
    expect(ids(await ctl.findAll(USER))).toEqual(["dev-me"]);
    expect(bindings.listBoundExecutorIds).toHaveBeenCalledWith(USER.id);
    expect(svc.findAll).toHaveBeenCalledWith(["dev-me"]);
  });

  it("③ 绑定列表换成他人设备时，只返回那台（集合就是可见全集）", async () => {
    const { ctl } = build(["dev-other"]);
    expect(ids(await ctl.findAll(USER))).toEqual(["dev-other"]);
  });

  it("④ 无绑定 ⇒ 空数组 fail-closed，service 收到 []", async () => {
    const { ctl, svc } = build([]);
    expect(await ctl.findAll(USER)).toEqual([]);
    expect(svc.findAll).toHaveBeenCalledWith([]);
  });

  it("⑤ 机器凭据按未绑定处理（无 role 主体 fail-closed）", async () => {
    const { ctl, svc, bindings } = build();
    const apiKey = {
      type: "apiKey" as const,
      userId: 2,
      apiKeyId: 9,
      keyPrefix: "acf_",
      scope: {} as never,
    };
    expect(await ctl.findAll(apiKey)).toEqual([]);
    expect(svc.findAll).toHaveBeenCalledWith([]);
    expect(bindings.listBoundExecutorIds).not.toHaveBeenCalled();
  });

  it("⑥ service 签名兼容：无参内部调用走旧查询，[] 不发查询", async () => {
    const repo = {
      find: jest.fn(async (opts?: { where?: { id?: unknown } }) => {
        const idOp = opts?.where?.id as
          { type: string; value?: unknown } | undefined;
        const rows =
          idOp?.type === "in"
            ? ROWS.filter((r) => (idOp.value as string[]).includes(r.id))
            : ROWS;
        return rows.map((r) => ({ ...r }));
      }),
    };
    const svc = Object.create(ExecutorService.prototype) as ExecutorService;
    (svc as never as { repo: unknown }).repo = repo;
    (svc as never as { configService: unknown }).configService = {
      get: jest.fn(() => ""),
    };

    expect(ids(await svc.findAll())).toEqual([
      "dev-me",
      "dev-other",
      "dev-free",
    ]);
    expect(repo.find).toHaveBeenCalledWith({
      order: { createdAt: "DESC" },
      take: expect.any(Number),
    });
    expect(await svc.findAll([])).toEqual([]);
    expect(repo.find).toHaveBeenCalledTimes(1);

    repo.find.mockClear();
    expect(ids(await svc.findAll(["dev-me"]))).toEqual(["dev-me"]);
    const opts = repo.find.mock.calls[0][0] as { where?: { id?: unknown } };
    expect(opts.where?.id).toMatchObject({ type: "in", value: ["dev-me"] });
  });
});

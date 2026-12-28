import { UserRole } from "../../users/entities/user.entity";
import { EmployeeDigestService } from "../employee-digest.service";
import { EmployeeDigestSubscription as Subscription } from "../entities/employee-digest-subscription.entity";
import { EmployeeDigest as Digest } from "../entities/employee-digest.entity";

type Deps = ConstructorParameters<typeof EmployeeDigestService>;
const actor = { id: 2, username: "mei", email: "m@x", isActive: true };
const user = { ...actor, role: UserRole.USER };
const weekly = { employeeId: "e", periodType: "weekly" } as const;
const atWindow = new Date("2026-12-28T09:00:00Z"); // 周一 17:00 上海

const chain = <Args extends unknown[]>() =>
  jest.fn<unknown, Args>().mockReturnThis();

function setup() {
  const sub: Subscription = Object.assign(new Subscription(), {
    ...weekly,
    id: "s",
    enabled: true,
    hour: 17,
    minute: 0,
    weekday: 1,
    timezone: "Asia/Shanghai",
    notifyEnabled: true,
    createdByUserId: user.id,
  });
  const cas = {
    update: chain(),
    set: chain<[Partial<Subscription>]>(),
    where: chain(),
    andWhere: chain(),
    execute: async () => ({ affected: 1 }),
  };
  const subs = {
    createQueryBuilder: () => cas,
    find: jest.fn(async () => [sub]),
    findOne: async () => sub,
    save: jest.fn(async (row: Subscription) => row),
  };
  const qb = {
    andWhere: chain<[string, Record<string, unknown>]>(),
    orderBy: chain(),
    addOrderBy: chain(),
    skip: chain<[number]>(),
    take: chain<[number]>(),
    getManyAndCount: jest.fn(async () => [[weekly], 11] as const),
  };
  const digests = {
    createQueryBuilder: () => qb,
    findOne: jest.fn(async (): Promise<Digest | null> => null),
    create: (data: Partial<Digest>) =>
      Object.assign(new Digest(), { id: "d" }, data),
    save: jest.fn(async (row: Digest) => row),
    update: jest.fn(),
  };
  const employees = { findOne: jest.fn(async () => ({ name: "小美" })) };
  const grants = {
    find: jest.fn(async () => [
      { employeeId: "e", expiryAt: null },
      { employeeId: "old", expiryAt: new Date(0) },
    ]),
  };
  const query = jest.fn(
    async (): Promise<Record<string, string | null>[]> => [],
  );
  const notify = jest.fn(async () => undefined);
  const get = jest.fn(() => ({ notify }));
  const service = new EmployeeDigestService(
    digests as unknown as Deps[0],
    subs as unknown as Deps[1],
    employees as unknown as Deps[2],
    grants as unknown as Deps[3],
    { query } as unknown as Deps[4],
    {} as Deps[5],
    { get } as unknown as Deps[6],
  );
  return { service, qb, digests, grants, query, cas, sub, subs, get, notify };
}

describe("员工汇总 · 可见性与生成", () => {
  it("过期或无授权直接返回空页，有效授权与员工、周期筛选取交集", async () => {
    const { service, qb, grants } = setup();
    const page = { page: 2, pageSize: 10 };
    const empty = { ...page, data: [], total: 0 };
    grants.find.mockResolvedValueOnce([]);
    expect(await service.listDigests(user, page)).toEqual(empty);
    const denied = { ...page, employeeId: "old" };
    expect(await service.listDigests(user, denied)).toEqual(empty);
    expect(qb.getManyAndCount).not.toHaveBeenCalled();
    qb.andWhere.mockClear();
    const list = await service.listDigests(user, { ...page, ...weekly });
    expect(qb.andWhere.mock.calls.map(([, params]) => params)).toEqual([
      { accessible: ["e"] },
      { employeeId: "e" },
      { periodType: "weekly" },
    ]);
    expect(qb.skip).toHaveBeenCalledWith(10);
    expect(list).toMatchObject({ total: 11, data: [weekly] });
  });

  it("周报并发冲突重读同周期赢家，更新内容并保留原投递凭据", async () => {
    const { service, query, digests } = setup();
    const key = { ...weekly, periodLabel: "2026-W52" };
    const winner = digests.create({
      ...key,
      id: "winner",
      error: "旧错",
      deliveredAt: atWindow,
    });
    digests.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
    digests.save.mockRejectedValueOnce({ driverError: { code: "23505" } });
    query
      .mockResolvedValueOnce([{ completedCount: "2", failedCount: "1" }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ name: null }, { name: "签收" }])
      .mockResolvedValueOnce([
        { name: null, state: null },
        { name: "复核", state: "other" },
        { name: "长".repeat(121), state: "blocked" },
      ]);
    const result = await service.generate(user, key);
    expect(digests.findOne).toHaveBeenLastCalledWith({ where: key });
    expect(digests.save).toHaveBeenLastCalledWith(winner);
    expect(result).toMatchObject({
      id: "winner",
      deliveredAt: atWindow,
      status: "ready",
      error: null,
      generatedBy: "2",
      metrics: {
        successRate: 66.7,
        proactiveReportCount: 0,
        urgentReportCount: 0,
        highlightTitles: ["签收"],
        blockerSummaries: [
          "未命名事项（未知状态）",
          "复核（other）",
          "长".repeat(119) + "…",
        ],
      },
    });
    expect(result.contentMarkdown).toContain("员工周报 · 2026-W52");
    expect(result.contentMarkdown).toContain("- 复核（other）");
  });

  it("可将本人订阅设为周日零点并关闭通知，列表限制为本人", async () => {
    const { service, subs, sub } = setup();
    sub.minute = 30;
    const patch = { hour: 0, minute: 0, weekday: 0, notifyEnabled: false };
    await service.updateSubscription(user, "s", patch);
    expect(subs.save.mock.calls[0][0]).toMatchObject(patch);
    const { data } = await service.listSubscriptions(user);
    expect(data).toMatchObject([{ ...patch, enabled: true }]);
    const where = { createdByUserId: user.id };
    expect(subs.find).toHaveBeenCalledWith(expect.objectContaining({ where }));
  });

  it("生成失败释放期次，下一份订阅仍生成；通知异常不标记投递成功", async () => {
    const { service, subs, sub, digests, notify, cas } = setup();
    subs.find.mockResolvedValueOnce([
      sub,
      { ...sub, id: "next", employeeId: "other" },
    ]);
    digests.save.mockRejectedValueOnce(new Error("write failed"));
    notify.mockRejectedValueOnce(new Error("offline"));
    await service.sweepBody(atWindow);
    expect(
      cas.set.mock.calls.map(([patch]) => patch.lastDeliveredPeriodLabel),
    ).toEqual(["2026-W52", null, "2026-W52"]);
    expect(cas.where).toHaveBeenNthCalledWith(2, expect.any(String), {
      id: "s",
    });
    expect(digests.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ employeeId: "other", triggerSource: "cron" }),
    );
    expect(notify).toHaveBeenCalledWith(
      "员工周报：小美（2026-W52）",
      expect.stringContaining("本周期暂无已完成事项"),
      expect.anything(),
      "d",
    );
    expect(digests.update).not.toHaveBeenCalled();
  });

  it("通知模块缺席时保留已生成的空周报，不伪造投递时间也不释放期次", async () => {
    const { service, digests, get, cas } = setup();
    get.mockImplementationOnce(() => {
      throw new Error("provider missing");
    });
    await service.sweepBody(atWindow);
    expect(get).toHaveBeenCalled();
    expect(digests.save.mock.calls[0][0]).toMatchObject({
      deliveredAt: null,
      status: "ready",
      metrics: { completedCount: 0, failedCount: 0, successRate: null },
    });
    expect(cas.set).toHaveBeenCalledTimes(1);
    expect(digests.update).not.toHaveBeenCalled();
  });
});

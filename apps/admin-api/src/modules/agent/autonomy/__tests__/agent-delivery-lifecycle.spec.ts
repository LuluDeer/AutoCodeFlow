import { In, type Repository } from "typeorm";
import { ErrorCode } from "../../../../common/errors/error-codes";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentEventStreamService } from "../../runtime/agent-event-stream.service";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { AgentDeliveryService } from "../agent-delivery.service";
import { AgentScheduledDelivery as Row } from "../entities/agent-scheduled-delivery.entity";

const user = { id: 5, username: "lee", role: UserRole.USER };
const owner = { ...user, email: "lee@test.dev", isActive: true };
const now = new Date("2030-01-01T00:01:00Z");
const runAt = "2030-01-01T00:02:00.000Z";
const cron = { scheduleType: "cron", cronExpression: "*/5 * * * *" } as const;
const invalid = { errorCode: ErrorCode.VALIDATION_FAILED };
type Send = AgentEventStreamService["sendMessageAndResume"];
type Claim = Pick<Row, "id" | "status" | "nextRunAt">;
const result = { sessionId: "s", stepSeq: 1 };

function fixture() {
  const rows = new Map<string, Row>();
  const find = jest.fn(async (): Promise<Row[]> => []);
  const findOneBy = async ({ id }: Pick<Row, "id">) => rows.get(id);
  const update = jest.fn(async (key: string | Claim, patch: Partial<Row>) => {
    const row = rows.get(typeof key === "string" ? key : key.id);
    if (!row) return { affected: 0 };
    if (
      typeof key !== "string" &&
      (key.status !== row.status ||
        key.nextRunAt?.getTime() !== row.nextRunAt?.getTime())
    )
      return { affected: 0 };
    rows.set(row.id, { ...row, ...patch });
    return { affected: 1 };
  });
  const repo = {
    find,
    findOneBy,
    findOneByOrFail: findOneBy,
    update,
    create: (values: Partial<Row>) =>
      Object.assign(new Row(), { id: String(rows.size) }, values),
    save: async (row: Row) => rows.set(row.id, row).get(row.id),
    delete: async ({ id }: Pick<Row, "id">) => rows.delete(id),
  };
  const send = jest.fn<ReturnType<Send>, Parameters<Send>>();
  send.mockResolvedValue({ ...result, action: "enqueued", status: "pending" });
  const sessions = {
    requireById: async () => ({ id: "s", createdBy: "user:5" }),
  };
  const svc = new AgentDeliveryService(
    repo as unknown as Repository<Row>,
    sessions as unknown as AgentSessionService,
    { sendMessageAndResume: send } as unknown as AgentEventStreamService,
  );
  const once = () =>
    svc.create("s", { scheduleType: "once", runAt, prompt: " 继续 " }, owner);
  return { svc, once, send, rows, find, update };
}

describe("定时投递生命周期", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("暂停时不投递，恢复后手动投递恰好一次，删除后不可见", async () => {
    const { svc, once, send, rows } = fixture();
    const { id } = await once();
    expect(rows.get(id)).toMatchObject({ createdBy: "user:5", prompt: "继续" });
    await svc.pause(id, owner);
    const paused = await svc.runNow(id, owner);
    expect(paused).toMatchObject({ enabled: false, status: "paused" });
    expect(send).not.toHaveBeenCalled();
    await svc.resume(id, owner);
    const done = await svc.runNow(id, owner);
    expect(done).toMatchObject({ status: "completed", lastDeliveredAt: now });
    await expect(svc.runNow(id, owner)).rejects.toMatchObject(invalid);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("s", {
      actor: "system:agent_scheduled",
      content: "继续",
    });
    await svc.remove(id, owner);
    await expect(svc.get(id, owner)).rejects.toMatchObject({
      errorCode: ErrorCode.AGENT_SESSION_NOT_FOUND,
    });
  });

  it("暂停期间到期不能恢复，改周期后重算下一次触发且保留正文", async () => {
    const { svc, once, update } = fixture();
    const { id } = await once();
    await svc.pause(id, owner);
    jest.setSystemTime(new Date(runAt));
    await expect(svc.resume(id, owner)).rejects.toMatchObject(invalid);
    for (const dto of [{ runAt: "bad" }, { ...cron, prompt: " " }]) {
      await expect(svc.update(id, dto, owner)).rejects.toMatchObject(invalid);
    }
    expect(update).toHaveBeenCalledTimes(1);
    const row = await svc.update(id, { ...cron, timezone: "UTC" }, owner);
    expect(row).toMatchObject({
      status: "paused",
      prompt: "继续",
      runAt: null,
    });
    jest.setSystemTime(new Date("2030-01-01T00:06:00Z"));
    const nextRunAt = new Date("2030-01-01T00:10:00Z");
    const resumed = await svc.resume(id, owner);
    expect(resumed).toMatchObject({ enabled: true, nextRunAt });
  });

  it("到期扫描跳过认领失败，隔离坏计划、连续失败与终态拒绝，后续任务照常投递", async () => {
    const { svc, once, find, rows, send, update } = fixture();
    const stale = await once();
    const plan = { ...cron, runAt: null };
    const broken = Object.assign(await once(), plan, { cronExpression: "bad" });
    const failing = Object.assign(await once(), plan, { failureCount: 4 });
    const rejected = await once();
    const last = await once();
    jest.setSystemTime(new Date(runAt));
    find.mockResolvedValueOnce([stale, broken, failing, rejected, last]);
    update.mockResolvedValueOnce({ affected: 0 });
    send.mockRejectedValueOnce(new Error("x".repeat(501)));
    send.mockResolvedValueOnce({
      ...result,
      action: "rejected_terminal",
      status: "aborted",
    });
    await svc.scanDue();
    expect(send).toHaveBeenCalledTimes(3);
    const disabled = { enabled: false, status: "disabled_error" };
    expect(rows.get(broken.id)).toMatchObject(disabled);
    expect(rows.get(failing.id)).toMatchObject({
      ...disabled,
      failureCount: 5,
      lastError: "x".repeat(500),
    });
    expect(rows.get(rejected.id)).toMatchObject({
      failureCount: 1,
      lastError: expect.stringContaining("aborted"),
    });
    expect(rows.get(last.id)?.lastDeliveredAt).toEqual(new Date(runAt));
  });

  it("个人列表兼容旧属主标记并限制分页，管理员可跨属主查询", async () => {
    const { svc, find } = fixture();
    await svc.list(owner, { limit: 101, offset: -1 });
    const where = { createdBy: In(["user:5", "user:lee", "5", "lee"]) };
    const order = { nextRunAt: "ASC" };
    expect(find).toHaveBeenCalledWith({ where, take: 100, skip: 0, order });
    await svc.list({ ...owner, role: UserRole.ADMIN });
    expect(find).toHaveBeenLastCalledWith({ take: 20, skip: 0, order });
  });
});

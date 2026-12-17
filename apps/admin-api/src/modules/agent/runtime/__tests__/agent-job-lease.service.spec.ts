import { AgentJobLeaseService } from "../agent-job-lease.service";

/**
 * R283-C：`AgentJobLeaseService.hasLiveJob` 的 fake queue 矩阵。
 *
 * 判据 = 「该 session 是否还有可能被 worker 消费的 job」。方向必须保守：
 * 读失败 ⇒ true（宁可晚接管，不可双跑）。
 */
function makeLease(queue: Record<string, unknown>): AgentJobLeaseService {
  return new AgentJobLeaseService(queue as never);
}

function jobWithState(state: string) {
  return { id: "job-1", getState: jest.fn(async () => state) };
}

describe("R283-C · AgentJobLeaseService.hasLiveJob", () => {
  it.each(["active", "waiting", "delayed"])(
    "初始 job（jobId=sessionId）状态为 %s ⇒ true",
    async (state) => {
      const queue = {
        getJob: jest.fn(async () => jobWithState(state)),
        getJobs: jest.fn(async () => []),
      };
      await expect(makeLease(queue).hasLiveJob("s-1")).resolves.toBe(true);
      // 命中初始 job 后无需再扫全队列。
      expect(queue.getJobs).not.toHaveBeenCalled();
    },
  );

  it.each(["failed", "completed"])(
    "初始 job 状态为 %s 且扫描无命中 ⇒ false",
    async (state) => {
      const queue = {
        getJob: jest.fn(async () => jobWithState(state)),
        getJobs: jest.fn(async () => []),
      };
      await expect(makeLease(queue).hasLiveJob("s-1")).resolves.toBe(false);
    },
  );

  it("初始 job 不存在且队列里没有该会话的 job ⇒ false", async () => {
    const queue = {
      getJob: jest.fn(async () => null),
      getJobs: jest.fn(async () => []),
    };
    await expect(makeLease(queue).hasLiveJob("s-1")).resolves.toBe(false);
  });

  it("初始 job 不存在，但扫描命中 manual resume job 的 data.sessionId ⇒ true", async () => {
    const queue = {
      getJob: jest.fn(async () => null),
      getJobs: jest.fn(async () => [
        { id: "auto-resume-s-1", data: { sessionId: "s-1" } },
      ]),
    };
    const lease = makeLease(queue);
    await expect(lease.hasLiveJob("s-1")).resolves.toBe(true);
    expect(queue.getJobs).toHaveBeenCalledWith(
      ["active", "waiting", "delayed"],
      0,
      1000,
      false,
    );
  });

  it("扫描结果只有其它会话的 job ⇒ false（按 data.sessionId 精确匹配）", async () => {
    const queue = {
      getJob: jest.fn(async () => null),
      getJobs: jest.fn(async () => [
        { id: "x", data: { sessionId: "other-session" } },
      ]),
    };
    await expect(makeLease(queue).hasLiveJob("s-1")).resolves.toBe(false);
  });

  it("★ P2：getJobs 返回 1000 条其它会话 job ⇒ true（扫描已到上限，fail-safe）", async () => {
    const others = Array.from({ length: 1000 }, (_, i) => ({
      id: `other-${i}`,
      data: { sessionId: "other-session" },
    }));
    const queue = {
      getJob: jest.fn(async () => null),
      getJobs: jest.fn(async () => others),
    };
    await expect(makeLease(queue).hasLiveJob("s-1")).resolves.toBe(true);
  });

  it("P2 边界：999 条其它会话 job ⇒ 仍按精确匹配返回 false（防止写成 `>`）", async () => {
    const others = Array.from({ length: 999 }, (_, i) => ({
      id: `other-${i}`,
      data: { sessionId: "other-session" },
    }));
    const queue = {
      getJob: jest.fn(async () => null),
      getJobs: jest.fn(async () => others),
    };
    await expect(makeLease(queue).hasLiveJob("s-1")).resolves.toBe(false);
  });

  it("初始 job 已 completed，但扫描命中后来的 resume job ⇒ true（旧终态不遮新 job）", async () => {
    const queue = {
      getJob: jest.fn(async () => jobWithState("completed")),
      getJobs: jest.fn(async () => [
        { id: "resume-1", data: { sessionId: "s-1" } },
      ]),
    };
    await expect(makeLease(queue).hasLiveJob("s-1")).resolves.toBe(true);
  });

  it("getJob 抛错 ⇒ true（fail-safe 保守不接管）", async () => {
    const queue = {
      getJob: jest.fn(async () => {
        throw new Error("redis down");
      }),
      getJobs: jest.fn(async () => []),
    };
    await expect(makeLease(queue).hasLiveJob("s-1")).resolves.toBe(true);
  });

  it("getJobs 扫描抛错 ⇒ true（fail-safe 保守不接管）", async () => {
    const queue = {
      getJob: jest.fn(async () => null),
      getJobs: jest.fn(async () => {
        throw new Error("scan failed");
      }),
    };
    await expect(makeLease(queue).hasLiveJob("s-1")).resolves.toBe(true);
  });
});

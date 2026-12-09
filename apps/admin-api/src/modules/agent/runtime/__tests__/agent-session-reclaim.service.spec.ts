import { FindOperator } from "typeorm";

import { AgentSessionReclaimService } from "../agent-session-reclaim.service";
import type { AgentSession } from "../../entities/agent-session.entity";

/**
 * R283-C：`running` 会话有界接管的 CAS 原语。
 *
 * 关键断言：
 *   · `resumePrecheck` 只有在「队列无 live job + CAS running→pending 命中」时才
 *     放行；有 live job 仍抛 409；CAS 0 行返回软失败（让位）。
 *   · 条件写必须带状态谓词（ADR-026），不得是 `{ id }` 单键更新。
 */
function makeService(affected: number) {
  const update = jest.fn(async () => ({ affected }));
  const sessions = { update };
  const leases = { hasLiveJob: jest.fn(async () => false) };
  const svc = new AgentSessionReclaimService(
    sessions as never,
    leases as never,
  );
  return { svc, update, leases };
}

const runningSession = {
  id: "s-1",
  status: "running",
} as unknown as AgentSession;

describe("R283-C · AgentSessionReclaimService", () => {
  describe("resumePrecheck", () => {
    it("非 running 会话：不查队列、不写库", async () => {
      const { svc, update, leases } = makeService(1);
      await expect(
        svc.resumePrecheck({
          id: "s-1",
          status: "failed",
        } as unknown as AgentSession),
      ).resolves.toBeNull();
      expect(leases.hasLiveJob).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });

    it("有 live job ⇒ 仍抛 AGENT_SESSION_ALREADY_RUNNING（409 契约不变），不写库", async () => {
      const { svc, update, leases } = makeService(1);
      leases.hasLiveJob.mockResolvedValue(true);
      await expect(svc.resumePrecheck(runningSession)).rejects.toMatchObject({
        errorCode: "AGENT_SESSION_ALREADY_RUNNING",
      });
      expect(update).not.toHaveBeenCalled();
    });

    it("无 live job 且 CAS 命中 ⇒ 返回 null（控制器继续走 resume 入队）", async () => {
      const { svc, update } = makeService(1);
      await expect(svc.resumePrecheck(runningSession)).resolves.toBeNull();
      const [where, patch] = update.mock.calls[0] as unknown as [any, any];
      expect(where).toEqual({ id: "s-1", status: "running" });
      expect(patch).toMatchObject({
        status: "pending",
        waitingFor: null,
        finishedAt: null,
      });
      expect(patch.startedAt).toBeInstanceOf(Date);
    });

    it("无 live job 但 CAS 0 行（竞态）⇒ 软失败「请刷新」，不抛 409", async () => {
      const { svc } = makeService(0);
      const result = await svc.resumePrecheck(runningSession);
      expect(result).toMatchObject({ ok: false });
      expect(result?.reason).toContain("请刷新");
    });
  });

  describe("reclaimRunningAsPending", () => {
    it("affected=0 ⇒ false（条件写输给并发写者，让位）", async () => {
      const { svc } = makeService(0);
      await expect(svc.reclaimRunningAsPending("s-1")).resolves.toBe(false);
    });

    it("affected=1 ⇒ true", async () => {
      const { svc } = makeService(1);
      await expect(svc.reclaimRunningAsPending("s-1")).resolves.toBe(true);
    });
  });

  describe("markOrphanedRunningFailed", () => {
    it("条件写带 running + updatedAt<cutoff 谓词，errorMessage 走脱敏", async () => {
      const { svc, update } = makeService(1);
      const cutoff = new Date("2026-12-09T00:00:00Z");
      const now = new Date("2026-12-09T00:02:00Z");
      await expect(
        svc.markOrphanedRunningFailed(
          "s-1",
          cutoff,
          now,
          "执行 job 已丢失或已终止，可人工恢复",
        ),
      ).resolves.toBe(true);
      const [where, patch] = update.mock.calls[0] as unknown as [any, any];
      expect(where.id).toBe("s-1");
      expect(where.status).toBe("running");
      expect(where.updatedAt).toBeInstanceOf(FindOperator);
      expect(where.updatedAt.type).toBe("lessThan");
      expect(where.updatedAt.value).toEqual(cutoff);
      expect(patch).toMatchObject({
        status: "failed",
        finishedAt: now,
        waitingFor: null,
      });
      expect(patch.errorMessage).toContain("执行 job 已丢失或已终止");
    });

    it("affected=0 ⇒ false（扫描后状态/心跳已变，不误杀）", async () => {
      const { svc } = makeService(0);
      await expect(
        svc.markOrphanedRunningFailed("s-1", new Date(), new Date(), "x"),
      ).resolves.toBe(false);
    });
  });
});

import { AgentLiveShareService } from "../agent-live-share.service";
import { hashShareToken } from "../live-share.util";
import {
  SHARE_SESSION_ID,
  SHARE_TOKEN,
  asRepo,
  makeAuthUser,
  makeFakeShareRepo,
  makeFakeSessions,
  makeSession,
  makeShare,
  makeStep,
} from "./liveshare.test-fixtures";

const ALICE = makeAuthUser();
const BOB = makeAuthUser({
  id: 2,
  username: "bob",
  email: "bob@example.com",
});

function build(
  seed: ReturnType<typeof makeShare>[] = [],
  steps: ReturnType<typeof makeStep>[] = [],
) {
  const repo = makeFakeShareRepo(seed);
  const sessions = makeFakeSessions(makeSession(), steps);
  const service = new AgentLiveShareService(asRepo(repo), sessions as never);
  return { repo, sessions, service };
}

describe("AgentLiveShareService · 创建与列表", () => {
  it("createShare 返回一次性 token；DB 只存 sha256 哈希，无明文", async () => {
    const { repo, service } = build();
    const before = Date.now();
    const result = await service.createShare(
      SHARE_SESSION_ID,
      { ttlHours: 2, messageLimit: 7 },
      ALICE,
    );

    expect(result.token).toMatch(/^[0-9a-f]{64}$/);
    expect(result.id).toBeTruthy();
    expect(result.expiresAt.getTime()).toBeGreaterThan(
      before + 2 * 3600 * 1000 - 1000,
    );

    const row = repo.rows[0];
    expect(row.shareHash).toBe(hashShareToken(result.token));
    expect(row.shareHash).not.toBe(result.token);
    expect(Object.values(row)).not.toContain(result.token);
    expect(JSON.stringify(row)).not.toContain(result.token);
    expect(row).not.toHaveProperty("token");
    expect(row.tier).toBe("view");
    expect(row.messageLimit).toBe(7);
    expect(row.accessCount).toBe(0);
    expect(row.createdBy).toBe("user:alice");
    expect(repo.save).toHaveBeenCalledTimes(1);
  });

  it("list 返回管理视图且绝不带 shareHash；默认值 24 小时 / 100 条", async () => {
    const { repo, service } = build();
    const result = await service.createShare(SHARE_SESSION_ID, {}, ALICE);
    expect(repo.rows[0].messageLimit).toBe(100);
    expect(result.expiresAt.getTime() - Date.now()).toBeGreaterThan(
      23 * 3600 * 1000,
    );

    const list = await service.list(SHARE_SESSION_ID, ALICE);
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty("shareHash");
    expect(JSON.stringify(list)).not.toContain(repo.rows[0].shareHash);
    expect(list[0].id).toBe(result.id);
  });

  it("list/create 对非本人会话与不存在同形 404（LIVE_SHARE_NOT_FOUND）", async () => {
    const share = makeShare();
    const { service } = build([share]);

    const unauthorized = await service
      .list(SHARE_SESSION_ID, BOB)
      .catch((e) => e);
    const missing = await service
      .list("99999999-9999-4999-8999-999999999999", ALICE)
      .catch((e) => e);
    expect(unauthorized.errorCode).toBe("LIVE_SHARE_NOT_FOUND");
    expect(missing.errorCode).toBe("LIVE_SHARE_NOT_FOUND");
    expect(unauthorized.getStatus()).toBe(404);
    expect(unauthorized.message).toBe(missing.message);

    await expect(
      service.createShare(SHARE_SESSION_ID, {}, BOB),
    ).rejects.toMatchObject({ errorCode: "LIVE_SHARE_NOT_FOUND" });
    await expect(service.revoke(share.id, BOB)).rejects.toMatchObject({
      errorCode: "LIVE_SHARE_NOT_FOUND",
    });
  });

  it("createShare 的 ttlHours / messageLimit 超界报 400", async () => {
    const { service } = build();
    await expect(
      service.createShare(SHARE_SESSION_ID, { ttlHours: 0 }, ALICE),
    ).rejects.toMatchObject({ errorCode: "LIVE_SHARE_INVALID_TTL" });
    await expect(
      service.createShare(SHARE_SESSION_ID, { messageLimit: 0 }, ALICE),
    ).rejects.toMatchObject({ errorCode: "LIVE_SHARE_INVALID_LIMIT" });
  });
});

describe("AgentLiveShareService · resolveByToken 与 410 同形", () => {
  it("有效 token 命中；缺失、过期、撤销三种都同形 410 LIVE_SHARE_GONE", async () => {
    const active = makeShare({
      id: "share-active",
      shareHash: hashShareToken(SHARE_TOKEN),
    });
    const { service } = build([active]);
    await expect(service.resolveByToken(SHARE_TOKEN)).resolves.toMatchObject({
      id: "share-active",
    });

    const expired = makeShare({
      id: "share-expired",
      shareHash: hashShareToken("b".repeat(64)),
      expiresAt: new Date(Date.now() - 1000),
    });
    const revoked = makeShare({
      id: "share-revoked",
      shareHash: hashShareToken("c".repeat(64)),
      revokedAt: new Date(Date.now() - 1000),
    });
    const { service: goneService } = build([expired, revoked]);

    const errors = [];
    for (const token of ["b".repeat(64), "c".repeat(64), "d".repeat(64)]) {
      errors.push(await goneService.resolveByToken(token).catch((e) => e));
    }
    errors.push(
      await goneService.resolveByToken("not-a-token").catch((e) => e),
    );
    for (const error of errors) {
      expect(error.errorCode).toBe("LIVE_SHARE_GONE");
      expect(error.getStatus()).toBe(410);
    }
    expect(new Set(errors.map((e) => e.message)).size).toBe(1);
  });

  it("revoke 用条件写 where revokedAt IS NULL，撤销后公开读 410 且重复撤销幂等", async () => {
    const share = makeShare({ shareHash: hashShareToken(SHARE_TOKEN) });
    const { repo, service } = build([share]);

    const view = await service.revoke(share.id, ALICE);
    expect(view.revokedAt).toBeInstanceOf(Date);
    expect(repo.rows[0].revokedAt).toBeInstanceOf(Date);
    expect(repo.update).toHaveBeenCalledTimes(1);
    const [criteria, patch] = repo.update.mock.calls[0];
    expect(criteria.id).toBe(share.id);
    expect((criteria.revokedAt as { type?: string }).type).toBe("isNull");
    expect((criteria.expiresAt as { type?: string }).type).toBe("moreThan");
    expect(patch).toEqual({ revokedAt: expect.any(Date) });

    await expect(service.resolveByToken(SHARE_TOKEN)).rejects.toMatchObject({
      errorCode: "LIVE_SHARE_GONE",
    });
    const again = await service.revoke(share.id, ALICE);
    expect(again.revokedAt).toBeInstanceOf(Date);
    expect(repo.update).toHaveBeenCalledTimes(1);
  });
});

describe("AgentLiveShareService · readShared 游标与裁剪", () => {
  it("limit + beforeSeq 游标：从最近往回翻页，按 seq 升序返回，nextBeforeSeq 正确", async () => {
    const share = makeShare({
      messageLimit: 5,
      shareHash: hashShareToken(SHARE_TOKEN),
    });
    const steps = [1, 2, 3, 4, 5].map((seq) => makeStep(seq));
    const { repo, service } = build([share], steps);

    const page1 = await service.readShared(SHARE_TOKEN, { limit: 2 });
    expect(page1.steps.map((s) => s.seq)).toEqual([4, 5]);
    expect(page1.nextBeforeSeq).toBe(4);
    expect(page1.sessionId).toBe(SHARE_SESSION_ID);
    expect(page1.title).toBe("夜间巡检会话");
    expect(page1.createdAt).toEqual(new Date("2026-12-01T00:00:00.000Z"));

    const page2 = await service.readShared(SHARE_TOKEN, {
      limit: 2,
      beforeSeq: 4,
    });
    expect(page2.steps.map((s) => s.seq)).toEqual([2, 3]);
    expect(page2.nextBeforeSeq).toBe(2);

    const page3 = await service.readShared(SHARE_TOKEN, {
      limit: 2,
      beforeSeq: 2,
    });
    expect(page3.steps.map((s) => s.seq)).toEqual([1]);
    expect(page3.nextBeforeSeq).toBeNull();

    expect(repo.increment).toHaveBeenCalledTimes(3);
    expect(repo.increment).toHaveBeenCalledWith(
      { id: share.id },
      "accessCount",
      1,
    );
    expect(repo.rows[0].accessCount).toBe(3);
  });

  it("步骤投影只有 seq/role/content/createdAt，绝不含 toolCallsJson 与工具参数", async () => {
    const share = makeShare({
      messageLimit: 5,
      shareHash: hashShareToken(SHARE_TOKEN),
    });
    const { service } = build([share], [makeStep(1), makeStep(2)]);
    const result = await service.readShared(SHARE_TOKEN, { limit: 2 });

    expect(Object.keys(result).sort()).toEqual([
      "createdAt",
      "nextBeforeSeq",
      "sessionId",
      "steps",
      "title",
    ]);
    expect(Object.keys(result.steps[0]).sort()).toEqual([
      "content",
      "createdAt",
      "role",
      "seq",
    ]);
    const json = JSON.stringify(result);
    expect(json).not.toContain("toolCallsJson");
    expect(json).not.toContain("toolCallId");
    expect(json).not.toContain("bash");
    expect(json).not.toContain("rm -rf");
    expect(json).not.toContain("reasoning");
  });

  it("messageLimit 是整条分享的可见窗口（只可见最近 N 条），limit 不得超过它", async () => {
    const share = makeShare({
      messageLimit: 2,
      shareHash: hashShareToken(SHARE_TOKEN),
    });
    const steps = [1, 2, 3, 4, 5].map((seq) => makeStep(seq));
    const { service } = build([share], steps);

    const page = await service.readShared(SHARE_TOKEN, { limit: 999 });
    expect(page.steps.map((s) => s.seq)).toEqual([4, 5]);
    expect(page.nextBeforeSeq).toBeNull();

    const older = await service.readShared(SHARE_TOKEN, { beforeSeq: 4 });
    expect(older.steps).toEqual([]);
    expect(older.nextBeforeSeq).toBeNull();
  });

  it("非法 beforeSeq 报 400；失败读取不增加 accessCount", async () => {
    const share = makeShare({ shareHash: hashShareToken(SHARE_TOKEN) });
    const { repo, service } = build([share], [makeStep(1)]);
    await expect(
      service.readShared(SHARE_TOKEN, { beforeSeq: 0 }),
    ).rejects.toMatchObject({ errorCode: "LIVE_SHARE_INVALID_ARGUMENT" });
    await expect(service.readShared("e".repeat(64))).rejects.toMatchObject({
      errorCode: "LIVE_SHARE_GONE",
    });
    expect(repo.increment).not.toHaveBeenCalled();
    expect(repo.rows[0].accessCount).toBe(0);
  });
});

import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import {
  AppClientsService,
  appClientNamePattern,
} from "../app-clients.service";
import { AppClient } from "../entities/app-client.entity";
import { AuditService } from "../../audit/audit.service";
import { hashApiKey } from "../../api-keys/api-key.util";

/**
 * 接入客户端注册表服务：一次性明文、状态机终态、撤销即拒绝、审计不含凭据。
 *
 * 用假仓储（内存替身）——验收级别是**单测**，不证明真 PG 约束（CHECK/唯一索引）
 * 与并发条件更新；那两级另列在汇报的残余项里。
 */

// jest.fn<any, any[]> 是刻意写法：本文件要读 mock.calls[0][0]（插入列、where、
// 审计 detail）做"实际写入了什么"的断言，泛型收窄成无参签名会把这些读法判成
// "索引不存在"，反而逼我们用 as any 掩盖真实形状。
const repoMock = () => ({
  insert: jest.fn<any, any[]>(async () => ({
    identifiers: [{ id: "11111111-1111-1111-1111-111111111111" }],
  })),
  findOne: jest.fn<any, any[]>(async () => null),
  findOneByOrFail: jest.fn<any, any[]>(async () => null),
  findAndCount: jest.fn<any, any[]>(async () => [[], 0]),
  update: jest.fn<any, any[]>(async () => ({ affected: 1 })),
  count: jest.fn<any, any[]>(async () => 0),
});

const auditMock = () => ({ log: jest.fn<any, any[]>(async () => undefined) });

const ACTOR = { userId: 7, username: "root", ip: "127.0.0.1" };

const activeRow = (over: Record<string, any> = {}) => ({
  id: "11111111-1111-1111-1111-111111111111",
  name: "jira-bridge",
  clientId: "acfc_" + "a".repeat(32),
  secretHash: hashApiKey("acfcs_" + "b".repeat(64)),
  secretPrefix: "acfcs_bb",
  redirectUris: ["https://a.com/cb"],
  ownerUserId: 7,
  status: "active",
  createdBy: 7,
  revokedAt: null,
  createdAt: new Date("2026-12-23T00:00:00Z"),
  updatedAt: new Date("2026-12-23T00:00:00Z"),
  ...over,
});

describe("AppClientsService", () => {
  let svc: AppClientsService;
  let repo: ReturnType<typeof repoMock>;
  let audit: ReturnType<typeof auditMock>;

  beforeEach(async () => {
    repo = repoMock();
    audit = auditMock();
    const moduleRef = await Test.createTestingModule({
      providers: [
        AppClientsService,
        { provide: getRepositoryToken(AppClient), useValue: repo },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();
    svc = moduleRef.get(AppClientsService);
  });

  describe("create", () => {
    it("明文 secret 只出现一次：库里存 sha256，视图不含 secretHash/明文", async () => {
      // 回读的行 = 实际插入的那份（service 用 insert 的 identifiers 再查回）
      repo.findOneByOrFail.mockImplementation(async (q: any) =>
        activeRow({ ...repo.insert.mock.calls[0][0], id: q.id }),
      );
      const { appClient, secret } = await svc.create({
        name: "jira-bridge",
        redirectUris: [" https://a.com/cb "],
        actor: ACTOR,
      });
      expect(secret).toMatch(/^acfcs_[0-9a-f]{64}$/);
      const inserted = repo.insert.mock.calls[0][0] as Record<string, any>;
      // 落库的是哈希 + 8 字符前缀，没有任何列装明文
      expect(inserted.secretHash).toBe(hashApiKey(secret));
      expect(inserted.secretPrefix).toBe(secret.slice(0, 8));
      expect(JSON.stringify(inserted)).not.toContain(secret);
      // 白名单被规范化后落库
      expect(inserted.redirectUris).toEqual(["https://a.com/cb"]);
      // 视图字段里没有哈希
      expect((appClient as Record<string, any>).secretHash).toBeUndefined();
      expect(appClient.secretPrefix).toBe(secret.slice(0, 8));
      expect(appClient.status).toBe("active");
    });

    it("审计 detail 不含 secret 明文与哈希（凭据审计纪律）", async () => {
      repo.findOneByOrFail.mockImplementation(async (q: any) =>
        activeRow({ ...repo.insert.mock.calls[0][0], id: q.id }),
      );
      const { secret } = await svc.create({
        name: "jira-bridge",
        redirectUris: ["https://a.com/cb"],
        actor: ACTOR,
      });
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "appclient.create",
          resource: "app_client",
          userId: 7,
        }),
      );
      const payload = JSON.stringify(audit.log.mock.calls[0][0]);
      expect(payload).not.toContain(secret);
      const detail = (audit.log.mock.calls[0][0] as any).detail;
      expect(detail.secretPrefix).toBe(secret.slice(0, 8));
      expect(detail.secretHash).toBeUndefined();
    });

    it("名称冲突（先查命中）→ APP_CLIENT_NAME_CONFLICT(409)", async () => {
      repo.findOne.mockResolvedValue(activeRow());
      await expect(
        svc.create({ name: "jira-bridge", redirectUris: [], actor: ACTOR }),
      ).rejects.toMatchObject({
        errorCode: "APP_CLIENT_NAME_CONFLICT",
        status: 409,
      });
      expect(repo.insert).not.toHaveBeenCalled();
    });

    it("并发注册撞唯一约束（23505）→ 同一个 409 码（不靠先查后写的原子性）", async () => {
      repo.findOne.mockResolvedValue(null);
      repo.insert.mockRejectedValue(
        Object.assign(new Error("duplicate key"), { code: "23505" }),
      );
      await expect(
        svc.create({ name: "jira-bridge", redirectUris: [], actor: ACTOR }),
      ).rejects.toMatchObject({ errorCode: "APP_CLIENT_NAME_CONFLICT" });
    });

    it("回调地址非规范形态 → APP_CLIENT_REDIRECT_URI_INVALID(400)，带 1 基下标与原因", async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(
        svc.create({
          name: "evil",
          redirectUris: ["https://a.com/cb", "https://a.com/cb/../evil"],
          actor: ACTOR,
        }),
      ).rejects.toMatchObject({
        errorCode: "APP_CLIENT_REDIRECT_URI_INVALID",
        status: 400,
        params: { index: 2, reason: "not_canonical" },
      });
      expect(repo.insert).not.toHaveBeenCalled();
    });

    it("非 https 回调 → 400（不降级成 http 白名单）", async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(
        svc.create({
          name: "x",
          redirectUris: ["http://a.com/cb"],
          actor: ACTOR,
        }),
      ).rejects.toMatchObject({
        errorCode: "APP_CLIENT_REDIRECT_URI_INVALID",
        params: { index: 1, reason: "not_https" },
      });
    });

    it("全空白名称 → VALIDATION_FAILED(400)", async () => {
      await expect(
        svc.create({ name: "   ", redirectUris: [], actor: ACTOR }),
      ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED", status: 400 });
    });
  });

  describe("list", () => {
    it("返回既有分页信封（list/items 双键 + total/page/pageSize/totalPages）", async () => {
      repo.findAndCount.mockResolvedValue([[activeRow()], 1]);
      const page = await svc.list({ page: 2, pageSize: 10 });
      expect(page).toEqual({
        list: [expect.objectContaining({ id: activeRow().id })],
        items: [expect.objectContaining({ id: activeRow().id })],
        total: 1,
        page: 2,
        pageSize: 10,
        totalPages: 1,
      });
      expect(repo.findAndCount).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 10, take: 10 }),
      );
    });

    it("状态过滤透传；name 走 ILIKE 且元字符已转义", async () => {
      repo.findAndCount.mockResolvedValue([[], 0]);
      await svc.list({
        page: 1,
        pageSize: 20,
        status: "revoked",
        name: "a_b%",
      });
      const where = repo.findAndCount.mock.calls[0][0].where as Record<
        string,
        any
      >;
      expect(where.status).toBe("revoked");
      expect(where.name).toBeDefined();
      expect(appClientNamePattern("a_b%")).toBe("%a\\_b\\%%");
    });
  });

  describe("updateRedirectUris", () => {
    it("成功：条件 UPDATE（where 含 status='active'）+ 审计 before/after", async () => {
      repo.findOne.mockResolvedValue(activeRow());
      const view = await svc.updateRedirectUris(
        activeRow().id,
        ["https://b.com/cb"],
        ACTOR,
      );
      expect(view).not.toBeNull();
      expect(repo.update).toHaveBeenCalledWith(
        { id: activeRow().id, status: "active" },
        expect.objectContaining({ redirectUris: ["https://b.com/cb"] }),
      );
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "appclient.update_redirect_uris",
          detail: expect.objectContaining({
            before: ["https://a.com/cb"],
            after: ["https://b.com/cb"],
          }),
        }),
      );
    });

    it("已撤销 → APP_CLIENT_REVOKED(409)，且不写库", async () => {
      repo.findOne.mockResolvedValue(
        activeRow({ status: "revoked", revokedAt: new Date() }),
      );
      await expect(
        svc.updateRedirectUris(activeRow().id, ["https://b.com/cb"], ACTOR),
      ).rejects.toMatchObject({
        errorCode: "APP_CLIENT_REVOKED",
        status: 409,
      });
      expect(repo.update).not.toHaveBeenCalled();
    });

    it("读时 active、写时已被并发撤销（affected=0）→ 同样 409，不放行", async () => {
      repo.findOne.mockResolvedValue(activeRow());
      repo.update.mockResolvedValue({ affected: 0 });
      await expect(
        svc.updateRedirectUris(activeRow().id, ["https://b.com/cb"], ACTOR),
      ).rejects.toMatchObject({ errorCode: "APP_CLIENT_REVOKED" });
      expect(audit.log).not.toHaveBeenCalled();
    });

    it("不存在 → null（controller 转 404）", async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(
        svc.updateRedirectUris("nope", [], ACTOR),
      ).resolves.toBeNull();
    });
  });

  describe("revoke", () => {
    it("条件 UPDATE 只命中 active 行；落一条 appclient.revoke 审计", async () => {
      repo.update.mockResolvedValue({ affected: 1 });
      repo.findOne.mockResolvedValue(
        activeRow({ status: "revoked", revokedAt: new Date() }),
      );
      const view = await svc.revoke(activeRow().id, ACTOR);
      expect(view?.status).toBe("revoked");
      expect(repo.update).toHaveBeenCalledWith(
        { id: activeRow().id, status: "active" },
        expect.objectContaining({ status: "revoked" }),
      );
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: "appclient.revoke" }),
      );
      // secretPrefix 是**允许**的（与 apikey.create 只记 keyPrefix 同口径），
      // 但完整明文与哈希都不得出现。
      const payload = JSON.stringify(audit.log.mock.calls[0][0]);
      expect(payload).not.toContain(activeRow().secretHash);
      expect(payload).toContain(activeRow().secretPrefix);
    });

    it("幂等：重复撤销不重复落审计，返回同一行", async () => {
      repo.update.mockResolvedValue({ affected: 0 });
      repo.findOne.mockResolvedValue(
        activeRow({ status: "revoked", revokedAt: new Date() }),
      );
      const view = await svc.revoke(activeRow().id, ACTOR);
      expect(view?.status).toBe("revoked");
      expect(audit.log).not.toHaveBeenCalled();
    });

    it("不存在 → null", async () => {
      repo.update.mockResolvedValue({ affected: 0 });
      repo.findOne.mockResolvedValue(null);
      await expect(svc.revoke("nope", ACTOR)).resolves.toBeNull();
    });
  });

  describe("撤销即拒绝（下游入口）", () => {
    it("verifySecret：active + 正确明文 → true", async () => {
      repo.findOne.mockResolvedValue(
        activeRow({ secretHash: hashApiKey("acfcs_" + "b".repeat(64)) }),
      );
      await expect(
        svc.verifySecret(activeRow().clientId, "acfcs_" + "b".repeat(64)),
      ).resolves.toBe(true);
    });

    it("verifySecret：已撤销 → false（即使哈希仍匹配）", async () => {
      repo.findOne.mockResolvedValue(
        activeRow({
          secretHash: hashApiKey("acfcs_" + "b".repeat(64)),
          status: "revoked",
          revokedAt: new Date(),
        }),
      );
      await expect(
        svc.verifySecret(activeRow().clientId, "acfcs_" + "b".repeat(64)),
      ).resolves.toBe(false);
    });

    it("checkRedirect：已撤销 → client_revoked（白名单内容不再起作用）", async () => {
      repo.findOne.mockResolvedValue(
        activeRow({ status: "revoked", revokedAt: new Date() }),
      );
      await expect(
        svc.checkRedirect(activeRow().clientId, "https://a.com/cb"),
      ).resolves.toEqual({ allowed: false, reason: "client_revoked" });
    });

    it("checkRedirect：未登记的 clientId → unknown_client（同样 fail-closed）", async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(
        svc.checkRedirect("acfc_unknown", "https://a.com/cb"),
      ).resolves.toEqual({ allowed: false, reason: "unknown_client" });
    });
  });
});

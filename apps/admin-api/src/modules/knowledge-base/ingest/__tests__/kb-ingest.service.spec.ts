/**
 * W6-7 知识库网页导入服务单测（第 2 级：内存替身）。
 *
 * 覆盖面（对应切片验收清单）：
 *  ① URL 白名单 / 协议拒绝：`file:` / `javascript:` / 非法形态在**任何网络动作
 *    之前**被拒，且 fetcher 一次都没被调用（防"先抓再校验"）；
 *  ② 正文过短：来源行落 `failed` + `errorMessage`，抛 KB_INGEST_UNSUPPORTED_CONTENT；
 *  ③ hash 未变：只更新 lastFetchedAt，**不写文档**（不产生历史版本）；
 *  ④ hash 变化：走 KbDocService.update（乐观锁 version）并回写新 hash；
 *  ⑤ 权限：非创建人删 / 重同步一律 404（不暴露存在性）；purgeDoc 非 ADMIN 403。
 *
 * 断言落在"实际副作用"上（save/update 的实参、来源行最终状态），不只断言抛错。
 */
import type { Repository } from "typeorm";

import { AppError } from "../../../../common/errors/app-error";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import type { KbDocService } from "../../kb-doc.service";
import { extractReadableText, sha256Hex } from "../kb-ingest.extract";
import type { KbIngestFetcher } from "../kb-ingest.fetcher";
import { KbIngestService } from "../kb-ingest.service";
import type { KbSource } from "../entities/kb-source.entity";
import { normalizeSourceUrl } from "../kb-ingest.url";

const OWNER_ID = 11;
const OTHER_ID = 22;

const OWNER: AuthUser = {
  id: OWNER_ID,
  username: "owner",
  email: "owner@example.com",
  role: UserRole.USER,
  isActive: true,
};
const ADMIN: AuthUser = {
  ...OWNER,
  id: 33,
  username: "admin",
  role: UserRole.ADMIN,
};
const OTHER: AuthUser = { ...OWNER, id: OTHER_ID, username: "other" };

/** 稳定样例：正文 250 字（>= 200 下限）。 */
const LONG_BODY = "a".repeat(250);
const LONG_HTML = `<html><head><title>示例页面</title></head><body><p>${LONG_BODY}</p></body></html>`;

/**
 * 期望的提取结果直接取**被测实现**：正文包含 `<title>` 文本（title 不是被整块
 * 丢弃的"页面壳"元素），手写期望值会与实现的去壳口径漂移。
 */
const EXTRACTED = extractReadableText(LONG_HTML);
const EXPECTED_TITLE = EXTRACTED.title as string;
const EXPECTED_CONTENT = EXTRACTED.text;
const EXPECTED_HASH = sha256Hex(EXPECTED_TITLE + "\n" + EXPECTED_CONTENT);

function makeSource(over: Partial<KbSource> = {}): KbSource {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    url: "https://example.com/doc",
    title: null,
    status: "pending",
    lastFetchedAt: null,
    contentHash: null,
    docId: null,
    errorMessage: null,
    createdByUserId: String(OWNER_ID),
    createdAt: new Date("2026-12-24T00:00:00Z"),
    updatedAt: new Date("2026-12-24T00:00:00Z"),
    ...over,
  };
}

interface Harness {
  service: KbIngestService;
  repo: {
    findOne: jest.Mock;
    find: jest.Mock;
    save: jest.Mock;
    create: jest.Mock;
    delete: jest.Mock;
  };
  kbDocs: {
    create: jest.Mock;
    update: jest.Mock;
    getById: jest.Mock;
    archive: jest.Mock;
    syncChunksForDoc: jest.Mock;
  };
  fetcher: { fetch: jest.Mock };
}

function makeHarness(audit: AuditService | null = null): Harness {
  const repo = {
    findOne: jest.fn(),
    find: jest.fn(async () => []),
    save: jest.fn(async (row: KbSource) => row),
    create: jest.fn((row: Partial<KbSource>) => row as KbSource),
    delete: jest.fn(async () => ({ affected: 1 })),
  };
  const kbDocs = {
    create: jest.fn(),
    update: jest.fn(),
    getById: jest.fn(),
    archive: jest.fn(),
    syncChunksForDoc: jest.fn(async (docId: string) => ({
      docId,
      status: "unchanged",
      chunkCount: 0,
    })),
  };
  const fetcher = { fetch: jest.fn() };
  const service = new KbIngestService(
    repo as unknown as Repository<KbSource>,
    kbDocs as unknown as KbDocService,
    fetcher as unknown as KbIngestFetcher,
    audit,
  );
  return { service, repo, kbDocs, fetcher };
}

/**
 * 最后一次 `repo.save` 的入参（副作用断言用）。
 *
 * 刻意不用 `Array.prototype.at`：本包 spec 的 lib 是 ES2021，`.at` 会在
 * `typecheck:specs`（tsc -p tsconfig.spec.json）下报 TS2550——jest 侧因
 * isolatedModules 不做类型检查，两处口径不同，只有类型门会红。
 */
function lastSavedRow(repo: Harness["repo"]): KbSource {
  const calls = repo.save.mock.calls;
  return calls[calls.length - 1][0] as KbSource;
}

/**
 * 断言 reject 出来的是带指定码 / 状态的本切片异常。
 *
 * ⚠️ 只按 `errorCode` 字段断言，不能用 `toBeInstanceOf(AppError)`：
 * AppError 构造时把原型挂到 NestJS 内置异常类上，instanceof 恒为 false。
 */
async function expectIngestError(
  promise: Promise<unknown>,
  code: string,
  status: number,
): Promise<AppError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeDefined();
  const e = caught as AppError;
  expect(e.errorCode).toBe(code);
  expect(e.getStatus()).toBe(status);
  return e;
}

describe("KbIngestService（W6-7 网页导入）", () => {
  /* ───────────────── ① URL 白名单 / 协议拒绝 ───────────────── */

  describe("URL 白名单", () => {
    it("拒绝非 http(s) 协议，且在抓取之前就拒绝（fetcher 零调用）", async () => {
      const { service, fetcher, repo } = makeHarness();
      for (const bad of [
        "file:///etc/passwd",
        "javascript:alert(1)",
        "ftp://example.com/a",
      ]) {
        await expectIngestError(
          service.ingest(OWNER, { url: bad }),
          "KB_INGEST_INVALID_URL",
          400,
        );
      }
      expect(fetcher.fetch).not.toHaveBeenCalled();
      expect(repo.findOne).not.toHaveBeenCalled();
    });

    it("拒绝带凭据的 URL 与超长 URL（错误文案里凭据被掩掉）", async () => {
      const { service, fetcher } = makeHarness();
      const withCreds = await expectIngestError(
        service.ingest(OWNER, { url: "https://user:secret@example.com/x" }),
        "KB_INGEST_INVALID_URL",
        400,
      );
      expect(String(withCreds.params?.url)).not.toContain("secret");

      await expectIngestError(
        service.ingest(OWNER, {
          url: "https://example.com/" + "a".repeat(2100),
        }),
        "KB_INGEST_INVALID_URL",
        400,
      );
      expect(fetcher.fetch).not.toHaveBeenCalled();
    });

    it("规范化：去掉 fragment，保留 path / query", () => {
      expect(normalizeSourceUrl(" https://Example.com/a/b?q=1#sec ")).toBe(
        "https://example.com/a/b?q=1",
      );
    });
  });

  /* ───────────────── ② 正文过短落 failed ───────────────── */

  it("正文少于 200 字：来源行落 failed + errorMessage，抛 UNSUPPORTED_CONTENT", async () => {
    const { service, repo, fetcher, kbDocs } = makeHarness();
    repo.findOne.mockResolvedValue(null);
    fetcher.fetch.mockResolvedValue({
      url: "https://example.com/shell",
      contentType: "text/html",
      bytes: 64,
      text: "<html><head><title>空壳</title></head><body><p>太短了</p></body></html>",
    });

    await expectIngestError(
      service.ingest(OWNER, { url: "https://example.com/shell" }),
      "KB_INGEST_UNSUPPORTED_CONTENT",
      415,
    );

    // 实际副作用：最后一次 save 落到 failed + errorMessage + lastFetchedAt
    const saved = lastSavedRow(repo);
    expect(saved.status).toBe("failed");
    expect(saved.errorMessage).toContain("BODY_TOO_SHORT");
    expect(saved.lastFetchedAt).toBeInstanceOf(Date);
    expect(saved.docId).toBeNull();
    expect(kbDocs.create).not.toHaveBeenCalled();
    expect(kbDocs.update).not.toHaveBeenCalled();
  });

  /* ───────────────── ③ hash 未变不写文档 ───────────────── */

  it("hash 未变：只更新 lastFetchedAt，不创建 / 更新文档、不产生新版本", async () => {
    const { service, repo, fetcher, kbDocs } = makeHarness();
    const hash = EXPECTED_HASH;
    const row = makeSource({
      title: EXPECTED_TITLE,
      status: "ready",
      contentHash: hash,
      docId: "22222222-2222-4222-8222-222222222222",
    });
    repo.findOne.mockResolvedValue(row);
    fetcher.fetch.mockResolvedValue({
      url: row.url,
      contentType: "text/html",
      bytes: LONG_HTML.length,
      text: LONG_HTML,
    });

    const result = await service.resync(OWNER, row.id);

    expect(result.changed).toBe(false);
    expect(result.docId).toBe(row.docId);
    expect(kbDocs.update).not.toHaveBeenCalled();
    expect(kbDocs.create).not.toHaveBeenCalled();
    const saved = lastSavedRow(repo);
    expect(saved.lastFetchedAt).toBeInstanceOf(Date);
    expect(saved.contentHash).toBe(hash);
    expect(saved.status).toBe("ready");
  });

  /* ───────────────── ④ hash 变化更新既有文档 ───────────────── */

  it("hash 变化：用当前 version 走 KbDocService.update，回写新 hash 与 docId", async () => {
    const { service, repo, fetcher, kbDocs } = makeHarness();
    const row = makeSource({
      status: "ready",
      contentHash: "0".repeat(64),
      docId: "22222222-2222-4222-8222-222222222222",
    });
    repo.findOne.mockResolvedValue(row);
    fetcher.fetch.mockResolvedValue({
      url: row.url,
      contentType: "text/html",
      bytes: LONG_HTML.length,
      text: LONG_HTML,
    });
    kbDocs.getById.mockResolvedValue({
      id: row.docId,
      version: 3,
      title: "旧标题",
      content: "旧正文",
    });
    kbDocs.update.mockImplementation(
      async (id: string, dto: { version: number }) => ({
        id,
        version: dto.version + 1,
      }),
    );

    const result = await service.resync(OWNER, row.id);

    expect(result.changed).toBe(true);
    const [id, dto] = kbDocs.update.mock.calls[0] as [
      string,
      { version: number; title: string; content: string },
    ];
    expect(id).toBe(row.docId);
    expect(dto.version).toBe(3);
    expect(dto.title).toBe(EXPECTED_TITLE);
    expect(dto.content).toBe(EXPECTED_CONTENT);
    const saved = lastSavedRow(repo);
    expect(saved.contentHash).toBe(EXPECTED_HASH);
    expect(saved.status).toBe("ready");
    expect(saved.docId).toBe(row.docId);
  });

  it("文档已不存在（KB_DOC_NOT_FOUND）：回退为新建文档", async () => {
    const { service, repo, fetcher, kbDocs } = makeHarness();
    const row = makeSource({ docId: "22222222-2222-4222-8222-222222222222" });
    repo.findOne.mockResolvedValue(row);
    fetcher.fetch.mockResolvedValue({
      url: row.url,
      contentType: "text/html",
      bytes: LONG_HTML.length,
      text: LONG_HTML,
    });
    // KbDocService.getById 抛的是 AppError；测试替身用真实 AppError 才能命中
    // service 内部的 isKbDocMissing 判定。
    kbDocs.getById.mockRejectedValue(
      new AppError("KB_DOC_NOT_FOUND", { id: row.docId }),
    );
    kbDocs.create.mockResolvedValue({
      id: "33333333-3333-4333-8333-333333333333",
    });

    const result = await service.resync(OWNER, row.id);

    expect(kbDocs.create).toHaveBeenCalledTimes(1);
    expect(result.docId).toBe("33333333-3333-4333-8333-333333333333");
  });

  it("摄入落库后显式维护分块：按新 docId 调一次 syncChunksForDoc", async () => {
    const { service, repo, fetcher, kbDocs } = makeHarness();
    const row = makeSource();
    repo.findOne.mockResolvedValue(row);
    fetcher.fetch.mockResolvedValue({
      url: row.url,
      contentType: "text/html",
      bytes: LONG_HTML.length,
      text: LONG_HTML,
    });
    kbDocs.create.mockResolvedValue({
      id: "33333333-3333-4333-8333-333333333333",
    });

    const result = await service.resync(OWNER, row.id);

    expect(kbDocs.syncChunksForDoc).toHaveBeenCalledTimes(1);
    expect(kbDocs.syncChunksForDoc).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
    );
    expect(result.docId).toBe("33333333-3333-4333-8333-333333333333");
  });

  /* ───────────────── ⑤ 权限与归属 ───────────────── */

  it("非创建人重同步 / 删除：一律 404（不暴露存在性）", async () => {
    const { service, repo } = makeHarness();
    repo.findOne.mockResolvedValue(null); // findOwned 的 where 含 createdByUserId
    await expectIngestError(
      service.resync(OTHER, "11111111-1111-4111-8111-111111111111"),
      "KB_INGEST_NOT_FOUND",
      404,
    );
    await expectIngestError(
      service.remove(OTHER, "11111111-1111-4111-8111-111111111111"),
      "KB_INGEST_NOT_FOUND",
      404,
    );
    // 隔离谓词确实带上了当前用户
    expect(repo.findOne.mock.calls[0][0].where).toEqual(
      expect.objectContaining({ createdByUserId: String(OTHER_ID) }),
    );
  });

  it("别人已导入同一 URL：返回 403 URL_OWNED_BY_ANOTHER_USER（不交出 docId）", async () => {
    const { service, repo, fetcher } = makeHarness();
    repo.findOne.mockResolvedValue(
      makeSource({ createdByUserId: String(OTHER_ID), docId: "secret-doc" }),
    );
    const err = await expectIngestError(
      service.ingest(OWNER, { url: "https://example.com/doc" }),
      "KB_INGEST_FORBIDDEN",
      403,
    );
    expect(err.params?.detail).toBe("URL_OWNED_BY_ANOTHER_USER");
    expect(fetcher.fetch).not.toHaveBeenCalled();
  });

  it("purgeDoc 非 ADMIN：403，且不删来源、不动文档", async () => {
    const { service, repo, kbDocs } = makeHarness();
    repo.findOne.mockResolvedValue(makeSource());
    await expectIngestError(
      service.remove(OWNER, "11111111-1111-4111-8111-111111111111", {
        purgeDoc: true,
      }),
      "KB_INGEST_FORBIDDEN",
      403,
    );
    expect(repo.delete).not.toHaveBeenCalled();
    expect(kbDocs.archive).not.toHaveBeenCalled();
  });

  it("默认删除只删来源行，文档保留", async () => {
    const { service, repo, kbDocs } = makeHarness();
    const row = makeSource({ docId: "22222222-2222-4222-8222-222222222222" });
    repo.findOne.mockResolvedValue(row);
    await service.remove(OWNER, row.id);
    expect(repo.delete).toHaveBeenCalledWith({
      id: row.id,
      createdByUserId: String(OWNER_ID),
    });
    expect(kbDocs.archive).not.toHaveBeenCalled();
  });

  it("ADMIN + purgeDoc：删来源行并归档文档", async () => {
    const { service, repo, kbDocs } = makeHarness();
    const row = makeSource({ docId: "22222222-2222-4222-8222-222222222222" });
    repo.findOne.mockResolvedValue(row);
    kbDocs.archive.mockResolvedValue({ ...row });
    await service.remove(ADMIN, row.id, { purgeDoc: true });
    expect(repo.delete).toHaveBeenCalledTimes(1);
    expect(kbDocs.archive).toHaveBeenCalledWith(row.docId, ADMIN);
  });

  it("列表按当前用户过滤，并把 status 条件下推进 where", async () => {
    const { service, repo } = makeHarness();
    repo.find.mockResolvedValue([makeSource()]);
    const result = await service.list(OWNER, { status: "failed" });
    expect(repo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { createdByUserId: String(OWNER_ID), status: "failed" },
      }),
    );
    expect(result.items).toHaveLength(1);
  });

  /* ───────────────── 审计 fail-open ───────────────── */

  it("审计抛错不影响导入成功（fail-open）", async () => {
    const audit = {
      log: jest.fn(async () => {
        throw new Error("audit down");
      }),
    } as unknown as AuditService;
    const { service, repo, fetcher, kbDocs } = makeHarness(audit);
    repo.findOne.mockResolvedValue(null);
    fetcher.fetch.mockResolvedValue({
      url: "https://example.com/doc",
      contentType: "text/html",
      bytes: LONG_HTML.length,
      text: LONG_HTML,
    });
    kbDocs.create.mockResolvedValue({
      id: "44444444-4444-4444-8444-444444444444",
    });

    const result = await service.ingest(OWNER, {
      url: "https://example.com/doc",
    });

    expect(result.docId).toBe("44444444-4444-4444-8444-444444444444");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb_ingest.create",
        resource: "kb_source",
      }),
    );
  });
});

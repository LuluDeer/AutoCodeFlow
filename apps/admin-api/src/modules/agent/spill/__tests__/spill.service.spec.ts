/**
 * Wave 21（w21-spill）· AgentSpillService 单测
 * （内存 Repository 替身 + 真临时目录，不连 PG）。
 */
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { AgentSpillArtifact } from "../entities/agent-spill-artifact.entity";
import { AgentSpillService } from "../spill.service";

const SESSION_ID = "12345678-1234-4123-8123-123456789012";
const OTHER_SESSION_ID = "abcdef12-1234-4123-8123-123456789012";

const ALICE: AuthUser = {
  id: 11,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 12,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};
const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

class InMemoryArtifactRepository {
  rows: AgentSpillArtifact[] = [];

  create(input: Partial<AgentSpillArtifact>): AgentSpillArtifact {
    return {
      id: input.id ?? randomUUID(),
      sessionId: input.sessionId ?? "",
      toolCallId: input.toolCallId ?? null,
      toolName: input.toolName ?? null,
      path: input.path ?? "",
      bytes: input.bytes ?? 0,
      sha256: input.sha256 ?? "",
      expiresAt: input.expiresAt ?? null,
      createdAt: input.createdAt ?? new Date("2026-01-01T00:00:00.000Z"),
    } as AgentSpillArtifact;
  }

  async save(row: AgentSpillArtifact): Promise<AgentSpillArtifact> {
    const copy = { ...row };
    const index = this.rows.findIndex((item) => item.id === row.id);
    if (index >= 0) this.rows[index] = copy;
    else this.rows.push(copy);
    return copy;
  }

  async findOne(options: {
    where?: Record<string, unknown>;
  }): Promise<AgentSpillArtifact | null> {
    const where = options?.where ?? {};
    return (
      this.rows.find((row) =>
        Object.entries(where).every(
          ([key, value]) =>
            (row as unknown as Record<string, unknown>)[key] === value,
        ),
      ) ?? null
    );
  }

  async find(): Promise<AgentSpillArtifact[]> {
    // 过滤交给 service 的防御性二次判断（真实 TypeORM 会在 SQL 层按 where 过滤）。
    return this.rows.map((row) => ({ ...row }));
  }

  async delete(
    criteria: string | { id?: string },
  ): Promise<{ affected: number }> {
    const id = typeof criteria === "string" ? criteria : criteria.id;
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => row.id !== id);
    return { affected: before - this.rows.length };
  }
}

function makeSessions(): AgentSessionService {
  const known = new Map<string, { id: string; createdBy: string | null }>([
    [SESSION_ID, { id: SESSION_ID, createdBy: "user:alice" }],
    [OTHER_SESSION_ID, { id: OTHER_SESSION_ID, createdBy: "user:bob" }],
  ]);
  const requireById = jest.fn(async (id: string) => {
    const row = known.get(id);
    if (!row) throw new Error(`session not found: ${id}`);
    return row;
  });
  return { requireById } as unknown as AgentSessionService;
}

describe("AgentSpillService", () => {
  let tmpRoot: string;
  let baseDir: string;
  let repo: InMemoryArtifactRepository;
  let service: AgentSpillService;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "spill-service-test-"));
    baseDir = path.join(tmpRoot, "spill-store");
    repo = new InMemoryArtifactRepository();
    service = new AgentSpillService(
      repo as unknown as Repository<AgentSpillArtifact>,
      makeSessions(),
      { baseDir, maxChars: 10, ttlMs: 60_000 },
    );
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("阈值边界：恰好 8000 字返回 null 且不写文件，8001 字才溢写", async () => {
    const defaultService = new AgentSpillService(
      repo as unknown as Repository<AgentSpillArtifact>,
      makeSessions(),
      { baseDir },
    );
    await expect(
      defaultService.saveText(SESSION_ID, { content: "x".repeat(8000) }, ALICE),
    ).resolves.toBeNull();
    expect(fs.existsSync(baseDir)).toBe(false);

    const saved = await defaultService.saveText(
      SESSION_ID,
      { content: "x".repeat(8001) },
      ALICE,
    );
    expect(saved).not.toBeNull();
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].bytes).toBe(8001);
  });

  it("超阈值：返回 id/locator/bytes/sha256/retrievalHint，全文落盘 0600、目录 0700", async () => {
    const content = "工具结果内容".repeat(20); // 120 字符 / 360 字节
    const fixedNow = new Date("2026-01-01T00:00:00.000Z");
    const clocked = new AgentSpillService(
      repo as unknown as Repository<AgentSpillArtifact>,
      makeSessions(),
      {
        baseDir,
        maxChars: 10,
        ttlMs: 7 * 24 * 60 * 60 * 1000,
        now: () => fixedNow,
      },
    );

    const saved = await clocked.saveText(
      SESSION_ID,
      { toolCallId: "call-1", toolName: "web_fetch", content },
      ALICE,
    );

    expect(saved).not.toBeNull();
    expect(saved!.locator).toBe(`[SPILL:${saved!.id}]`);
    expect(saved!.bytes).toBe(Buffer.byteLength(content, "utf8"));
    expect(saved!.sha256).toBe(
      createHash("sha256").update(content, "utf8").digest("hex"),
    );
    expect(saved!.retrievalHint).toContain("read_spill");

    const row = repo.rows[0];
    expect(row.sessionId).toBe(SESSION_ID);
    expect(row.toolCallId).toBe("call-1");
    expect(row.toolName).toBe("web_fetch");
    expect(row.bytes).toBe(saved!.bytes);
    expect(row.sha256).toBe(saved!.sha256);
    expect(row.expiresAt?.getTime()).toBe(
      fixedNow.getTime() + 7 * 24 * 60 * 60 * 1000,
    );
    expect(path.isAbsolute(row.path)).toBe(true);
    expect(path.basename(row.path)).toBe(`${saved!.id}.txt`);
    expect(await fsp.readFile(row.path, "utf8")).toBe(content);

    const fileStat = await fsp.stat(row.path);
    expect(fileStat.mode & 0o777).toBe(0o600);
    const dirStat = await fsp.stat(baseDir);
    expect(dirStat.mode & 0o777).toBe(0o700);
  });

  it("readByLocator 分页、grep 与 total/nextOffset", async () => {
    const content = "alpha\nneedle one\nbeta\nneedle two\nend";
    const saved = await service.saveText(SESSION_ID, { content }, ALICE);
    expect(saved).not.toBeNull();

    const first = await service.readByLocator(
      saved!.locator,
      { offset: 0, limit: 5 },
      ALICE,
    );
    expect(first.text).toBe("alpha");
    expect(first.nextOffset).toBe(5);
    expect(first.total).toBe(content.length);

    const rest = await service.readByLocator(
      saved!.locator,
      { offset: 5, limit: 1000 },
      ALICE,
    );
    expect(rest.text).toBe(content.slice(5));
    expect(rest.nextOffset).toBeNull();

    const hit = await service.readByLocator(
      saved!.locator,
      { grep: "needle" },
      ALICE,
    );
    expect(hit.text).toBe("needle one\nneedle two");
    expect(hit.matchLines).toEqual([2, 4]);
  });

  it("越权与不可伪造 id 同形 SPILL_NOT_FOUND，不泄露其它会话", async () => {
    const saved = await service.saveText(
      SESSION_ID,
      { content: "a".repeat(20) },
      ALICE,
    );
    expect(saved).not.toBeNull();

    const denied = (await service
      .readByLocator(saved!.locator, {}, BOB)
      .catch((error: unknown) => error)) as {
      errorCode?: string;
      message?: string;
    };
    const missing = (await service
      .readByLocator(`[SPILL:${randomUUID()}]`, {}, ALICE)
      .catch((error: unknown) => error)) as {
      errorCode?: string;
      message?: string;
    };
    expect(denied.errorCode).toBe("SPILL_NOT_FOUND");
    expect(missing.errorCode).toBe("SPILL_NOT_FOUND");
    expect(denied.message).toBe(missing.message);

    // ADMIN 可读任意会话。
    await expect(
      service.readByLocator(saved!.locator, { limit: 20 }, ADMIN),
    ).resolves.toMatchObject({ text: "a".repeat(20) });

    // 伪造的 locator（非 UUID 形状）直接 400，且不查表。
    await expect(
      service.readByLocator("[SPILL:not-a-uuid]", {}, ALICE),
    ).rejects.toMatchObject({ errorCode: "SPILL_INVALID_LOCATOR" });
  });

  it("过期记录读不到；sweepExpired 删文件 + DB 行并返回 count", async () => {
    let nowMs = Date.parse("2026-01-01T00:00:00.000Z");
    const clockService = new AgentSpillService(
      repo as unknown as Repository<AgentSpillArtifact>,
      makeSessions(),
      {
        baseDir,
        maxChars: 10,
        ttlMs: 60_000,
        now: () => new Date(nowMs),
      },
    );
    const expired = await clockService.saveText(
      SESSION_ID,
      { content: "过期内容".repeat(10) },
      ALICE,
    );
    expect(expired).not.toBeNull();
    const expiredPath = repo.rows[0].path;

    nowMs += 120_000;
    const live = await clockService.saveText(
      SESSION_ID,
      { content: "存活内容".repeat(10) },
      ALICE,
    );
    expect(live).not.toBeNull();
    expect(repo.rows).toHaveLength(2);

    await expect(
      clockService.readByLocator(expired!.locator, {}, ALICE),
    ).rejects.toMatchObject({ errorCode: "SPILL_NOT_FOUND" });
    expect(
      (await clockService.readByLocator(live!.locator, { limit: 1000 }, ALICE))
        .text,
    ).toContain("存活内容");

    expect(await clockService.sweepExpired(new Date(nowMs))).toBe(1);
    expect(fs.existsSync(expiredPath)).toBe(false);
    expect(repo.rows.map((row) => row.id)).toEqual([live!.id]);

    expect(await clockService.sweepExpired(new Date(nowMs))).toBe(0);
  });

  it("sweepExpired 对文件已缺失的过期记录仍删行；未过期的不动", async () => {
    const saved = await service.saveText(
      SESSION_ID,
      { content: "b".repeat(20) },
      ALICE,
    );
    const row = repo.rows[0];
    await fsp.rm(row.path, { force: true });
    expect(await service.sweepExpired(new Date(Date.now() + 120_000))).toBe(1);
    expect(repo.rows).toHaveLength(0);
    expect(saved).not.toBeNull();
  });

  it("deleteById 需归属；本人可删并清理文件", async () => {
    const saved = await service.saveText(
      SESSION_ID,
      { content: "c".repeat(20) },
      ALICE,
    );
    await expect(service.deleteById(saved!.id, BOB)).rejects.toMatchObject({
      errorCode: "SPILL_NOT_FOUND",
    });
    await expect(service.deleteById(saved!.id, ALICE)).resolves.toBe(true);
    expect(repo.rows).toHaveLength(0);
    expect(
      fs.existsSync(
        repo.rows[0]?.path ?? path.join(baseDir, `${saved!.id}.txt`),
      ),
    ).toBe(false);
  });

  it("maybeSpillToolOutput：未超阈值原样内联，超阈值自动落盘落库并返回首尾预览 + [SPILL:<id>]", async () => {
    const shortRes = await service.maybeSpillToolOutput(
      SESSION_ID,
      "step-1",
      "call-short",
      "get_execution_logs",
      "short output",
      4096,
    );
    expect(shortRes.spilled).toBe(false);
    expect(shortRes.truncated).toBe(false);
    expect(shortRes.content).toBe("short output");
    expect(shortRes.locator).toBeNull();
    expect(repo.rows).toHaveLength(0);

    const longText = `HEADER-START\n${"middle line content\n".repeat(300)}FOOTER-END-ERROR-500`;
    const spilledRes = await service.maybeSpillToolOutput(
      SESSION_ID,
      "step-2",
      "call-long",
      "get_execution_logs",
      longText,
      4096,
    );
    expect(spilledRes.spilled).toBe(true);
    expect(spilledRes.truncated).toBe(true);
    expect(spilledRes.spillId).toBeTruthy();
    expect(spilledRes.locator).toBe(`[SPILL:${spilledRes.spillId}]`);
    expect(spilledRes.content).toContain("HEADER-START");
    expect(spilledRes.content).toContain("FOOTER-END-ERROR-500");
    expect(spilledRes.content).toContain(spilledRes.locator!);
    expect(spilledRes.content).toContain("read_spill");
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].toolCallId).toBe("call-long");
    expect(repo.rows[0].toolName).toBe("get_execution_logs");

    // 本会话可通过 readForSession 完整回读；跨会话同形 SPILL_NOT_FOUND
    const full = await service.readForSession(SESSION_ID, spilledRes.locator!, {
      offset: 0,
      limit: 20_000,
    });
    expect(full.text).toBe(longText);
    await expect(
      service.readForSession(OTHER_SESSION_ID, spilledRes.locator!),
    ).rejects.toMatchObject({ errorCode: "SPILL_NOT_FOUND" });
  });

  it("maybeSpillToolOutput：落库失败时 fail-open 回落首尾裁剪且不抛错", async () => {
    const brokenRepo = new InMemoryArtifactRepository();
    brokenRepo.save = async () => {
      throw new Error("PG connection refused");
    };
    const brokenService = new AgentSpillService(
      brokenRepo as unknown as Repository<AgentSpillArtifact>,
      makeSessions(),
      { baseDir, maxChars: 10, ttlMs: 60_000 },
    );

    const longText = `HEAD-MARK ${"x".repeat(5000)} TAIL-MARK`;
    const res = await brokenService.maybeSpillToolOutput(
      SESSION_ID,
      "step-3",
      "call-fail",
      "get_execution_logs",
      longText,
      4096,
    );
    expect(res.spilled).toBe(false);
    expect(res.truncated).toBe(true);
    expect(res.spillId).toBeNull();
    expect(res.locator).toBeNull();
    expect(res.content).toContain("HEAD-MARK");
    expect(res.content).toContain("TAIL-MARK");
    expect(res.content.length).toBeLessThanOrEqual(2000);
  });

  it("saveText 纵深防御脱敏（BUG-BE-02）：明文密钥/Bearer Token/DSN 密码/私钥块绝不落盘，纯数字 tokens 计数保留", async () => {
    const bearerSecret = "tok_live_9876543210abcdef";
    const openAiSecret = "sk-live-secretKeyValue123456";
    const envSecret = "super_secret_autoflow_value_99";
    const dbPassword = "db_prod_password_42";
    const pemBody = "MIIEowIBAAKCAQEAnFakePrivateKeyMaterialLine1234567890";
    const raw = [
      `Authorization: Bearer ${bearerSecret}`,
      `api_key=${openAiSecret}`,
      `AUTOFLOW_TOKEN=${envSecret}`,
      `dsn=postgres://app:${dbPassword}@db.internal:5432/prod`,
      `-----BEGIN RSA PRIVATE KEY-----\n${pemBody}\n-----END RSA PRIVATE KEY-----`,
      `"total_tokens": 512`,
    ].join("\n");

    const saved = await service.saveText(
      SESSION_ID,
      { toolCallId: "call-sec", toolName: "get_execution_logs", content: raw },
      ALICE,
    );
    expect(saved).not.toBeNull();

    const onDisk = await fsp.readFile(repo.rows[0].path, "utf8");
    expect(onDisk).not.toContain(bearerSecret);
    expect(onDisk).not.toContain(openAiSecret);
    expect(onDisk).not.toContain(envSecret);
    expect(onDisk).not.toContain(dbPassword);
    expect(onDisk).not.toContain(pemBody);
    expect(onDisk).toContain("[REDACTED");
    expect(onDisk).toContain('"total_tokens": 512');

    // bytes 与 sha256 必须与实际落盘的脱敏文件严格一致
    expect(saved!.bytes).toBe(Buffer.byteLength(onDisk, "utf8"));
    expect(saved!.sha256).toBe(
      createHash("sha256").update(onDisk, "utf8").digest("hex"),
    );

    const readBack = await service.readByLocator(
      saved!.locator,
      { offset: 0, limit: 20_000 },
      ALICE,
    );
    expect(readBack.text).toBe(onDisk);
  });

  it("maybeSpillToolOutput 纵深防御脱敏（BUG-BE-02）：直调时磁盘文件与返回预览均不含明文密钥", async () => {
    const bearerSecret = "my_secret_bearer_token_xyz_12345";
    const longWithSecret =
      `HEADER Authorization: Bearer ${bearerSecret}\n` +
      `${"normal log line content\n".repeat(250)}` +
      `TAIL AUTOFLOW_SECRET=top_secret_tail_val`;

    const res = await service.maybeSpillToolOutput(
      SESSION_ID,
      "step-sec",
      "call-sec-2",
      "get_execution_logs",
      longWithSecret,
      4096,
    );
    expect(res.spilled).toBe(true);
    expect(res.content).not.toContain(bearerSecret);
    expect(res.content).not.toContain("top_secret_tail_val");

    const onDisk = await fsp.readFile(repo.rows[0].path, "utf8");
    expect(onDisk).not.toContain(bearerSecret);
    expect(onDisk).not.toContain("top_secret_tail_val");
    expect(onDisk).toContain("HEADER");
    expect(onDisk).toContain("TAIL");
  });
});

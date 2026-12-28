import { createHash } from "node:crypto";
import { AuditController } from "../audit.controller";
import { AuditService } from "../audit.service";
import { AuditChainService } from "../audit-chain.service";
import {
  canonicalSerialize,
  computeAuditRowHash,
  computeCsvSha256,
  inspectExportedAuditCsv,
} from "../audit-hash-chain.util";
import type { AuditLog } from "../entities/audit-log.entity";

function makeChainedRows(
  specs: Array<Partial<AuditLog> & { id: number; action: string }>,
  initialPrevHash: string | null = null,
): AuditLog[] {
  let prev = initialPrevHash;
  return specs.map((spec) => {
    const result = spec.result ?? "success";
    const rowHash =
      "rowHash" in spec
        ? (spec.rowHash as string | null)
        : computeAuditRowHash(prev, {
            userId: spec.userId ?? null,
            username: spec.username ?? null,
            action: spec.action,
            resource: spec.resource ?? null,
            resourceId: spec.resourceId ?? null,
            detail: spec.detail ?? null,
            ip: spec.ip ?? null,
            result,
          });
    const row = {
      id: spec.id,
      userId: spec.userId ?? null,
      username: spec.username ?? null,
      action: spec.action,
      resource: spec.resource ?? null,
      resourceId: spec.resourceId ?? null,
      detail: spec.detail ?? null,
      ip: spec.ip ?? null,
      result,
      prevHash: "prevHash" in spec ? (spec.prevHash as string | null) : prev,
      rowHash,
      createdAt:
        spec.createdAt ?? new Date(`2026-12-26T00:00:0${spec.id % 10}.000Z`),
    } as AuditLog;
    if (rowHash) prev = rowHash;
    return row;
  });
}

function makeChainRepo(allRows: AuditLog[]) {
  const sorted = [...allRows].sort((a, b) => a.id - b.id);
  return {
    createQueryBuilder: jest.fn(() => {
      let whereClause = "";
      let params: Record<string, unknown> = {};
      let takeLimit = Infinity;
      let orderDir: "ASC" | "DESC" = "ASC";
      const qb: any = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn((clause: string, p?: Record<string, unknown>) => {
          whereClause = clause;
          if (p) params = { ...params, ...p };
          return qb;
        }),
        orderBy: jest.fn((_col: string, dir: "ASC" | "DESC") => {
          orderDir = dir;
          return qb;
        }),
        limit: jest.fn((n: number) => {
          takeLimit = n;
          return qb;
        }),
        getOne: jest.fn(async () => {
          const rows = filterRows();
          return rows[0] ?? null;
        }),
        getMany: jest.fn(async () => filterRows().slice(0, takeLimit)),
        getRawOne: jest.fn(async () => {
          const row = filterRows()[0];
          return row ? { rowHash: row.rowHash } : null;
        }),
      };

      const filterRows = () => {
        let list = [...sorted];
        if (whereClause.includes("rowHash IS NOT NULL")) {
          list = list.filter(
            (r) => r.rowHash !== null && r.rowHash !== undefined,
          );
        }
        if (whereClause.includes("log.id < :earliestId")) {
          const bound = Number(params.earliestId);
          list = list.filter((r) => r.id < bound);
        }
        if (whereClause.includes("log.id > :lastSeenId")) {
          const bound = Number(params.lastSeenId);
          list = list.filter((r) => r.id > bound);
        }
        if (orderDir === "DESC") list.reverse();
        return list;
      };

      return qb;
    }),
  };
}

describe("W41-E (E-1): audit-hash-chain", () => {
  describe("canonicalSerialize & computeAuditRowHash", () => {
    it("is deterministic regardless of nested object key order and strips undefined", () => {
      const a = computeAuditRowHash("abc", {
        userId: 1,
        username: "admin",
        action: "task.create",
        resource: "task",
        resourceId: "t-1",
        detail: { b: 2, a: { y: true, x: "hi", ignored: undefined } },
        ip: "127.0.0.1",
        result: "success",
      });
      const b = computeAuditRowHash("abc", {
        userId: 1,
        username: "admin",
        action: "task.create",
        resource: "task",
        resourceId: "t-1",
        detail: { a: { x: "hi", y: true }, b: 2 },
        ip: "127.0.0.1",
        result: "success",
      });
      expect(a).toBe(b);
      expect(a).toMatch(/^[0-9a-f]{64}$/);
      expect(
        canonicalSerialize({ z: 1, a: undefined, b: [1, undefined] }),
      ).toBe('{"b":[1,null],"z":1}');
    });

    it("changes when prevHash or any payload field changes", () => {
      const base = computeAuditRowHash(null, {
        action: "auth.login",
        username: "alice",
        result: "success",
      });
      const diffPrev = computeAuditRowHash("0".repeat(64), {
        action: "auth.login",
        username: "alice",
        result: "success",
      });
      const diffAction = computeAuditRowHash(null, {
        action: "auth.logout",
        username: "alice",
        result: "success",
      });
      expect(base).not.toBe(diffPrev);
      expect(base).not.toBe(diffAction);
    });
  });

  describe("AuditService.log hash chaining (fail-open)", () => {
    it("chains prevHash from latest chained row and persists computed rowHash", async () => {
      const existing = makeChainedRows([
        { id: 1, action: "auth.login", username: "u1" },
      ]);
      const saved: AuditLog[] = [];
      const chainRepo = makeChainRepo(existing);
      const repo = {
        ...chainRepo,
        create: jest.fn((d: any) => d),
        save: jest.fn(async (e: any) => {
          saved.push(e);
          return e;
        }),
      };
      const service = new AuditService(repo as any, {} as any);

      await service.log({
        action: "task.create",
        username: "u1",
        resource: "task",
      });

      expect(saved).toHaveLength(1);
      expect(saved[0].prevHash).toBe(existing[0].rowHash);
      expect(saved[0].rowHash).toBe(
        computeAuditRowHash(existing[0].rowHash, {
          action: "task.create",
          username: "u1",
          resource: "task",
          result: "success",
        }),
      );
    });

    it("fails open with prevHash=null when latest rowHash lookup throws", async () => {
      const saved: AuditLog[] = [];
      const repo = {
        createQueryBuilder: jest.fn(() => {
          throw new Error("temporary db read failure");
        }),
        create: jest.fn((d: any) => d),
        save: jest.fn(async (e: any) => {
          saved.push(e);
          return e;
        }),
      };
      const service = new AuditService(repo as any, {} as any);

      await service.log({ action: "auth.login", username: "u2" });

      expect(saved).toHaveLength(1);
      expect(saved[0].prevHash).toBeNull();
      expect(saved[0].rowHash).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe("AuditChainService.verifyChain", () => {
    it("returns ok=true and checkedCount=0 when only legacy rows exist", async () => {
      const legacy: AuditLog[] = [
        {
          id: 1,
          action: "legacy.op",
          result: "success",
          prevHash: null,
          rowHash: null,
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        } as AuditLog,
      ];
      const svc = new AuditChainService(makeChainRepo(legacy) as any);

      await expect(svc.verifyChain()).resolves.toEqual({
        ok: true,
        checkedCount: 0,
        chainStartAt: null,
        brokenRowId: null,
        reason: null,
      });
    });

    it("skips legacy rows and verifies valid chain from chainStartAt in id ASC order", async () => {
      const legacy = {
        id: 1,
        action: "legacy.op",
        result: "success",
        prevHash: null,
        rowHash: null,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      } as AuditLog;
      const startAt = new Date("2026-12-26T08:00:00.000Z");
      const chained = makeChainedRows([
        { id: 2, action: "auth.login", username: "a", createdAt: startAt },
        { id: 3, action: "task.create", username: "a", detail: { k: 1 } },
        { id: 4, action: "task.delete", username: "b", result: "failure" },
      ]);
      const svc = new AuditChainService(
        makeChainRepo([legacy, ...chained]) as any,
      );

      await expect(svc.verifyChain()).resolves.toEqual({
        ok: true,
        checkedCount: 3,
        chainStartAt: startAt.toISOString(),
        brokenRowId: null,
        reason: null,
      });
    });

    it("detects payload tampering with row_hash_mismatch", async () => {
      const chained = makeChainedRows([
        { id: 1, action: "auth.login", username: "admin" },
        { id: 2, action: "user.delete", username: "admin", resourceId: "u-9" },
        { id: 3, action: "auth.logout", username: "admin" },
      ]);
      // Tamper row 2 in-place without updating its rowHash
      chained[1].action = "user.view";

      const svc = new AuditChainService(makeChainRepo(chained) as any);
      const res = await svc.verifyChain();
      expect(res.ok).toBe(false);
      expect(res.brokenRowId).toBe(2);
      expect(res.reason).toBe("row_hash_mismatch");
      expect(res.checkedCount).toBe(1);
    });

    it("detects deleted middle row with prev_hash_mismatch", async () => {
      const chained = makeChainedRows([
        { id: 1, action: "a.1" },
        { id: 2, action: "a.2" },
        { id: 3, action: "a.3" },
      ]);
      // Remove middle row 2
      const svc = new AuditChainService(
        makeChainRepo([chained[0], chained[2]]) as any,
      );
      const res = await svc.verifyChain();
      expect(res.ok).toBe(false);
      expect(res.brokenRowId).toBe(3);
      expect(res.reason).toBe("prev_hash_mismatch");
      expect(res.checkedCount).toBe(1);
    });

    it("detects missing_row_hash hole after chain start", async () => {
      const chained = makeChainedRows([
        { id: 1, action: "a.1" },
        { id: 2, action: "a.2", rowHash: null },
      ]);
      const svc = new AuditChainService(makeChainRepo(chained) as any);
      const res = await svc.verifyChain();
      expect(res.ok).toBe(false);
      expect(res.brokenRowId).toBe(2);
      expect(res.reason).toBe("missing_row_hash");
    });

    it("accepts retention-pruned anchor row when no prior surviving row exists", async () => {
      const prunedPrev = "a".repeat(64);
      const chained = makeChainedRows(
        [
          { id: 101, action: "a.101" },
          { id: 102, action: "a.102" },
        ],
        prunedPrev,
      );
      const svc = new AuditChainService(makeChainRepo(chained) as any);
      const res = await svc.verifyChain();
      expect(res.ok).toBe(true);
      expect(res.checkedCount).toBe(2);
    });
  });

  describe("AuditController verifiable export & verify-chain endpoint", () => {
    it("sets X-Audit-Digest, X-Audit-Truncated, and X-Audit-Total-Count headers", async () => {
      const csv =
        "id,userId,username,action,resource,resourceId,result,ip,createdAt\n" +
        "1,1,admin,auth.login,,,success,127.0.0.1,2026-12-26T00:00:00.000Z\n" +
        "# truncated at 10000 rows";
      const svc = { exportCsv: jest.fn().mockResolvedValue(csv) };
      const chainSvc = {
        countForExport: jest.fn().mockResolvedValue(12345),
        verifyChain: jest.fn().mockResolvedValue({
          ok: true,
          checkedCount: 5,
          chainStartAt: "2026-12-26T00:00:00.000Z",
          brokenRowId: null,
          reason: null,
        }),
      };
      const controller = new AuditController(svc as any, chainSvc as any);
      const res = { setHeader: jest.fn(), send: jest.fn() } as any;

      await controller.exportCsv({ action: "auth.login" } as any, res);

      const expectedDigest = createHash("sha256")
        .update(csv, "utf8")
        .digest("hex");
      expect(computeCsvSha256(csv)).toBe(expectedDigest);
      expect(inspectExportedAuditCsv(csv)).toEqual({
        exportedRows: 1,
        hasTruncatedMarker: true,
      });
      expect(res.setHeader).toHaveBeenCalledWith(
        "X-Audit-Digest",
        `sha256=${expectedDigest}`,
      );
      expect(res.setHeader).toHaveBeenCalledWith("X-Audit-Truncated", "true");
      expect(res.setHeader).toHaveBeenCalledWith(
        "X-Audit-Total-Count",
        "12345",
      );
      expect(res.send).toHaveBeenCalledWith(csv);

      const verifyRes = await controller.verifyChain({ limit: 500 });
      expect(chainSvc.verifyChain).toHaveBeenCalledWith(500);
      expect(verifyRes.ok).toBe(true);
    });
  });
});

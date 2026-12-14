import { normalizeAclScope } from "../acl-scope.util";
import {
  normalizeDedupeKey,
  normalizeJsonObject,
  normalizePageParams,
  normalizePolicyVersion,
  parseOptionalDate,
  slaExpired,
} from "../object-params.util";

/** 纯函数：ACL 形状、去重键、分页钳制、时间解析。 */
describe("objects 纯函数", () => {
  describe("normalizeAclScope", () => {
    it("缺省/null → {}", () => {
      expect(normalizeAclScope(undefined)).toEqual({});
      expect(normalizeAclScope(null)).toEqual({});
    });

    it("接受 users/roles 并去重、trim", () => {
      expect(
        normalizeAclScope({
          users: [7, 7, 9],
          roles: [" admin ", "admin", "viewer"],
        }),
      ).toEqual({ users: [7, 9], roles: ["admin", "viewer"] });
    });

    it("拒绝数组/未知键/非法元素", () => {
      for (const bad of [
        [],
        { users: "7" },
        { users: [0] },
        { users: [1.5] },
        { roles: [""] },
        { roles: [1] },
        { dept: ["x"] },
      ]) {
        expect(() => normalizeAclScope(bad)).toThrow(/aclScope/);
      }
    });
  });

  describe("normalizeDedupeKey", () => {
    it("trim；空串/null 视同未传", () => {
      expect(normalizeDedupeKey(" order:42 ")).toBe("order:42");
      expect(normalizeDedupeKey("   ")).toBeNull();
      expect(normalizeDedupeKey(null)).toBeNull();
      expect(normalizeDedupeKey(undefined)).toBeNull();
    });

    it("超过 255 字符 → 400 VALIDATION_FAILED", () => {
      expect(() => normalizeDedupeKey("x".repeat(256))).toThrow(
        /dedupeKey 不能超过 255/,
      );
    });
  });

  describe("normalizePageParams", () => {
    it("clamp 到 [1,10000] / [1,100]，非有限数回落默认", () => {
      expect(normalizePageParams(0, 0)).toEqual({ page: 1, pageSize: 1 });
      expect(normalizePageParams(-3, 999)).toEqual({ page: 1, pageSize: 100 });
      expect(normalizePageParams(NaN, NaN)).toEqual({ page: 1, pageSize: 20 });
      expect(normalizePageParams(3.9, 5.9)).toEqual({ page: 3, pageSize: 5 });
      expect(normalizePageParams(20000, 101)).toEqual({
        page: 10000,
        pageSize: 100,
      });
    });
  });

  describe("parseOptionalDate / slaExpired", () => {
    it("接受 Date 与 ISO；空值 null；非法值 400", () => {
      expect(parseOptionalDate(null, "dueAt")).toBeNull();
      expect(parseOptionalDate("", "dueAt")).toBeNull();
      expect(
        parseOptionalDate("2026-12-14T00:00:00.000Z", "dueAt")?.toISOString(),
      ).toBe("2026-12-14T00:00:00.000Z");
      expect(() => parseOptionalDate("not-a-date", "dueAt")).toThrow(
        /dueAt 不是合法时间/,
      );
    });

    it("SLA 过期只由服务端时钟判定（等于 now 也算过期）", () => {
      const now = new Date("2026-12-14T00:00:00Z");
      expect(slaExpired(new Date("2026-12-13T23:59:59Z"), now)).toBe(true);
      expect(slaExpired(now, now)).toBe(true);
      expect(slaExpired(new Date("2026-12-14T00:00:01Z"), now)).toBe(false);
      expect(slaExpired(null, now)).toBe(false);
    });
  });

  describe("normalizeJsonObject / normalizePolicyVersion", () => {
    it("acceptanceCriteria 只接受 JSON object", () => {
      expect(normalizeJsonObject(undefined, "acceptanceCriteria")).toEqual({});
      expect(normalizeJsonObject({ ok: true }, "acceptanceCriteria")).toEqual({
        ok: true,
      });
      expect(() => normalizeJsonObject([], "acceptanceCriteria")).toThrow(
        /必须是 JSON object/,
      );
      expect(() => normalizeJsonObject("x", "acceptanceCriteria")).toThrow(
        /必须是 JSON object/,
      );
    });

    it("policyVersion 空白 → null，超 64 字符 → 400", () => {
      expect(normalizePolicyVersion("  ")).toBeNull();
      expect(normalizePolicyVersion("v1")).toBe("v1");
      expect(() => normalizePolicyVersion("v".repeat(65))).toThrow(
        /不能超过 64/,
      );
    });
  });
});

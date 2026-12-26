/* ALLOW: 护栏服务回归用例集中在同一夹具 spec（Wave 39–43 增量），拆分需先抽共享夹具，属独立测试重构。 */
import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { GuardrailsService } from "../guardrails.service";
import {
  DEFAULT_REDACTION,
  MAX_STRUCTURED_DEPTH,
  MAX_STRUCTURED_KEYS,
  STRUCTURED_TRUNCATED_MARKER,
} from "../constants";
import type { GuardrailPolicy } from "../entities/guardrail-policy.entity";
import type { GuardrailHit } from "../entities/guardrail-hit.entity";

/**
 * W7-3 内容安全护栏服务单测（假仓储 + 假审计，未接真实 PG / Nest）。
 *
 * 覆盖：
 *  (a) 策略 CRUD / 默认值 / 名称唯一 / 内置策略保护 / 审计 fail-open；
 *  (b) 规则校验（空数组、非法类型、缺 pattern、超长、非法正则）；
 *  (c) block / redact / flag / allow 评估结论与优先级顺序；
 *  (d) 方向过滤（input / output / both）；
 *  (e) 内置 PII（邮箱/手机/身份证/银行卡）与密钥（sk-/acf_/Bearer/PEM）规则；
 *  (f) 命中 excerpt 脱敏且 ≤500 字符，不泄漏原文敏感片段；
 *  (g) 命中记录持久化（persist 开关、userId、source、方向）与分页过滤；
 *  (h) 评估文本长度上限截断；
 *  (i) W9-2 `evaluateStructured` 结构化容器 fail-closed 脱敏。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const P3 = "33333333-3333-4333-8333-333333333333";
const BASE_TIME = new Date("2026-12-24T10:00:00Z");

function seedPolicy(overrides: Partial<GuardrailPolicy> = {}): GuardrailPolicy {
  return {
    id: P1,
    name: "默认策略",
    description: null,
    direction: "both",
    action: "block",
    enabled: true,
    builtin: false,
    rules: [{ type: "keyword", pattern: "secret", caseSensitive: false }],
    priority: 0,
    createdByUserId: String(ADMIN.id),
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
    ...overrides,
  };
}

function seedHit(overrides: Partial<GuardrailHit> = {}): GuardrailHit {
  return {
    id: "hit-0",
    policyId: P1,
    policyName: "默认策略",
    direction: "input",
    action: "block",
    ruleLabel: "keyword",
    excerpt: "…[REDACTED]…",
    userId: String(ALICE.id),
    source: "evaluate",
    createdAt: BASE_TIME,
    ...overrides,
  };
}

function matchesWhere<T extends Record<string, unknown>>(
  row: T,
  where: Record<string, unknown> | undefined,
): boolean {
  if (!where) return true;
  for (const [key, condition] of Object.entries(where)) {
    if (condition === undefined) continue;
    const actual = row[key];
    if (condition && typeof condition === "object") {
      const op = condition as {
        _type?: string;
        _value?: unknown;
        type?: string;
        value?: unknown;
      };
      const type = op._type ?? op.type;
      const value = op._value ?? op.value;
      if (type === "between" && Array.isArray(value)) {
        const [from, to] = value as [Date, Date];
        if (!(actual instanceof Date) || actual < from || actual > to) {
          return false;
        }
        continue;
      }
      if (type === "moreThanOrEqual" && value instanceof Date) {
        if (!(actual instanceof Date) || actual < value) return false;
        continue;
      }
      if (type === "lessThanOrEqual" && value instanceof Date) {
        if (!(actual instanceof Date) || actual > value) return false;
        continue;
      }
      return true;
    }
    if (actual !== condition) return false;
  }
  return true;
}

function makePolicyRepo(seed: GuardrailPolicy[]) {
  const rows = seed.map((row) => ({
    ...row,
    rules: [...(row.rules ?? [])],
  }));
  let seq = 0;
  return {
    rows,
    create: jest.fn((input: Partial<GuardrailPolicy>) => ({ ...input })),
    findOne: jest.fn(
      async ({ where }: { where: { id?: string; name?: string } }) =>
        rows.find((row) => matchesWhere(row as never, where)) ?? null,
    ),
    find: jest.fn(
      async (options?: {
        where?: { enabled?: boolean };
        order?: Record<string, string>;
      }): Promise<GuardrailPolicy[]> =>
        rows
          .filter((row) => matchesWhere(row as never, options?.where as never))
          .map((row) => ({ ...row })),
    ),
    save: jest.fn(async (row: GuardrailPolicy) => {
      if (!row.id) row.id = `policy-${++seq}`;
      if (!row.createdAt) row.createdAt = BASE_TIME;
      if (!row.updatedAt) row.updatedAt = row.createdAt;
      const index = rows.findIndex((r) => r.id === row.id);
      if (index >= 0) rows[index] = row;
      else rows.push(row);
      return row;
    }),
    delete: jest.fn(async (where: { id: string }) => {
      const index = rows.findIndex((row) => row.id === where.id);
      if (index >= 0) rows.splice(index, 1);
      return { affected: index >= 0 ? 1 : 0 };
    }),
  };
}

function makeHitRepo(seed: GuardrailHit[] = []) {
  const rows = seed.map((row) => ({ ...row }));
  let seq = 0;
  return {
    rows,
    create: jest.fn(
      (input: Partial<GuardrailHit>): GuardrailHit =>
        ({ ...input }) as GuardrailHit,
    ),
    save: jest.fn(async (input: GuardrailHit | GuardrailHit[]) => {
      const list = Array.isArray(input) ? input : [input];
      const saved = list.map((row) => {
        const next = { ...row };
        if (!next.id) next.id = `hit-${++seq}`;
        if (!next.createdAt) next.createdAt = BASE_TIME;
        rows.push(next);
        return next;
      });
      return Array.isArray(input) ? saved : saved[0];
    }),
    findAndCount: jest.fn(
      async (options?: {
        where?: Record<string, unknown>;
        order?: Record<string, string>;
        skip?: number;
        take?: number;
      }): Promise<readonly [GuardrailHit[], number]> => {
        const filtered = rows
          .filter((row) => matchesWhere(row as never, options?.where))
          .sort((a: GuardrailHit, b: GuardrailHit): number => {
            const diff =
              new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
            if (diff !== 0) return diff;
            return b.id.localeCompare(a.id);
          });
        const skip = options?.skip ?? 0;
        const take = options?.take ?? filtered.length;
        return [filtered.slice(skip, skip + take), filtered.length] as const;
      },
    ),
  };
}

function makeService(
  seed: GuardrailPolicy[] = [],
  hitsSeed: GuardrailHit[] = [],
  auditOverride?: { log: jest.Mock },
) {
  const policyRepo = makePolicyRepo(seed);
  const hitRepo = makeHitRepo(hitsSeed);
  const audit = auditOverride ?? {
    log: jest.fn(async (): Promise<void> => undefined),
  };
  const service = new GuardrailsService(
    policyRepo as never,
    hitRepo as never,
    audit as never,
  );
  return { service, policyRepo, hitRepo, audit };
}

async function expectGuardrailError(
  promise: Promise<unknown>,
  errorCode: string,
  status: number,
): Promise<void> {
  const err = (await promise.then(
    (): null => null,
    (value: unknown): unknown => value,
  )) as { errorCode?: string; getStatus?: () => number } | null;
  expect(err?.errorCode).toBe(errorCode);
  expect(err?.getStatus?.()).toBe(status);
}

describe("GuardrailsService", () => {
  describe("策略 CRUD 与校验", () => {
    it("创建策略：补齐默认值、归一化规则并写审计", async () => {
      const { service, policyRepo, audit } = makeService();

      const view = await service.createPolicy(ADMIN, {
        name: "  密钥拦截  ",
        rules: [{ type: "keyword", pattern: "secret" }],
      });

      expect(view.name).toBe("密钥拦截");
      expect(view.direction).toBe("both");
      expect(view.action).toBe("block");
      expect(view.enabled).toBe(true);
      expect(view.builtin).toBe(false);
      expect(view.priority).toBe(0);
      expect(view.createdByUserId).toBe(String(ADMIN.id));
      expect(view.rules).toEqual([
        { type: "keyword", pattern: "secret", caseSensitive: false },
      ]);
      expect(policyRepo.rows).toHaveLength(1);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "guardrail_policy.create",
          resource: "guardrail_policy",
          resourceId: view.id,
          userId: ADMIN.id,
        }),
      );
    });

    it("名称重复返回 409 GUARDRAIL_DUPLICATE_NAME", async () => {
      const { service, policyRepo } = makeService([
        seedPolicy({ name: "重复名" }),
      ]);

      await expectGuardrailError(
        service.createPolicy(ADMIN, {
          name: "重复名",
          rules: [{ type: "keyword", pattern: "x" }],
        }),
        "GUARDRAIL_DUPLICATE_NAME",
        409,
      );
      expect(policyRepo.save).not.toHaveBeenCalled();
    });

    it("规则校验：空数组 / 非法类型 / 缺 pattern / 超长 → 400 INVALID_RULE", async () => {
      const { service } = makeService();

      await expectGuardrailError(
        service.createPolicy(ADMIN, { name: "a", rules: [] }),
        "GUARDRAIL_INVALID_RULE",
        400,
      );
      await expectGuardrailError(
        service.createPolicy(ADMIN, {
          name: "b",
          rules: [{ type: "bogus" as never, pattern: "x" }],
        }),
        "GUARDRAIL_INVALID_RULE",
        400,
      );
      await expectGuardrailError(
        service.createPolicy(ADMIN, {
          name: "c",
          rules: [{ type: "keyword", pattern: "   " }],
        }),
        "GUARDRAIL_INVALID_RULE",
        400,
      );
      await expectGuardrailError(
        service.createPolicy(ADMIN, {
          name: "d",
          rules: [{ type: "keyword", pattern: "x".repeat(201) }],
        }),
        "GUARDRAIL_INVALID_RULE",
        400,
      );
      await expectGuardrailError(
        service.createPolicy(ADMIN, {
          name: "e",
          rules: [
            { type: "keyword", pattern: "x", replacement: "r".repeat(201) },
          ],
        }),
        "GUARDRAIL_INVALID_RULE",
        400,
      );
    });

    it("非法正则创建 / 更新返回 400 GUARDRAIL_INVALID_PATTERN", async () => {
      const { service } = makeService([seedPolicy({ id: P1 })]);

      await expectGuardrailError(
        service.createPolicy(ADMIN, {
          name: "bad-regex",
          rules: [{ type: "regex", pattern: "(" }],
        }),
        "GUARDRAIL_INVALID_PATTERN",
        400,
      );
      await expectGuardrailError(
        service.updatePolicy(ADMIN, P1, {
          rules: [{ type: "regex", pattern: "[a-" }],
        }),
        "GUARDRAIL_INVALID_PATTERN",
        400,
      );
    });

    it("列表按 priority DESC, createdAt ASC 排序，并支持 enabled 过滤", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          name: "p1",
          priority: 5,
          enabled: true,
          createdAt: new Date("2026-12-24T10:00:00Z"),
        }),
        seedPolicy({
          id: P2,
          name: "p2",
          priority: 10,
          enabled: true,
          createdAt: new Date("2026-12-24T11:00:00Z"),
        }),
        seedPolicy({
          id: P3,
          name: "p3",
          priority: 5,
          enabled: false,
          createdAt: new Date("2026-12-24T09:00:00Z"),
        }),
      ]);

      const all = await service.listPolicies({});
      expect(all.total).toBe(3);
      expect(all.items.map((item) => item.name)).toEqual(["p2", "p3", "p1"]);

      const enabled = await service.listPolicies({ enabled: true });
      expect(enabled.items.map((item) => item.name)).toEqual(["p2", "p1"]);

      const disabled = await service.listPolicies({ enabled: false });
      expect(disabled.items.map((item) => item.name)).toEqual(["p3"]);
    });

    it("读取不存在的策略返回 404 GUARDRAIL_NOT_FOUND", async () => {
      const { service } = makeService();
      await expectGuardrailError(
        service.getPolicy(P1),
        "GUARDRAIL_NOT_FOUND",
        404,
      );
    });

    it("更新策略：字段缺省保留旧值，规则重新校验并写审计", async () => {
      const { service, audit } = makeService([
        seedPolicy({
          id: P1,
          name: "old",
          description: "旧描述",
          direction: "input",
          action: "flag",
          priority: 1,
          rules: [{ type: "keyword", pattern: "a", caseSensitive: false }],
        }),
      ]);

      const view = await service.updatePolicy(ADMIN, P1, {
        name: "new",
        description: "  新描述  ",
        direction: "both",
        action: "redact",
        enabled: false,
        priority: 9,
        rules: [{ type: "regex", pattern: "b+" }],
      });

      expect(view.name).toBe("new");
      expect(view.description).toBe("新描述");
      expect(view.direction).toBe("both");
      expect(view.action).toBe("redact");
      expect(view.enabled).toBe(false);
      expect(view.priority).toBe(9);
      expect(view.rules).toEqual([
        { type: "regex", pattern: "b+", caseSensitive: false },
      ]);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "guardrail_policy.update",
          resource: "guardrail_policy",
          resourceId: P1,
        }),
      );
    });

    it("更新为已存在的名称返回 409 GUARDRAIL_DUPLICATE_NAME", async () => {
      const { service } = makeService([
        seedPolicy({ id: P1, name: "one" }),
        seedPolicy({ id: P2, name: "two" }),
      ]);

      await expectGuardrailError(
        service.updatePolicy(ADMIN, P1, { name: "two" }),
        "GUARDRAIL_DUPLICATE_NAME",
        409,
      );
    });

    it("内置策略：可改 enabled / priority，改 rules / action 或删除 → 409", async () => {
      const { service, policyRepo } = makeService([
        seedPolicy({ id: P1, builtin: true, enabled: true, priority: 1 }),
      ]);

      const view = await service.updatePolicy(ADMIN, P1, {
        enabled: false,
        priority: 7,
      });
      expect(view.enabled).toBe(false);
      expect(view.priority).toBe(7);

      await expectGuardrailError(
        service.updatePolicy(ADMIN, P1, {
          action: "flag",
        }),
        "GUARDRAIL_INVALID_STATE",
        409,
      );
      await expectGuardrailError(
        service.updatePolicy(ADMIN, P1, {
          rules: [{ type: "keyword", pattern: "x" }],
        }),
        "GUARDRAIL_INVALID_STATE",
        409,
      );
      await expectGuardrailError(
        service.deletePolicy(ADMIN, P1),
        "GUARDRAIL_INVALID_STATE",
        409,
      );
      expect(policyRepo.rows).toHaveLength(1);
    });

    it("删除普通策略并写审计；审计失败 fail-open 不阻断写", async () => {
      const { service, policyRepo, audit } = makeService([
        seedPolicy({ id: P1, name: "del" }),
      ]);

      await service.deletePolicy(ADMIN, P1);
      expect(policyRepo.rows).toHaveLength(0);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "guardrail_policy.delete",
          resource: "guardrail_policy",
          resourceId: P1,
        }),
      );

      const failingAudit = {
        log: jest.fn(async () => {
          throw new Error("audit boom");
        }),
      };
      const second = makeService([], [], failingAudit);
      const created = await second.service.createPolicy(ADMIN, {
        name: "audit-fail-open",
        rules: [{ type: "keyword", pattern: "x" }],
      });
      expect(created.name).toBe("audit-fail-open");
    });
  });

  describe("评估引擎：block / redact / flag / allow", () => {
    it("无策略或无命中 → allow，输出原文", async () => {
      const { service } = makeService();
      const result = await service.evaluateText("input", "普通文本");
      expect(result).toEqual({
        action: "allow",
        blocked: false,
        output: "普通文本",
        hits: [],
      });
    });

    it("block：任一命中 → blocked=true，action=block，output 原文，excerpt 脱敏", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          name: "拦截密钥",
          action: "block",
          rules: [{ type: "keyword", pattern: "secret" }],
        }),
      ]);

      const result = await service.evaluateText("input", "my SECRET token");
      expect(result.action).toBe("block");
      expect(result.blocked).toBe(true);
      expect(result.output).toBe("my SECRET token");
      expect(result.hits).toHaveLength(1);
      expect(result.hits[0]).toMatchObject({
        policyId: P1,
        policyName: "拦截密钥",
        action: "block",
        ruleLabel: "keyword",
      });
      expect(result.hits[0].excerpt).toContain("[REDACTED]");
      expect(result.hits[0].excerpt).not.toContain("SECRET");
      expect(result.hits[0].excerpt).not.toContain("secret");
    });

    it("redact：输出逐策略脱敏后的文本，使用自定义 replacement", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          name: "脱敏密码",
          action: "redact",
          rules: [
            {
              type: "keyword",
              pattern: "密码",
              replacement: "***",
              label: "密码词",
            },
          ],
        }),
      ]);

      const result = await service.evaluateText("input", "我的密码是123");
      expect(result.action).toBe("redact");
      expect(result.blocked).toBe(false);
      expect(result.output).toBe("我的***是123");
      expect(result.hits).toHaveLength(1);
      expect(result.hits[0].ruleLabel).toBe("密码词");
      expect(result.hits[0].excerpt).toContain("***");
      expect(result.hits[0].excerpt).not.toContain("密码");
    });

    it("flag：命中只记录不修改输出", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          name: "标记提醒",
          action: "flag",
          rules: [{ type: "keyword", pattern: "注意" }],
        }),
      ]);

      const result = await service.evaluateText("input", "请注意");
      expect(result.action).toBe("flag");
      expect(result.blocked).toBe(false);
      expect(result.output).toBe("请注意");
      expect(result.hits).toHaveLength(1);
      expect(result.hits[0].action).toBe("flag");
    });

    it("按 priority DESC 依次评估，结论优先级 block > redact > flag", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          name: "flag-low",
          priority: 1,
          action: "flag",
          rules: [{ type: "keyword", pattern: "x" }],
        }),
        seedPolicy({
          id: P2,
          name: "redact-high",
          priority: 20,
          action: "redact",
          rules: [{ type: "keyword", pattern: "x", replacement: "Y" }],
        }),
        seedPolicy({
          id: P3,
          name: "block-mid",
          priority: 10,
          action: "block",
          rules: [{ type: "keyword", pattern: "x" }],
        }),
      ]);

      const result = await service.evaluateText("input", "xxx");
      expect(result.action).toBe("block");
      expect(result.blocked).toBe(true);
      expect(result.output).toBe("xxx");
      expect(result.hits.map((hit) => hit.policyName)).toEqual([
        "redact-high",
        "block-mid",
        "flag-low",
      ]);
    });

    it("仅 redact + flag 时结论为 redact 且输出脱敏文本", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          name: "redact",
          priority: 10,
          action: "redact",
          rules: [{ type: "keyword", pattern: "x", replacement: "Y" }],
        }),
        seedPolicy({
          id: P2,
          name: "flag",
          priority: 1,
          action: "flag",
          rules: [{ type: "keyword", pattern: "x" }],
        }),
      ]);

      const result = await service.evaluateText("input", "x");
      expect(result.action).toBe("redact");
      expect(result.blocked).toBe(false);
      expect(result.output).toBe("Y");
      expect(result.hits).toHaveLength(2);
    });

    it("方向过滤：input / output / both", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          name: "仅输入",
          direction: "input",
          action: "block",
          rules: [{ type: "keyword", pattern: "secret" }],
        }),
        seedPolicy({
          id: P2,
          name: "仅输出",
          direction: "output",
          action: "flag",
          rules: [{ type: "keyword", pattern: "secret" }],
        }),
        seedPolicy({
          id: P3,
          name: "双向",
          direction: "both",
          priority: -1,
          action: "flag",
          rules: [{ type: "keyword", pattern: "secret" }],
        }),
      ]);

      const inputResult = await service.evaluateText("input", "secret");
      expect(inputResult.hits.map((hit) => hit.policyName)).toEqual([
        "仅输入",
        "双向",
      ]);
      expect(inputResult.action).toBe("block");

      const outputResult = await service.evaluateText("output", "secret");
      expect(outputResult.hits.map((hit) => hit.policyName)).toEqual([
        "仅输出",
        "双向",
      ]);
      expect(outputResult.action).toBe("flag");
      expect(outputResult.output).toBe("secret");
    });

    it("keyword 默认不区分大小写；caseSensitive=true 时区分", async () => {
      const { service: insensitive } = makeService([
        seedPolicy({
          id: P1,
          rules: [{ type: "keyword", pattern: "AbC" }],
        }),
      ]);
      expect(
        (await insensitive.evaluateText("input", "xx abc yy")).hits,
      ).toHaveLength(1);

      const { service: sensitive } = makeService([
        seedPolicy({
          id: P1,
          rules: [{ type: "keyword", pattern: "AbC", caseSensitive: true }],
        }),
      ]);
      expect(
        (await sensitive.evaluateText("input", "xx abc yy")).hits,
      ).toHaveLength(0);
      expect(
        (await sensitive.evaluateText("input", "xx AbC yy")).hits,
      ).toHaveLength(1);
    });

    it("regex 规则按正则匹配并脱敏", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          action: "redact",
          rules: [{ type: "regex", pattern: "ID-\\d{4}" }],
        }),
      ]);

      const result = await service.evaluateText("input", "单号 ID-1234 已提交");
      expect(result.action).toBe("redact");
      expect(result.output).toBe("单号 [REDACTED] 已提交");
      expect(result.hits).toHaveLength(1);
    });

    it("评估文本超过 20000 字符时分窗重叠扫描，拦截 20KB 之后及跨边界敏感串且不静默截断", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          action: "block",
          rules: [{ type: "keyword", pattern: "sk-" }],
        }),
      ]);

      // 20KB 之后的敏感串必须命中拦截（禁止 20KB 前缀绕过）
      const tailSecretText = "a".repeat(20000) + "sk-abc12345";
      const tailResult = await service.evaluateText("input", tailSecretText);
      expect(tailResult.action).toBe("block");
      expect(tailResult.blocked).toBe(true);
      expect(tailResult.output).toBe(tailSecretText);
      expect(tailResult.hits).toHaveLength(1);

      // 跨越 20000 边界的敏感串同样必须命中
      const boundarySecretText =
        "a".repeat(19999) + "sk-boundary999" + "b".repeat(100);
      const boundaryResult = await service.evaluateText(
        "input",
        boundarySecretText,
      );
      expect(boundaryResult.action).toBe("block");
      expect(boundaryResult.blocked).toBe(true);

      // 无命中的超长文本（≤500000）完整保留，绝不静默截断
      const benignLongText = "a".repeat(25000);
      const benignResult = await service.evaluateText("input", benignLongText);
      expect(benignResult.action).toBe("allow");
      expect(benignResult.output).toHaveLength(25000);
    });

    it("评估文本超过 20000 字符时对跨边界及尾部敏感串完整脱敏拼接且超硬上限 fail-closed 拦截", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          action: "redact",
          rules: [{ type: "secret" }],
        }),
      ]);

      const longWithSecrets =
        "a".repeat(19996) +
        " sk-boundaryToken123 " +
        "c".repeat(2000) +
        " sk-tailSecret456 z";
      const redactResult = await service.evaluateText(
        "output",
        longWithSecrets,
      );
      expect(redactResult.action).toBe("redact");
      expect(redactResult.blocked).toBe(false);
      expect(redactResult.output).toBe(
        "a".repeat(19996) + " [REDACTED] " + "c".repeat(2000) + " [REDACTED] z",
      );
      expect(redactResult.output).not.toContain("sk-boundaryToken123");
      expect(redactResult.output).not.toContain("sk-tailSecret456");

      // 超过硬上限（500000 字符）按 fail-closed 直接拦截
      const overCeiling = "x".repeat(500_001);
      const ceilingResult = await service.evaluateText("input", overCeiling);
      expect(ceilingResult.action).toBe("block");
      expect(ceilingResult.blocked).toBe(true);
      expect(ceilingResult.hits[0]?.ruleLabel).toBe("guardrail:text_too_large");
    });

    it("非法评估方向（直接调用 service）返回 400 GUARDRAIL_INVALID_RULE", async () => {
      const { service } = makeService();
      await expectGuardrailError(
        service.evaluateText("both" as never, "x"),
        "GUARDRAIL_INVALID_RULE",
        400,
      );
    });
  });

  describe("内置 PII / 密钥规则与脱敏片段", () => {
    it("pii 规则展开为邮箱 / 手机号 / 身份证号 / 银行卡号并全部脱敏", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          name: "PII 脱敏",
          action: "redact",
          rules: [{ type: "pii" }],
        }),
      ]);

      const text =
        "邮箱 alice@example.com 手机 13812345678 身份证 110105199001011234 银行卡 6222021234567890123";
      const result = await service.evaluateText("input", text);

      expect(result.action).toBe("redact");
      expect(result.output).not.toContain("alice@example.com");
      expect(result.output).not.toContain("13812345678");
      expect(result.output).not.toContain("110105199001011234");
      expect(result.output).not.toContain("6222021234567890123");
      expect(result.output).toContain("[REDACTED]");

      const labels = result.hits.map((hit) => hit.ruleLabel);
      expect(labels).toEqual(
        expect.arrayContaining([
          "pii:email",
          "pii:phone",
          "pii:id_card",
          "pii:bank_card",
        ]),
      );
      expect(result.hits).toHaveLength(4);

      for (const hit of result.hits) {
        expect(hit.excerpt.length).toBeLessThanOrEqual(500);
        expect(hit.excerpt).not.toContain("alice@example.com");
        expect(hit.excerpt).not.toContain("13812345678");
        expect(hit.excerpt).not.toContain("110105199001011234");
        expect(hit.excerpt).not.toContain("6222021234567890123");
      }
    });

    it("secret 规则展开为 sk- / acf_ / Bearer / PEM 并全部脱敏", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          name: "密钥脱敏",
          action: "redact",
          rules: [{ type: "secret" }],
        }),
      ]);

      const pem =
        "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA123456\n-----END RSA PRIVATE KEY-----";
      const text = `key sk-abc12345 key2 acf_abcdef123456 auth Bearer token123456 pem ${pem}`;
      const result = await service.evaluateText("input", text);

      expect(result.action).toBe("redact");
      expect(result.output).not.toContain("sk-abc12345");
      expect(result.output).not.toContain("acf_abcdef123456");
      expect(result.output).not.toContain("Bearer token123456");
      expect(result.output).not.toContain("BEGIN RSA PRIVATE KEY");

      const labels = result.hits.map((hit) => hit.ruleLabel);
      expect(labels).toEqual(
        expect.arrayContaining([
          "secret:sk",
          "secret:acf",
          "secret:bearer",
          "secret:pem",
        ]),
      );
      expect(result.hits).toHaveLength(4);
      for (const hit of result.hits) {
        expect(hit.excerpt).not.toContain("sk-abc12345");
        expect(hit.excerpt).not.toContain("acf_abcdef123456");
        expect(hit.excerpt).not.toContain("token123456");
        expect(hit.excerpt).not.toContain("PRIVATE KEY");
      }
    });

    it("自定义 label 与内置项组合；excerpt ≤500 字符", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          action: "flag",
          rules: [{ type: "pii", label: "客户隐私" }],
        }),
      ]);

      const text = "前".repeat(400) + " alice@example.com " + "后".repeat(400);
      const result = await service.evaluateText("input", text);

      expect(result.action).toBe("flag");
      expect(result.hits).toHaveLength(1);
      expect(result.hits[0].ruleLabel).toBe("客户隐私 · pii:email");
      expect(result.hits[0].excerpt.length).toBeLessThanOrEqual(500);
      expect(result.hits[0].excerpt).not.toContain("alice@example.com");
      expect(result.hits[0].excerpt).toContain("[REDACTED]");
    });
  });

  describe("命中记录持久化与查询", () => {
    it("persist=false（默认）不落库；evaluateText 本身也从不落库", async () => {
      const { service, hitRepo } = makeService([
        seedPolicy({
          id: P1,
          name: "拦截",
          action: "block",
          rules: [{ type: "keyword", pattern: "secret" }],
        }),
      ]);

      const preview = await service.evaluate(ALICE, {
        text: "secret",
        direction: "input",
      });
      expect(preview.action).toBe("block");
      expect(hitRepo.save).not.toHaveBeenCalled();

      await service.evaluateText("input", "secret");
      expect(hitRepo.save).not.toHaveBeenCalled();
    });

    it("persist=true 写入命中记录：userId / source / direction / 脱敏 excerpt", async () => {
      const { service, hitRepo } = makeService([
        seedPolicy({
          id: P1,
          name: "拦截密钥",
          action: "block",
          rules: [{ type: "keyword", pattern: "secret" }],
        }),
      ]);

      const result = await service.evaluate(ALICE, {
        text: "my secret token",
        direction: "output",
        persist: true,
      });

      expect(result.hits).toHaveLength(1);
      expect(hitRepo.save).toHaveBeenCalledTimes(1);
      const saved = hitRepo.save.mock.calls[0][0] as unknown as GuardrailHit[];
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject({
        policyId: P1,
        policyName: "拦截密钥",
        direction: "output",
        action: "block",
        ruleLabel: "keyword",
        userId: String(ALICE.id),
        source: "evaluate",
      });
      expect(saved[0].excerpt).toContain("[REDACTED]");
      expect(saved[0].excerpt).not.toContain("secret");
      expect(hitRepo.rows).toHaveLength(1);
    });

    it("listHits 支持分页与 policyId / direction / action / 时间范围过滤", async () => {
      const hits = [
        seedHit({
          id: "hit-1",
          policyId: P1,
          direction: "input",
          action: "block",
          createdAt: new Date("2026-12-24T08:00:00Z"),
        }),
        seedHit({
          id: "hit-2",
          policyId: P2,
          direction: "output",
          action: "redact",
          createdAt: new Date("2026-12-24T09:00:00Z"),
        }),
        seedHit({
          id: "hit-3",
          policyId: P1,
          direction: "input",
          action: "flag",
          createdAt: new Date("2026-12-24T10:00:00Z"),
        }),
      ];
      const { service } = makeService([], hits);

      const page1 = await service.listHits({ page: 1, pageSize: 2 });
      expect(page1.total).toBe(3);
      expect(page1.page).toBe(1);
      expect(page1.pageSize).toBe(2);
      expect(page1.totalPages).toBe(2);
      expect(page1.items.map((hit) => hit.id)).toEqual(["hit-3", "hit-2"]);

      const page2 = await service.listHits({ page: 2, pageSize: 2 });
      expect(page2.items.map((hit) => hit.id)).toEqual(["hit-1"]);

      const byPolicy = await service.listHits({ policyId: P1 });
      expect(byPolicy.items.map((hit) => hit.id)).toEqual(["hit-3", "hit-1"]);

      const byDirection = await service.listHits({ direction: "output" });
      expect(byDirection.items.map((hit) => hit.id)).toEqual(["hit-2"]);

      const byAction = await service.listHits({ action: "flag" });
      expect(byAction.items.map((hit) => hit.id)).toEqual(["hit-3"]);

      const byRange = await service.listHits({
        from: "2026-12-24T08:30:00Z",
        to: "2026-12-24T09:30:00Z",
      });
      expect(byRange.items.map((hit) => hit.id)).toEqual(["hit-2"]);
    });
  });

  describe("evaluateStructured：结构化容器 fail-closed 脱敏", () => {
    it("env 敏感键全量替换，不依赖值形态是否命中规则", async () => {
      const { service } = makeService();
      const result = await service.evaluateStructured("env", {
        API_KEY: "plain-value-without-known-prefix",
        DATABASE_PASSWORD: "super-secret-pw",
        node_env: "production",
        PORT: "3000",
      });

      expect(result.action).toBe("allow");
      expect(result.blocked).toBe(false);
      expect(result.redacted).toEqual({
        API_KEY: DEFAULT_REDACTION,
        DATABASE_PASSWORD: DEFAULT_REDACTION,
        node_env: "production",
        PORT: "3000",
      });
      expect(result.redactedKeys).toEqual(
        expect.arrayContaining(["API_KEY", "DATABASE_PASSWORD"]),
      );
      expect(result.hits).toEqual([]);
    });

    it("headers 中 Authorization / Cookie 等敏感键脱敏，保留其余键名", async () => {
      const { service } = makeService();
      const result = await service.evaluateStructured("headers", {
        Authorization: "Bearer sk-abc12345",
        Cookie: "sid=deadbeef; theme=dark",
        "X-Api-Key": "acf_abcdef123456",
        "Content-Type": "application/json",
      });

      expect(result.redacted).toEqual({
        Authorization: DEFAULT_REDACTION,
        Cookie: DEFAULT_REDACTION,
        "X-Api-Key": DEFAULT_REDACTION,
        "Content-Type": "application/json",
      });
      expect(result.redactedKeys).toEqual(
        expect.arrayContaining(["Authorization", "Cookie", "X-Api-Key"]),
      );
    });

    it("args 嵌套对象与数组中的 secret 键全量替换，非敏感结构保留", async () => {
      const { service } = makeService();
      const result = await service.evaluateStructured("args", {
        request: {
          headers: { "x-auth-token": "nested-token-xyz" },
          payload: {
            items: [
              { id: 1, password: "p@ss" },
              { id: 2, label: "ok" },
            ],
          },
          retries: 3,
        },
      });

      expect(result.redacted).toEqual({
        request: {
          headers: { "x-auth-token": DEFAULT_REDACTION },
          payload: {
            items: [
              { id: 1, password: DEFAULT_REDACTION },
              { id: 2, label: "ok" },
            ],
          },
          retries: 3,
        },
      });
      expect(result.redactedKeys).toEqual(
        expect.arrayContaining([
          "request.headers.x-auth-token",
          "request.payload.items[0].password",
        ]),
      );
    });

    it("dsn 容器替换 password 段并保留 host / port / db", async () => {
      const { service } = makeService();
      const url = "postgres://alice:s3cr3t@db.internal:5432/billing";
      const result = await service.evaluateStructured("dsn", {
        DATABASE_URL: url,
        host: "db.internal",
        db: "billing",
      });

      expect(result.redacted.DATABASE_URL).toBe(
        "postgres://alice:" + DEFAULT_REDACTION + "@db.internal:5432/billing",
      );
      expect(result.redacted.host).toBe("db.internal");
      expect(result.redacted.db).toBe("billing");
      expect(String(result.redacted.DATABASE_URL)).not.toContain("s3cr3t");
      expect(result.redactedKeys).toEqual(
        expect.arrayContaining(["DATABASE_URL"]),
      );
    });

    it("非敏感键的值走 evaluateText 的 redact 策略并回写脱敏文本", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          name: "PII 脱敏",
          action: "redact",
          rules: [{ type: "pii" }],
        }),
      ]);
      const result = await service.evaluateStructured("args", {
        owner: "contact alice@example.com for details",
        apiKey: "plain-secret",
      });

      expect(result.action).toBe("redact");
      expect(result.blocked).toBe(false);
      expect(result.redacted.owner).toBe("contact [REDACTED] for details");
      expect(result.redacted.apiKey).toBe(DEFAULT_REDACTION);
      expect(result.hits.map((hit) => hit.ruleLabel)).toEqual(
        expect.arrayContaining(["pii:email"]),
      );
      expect(result.redactedKeys).toEqual(["apiKey"]);
    });

    it("任一值触发 block 策略则整体 blocked=true，且敏感值仍全量脱敏", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          name: "密钥拦截",
          action: "block",
          rules: [{ type: "secret" }],
        }),
      ]);
      const result = await service.evaluateStructured("headers", {
        Authorization: "Bearer sk-block-me",
        "X-Trace": "sk-abc12345",
      });

      expect(result.action).toBe("block");
      expect(result.blocked).toBe(true);
      expect(result.redacted).toEqual({
        Authorization: DEFAULT_REDACTION,
        "X-Trace": "sk-abc12345",
      });
      expect(result.hits.map((hit) => hit.ruleLabel)).toEqual(
        expect.arrayContaining(["secret:sk", "secret:bearer"]),
      );
      // 敏感键的 excerpt 不泄漏原文
      for (const hit of result.hits.filter(
        (hit) => hit.ruleLabel === "secret:bearer",
      )) {
        expect(hit.excerpt).not.toContain("sk-block-me");
      }
    });

    it("深度与键数上限以 [TRUNCATED] 标记截断而非抛穿", async () => {
      const { service } = makeService();
      let deep: Record<string, unknown> = { secret: "never-leak" };
      for (let i = 0; i < MAX_STRUCTURED_DEPTH + 4; i += 1) {
        deep = { nested: deep };
      }
      const wide: Record<string, unknown> = {};
      for (let i = 0; i < MAX_STRUCTURED_KEYS + 5; i += 1) {
        wide[`k${i}`] = i;
      }

      const deepResult = await service.evaluateStructured("args", deep);
      const wideResult = await service.evaluateStructured("args", wide);

      expect(deepResult.redactedKeys.length).toBeGreaterThan(0);
      expect(JSON.stringify(deepResult.redacted)).not.toContain("never-leak");
      expect(JSON.stringify(deepResult.redacted)).toContain(
        STRUCTURED_TRUNCATED_MARKER,
      );
      expect(Object.keys(wideResult.redacted)).toContain(
        STRUCTURED_TRUNCATED_MARKER,
      );
      expect(wideResult.redactedKeys).toContain("*");
    });

    it("无策略时敏感键与 DSN 密码段仍脱敏，direction 默认 output", async () => {
      const { service } = makeService([
        seedPolicy({
          id: P1,
          name: "仅输入策略",
          direction: "input",
          action: "block",
          rules: [{ type: "secret" }],
        }),
      ]);
      const record = {
        apiKey: "sk-abc12345",
        url: "postgres://u:p@host:5432/db",
      };

      const outputResult = await service.evaluateStructured("dsn", record);
      expect(outputResult.action).toBe("allow");
      expect(outputResult.blocked).toBe(false);
      expect(outputResult.redacted.apiKey).toBe(DEFAULT_REDACTION);
      expect(outputResult.redacted.url).toBe(
        "postgres://u:" + DEFAULT_REDACTION + "@host:5432/db",
      );

      const inputResult = await service.evaluateStructured(
        "dsn",
        record,
        "input",
      );
      expect(inputResult.action).toBe("block");
      expect(inputResult.blocked).toBe(true);
      expect(inputResult.redacted.apiKey).toBe(DEFAULT_REDACTION);
      expect(inputResult.redacted.url).toBe(
        "postgres://u:" + DEFAULT_REDACTION + "@host:5432/db",
      );
    });
  });
});

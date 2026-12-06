/**
 * SEC-02 续（第 4/5 端同步）：MCP `taskSecretsMap` 的 secrets 键名规则。
 *
 * `taskSecretsMap` 是 admin-api `IsSecretKeyMapConstraint` 在 MCP 入站层的
 * 复述（跨包不能 import），除既有「合法环境变量名 / 保留名 / AUTOFLOW_ /
 * PYTHON」四条外，本轮补齐对象原型语义键名 `__proto__` / `constructor` /
 * `prototype`——三键在 admin-api、executor-node、executor-python 早已同拒，
 * MCP 若放行会让后端 400 推迟到保存时（agent 只看到一条接口错误）。
 *
 * 为什么 `__proto__` 必须用 `JSON.parse` 构造：对象字面量 `{ __proto__: "x" }`
 * 设置的是原型而非自有键，`Object.keys` 根本看不到；真实 MCP 入参来自 JSON
 * 解析，自有键形态才是攻击面，也才对得上 zod record 的丢键行为。
 */
import { describe, expect, it } from "vitest";
import { taskSecretsMap } from "../tools/shared";

/** 模拟 MCP 入站：JSON 文本 → 含自有 `__proto__` 键的真实对象。 */
const parseSecretsJson = (json: string) => taskSecretsMap().safeParse(JSON.parse(json));

describe("taskSecretsMap — secrets 键名规则（与 admin-api IsSecretKeyMap 同口径）", () => {
  it.each(["__proto__", "constructor", "prototype", "__PROTO__", "Constructor", "Prototype"])(
    "原型语义键名 %s 返回校验错误，且错误提示可读（非 platform-reserved 文案）",
    (badKey) => {
      const parsed = parseSecretsJson(`{"${badKey}":"x"}`);
      expect(parsed.success, `secrets 应拒绝 ${badKey}`).toBe(false);
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message ?? "";
        expect(message).toContain(`"${badKey}"`);
        expect(message).toMatch(/object prototype semantics/i);
        expect(message).not.toMatch(/platform-reserved/i);
      }
    },
  );

  it("constructor_id / my_prototype 等相似名放行（精确集合，不是子串匹配）", () => {
    const parsed = taskSecretsMap().safeParse({
      constructor_id: "ok",
      my_prototype: "ok2",
      PrototypeFactory: "ok3",
    });
    expect(parsed.success).toBe(true);
  });

  it("同一对象多个问题全部返回（与 admin-api 逐键收集同口径）", () => {
    const parsed = parseSecretsJson(
      '{"__proto__":"a","PATH":"b","bad-key":"c","GOOD_KEY":"ok"}',
    );
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues).toHaveLength(3);
      expect(parsed.error.issues.some((i) => /prototype semantics/i.test(i.message))).toBe(true);
      expect(parsed.error.issues.some((i) => /platform-reserved/i.test(i.message))).toBe(true);
      expect(parsed.error.issues.some((i) => /not a valid environment variable name/i.test(i.message))).toBe(true);
    }
  });

  it("既有四条规则不回归：保留名 / AUTOFLOW_ / PYTHON / 非法形状仍拒绝", () => {
    const schema = taskSecretsMap();
    for (const secrets of [
      { PATH: "x" },
      { TASK_ID: "x" },
      { AUTOFLOW_FOO: "x" },
      { PYTHONIOENCODING: "x" },
      { "bad-key": "x" },
      { "1BAD": "x" },
    ]) {
      expect(schema.safeParse(secrets).success, `应拒绝 ${JSON.stringify(secrets)}`).toBe(false);
    }
  });

  it("非对象形状仍按 record 拒绝（@IsObject 同语义）", () => {
    const schema = taskSecretsMap();
    expect(schema.safeParse(["A=1"]).success).toBe(false);
    expect(schema.safeParse("API_TOKEN=x").success).toBe(false);
  });
});

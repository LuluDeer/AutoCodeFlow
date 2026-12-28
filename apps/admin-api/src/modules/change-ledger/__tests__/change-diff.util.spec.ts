import {
  DEFAULT_NOISE_FIELDS,
  diffSnapshots,
  isSensitiveKey,
  redactSnapshot,
} from "../change-diff.util";

describe("change-diff.util 字段级 diff", () => {
  it("识别 changed / added / removed 三类变更", () => {
    const diffs = diffSnapshots(
      { a: 1, b: "keep", c: "gone" },
      { a: 2, b: "keep", d: "new" },
    );
    const byField = Object.fromEntries(diffs.map((d) => [d.field, d]));
    expect(byField.a.changeType).toBe("changed");
    expect(byField.a.before).toBe(1);
    expect(byField.a.after).toBe(2);
    expect(byField.c.changeType).toBe("removed");
    expect(byField.c.before).toBe("gone");
    expect(byField.c.after).toBeUndefined();
    expect(byField.d.changeType).toBe("added");
    expect(byField.d.after).toBe("new");
  });

  it("剔除时间戳 / 版本号等噪声字段", () => {
    const diffs = diffSnapshots(
      {
        title: "x",
        createdAt: "2026-01-01",
        updatedAt: "2026-01-01",
        version: 1,
        archivedAt: null,
      },
      {
        title: "y",
        createdAt: "2026-12-24",
        updatedAt: "2026-12-24",
        version: 2,
        archivedAt: null,
      },
    );
    expect(diffs.map((d) => d.field)).toEqual(["title"]);
    for (const noise of DEFAULT_NOISE_FIELDS) {
      expect(diffs.some((d) => d.field === noise)).toBe(false);
    }
  });

  it("嵌套对象按 JSON 深比较，相等不记 diff", () => {
    const diffs = diffSnapshots(
      { meta: { x: 1, y: 2 } },
      { meta: { y: 2, x: 1 } },
    );
    expect(diffs).toHaveLength(0);
  });

  it("嵌套对象变化记为 changed", () => {
    const diffs = diffSnapshots({ meta: { x: 1 } }, { meta: { x: 9 } });
    expect(diffs).toHaveLength(1);
    expect(diffs[0].changeType).toBe("changed");
  });

  it("空快照与空快照之间无差异", () => {
    expect(diffSnapshots(null, null)).toHaveLength(0);
    expect(diffSnapshots({}, {})).toHaveLength(0);
  });
});

describe("change-diff.util 敏感脱敏", () => {
  it("敏感键名正则覆盖 secret/password/token/apiKey/private/credential/authorization/cookie", () => {
    const keys = [
      "password",
      "apiKey",
      "api_key",
      "accessToken",
      "clientSecret",
      "privateKey",
      "credential",
      "authorization",
      "cookie",
    ];
    for (const k of keys) expect(isSensitiveKey(k)).toBe(true);
    expect(isSensitiveKey("title")).toBe(false);
    expect(isSensitiveKey("folder")).toBe(false);
  });

  it("敏感键值在快照与 diff 里一律替换为 ***，但保留变化事实", () => {
    const rawBefore = { password: "old-secret" };
    const rawAfter = { password: "new-secret" };
    const before = redactSnapshot(rawBefore);
    const after = redactSnapshot(rawAfter);
    expect(before.password).toBe("***");
    expect(after.password).toBe("***");
    const diffs = diffSnapshots(rawBefore, rawAfter);
    expect(diffs).toHaveLength(1);
    expect(diffs[0].field).toBe("password");
    expect(diffs[0].changeType).toBe("changed");
    expect(diffs[0].before).toBe("***");
    expect(diffs[0].after).toBe("***");
  });

  it("Bearer 凭据与私钥形态的值被脱敏", () => {
    const snap = redactSnapshot({
      token: "Bearer abc.def.ghi",
      key: "-----BEGIN RSA PRIVATE KEY-----\nabc",
      note: "普通文本",
    });
    expect(snap.token).toBe("***");
    expect(snap.key).toBe("***");
    expect(snap.note).toBe("普通文本");
  });

  it("脱敏不改写入参对象", () => {
    const source = { password: "plain", title: "t" };
    redactSnapshot(source);
    expect(source.password).toBe("plain");
  });

  it("isSecret 布尔标记位不被脱敏", () => {
    const snap = redactSnapshot({ isSecret: true, password: "x" });
    expect(snap.isSecret).toBe(true);
    expect(snap.password).toBe("***");
  });

  it("嵌套对象内的敏感键同样脱敏", () => {
    const snap = redactSnapshot({
      meta: { apiKey: "sk-123" },
      list: [{ secret: "s1" }],
    });
    expect((snap.meta as Record<string, unknown>).apiKey).toBe("***");
    expect((snap.list as Record<string, unknown>[])[0].secret).toBe("***");
  });
});

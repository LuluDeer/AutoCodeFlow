import { createHash } from "node:crypto";
import { stableStringify } from "../../sop/sop-frontmatter";
import {
  CAPABILITY_CONTENT_HASH_LENGTH,
  CAPABILITY_CONTENT_HASH_PATTERN,
  capabilityContentHash,
  contentHashOf,
} from "../capability-content-hash";

/**
 * R38 / P0-3：内容指纹纯函数真值表（**单测级**，无 DB、无 Nest）。
 *
 * 这里钉住三件缺一不可的性质：
 *   ① **键序无关**——同一份内容换一种 JSON 键序，指纹不变（否则补丁式改一行
 *      JSON 会伪造出"新内容"，版本比对全是假阳性）；
 *   ② **任一字段变必变**——manifest / scope / source 三列各改一处，指纹都必须换
 *      （否则"改过的清单"能带着旧指纹过关，指纹就成了装饰）；
 *   ③ **口径不是自创的**——指纹 = sha256(stableStringify(...))，用 node:crypto
 *      独立复算必须逐字一致；stableStringify 与 SOP/清单的规范化是同一个函数。
 */

const BASE = {
  manifest: {
    name: "browser",
    version: "1.0.0",
    capabilities: ["gui", "http"],
  },
  scope: { mode: "supervised", guidance: "L2" },
  source: { type: "builtin" },
} as const;

describe("capabilityContentHash（R38 / P0-3）", () => {
  it("形态：64 位小写 hex，长度常量与列宽一致", () => {
    const hash = capabilityContentHash(BASE);
    expect(hash).toHaveLength(CAPABILITY_CONTENT_HASH_LENGTH);
    expect(hash).toBe(hash.toLowerCase());
    expect(CAPABILITY_CONTENT_HASH_PATTERN.test(hash)).toBe(true);
    expect(CAPABILITY_CONTENT_HASH_LENGTH).toBe(64);
  });

  it("口径复用：= sha256(stableStringify({manifest, scope, source}))，独立复算一致", () => {
    const expected = createHash("sha256")
      .update(
        stableStringify({
          manifest: BASE.manifest,
          scope: BASE.scope,
          source: BASE.source,
        }),
      )
      .digest("hex");
    expect(capabilityContentHash(BASE)).toBe(expected);
  });

  it("键序无关：manifest / scope / source 任一层换键序，指纹不变", () => {
    const reordered = {
      manifest: {
        capabilities: ["gui", "http"],
        version: "1.0.0",
        name: "browser",
      },
      scope: { guidance: "L2", mode: "supervised" },
      source: { type: "builtin" } as Record<string, unknown>,
    };
    // 顶层三键的顺序同样不该影响结果（stableStringify 递归排序）。
    expect(capabilityContentHash(reordered)).toBe(capabilityContentHash(BASE));
    expect(
      capabilityContentHash({
        source: { type: "builtin" },
        scope: { guidance: "L2", mode: "supervised" },
        manifest: {
          version: "1.0.0",
          name: "browser",
          capabilities: ["gui", "http"],
        },
      }),
    ).toBe(capabilityContentHash(BASE));
  });

  it("数组保序：capabilities 换顺序是**真变更**（不是键序）", () => {
    expect(
      capabilityContentHash({
        ...BASE,
        manifest: { ...BASE.manifest, capabilities: ["http", "gui"] },
      }),
    ).not.toBe(capabilityContentHash(BASE));
  });

  it("改 manifest 任一字段指纹必变", () => {
    const base = capabilityContentHash(BASE);
    expect(
      capabilityContentHash({
        ...BASE,
        manifest: { ...BASE.manifest, version: "1.0.1" },
      }),
    ).not.toBe(base);
    expect(
      capabilityContentHash({
        ...BASE,
        manifest: { ...BASE.manifest, name: "browser2" },
      }),
    ).not.toBe(base);
    expect(
      capabilityContentHash({
        ...BASE,
        manifest: { ...BASE.manifest, description: "新增一行说明" },
      }),
    ).not.toBe(base);
  });

  it("改 scope.mode / scope.guidance 指纹必变", () => {
    const base = capabilityContentHash(BASE);
    expect(
      capabilityContentHash({
        ...BASE,
        scope: { mode: "managed", guidance: "L2" },
      }),
    ).not.toBe(base);
    expect(
      capabilityContentHash({
        ...BASE,
        scope: { mode: "supervised", guidance: "L1" },
      }),
    ).not.toBe(base);
  });

  it("改 source.type / source.ref 指纹必变", () => {
    const base = capabilityContentHash(BASE);
    expect(
      capabilityContentHash({ ...BASE, source: { type: "registry" } }),
    ).not.toBe(base);
    expect(
      capabilityContentHash({ ...BASE, source: { type: "builtin", ref: "x" } }),
    ).not.toBe(base);
  });

  it("不是 sha256(JSON.stringify(...))：否则键序不同会被误判成新内容", () => {
    const naive = createHash("sha256")
      .update(
        JSON.stringify({
          manifest: { version: "1.0.0", name: "browser" },
          scope: BASE.scope,
          source: BASE.source,
        }),
      )
      .digest("hex");
    expect(capabilityContentHash(BASE)).not.toBe(naive);
  });

  it("缺失字段归一为 null：{manifest} 与 {manifest, scope:null} 同值", () => {
    expect(capabilityContentHash({ manifest: BASE.manifest })).toBe(
      capabilityContentHash({ manifest: BASE.manifest, scope: null }),
    );
  });

  it("contentHashOf：优先取合法列值，非法/缺失时按同一纯函数现算", () => {
    const computed = capabilityContentHash(BASE);
    expect(contentHashOf({ ...BASE, contentHash: computed })).toBe(computed);
    // 迁移前的历史行（NULL）与裸 SQL 种子行（列缺失）都要拿到真指纹，而不是空串。
    expect(contentHashOf({ ...BASE, contentHash: null })).toBe(computed);
    expect(contentHashOf(BASE)).toBe(computed);
    // 形态非法（非 hex / 长度不符）不采信，避免把脏值当指纹广播出去。
    expect(contentHashOf({ ...BASE, contentHash: "deadbeef" })).toBe(computed);
    expect(contentHashOf({ ...BASE, contentHash: "z".repeat(64) })).toBe(
      computed,
    );
  });
});

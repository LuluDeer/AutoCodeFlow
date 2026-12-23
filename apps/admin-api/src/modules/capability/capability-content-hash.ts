import { createHash } from "node:crypto";
// 口径复用：SOP front-matter 的 stableStringify（键递归排序）是仓内稳定序列化的唯一事实源，
// 任务模板清单的 contentHash 也直接用它（task-template.manifest.ts 的
// templateManifestContentHash，注释写明「与 scripts/check-template-manifest.mjs 的
// contentHash() 一致」）。本文件**不抄第二份规范化**——多一种 canonical 形态就等于
// 同一份清单能算出两个指纹，"可对账"立刻变成一句空话。
import { stableStringify } from "../sop/sop-frontmatter";

/**
 * R38 / P0-3：能力内容的**服务器派生指纹**。
 *
 * ## 参与指纹的字段为什么只有这三列
 *
 * `manifest`（能力声明本身）+ `scope`（作用域模式/自治档）+ `source`（来源）。
 * 这三列一变，"装的是哪份东西"就变了。治理字段（`owner`/`backer`/`versionPin`/
 * `attestation`）与 `enabled` **不进指纹**：它们是背书与运营状态，不是被分发的
 * 内容；把它们算进去会让"换一个背书人"就变成"内容变了"，签名（P0-5）无从谈起。
 *
 * ## 为什么是 sha256(stableStringify({...}))
 *
 * 键序无关（stableStringify 递归排序键），故补丁式改一行 JSON 不会因为
 * `JSON.stringify` 的插入顺序差异伪造出"新内容"；改任一字段的值则必然换指纹。
 * 64 位小写 hex 恰落 `varchar(64)`，与 `capability_versions.contentHash`（P0-2）同宽。
 */
export const CAPABILITY_CONTENT_HASH_LENGTH = 64;

/** 指纹形态：64 位小写 hex。PATCH 直传闸与读面回落判定共用这一份。 */
export const CAPABILITY_CONTENT_HASH_PATTERN = /^[0-9a-f]{64}$/;

/** 参与指纹的字段（`undefined` 归一为 `null`，避免 `JSON.stringify(undefined)` 的 undefined 串）。 */
export interface CapabilityContentFields {
  manifest?: unknown;
  scope?: unknown;
  source?: unknown;
}

/** `sha256(stableStringify({manifest, scope, source}))` —— 纯函数，无 I/O。 */
export function capabilityContentHash(fields: CapabilityContentFields): string {
  const payload = {
    manifest: fields.manifest ?? null,
    scope: fields.scope ?? null,
    source: fields.source ?? null,
  };
  return createHash("sha256").update(stableStringify(payload)).digest("hex");
}

/**
 * 读面取指纹：优先取库里的列，列缺失/形态非法时按同一纯函数现算。
 *
 * 回落是为了两类行：① 迁移回填之前写入的历史行；② 绕过 service 直接
 * `INSERT INTO "capabilities"` 的测试种子行。两者都不该让 resolve/dump 的指纹
 * 缺席或给出伪造值——现算用的仍是同一个 canonical 口径，不是第二套。
 */
export function contentHashOf(row: {
  contentHash?: string | null;
  manifest?: unknown;
  scope?: unknown;
  source?: unknown;
}): string {
  const stored = row.contentHash;
  if (
    typeof stored === "string" &&
    CAPABILITY_CONTENT_HASH_PATTERN.test(stored)
  ) {
    return stored;
  }
  return capabilityContentHash(row);
}

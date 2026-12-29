/**
 * P1-11（UX-AUDIT-2026-09-21）：从上传的应用 zip 中读取 manifest。
 *
 * 背景：git 路径的部署早就解析 manifest.json 并回填 app.manifest / entrypoint /
 * runtime（见 application.service.ts 的 deployFromGit）；但 zip 上传路径此前
 * 完全不解析 manifest——用户把 manifest 打进 zip，控制台却一无所知，entrypoint
 * 只能靠人填，填错就部署失败。
 *
 * 读取策略（对齐 zip-guard.util.ts 的"只读中央目录 + 目标条目"思路）：
 *   1. 从文件尾找 EOCD，拿到中央目录偏移/大小；
 *   2. 只读中央目录区，按优先级定位根目录 `manifest.json` → `manifest.yaml` /
 *      `manifest.yml` → 子目录同名（对齐 executor-python/manifest.py）；
 *   3. 按该条目 local header 找到数据起点，只读它声明的压缩字节，按需 inflate。
 * 全程不把 up-to-200MB 的包读进内存。
 *
 * YAML 用最小安全解析（只取顶层 entrypoint / runtime 的 key: value 标量行），
 * 返回与 JSON 分支同形的 JSON 文本，不引入依赖、不执行求值。
 *
 * 容错：找不到条目 / 损坏 / 非法 JSON / 无法解析的 YAML → 返回 null
 * （调用方只 warn，不阻断上传）。
 */
import * as fs from "fs";
import { inflateRawSync } from "zlib";

const SIG_LOCAL = 0x04034b50;
const SIG_CD = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const CD_HEADER_SIZE = 46;
const LOCAL_HEADER_FILENAME_LEN_OFFSET = 26;
/** EOCD 最长可含 64KB 注释；先读尾部 64KB 足够定位。 */
const EOCD_SCAN_TAIL = 64 * 1024;

function u16(buf: Buffer, off: number): number {
  return buf.readUInt16LE(off);
}
function u32(buf: Buffer, off: number): number {
  return buf.readUInt32LE(off);
}

function readRange(filePath: string, start: number, length: number): Buffer {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(length);
    let filled = 0;
    while (filled < length) {
      const n = fs.readSync(fd, buf, filled, length - filled, start + filled);
      if (n === 0) break;
      filled += n;
    }
    return filled === length ? buf : buf.subarray(0, filled);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 最小安全 YAML 解析：只提取顶层 `entrypoint` / `runtime` 的标量 `key: value` 行，
 * 去行内注释（引号内不截断）与成对引号；忽略缩进块、列表、flow 集合、块标量、
 * 未闭合引号等复杂结构。不执行任何求值，返回与 JSON 分支同形的 JSON 文本。
 */
function parseMinimalYamlManifest(text: string): string | null {
  const fields: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine || /^[ \t]/.test(rawLine)) continue;
    const match = /^(entrypoint|runtime)[ \t]*:[ \t]*(.*)$/.exec(rawLine);
    if (!match) continue;
    const value = match[2].trim();
    let quote: '"' | "'" | null = null;
    let commentAt = value.length;
    for (let i = 0; i < value.length; i++) {
      const ch = value[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === "#" && (i === 0 || /\s/.test(value[i - 1]))) {
        commentAt = i;
        break;
      }
    }
    if (quote) continue;
    let scalar = value.slice(0, commentAt).trim();
    if (
      scalar.length >= 2 &&
      ((scalar[0] === '"' && scalar[scalar.length - 1] === '"') ||
        (scalar[0] === "'" && scalar[scalar.length - 1] === "'"))
    ) {
      scalar = scalar.slice(1, -1).trim();
    }
    // 块标量 / flow 集合 / 锚点 / 标签等复杂结构不支持，避免误取半截值。
    if (!scalar || /^[|>{[&*!]/.test(scalar)) continue;
    fields[match[1]] = scalar;
  }
  return Object.keys(fields).length > 0 ? JSON.stringify(fields) : null;
}

/** 优先级：0=根 manifest.json，1=根 manifest.yaml/yml，2=子目录同名；负=不匹配。 */
function manifestPriority(name: string): number {
  if (name === "manifest.json") return 0;
  if (name === "manifest.yaml" || name === "manifest.yml") return 1;
  if (
    (name.endsWith("/manifest.json") ||
      name.endsWith("/manifest.yaml") ||
      name.endsWith("/manifest.yml")) &&
    !name.split("/").includes("..")
  ) {
    return 2;
  }
  return -1;
}

/**
 * 读取 zip 中 manifest 的条目文本（根目录 manifest.json → manifest.yaml/yml → 子目录同名）。
 * 返回 null 表示没有 manifest 或无法解析——调用方不应把它当错误。
 */
export function readManifestFromZip(zipPath: string): string | null {
  try {
    const stat = fs.statSync(zipPath);
    if (stat.size < 22) return null;

    // 1. 尾部找 EOCD
    const tailStart = Math.max(0, stat.size - EOCD_SCAN_TAIL);
    const tail = readRange(zipPath, tailStart, stat.size - tailStart);
    let eocdRel = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (u32(tail, i) === SIG_EOCD) {
        eocdRel = i;
        break;
      }
    }
    if (eocdRel < 0) return null;
    const cdCount = u16(tail, eocdRel + 10);
    const cdOffset = u32(tail, eocdRel + 16);
    const cdSize = u32(tail, eocdRel + 12);
    if (cdCount === 0 || cdSize === 0) return null;

    // 2. 读中央目录区
    const cd = readRange(zipPath, cdOffset, cdSize);

    let chosen: {
      localOffset: number;
      method: number;
      cSize: number;
      uSize: number;
      isYaml: boolean;
      priority: number;
    } | null = null;
    let off = 0;
    for (let seen = 0; seen < cdCount; seen++) {
      if (off + CD_HEADER_SIZE > cd.length || u32(cd, off) !== SIG_CD)
        return null;
      const method = u16(cd, off + 10);
      const cSize = u32(cd, off + 20);
      const uSize = u32(cd, off + 24);
      const localOffset = u32(cd, off + 42);
      const nameLen = u16(cd, off + 28);
      const extraLen = u16(cd, off + 30);
      const commentLen = u16(cd, off + 32);
      const name = cd.toString(
        "utf8",
        off + CD_HEADER_SIZE,
        off + CD_HEADER_SIZE + nameLen,
      );
      off += CD_HEADER_SIZE + nameLen + extraLen + commentLen;

      const priority = manifestPriority(name);
      if (priority < 0) continue;
      const entry = {
        localOffset,
        method,
        cSize,
        uSize,
        isYaml: !name.endsWith(".json"),
        priority,
      };
      if (chosen === null || priority < chosen.priority) chosen = entry;
      if (priority === 0) break;
    }
    if (!chosen) return null;

    // 3. 读 local header，定位数据起点
    const localHead = readRange(zipPath, chosen.localOffset, 30);
    if (localHead.length < 30 || u32(localHead, 0) !== SIG_LOCAL) return null;
    const localNameLen = u16(localHead, LOCAL_HEADER_FILENAME_LEN_OFFSET);
    const localExtraLen = u16(localHead, LOCAL_HEADER_FILENAME_LEN_OFFSET + 2);
    const dataStart = chosen.localOffset + 30 + localNameLen + localExtraLen;
    // 防御：声明的压缩大小不能离谱（manifest 文本上限 1MiB）
    if (chosen.cSize <= 0 || chosen.cSize > 1024 * 1024) return null;
    // 声明的解压大小同样设上限——否则一个谎报 uSize 的条目会让我们把
    // 极小压缩体膨胀成 GB 级堆分配（manifest 文本本就极小，1MiB 绰绰有余）。
    // 2026-09-23 OOM 事故：此类无界 inflate 曾把 admin-api 撑爆。
    const MANIFEST_MAX_BYTES = 1024 * 1024;
    if (chosen.uSize > MANIFEST_MAX_BYTES) return null;
    const payload = readRange(zipPath, dataStart, chosen.cSize);
    if (payload.length < chosen.cSize) return null;

    let text: string;
    if (chosen.method === 0) {
      text = payload.toString("utf8");
    } else if (chosen.method === 8) {
      try {
        text = inflateRawSync(payload, {
          maxOutputLength: MANIFEST_MAX_BYTES,
        }).toString("utf8");
      } catch {
        return null;
      }
    } else {
      return null;
    }
    return chosen.isYaml ? parseMinimalYamlManifest(text) : text;
  } catch {
    return null;
  }
}

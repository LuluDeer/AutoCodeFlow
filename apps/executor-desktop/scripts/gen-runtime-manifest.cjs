#!/usr/bin/env node
// C4（Wave 28）：生成 `resources/runtime-manifest.json` —— 桌面端**按需下载**链路唯一
// 缺的那块「构建期产物」。
//
// ## 为什么需要它
//
// `src/main/runtime-provisioner.ts` 的头注（26-28 行）写着清单是「构建期产物，见
// electron-builder.yml 的 extraResources」，`src/main/index.ts` 的 `runtimeManifestPath()`
// 打包态读 `<resourcesPath>/runtime-manifest.json`——但此前**没有任何脚本产出它**，
// `electron-builder.yml` 的 extraResources 也没有对应条目。结果就是 provisioner 永远
// 返回 `reason=config`（「清单不可读」），Wave 23 建好的 downloader/archive/provisioner
// 与托盘下载状态机一次都没真正跑起来。
//
// 本脚本补的就是这一环：从**已 staged 的 playwright registry 目录**（或一个本地 zip）
// 算出 revision / zip 的 sha256+sizeBytes / 逐文件 `contents`，写出符合 `RuntimeManifest`
// 形状的 JSON，并（可选）同时产出一个**确定性**的 zip 供上传 CDN。
//
// ## 清单形状（与 src/main/runtime-downloader.ts 的 parseRuntimeManifest 严格对齐）
//
// ```json
// {
//   "runtime": "playwright",
//   "revision": "chromium_headless_shell-1255",
//   "files": [
//     {
//       "type": "archive",
//       "name": "chromium_headless_shell-1255.zip",
//       "url": "https://cdn.example.com/playwright/chromium_headless_shell-1255.zip",
//       "sha256": "<zip 的 sha256>",
//       "sizeBytes": 266123456,
//       "contents": [
//         { "path": "chrome-headless-shell-mac-arm64/chrome-headless-shell", "sha256": "…", "sizeBytes": 123456 }
//       ]
//     }
//   ]
// }
// ```
//
// **`contents` 的 path 相对归档根，归档根落到 revision 目录**（`target` 缺省 = `''`）：
// provisioner 把 zip 安全解压到 staging 后换入 `<userData>/runtime/playwright/<revision>/`，
// 而 `index.ts` 的 `provisionedBrowsersRoot()` 取 revision 目录的**上级**当
// `PLAYWRIGHT_BROWSERS_PATH`——playwright 要的正是 registry 形态
// `<root>/chromium_headless_shell-<rev>/<chrome-headless-shell-…>/…`。因此 zip 的成员名
// 必须**相对 revision 目录**（不要把 `chromium_headless_shell-1255/` 顶层目录打进去，
// 否则解出来的布局会多一层，launch 会 Executable doesn't exist）。`--zip` 模式会拿
// 中央目录逐条核对这一点（见 assertZipMatchesFiles）。
//
// ## 诚实边界（不要误读）
//
//   · **本仓没有生产 CDN 地址、也没有远端 zip**。本脚本只负责「按约定算字节、写清单」，
//     不编造 URL、不上传。`--base-url`（或 env `ACF_RUNTIME_CDN_BASE`）必须显式给出；
//     没给就报错退出（**不产出坏清单**，也不产出「空清单」——`parseRuntimeManifest`
//     要求 `files` 非空，空清单只会把「缺清单」的清晰失败换成「清单非法」）。
//   · **CDN 上的 zip 必须由本脚本（或逐字节等价的输入）产出**。CI 会重算出 zip 的
//     sha256 写进清单，但**不上传**：发布者要把同一份 zip 传到 `--base-url` 下，否则
//     客户端会在下载后按 sha256 判 `integrity` 失败（fail-closed，不会进 worker）。
//     store-only 形态（默认）保证同输入 ⇒ 同字节，重算得到的 sha 才可信。
//   · 只描述 **chromium_headless_shell-<rev> 这一个 registry 目录**。ffmpeg-<rev>（
//     recordVideo 用）是 registry 里的**另一个同级目录**，而 provisioner 只能往
//     `<registry>/<revision>` 里落位（清单的 `target` 不允许 `..`），所以本切片交付的
//     清单覆盖不到它 —— 瘦身路径下「录视频」能力会如实不可用，需要另立的清单/运行时
//     约定（不在本切片）。脚本发现 ffmpeg 目录时会打印提示，不静默。
//   · 内存：逐文件读进内存再拼 zip，峰值 ≈ 源目录体积 × 2（headless-shell 约
//     250–320 MB ⇒ 峰值 600 MB 量级）。CI（7 GB）与本机都可承受；若未来要支持 GB 级
//     运行时，应改成流式写盘（届时记得连 `contents` 的 sha 计算一起改）。
//
// ## 用法
//
// ```
// node scripts/gen-runtime-manifest.cjs \
//   --playwright-dir resources/playwright \
//   --base-url https://cdn.example.com/playwright \
//   --zip-out dist/runtime-archive.zip        # 可选：同时产出待上传的 zip
// ```
//
// 参数见 `--help`。退出码：0 = 成功 / `--optional` 跳过；1 = 输入或配置错误（**没有
// 写出任何文件**）；2 = 非预期异常（也没有写出任何文件）。
//
// 零依赖（只用 node 内置模块）：与 scripts/bundle-agent-worker.cjs / bundle-preload.cjs
// 同一纪律——构建脚本不许把新依赖带进桌面包的供应链面。
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const DESKTOP = path.resolve(__dirname, '..');
/** 默认落点：electron-builder.yml 的 extraResources 从这里取（打包态落在 resources 根）。 */
const DEFAULT_OUTPUT = path.join(DESKTOP, 'resources', 'runtime-manifest.json');
/** 默认扫描面：bundle-agent-worker.cjs 把浏览器 staged 到这里（registry 形态）。 */
const DEFAULT_PLAYWRIGHT_DIR = path.join(DESKTOP, 'resources', 'playwright');
/** registry 目录名前缀（playwright 的 headless-shell 目标；rev 随版本变化，只认前缀）。 */
const REVISION_PREFIX = 'chromium_headless_shell-';
/** registry 里与 revision 同级、但本切片清单覆盖不到的目标（提示用）。 */
const SIBLING_TARGET_PREFIXES = ['ffmpeg-', 'chromium-', 'firefox-', 'webkit-'];
/** bundle 内联的 playwright-core（browsers.json 决定 registry 目录编号）。 */
const DEFAULT_CORE_DIR = path.join(DESKTOP, 'node_modules', 'playwright-core');

const SHA256_RE = /^[0-9a-f]{64}$/i;
const MAX_ENTRIES = 65535; // zip 中央目录条目数字段是 u16（本脚本不写 ZIP64）
const MAX_MEMBER_BYTES = 0xffffffff; // 同上：单文件 32 位

/** 输入/配置错误（CLI 映射为退出码 1）。**任何一条都在写出文件之前抛**。 */
class ManifestError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ManifestError';
    this.code = 'E_INPUT';
  }
}

function fail(message) {
  throw new ManifestError(message);
}

/* ───────────────────────────── 路径口径 ───────────────────────────── */

/**
 * 归档内相对路径的口径校验（与 `src/main/runtime-archive.ts` 的
 * `normalizeArchiveRelativePath` 同一判据；selftest 用**真解压器/真解析器**交叉验证
 * 生成物，故此处只需保证「我们打出来的成员名一定过得了那道闸」）。
 *
 * 拒绝：空串、NUL、绝对路径、盘符（含 `C:foo`）、`..` 片段、Windows 保留设备名。
 */
function safeRelativePath(name) {
  if (typeof name !== 'string') return null;
  const raw = name.trim();
  if (raw === '' || raw.includes('\0')) return null;
  if (raw.startsWith('/') || raw.startsWith('\\')) return null;
  if (/^[A-Za-z]:/.test(raw)) return null;
  const segments = raw.split(/[\\/]+/).filter((segment) => segment !== '' && segment !== '.');
  if (segments.some((segment) => segment === '..')) return null;
  const reserved = new Set([
    'con', 'prn', 'aux', 'nul',
    ...Array.from({ length: 9 }, (_, index) => `com${String(index + 1)}`),
    ...Array.from({ length: 9 }, (_, index) => `lpt${String(index + 1)}`),
  ]);
  for (const segment of segments) {
    if (reserved.has(segment.split('.')[0].toLowerCase())) return null;
  }
  return segments.join('/');
}

/** manifest 条目的 `name` 是**单段**文件名（runtime-downloader 的 isSafeSegment 口径）。 */
function safeSegmentName(name) {
  if (typeof name !== 'string') return null;
  const value = name.trim();
  if (value === '' || value === '.' || value === '..') return null;
  if (value.includes('\0') || value.includes('/') || value.includes('\\')) return null;
  return value;
}

/* ─────────────────────── revision ↔ browsers.json 一致性 ─────────────────────── */

/**
 * 读 `playwright-core/browsers.json`，算出「随包 worker 期待的 headless-shell 目录名」。
 *
 * 为什么要有这一步（docs/plan/desktop-package-slimming.md §5 守卫③）：
 * registry 目录编号由 **bundle 内联的 playwright-core** 决定。清单里写了一个
 * `chromium_headless_shell-1255`、而 worker 的 core 期待 1300 时，客户端会「下载成功、
 * 落位成功、launch 时 Executable doesn't exist」——用户侧只有一次莫名的能力不可用。
 * 生成侧把它变成构建期的一句人话。
 */
function expectedHeadlessShellDirs(coreDir) {
  const browsersJson = path.join(coreDir, 'browsers.json');
  let raw;
  try {
    raw = fs.readFileSync(browsersJson, 'utf8');
  } catch {
    return { available: false, dirs: [], reason: `读不到 ${browsersJson}` };
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (error) {
    return { available: false, dirs: [], reason: `${browsersJson} 不是合法 JSON（${String(error && error.message ? error.message : error)}）` };
  }
  const browsers = Array.isArray(doc && doc.browsers) ? doc.browsers : [];
  const dirs = browsers
    .filter((entry) => entry && typeof entry.name === 'string' && entry.name.startsWith('chromium-headless-shell'))
    .map((entry) => `${String(entry.name).replace(/-/g, '_')}-${String(entry.revision)}`)
    .filter((name) => safeSegmentName(name) !== null);
  return { available: true, dirs, reason: null };
}

/* ───────────────────────────── 输入发现 ───────────────────────────── */

function readDirEntries(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    const code = error && typeof error === 'object' ? error.code : null;
    if (code === 'ENOENT') {
      fail(`playwright 目录不存在：${dir}（先跑 \`npm run build:agent-worker\` 或 ACF_BUNDLE_PLAYWRIGHT=1 下载浏览器）`);
    }
    fail(`无法读取 playwright 目录：${dir}（${String(error && error.message ? error.message : error)}）`);
  }
  return [];
}

/**
 * 找 revision 目录：`<playwright-dir>/chromium_headless_shell-<rev>`。
 *
 * 多于一个候选 = 说明 registry 里混了不同版本的浏览器（陈旧产物没清掉），此时**报错**
 * 而不是「挑一个」：清单写进安装包后会被所有用户按 sha256 校验，猜错 revision 等于
 * 让整条按需下载链路只失败一次（而且是在用户机器上）。
 */
function findRevisionDir(playwrightDir, explicitRevision) {
  const entries = readDirEntries(playwrightDir);
  if (explicitRevision) {
    const safe = safeSegmentName(explicitRevision);
    if (safe === null) fail(`--revision 非法（须为单段目录名）：${String(explicitRevision)}`);
    const candidate = path.join(playwrightDir, safe);
    let stat;
    try {
      stat = fs.lstatSync(candidate);
    } catch {
      fail(`--revision ${safe} 在 ${playwrightDir} 下不存在`);
    }
    if (!stat.isDirectory()) fail(`--revision ${safe} 在 ${playwrightDir} 下不是目录`);
    return safe;
  }
  const candidates = entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(REVISION_PREFIX))
    .map((entry) => entry.name)
    .sort();
  if (candidates.length === 0) {
    fail(
      `playwright 目录里没有 ${REVISION_PREFIX}<rev> 子目录：${playwrightDir}（目录内容：${
        entries.map((entry) => entry.name).join(', ') || '空'
      }）`,
    );
  }
  if (candidates.length > 1) {
    fail(
      `playwright 目录里有 ${String(candidates.length)} 个 ${REVISION_PREFIX}<rev> 候选（${
        candidates.join(', ')
      }）——标准产物应只有一个；确需指定请用 --revision`,
    );
  }
  return candidates[0];
}

/**
 * 遍历 revision 目录下的**普通文件**，返回 `{ files, skipped }`。
 *
 * 纪律：
 *   · 用 `lstatSync`，**不跟随符号链接**：registry 里偶见 `chrome-headless-shell → …`
 *     之类的绝对/相对链接，跟随它会把 revision 之外的文件（甚至整机文件）打进归档；
 *     链接与非常规文件一律跳过并如实回报（由调用方打印，不静默）。
 *   · 目录条目不进 zip（解压器按成员父路径自行 mkdir），空目录因此不表达——playwright
 *     的 registry 没有「必须存在的空目录」契约，实测不受影响。
 *   · 成员名一律由 `safeRelativePath` 归一；归一失败 = 拒绝（宁可不生成清单）。
 */
function collectRevisionFiles(revisionDir) {
  const files = [];
  const skipped = [];
  const stack = [{ abs: revisionDir, rel: '' }];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current.abs, { withFileTypes: true });
    } catch (error) {
      fail(`读取目录失败：${current.abs}（${String(error && error.message ? error.message : error)}）`);
    }
    for (const entry of entries) {
      const abs = path.join(current.abs, entry.name);
      const relRaw = current.rel === '' ? entry.name : `${current.rel}/${entry.name}`;
      let stat;
      try {
        stat = fs.lstatSync(abs);
      } catch (error) {
        fail(`lstat 失败：${abs}（${String(error && error.message ? error.message : error)}）`);
      }
      if (stat.isSymbolicLink()) {
        skipped.push({ path: relRaw, reason: 'symbolic-link' });
        continue;
      }
      if (stat.isDirectory()) {
        stack.push({ abs, rel: relRaw });
        continue;
      }
      if (!stat.isFile()) {
        skipped.push({ path: relRaw, reason: 'not-regular-file' });
        continue;
      }
      const safe = safeRelativePath(relRaw);
      if (safe === null) fail(`文件路径不安全，拒绝打归档：${abs}（归一后的相对路径含绝对路径/.. /保留名）`);
      if (stat.size > MAX_MEMBER_BYTES) fail(`单文件超过 zip 32 位上限（${String(stat.size)} 字节）：${abs}`);
      files.push({ path: safe, abs, sizeBytes: stat.size });
    }
  }
  // 字节序（不是 localeCompare）：排序必须与机器 locale 无关，否则「同输入同输出」不成立。
  files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  skipped.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  if (files.length === 0) fail(`revision 目录里一个普通文件都没有：${revisionDir}`);
  return { files, skipped };
}

/* ───────────────────────────── sha256 ───────────────────────────── */

function sha256Of(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha256OfFile(filePath) {
  const buffer = fs.readFileSync(filePath);
  return { sha256: sha256Of(buffer), sizeBytes: buffer.length, buffer };
}

/* ───────────────────────────── zip 写入（确定性） ───────────────────────────── */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32（IEEE 802.3 / zip 规范；与 runtime-archive 的 crc32Of 同算法）。 */
function crc32(buffer) {
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) {
    crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 固定 DOS 时间戳：1980-01-01 00:00:00（DOS date 0x0021）——与机器时钟无关。 */
const DOS_DATE = 0x0021;
const DOS_TIME = 0x0000;
/** 成员权限：0o100755（普通文件 + 可执行）——Chromium 的二进制必须可 spawn，且固定值保证确定性。 */
const MEMBER_MODE = 0o100755;

/**
 * 构建**确定性** zip。默认 store-only（不压缩）：
 *
 *   · 成员名排序固定、时间戳固定、权限位固定、无 extra field ⇒ 同一组文件在任何机器/
 *     任何 Node 版本上都得到**逐字节相同**的归档。这是「CI 重算 sha 写清单、发布者上传
 *     zip」这套流程成立的前提（见文件头注）。
 *   · `deflate: true`（CLI `--deflate`）会把成员压成 deflate(8)：体积更小，但输出取决于
 *     zlib 实现——跨版本/跨平台**不保证**逐字节一致。只应在「zip 只生成一次、清单用
 *     `--zip` 从同一份文件算哈希」时开启。
 */
function buildDeterministicZip(members, options = {}) {
  if (!Array.isArray(members) || members.length === 0) fail('zip 至少需要一个成员');
  if (members.length > MAX_ENTRIES) fail(`zip 成员数 ${String(members.length)} 超过 u16 上限 ${String(MAX_ENTRIES)}`);
  const deflate = options.deflate === true;

  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const member of members) {
    const name = safeRelativePath(member.path);
    if (name === null) fail(`zip 成员名不安全：${String(member.path)}`);
    if (!Buffer.isBuffer(member.data)) fail(`zip 成员 ${name} 的 data 不是 Buffer`);
    const data = member.data;
    const crc = crc32(data);
    const compressed = deflate ? zlib.deflateRawSync(data, { level: 9 }) : data;
    const method = deflate ? 8 : 0;

    const nameBuffer = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed（deflate/store 都只到 2.0）
    local.writeUInt16LE(0x0800, 6); // GP flag：UTF-8 成员名（其余位全 0，尤其不能是加密位）
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28); // extra field 长度

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 30, 4); // version made by：UNIX(3) / 3.0
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk start
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE((MEMBER_MODE << 16) >>> 0, 38); // external attrs（unix mode 在高 16 位）
    central.writeUInt32LE(offset, 42);

    localParts.push(local, nameBuffer, compressed);
    centralParts.push(central, nameBuffer);
    offset += local.length + nameBuffer.length + compressed.length;
    if (offset > 0xffffffff) fail('zip 总字节超过 32 位上限（本脚本不写 ZIP64）');
  }

  const centralBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // 本盘号
  eocd.writeUInt16LE(0, 6); // 中央目录起始盘
  eocd.writeUInt16LE(members.length, 8);
  eocd.writeUInt16LE(members.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // 注释长度

  return Buffer.concat([...localParts, centralBuffer, eocd]);
}

/**
 * 读 zip 的中央目录（只读不改，用于 `--zip` 的布局核对）。
 *
 * 刻意不实现完整解压：provisioner 侧已有严格解压器，这里只需要「成员名/尺寸/CRC」三样
 * 就能判定「要上传的 zip 与清单声明的是不是同一份产物」。
 */
function listZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) fail('给定的 zip 不是 Buffer 或过短');
  let eocdOffset = -1;
  const scanFloor = Math.max(0, buffer.length - 65557);
  for (let cursor = buffer.length - 22; cursor >= scanFloor; cursor -= 1) {
    if (buffer.readUInt32LE(cursor) === 0x06054b50) {
      eocdOffset = cursor;
      break;
    }
  }
  if (eocdOffset < 0) fail('给定的 zip 不含 EOCD（截断或不是 zip）');
  const total = buffer.readUInt16LE(eocdOffset + 10);
  let cursor = buffer.readUInt32LE(eocdOffset + 16);
  const entries = [];
  for (let index = 0; index < total; index += 1) {
    if (cursor + 46 > buffer.length) fail('zip 中央目录越界（截断）');
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) fail(`zip 中央目录条目 ${String(index)} 签名非法`);
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const sizeBytes = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const nameStart = cursor + 46;
    const name = buffer.toString('utf8', nameStart, nameStart + nameLength);
    entries.push({ name, flags, method, crc32: crc, compressedSize, sizeBytes });
    cursor = nameStart + nameLength + extraLength + commentLength;
  }
  return entries;
}

/**
 * `--zip` 模式的布局核对：要上传的 zip 必须与「清单声明的 contents」逐条对上。
 *
 * 判据（全部硬失败）：成员名缺失 / 尺寸不符 / CRC32 不符 / 加密位被置 / 压缩方法不是
 * store|deflate。多出来的成员只 warn（解压侧的 verifyExtractedArchive 允许清单是子集）。
 */
function assertZipMatchesFiles(zipEntries, expectedFiles, zipPath) {
  const byName = new Map();
  for (const entry of zipEntries) {
    if (entry.flags & 0x0001) fail(`zip 成员已加密，provisioner 会拒绝：${zipPath} 的 ${entry.name}`);
    if (entry.method !== 0 && entry.method !== 8) fail(`zip 成员使用了不支持的压缩方法 ${String(entry.method)}：${entry.name}`);
    byName.set(entry.name, entry);
  }
  const missing = [];
  for (const file of expectedFiles) {
    const entry = byName.get(file.path);
    if (!entry) {
      missing.push(file.path);
      continue;
    }
    if (entry.sizeBytes !== file.sizeBytes) {
      fail(`zip 成员尺寸与目录文件不符：${file.path}（zip ${String(entry.sizeBytes)} vs 盘上 ${String(file.sizeBytes)}）— 这份 zip 不是从该目录打出来的`);
    }
    if (entry.crc32 !== crc32(file.buffer)) {
      fail(`zip 成员内容与目录文件不符（CRC32 不一致）：${file.path} — 这份 zip 不是从该目录打出来的`);
    }
  }
  if (missing.length > 0) {
    fail(
      `zip 缺少清单声明的 ${String(missing.length)} 个成员（示例：${missing.slice(0, 5).join(', ')}）——` +
        '常见原因：把 chromium_headless_shell-<rev> 顶层目录也打进了 zip（成员名必须相对 revision 目录）',
    );
  }
  const declared = new Set(expectedFiles.map((file) => file.path));
  const extra = zipEntries.map((entry) => entry.name).filter((name) => !declared.has(name));
  return { extra };
}

/* ───────────────────────────── 清单组装 ───────────────────────────── */

function normalizeBaseUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    fail('缺 CDN 基址：请显式传 --base-url 或设置 env ACF_RUNTIME_CDN_BASE（本脚本不编造 URL）');
  }
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    fail(`CDN 基址不是合法 URL：${String(value)}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') fail(`CDN 基址只允许 http/https：${parsed.protocol}`);
  if (parsed.search !== '' || parsed.hash !== '') fail(`CDN 基址不能带 query/hash：${String(value)}`);
  const base = parsed.toString().replace(/\/+$/, '');
  if (base === '' || base === parsed.origin) {
    // origin 形态（https://cdn.example.com）也是合法的基址。
    return parsed.origin;
  }
  return base;
}

/**
 * 组装清单对象（纯函数，不做 IO）。`files` 只有一个 archive 条目：
 * 一个 revision 目录 = 一份 zip；多条目会把「同一 URL 前缀 + 不同 target」的复杂度
 * 提前引入，而 provisioner 当前只支持单 revision 落位。
 */
function buildManifest(options) {
  const { runtime, revision, zipName, baseUrl, zipBytes, contents } = options;
  const safeRuntime = safeSegmentName(runtime ?? 'playwright');
  if (safeRuntime === null) fail(`runtime 名非法（须为单段）：${String(runtime)}`);
  const safeRevision = safeSegmentName(revision);
  if (safeRevision === null) fail(`revision 非法（须为单段）：${String(revision)}`);
  const safeZipName = safeSegmentName(zipName);
  if (safeZipName === null) fail(`zip 文件名非法（须为单段文件名）：${String(zipName)}`);
  if (!safeZipName.toLowerCase().endsWith('.zip')) fail(`zip 文件名须以 .zip 结尾：${safeZipName}`);
  if (!Buffer.isBuffer(zipBytes) || zipBytes.length === 0) fail('zip 字节为空');
  const base = normalizeBaseUrl(baseUrl);
  if (!Array.isArray(contents) || contents.length === 0) {
    // contents 缺省 = 每次进程启动整包重下（provisioner 的复用判定失灵）。生成侧**永不**
    // 产出这种清单：见 runtime-downloader.ts 的 contents 注释与 provisioner 的 ① 步。
    fail('contents 不能为空：没有逐文件 sha256，provisioner 每次启动都会整包重下');
  }
  const seen = new Set();
  const parsedContents = contents.map((content) => {
    const safePath = safeRelativePath(content.path);
    if (safePath === null) fail(`contents 的 path 不安全：${String(content.path)}`);
    if (seen.has(safePath)) fail(`contents 的 path 重复：${safePath}`);
    seen.add(safePath);
    const sha = typeof content.sha256 === 'string' ? content.sha256.trim().toLowerCase() : '';
    if (!SHA256_RE.test(sha)) fail(`contents 的 sha256 非法：${safePath}`);
    if (!Number.isInteger(content.sizeBytes) || content.sizeBytes <= 0) {
      fail(`contents 的 sizeBytes 须为正整数：${safePath}`);
    }
    return { path: safePath, sha256: sha, sizeBytes: content.sizeBytes };
  });

  const entry = {
    type: 'archive',
    name: safeZipName,
    url: `${base}/${safeZipName}`,
    sha256: sha256Of(zipBytes),
    sizeBytes: zipBytes.length,
    // target 缺省（= ''）：归档根直接落到 revision 目录本身，即 registry 布局。
    contents: parsedContents,
  };
  return { runtime: safeRuntime, revision: safeRevision, files: [entry] };
}

/** 清单 JSON 文本（2 空格缩进 + 末尾换行）：同一输入 ⇒ 同一字节。 */
function formatManifestJson(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * 端到端：发现 revision → 收集文件 → 计算 zip（或核对给定 zip）→ 组装清单。
 *
 * 只做 IO 读取；**写文件由调用方（CLI）在成功后一次完成**，失败路径绝不落盘。
 */
function generate(options = {}) {
  const playwrightDir = path.resolve(options.playwrightDir ?? DEFAULT_PLAYWRIGHT_DIR);
  const baseUrl = options.baseUrl ?? process.env.ACF_RUNTIME_CDN_BASE ?? '';
  const runtime = options.runtime ?? 'playwright';

  // ① 先验配置：没有 CDN 基址就没必要读盘（也避免「扫描 300 MB 后才发现缺 URL」）。
  const normalizedBase = normalizeBaseUrl(baseUrl);
  const revision = findRevisionDir(playwrightDir, options.revision);
  const revisionDir = path.join(playwrightDir, revision);

  // ①' revision ↔ 随包 playwright-core 的一致性（缺省只 WARN，发布流水线加
  //     `--require-revision-match` 升成硬闸）。见 expectedHeadlessShellDirs 的头注。
  const coreDir = path.resolve(options.playwrightCoreDir ?? DEFAULT_CORE_DIR);
  const requireRevisionMatch = options.requireRevisionMatch === true;
  const expected = expectedHeadlessShellDirs(coreDir);
  let revisionCheck;
  if (!expected.available) {
    if (requireRevisionMatch) {
      fail(
        `要求 revision 与 browsers.json 一致，但${expected.reason}——registry 目录编号由随包 playwright-core 决定，无法核对就不能发清单`,
      );
    }
    revisionCheck = {
      required: false,
      matched: null,
      expected: [],
      note: `${expected.reason}（跳过 revision 一致性核对；发布流水线应加 --require-revision-match）`,
    };
  } else if (expected.dirs.includes(revision)) {
    revisionCheck = { required: requireRevisionMatch, matched: true, expected: expected.dirs, note: null };
  } else {
    const message =
      `清单 revision ${revision} 不在随包 playwright-core 期待的 ${expected.dirs.length > 0 ? expected.dirs.join(' / ') : '（空表）'} 里` +
      '——客户端会「下载成功、落位成功，launch 时 Executable doesn\'t exist」';
    if (requireRevisionMatch) fail(message);
    revisionCheck = { required: false, matched: false, expected: expected.dirs, note: message };
  }

  const siblings = readDirEntries(playwrightDir)
    .filter((entry) => entry.isDirectory() && entry.name !== revision)
    .map((entry) => entry.name)
    .filter((name) => SIBLING_TARGET_PREFIXES.some((prefix) => name.startsWith(prefix)))
    .sort();

  // ② 逐文件**只读一次**：同一份 buffer 既算 sha256（`contents` 的来源）又进 zip。
  //    文件在 lstat 与读取之间被改动时，以读到的字节为准（sha 与 zip 因而永远自洽——
  //    清单声明的字节就是归档里的字节，这是 `contents` 校验能过的前提）。
  const collected = collectRevisionFiles(revisionDir);
  const files = collected.files.map((file) => {
    const read = sha256OfFile(file.abs);
    return { path: file.path, sha256: read.sha256, sizeBytes: read.sizeBytes, buffer: read.buffer };
  });
  const contents = files.map((file) => ({ path: file.path, sha256: file.sha256, sizeBytes: file.sizeBytes }));

  // ③ zip：给定 zip 就只核对，否则按确定性口径现场打一份。
  const zipName = options.zipName ?? `${revision}.zip`;
  let zipBytes;
  let zipExtra = [];
  if (options.zipPath !== undefined) {
    const zipPath = path.resolve(options.zipPath);
    let raw;
    try {
      raw = fs.readFileSync(zipPath);
    } catch (error) {
      fail(`读不到 --zip 指定的归档：${zipPath}（${String(error && error.message ? error.message : error)}）`);
    }
    zipBytes = raw;
    const checked = assertZipMatchesFiles(listZipEntries(raw), files, zipPath);
    zipExtra = checked.extra;
  } else {
    zipBytes = buildDeterministicZip(
      files.map((file) => ({ path: file.path, data: file.buffer })),
      { deflate: options.deflate === true },
    );
  }

  const manifest = buildManifest({
    runtime,
    revision,
    zipName,
    baseUrl: normalizedBase,
    zipBytes,
    contents,
  });

  return {
    manifest,
    revision,
    revisionDir,
    revisionCheck,
    files: files.map((file) => ({ path: file.path, sha256: file.sha256, sizeBytes: file.sizeBytes })),
    skipped: collected.skipped,
    siblings,
    zipBytes,
    zipExtra,
  };
}

/* ───────────────────────────── 落盘 ───────────────────────────── */

/** 原子写：先写 `<out>.tmp-<pid>` 再 rename，半截文件绝不冒充清单。 */
function writeFileAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp-${String(process.pid)}`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* 临时文件可能根本没写出来 */
    }
    fail(`写出失败：${filePath}（${String(error && error.message ? error.message : error)}）`);
  }
}

/* ───────────────────────────── CLI ───────────────────────────── */

const USAGE = `用法：node scripts/gen-runtime-manifest.cjs [选项]

  --playwright-dir <dir>   已 staged 的 playwright registry 目录
                           （默认 apps/executor-desktop/resources/playwright）
  --playwright-core-dir <dir>  browsers.json 的来源（默认 node_modules/playwright-core）；
                           只用于 revision 一致性核对
  --require-revision-match revision 必须等于 browsers.json 里的 headless-shell 目录名，
                           否则硬失败（发布流水线用；缺省只 WARN，便于本地实验）
  --base-url <url>         CDN 基址，http/https；也可用 env ACF_RUNTIME_CDN_BASE
  --runtime <name>         运行时名（默认 playwright）
  --revision <name>        revision 目录名（默认取 <playwright-dir>/chromium_headless_shell-<rev>）
  --zip-name <name>        zip 文件名（默认 <revision>.zip；必须是单段 + .zip）
  --zip <path>             用已存在的 zip（即将上传的那份）算 sha256/sizeBytes，
                           并逐条核对它确实是从 --playwright-dir 打出来的
  --zip-out <path>         顺便把生成的 zip 写到该路径（发布时上传它；不传则不落盘）
  --deflate                用 deflate(8) 压缩成员（默认 store-only；跨版本不保证逐字节一致）
  --out <path>             清单落点（默认 apps/executor-desktop/resources/runtime-manifest.json）
  --optional               未配置 CDN 基址时**跳过并退出 0**（不写任何文件）。只在
                           手工/脚本调用时有意义；release-desktop.yml 自己判 env 后
                           才调用，所以不要在那儿加它。注意：基址已配置但目录/文件
                           缺失仍然硬失败（不吞真错配置）
  --quiet                  只打印一行结论
  --help                   打印本帮助

退出码：0 = 成功或 --optional 跳过；1 = 输入/配置错误（未写出任何文件）；2 = 非预期异常
`;

function parseArgs(argv) {
  const options = {
    playwrightDir: undefined,
    baseUrl: undefined,
    runtime: undefined,
    revision: undefined,
    zipName: undefined,
    zipPath: undefined,
    zipOut: undefined,
    out: undefined,
    deflate: false,
    requireRevisionMatch: false,
    optional: false,
    quiet: false,
    help: false,
  };
  const valueFlags = {
    '--playwright-dir': 'playwrightDir',
    '--playwright-core-dir': 'playwrightCoreDir',
    '--base-url': 'baseUrl',
    '--runtime': 'runtime',
    '--revision': 'revision',
    '--zip-name': 'zipName',
    '--zip': 'zipPath',
    '--zip-out': 'zipOut',
    '--out': 'out',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    const eq = raw.indexOf('=');
    const flag = eq >= 0 && raw.startsWith('--') ? raw.slice(0, eq) : raw;
    const inline = eq >= 0 && raw.startsWith('--') ? raw.slice(eq + 1) : undefined;
    if (flag === '--help' || flag === '-h') {
      options.help = true;
      continue;
    }
    if (flag === '--deflate') {
      options.deflate = true;
      continue;
    }
    if (flag === '--require-revision-match') {
      options.requireRevisionMatch = true;
      continue;
    }
    if (flag === '--optional') {
      options.optional = true;
      continue;
    }
    if (flag === '--quiet') {
      options.quiet = true;
      continue;
    }
    const key = valueFlags[flag];
    if (key === undefined) fail(`未知参数：${raw}（--help 看用法）`);
    const value = inline !== undefined ? inline : argv[(index += 1)];
    if (value === undefined || value === '' || (inline === undefined && String(value).startsWith('--'))) {
      fail(`参数 ${flag} 缺值`);
    }
    options[key] = value;
  }
  return options;
}

/**
 * CLI 主体。返回退出码（不直接 process.exit，便于 selftest 在进程内跑真实逻辑）。
 *
 * `--optional` 的语义刻意收窄：**只有「基址没配」才跳过**。基址配了但目录/文件缺失仍
 * 硬失败——否则「CI 上 CDN 已配好、浏览器却没 staged」会静默产出一个将来必然
 * `config` 失败的安装包。
 */
function runCli(argv, io = {}) {
  const out = io.out ?? process.stdout;
  const err = io.err ?? process.stderr;
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    err.write(`[runtime-manifest] ERROR: ${error instanceof ManifestError ? error.message : String(error)}\n`);
    return 1;
  }
  if (options.help) {
    out.write(USAGE);
    return 0;
  }
  const baseUrl = options.baseUrl ?? process.env.ACF_RUNTIME_CDN_BASE ?? '';
  if (String(baseUrl).trim() === '' && options.optional) {
    out.write(
      '[runtime-manifest] SKIP: ACF_RUNTIME_CDN_BASE 未配置 —— 不生成 runtime-manifest.json（按需下载链路保持 reason=config，与今日行为一致）\n',
    );
    return 0;
  }
  let generated;
  try {
    generated = generate(options);
  } catch (error) {
    const message = error instanceof ManifestError ? error.message : String(error && error.stack ? error.stack : error);
    err.write(`[runtime-manifest] ERROR: ${message}\n`);
    if (!(error instanceof ManifestError)) err.write('[runtime-manifest] 未预期异常 —— 未写出任何清单文件\n');
    return error instanceof ManifestError ? 1 : 2;
  }

  const outPath = options.out === undefined ? DEFAULT_OUTPUT : path.resolve(options.out);
  const json = formatManifestJson(generated.manifest);
  try {
    writeFileAtomic(outPath, json);
    if (options.zipOut !== undefined) writeFileAtomic(path.resolve(options.zipOut), generated.zipBytes);
  } catch (error) {
    err.write(`[runtime-manifest] ERROR: ${error instanceof ManifestError ? error.message : String(error)}\n`);
    return 1;
  }

  const entry = generated.manifest.files[0];
  for (const skipped of generated.skipped) {
    // 跳过项必须可见：符号链接/特殊文件不进归档是安全纪律，但「少了几个文件」不能无声。
    out.write(`[runtime-manifest] WARN: 跳过 ${skipped.reason}：${skipped.path}\n`);
  }
  if (generated.siblings.length > 0) {
    out.write(
      `[runtime-manifest] NOTE: registry 里还有同级目标 ${generated.siblings.join(', ')} —— 本清单只描述 ${generated.revision}；` +
        'provisioner 只能往 <registry>/<revision> 落位，ffmpeg 等目标不在本次交付范围内\n',
    );
  }
  if (generated.revisionCheck.matched === false) {
    out.write(`[runtime-manifest] WARN: ${generated.revisionCheck.note}\n`);
  } else if (generated.revisionCheck.note !== null) {
    out.write(`[runtime-manifest] NOTE: ${generated.revisionCheck.note}\n`);
  } else if (generated.revisionCheck.required) {
    out.write(
      `[runtime-manifest] revision 与随包 playwright-core 一致：${generated.revisionCheck.expected.join(', ')}\n`,
    );
  }
  for (const extra of generated.zipExtra) {
    out.write(`[runtime-manifest] WARN: --zip 里有清单未声明的成员（解压侧允许，仅提示）：${extra}\n`);
  }
  if (options.quiet) {
    out.write(`[runtime-manifest] ok ${outPath} revision=${generated.revision} files=${String(entry.contents.length)}\n`);
    return 0;
  }
  out.write(
    '[runtime-manifest] 已生成 ' +
      `${outPath}\n` +
      `  runtime      : ${generated.manifest.runtime}\n` +
      `  revision     : ${generated.revision}（${generated.revisionDir}）\n` +
      `  archive      : ${entry.name} ${String(entry.sizeBytes)} 字节\n` +
      `  sha256       : ${entry.sha256}\n` +
      `  url          : ${entry.url}\n` +
      `  contents     : ${String(entry.contents.length)} 个文件（逐文件 sha256 已写入，重启后可直接复用）\n` +
      (options.zipOut === undefined
        ? '  zip          : 未落盘（清单里的 sha256 对应本脚本现场打出的字节）\n'
        : `  zip          : ${path.resolve(options.zipOut)}（上传到 CDN 的必须是这一份字节）\n`),
  );
  return 0;
}

module.exports = {
  DEFAULT_OUTPUT,
  DEFAULT_PLAYWRIGHT_DIR,
  DEFAULT_CORE_DIR,
  REVISION_PREFIX,
  ManifestError,
  safeRelativePath,
  safeSegmentName,
  expectedHeadlessShellDirs,
  normalizeBaseUrl,
  findRevisionDir,
  collectRevisionFiles,
  buildDeterministicZip,
  listZipEntries,
  assertZipMatchesFiles,
  crc32,
  sha256Of,
  sha256OfFile,
  buildManifest,
  formatManifestJson,
  generate,
  writeFileAtomic,
  parseArgs,
  runCli,
};

if (require.main === module) {
  process.exitCode = runCli(process.argv.slice(2));
}

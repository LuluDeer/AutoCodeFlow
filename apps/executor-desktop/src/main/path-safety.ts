/**
 * P2-2 / P2-3：落盘前与「打开目录」前的文件系统安全判定。
 *
 * 为什么独立成模块：`ipc-handlers.ts` 在 size 基线里（1305 行上限），
 * `config-sanitize.ts` 又刻意保持「纯语言、零 fs」（裸 Node selftest 纪律）。
 * 把 fs 语义集中到这里，既避免主文件膨胀，也让 uvPath / 目录包含判定可以
 * 用真实临时目录做 selftest（`app-uninstall.selftest.ts` / `config-sanitize.selftest.ts`）。
 */

import * as fs from 'fs';
import * as path from 'path';

/** P2-3：绝不允许作为「打开目录」目标的扩展名（大小写不敏感）。 */
export const EXECUTABLE_FILE_SUFFIXES = ['.app', '.exe', '.bat', '.cmd', '.lnk'] as const;

/**
 * P2-3：目录名/文件名的可执行后缀闸。
 *
 * `SAFE_SEGMENT_RE` 只保证「单段、无分隔符」，`foo.app` / `foo.exe` 都能过；
 * 但若 `<workDir>/apps/<appId>` 被预置为 `.app` bundle（macOS 上是目录）或
 * `.exe` 文件，`shell.openPath` 会**启动**它。因此 appId / releaseKey 的每一段
 * 都必须过本闸，打开目录也再要求 `lstat().isDirectory()` + realpath containment。
 */
export function hasExecutableFileSuffix(name: unknown): boolean {
  if (typeof name !== 'string') return false;
  const lower = name.trim().toLowerCase();
  return EXECUTABLE_FILE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

export type UvPathVerdict = { ok: true; value: string } | { ok: false; error: string };

/**
 * P2-2：`config:save` 的 uvPath 语义校验。
 *
 * `uvPath` 会作为 `UV_BIN` 直接进执行器子进程 env（executor-process.ts），
 * 因此必须是绝对路径、存在、常规文件、可执行（`fs.accessSync(X_OK)`）。
 *
 * 只校验「能否作为可执行文件运行」，**不限制文件名必须叫 `uv`**：用户可能用
 * 内网自建分发 / wrapper 脚本（`/opt/acf/bin/uv-wrapper`），过度限制会把合法
 * 部署挡死。`/bin/sh` 这类「存在且可执行」的路径按本口径是合法值——它会让
 * uv 调用失败，但那是配置语义问题，不是安全边界（攻击者若能改这个配置，
 * 等价于已经能改 UV_BIN 的任意值；真正的边界是渲染层不可写 + 用户确认）。
 */
export function validateUvPathForSave(raw: unknown): UvPathVerdict {
  if (typeof raw !== 'string') return { ok: false, error: 'uvPath 必须是字符串' };
  const value = raw.trim();
  if (value === '') return { ok: true, value: '' };
  if (!path.isAbsolute(value)) {
    return { ok: false, error: 'uvPath 必须是绝对路径（例如 /opt/uv/uv 或 C:\\tools\\uv.exe）' };
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(value);
  } catch {
    return { ok: false, error: 'uvPath 指向的文件不存在' };
  }
  if (!stat.isFile()) {
    return { ok: false, error: 'uvPath 必须是常规文件（不能是目录或设备）' };
  }
  try {
    fs.accessSync(value, fs.constants.X_OK);
  } catch {
    return { ok: false, error: 'uvPath 指向的文件不可执行（缺少执行权限）' };
  }
  return { ok: true, value };
}

export type DirectoryInsideVerdict =
  | { ok: true; realPath: string }
  | { ok: false; error: string };

/**
 * P2-3：`target` 必须是 `container` 内部**真实**的目录。
 *
 * 三层判据：
 *   1. `lstat(target).isDirectory()` —— 最终组件是符号链接 / 普通文件 / `.app`
 *      bundle 之外的文件一律拒绝（`.app` 在 macOS 上是目录，另由后缀闸拦）；
 *   2. `realpath(target)` 与 `realpath(container)` —— 解析中间组件上的软链；
 *   3. `path.relative` 不得以 `..` 开头、不得为绝对路径、不得为空
 *      （target === container 也不算「内部目录」）。
 *
 * Windows 的盘符大小写/UNC 由 `path.relative` 处理；跨盘会返回绝对路径 ⇒ 拒绝。
 */
export function resolveRealDirectoryInside(
  container: string,
  target: string,
): DirectoryInsideVerdict {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return { ok: false, error: '目标目录不存在（可能已被删除）' };
  }
  if (!stat.isDirectory()) {
    return { ok: false, error: '目标不是目录（可能被替换为文件或应用包）' };
  }
  let realTarget: string;
  let realContainer: string;
  try {
    realTarget = fs.realpathSync(target);
    realContainer = fs.realpathSync(container);
  } catch {
    return { ok: false, error: '无法解析目标目录的真实路径' };
  }
  const rel = path.relative(realContainer, realTarget);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, error: '目标目录不在允许的根目录内' };
  }
  return { ok: true, realPath: realTarget };
}

/**
 * P3：任务日志「今天」分片目录的打开目标。
 *
 * `openTaskLogFolder` 此前只校验 `logsBase`；`logs/<日期>` 若被换成指向 `.app`
 * 的符号链接，`shell.openPath` 会直接启动应用包。这里对 todayDir 做
 * `lstat().isDirectory()` + realpath containment（复用
 * `resolveRealDirectoryInside`）；软链 / 普通文件 / 缺失 / 越界一律回落
 * `logsBase`——宁可只打开日志根，也不打开可执行 bundle。
 */
export function resolveTaskLogDir(logsBase: string, now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const todayDir = path.join(logsBase, `${now.getFullYear()}-${month}-${day}`);
  const verdict = resolveRealDirectoryInside(logsBase, todayDir);
  return verdict.ok ? verdict.realPath : logsBase;
}

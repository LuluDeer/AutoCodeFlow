/**
 * P2-C（2026-12 执行器域审计）：workDir 内写盘落点的 symlink 防写穿工具。
 *
 * ## 为什么单独成模块
 *
 * `routes/execute.ts` 已超过仓库的体量棘轮基线（scripts/source-size-baseline.json，
 * 只减不增），而这组工具被 prepare（glue/.tmp/artifacts）与 execMeta 两条链路
 * 共用；放在 routes/execute.ts 会让该文件继续变大。本模块与 `path-safety.ts`
 * 的定位一致：只做「workDir 内路径必须仍是 workDir 内路径」的判定，不持有状态。
 *
 * ## 判据
 *
 * - 词法 + 真实路径双重判定：复用 `assertDirectChildPath`（它已做 realpath
 *   解析，能识别指向 workDir 外的软链）；
 * - 文件写入用 `flag: 'wx'`（不存在才创建，绝不跟随已存在的 symlink）；
 *   已存在普通文件（合法预置内容）删除后重建；对符号链接一律 fail-closed；
 * - 目录创建用非递归 `mkdir`（EEXIST 视为竞态，回读 lstat 再判）；已存在目录
 *   必须是真实目录且非软链，随后 chmod 收紧；
 * - 权限位用 fd + fchmod（O_NOFOLLOW），避免第二次按路径解析。
 *
 * Windows：`O_NOFOLLOW` 不存在时退化为普通 open（chmod 只映射只读位），但
 * `lstat().isSymbolicLink()` 仍能拦截 junction/symlink；创建时的 mode 已生效。
 */
import * as fs from 'fs';
import { config, ensureWorkDirSafe } from './config';
import { logger } from './logger';
import { assertDirectChildPath } from './path-safety';

function errnoCodeOf(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code;
}

/** 软链拒绝标记：调用方（如 artifacts best-effort）据此区分「不安全落点」
 *  与普通 EACCES——前者绝不能把目录写进任务 env。 */
function symlinkRejected(message: string): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = 'ELOOP';
  return err;
}

function assertNonSymlinkDirectory(dirPath: string, label: string): void {
  const stats = fs.lstatSync(dirPath);
  if (stats.isSymbolicLink()) {
    throw symlinkRejected(`拒绝跟随符号链接目录（${label}）：${dirPath}`);
  }
  if (typeof stats.isDirectory === 'function' && !stats.isDirectory()) {
    throw new Error(`不是目录（${label}）：${dirPath}`);
  }
}

/** 创建/加固 workDir 内的私有子目录（.tmp / artifacts / meta / 执行目录）。 */
export function ensurePrivateDirInsideWorkDir(
  workDir: string,
  dirPath: string,
  mode = 0o700,
): string {
  const target = assertDirectChildPath(workDir, dirPath, '工作目录子项');
  if (fs.existsSync(target)) {
    assertNonSymlinkDirectory(target, '工作目录子项');
  } else {
    try {
      fs.mkdirSync(target, { mode });
    } catch (err) {
      if (errnoCodeOf(err) !== 'EEXIST') throw err;
    }
    assertNonSymlinkDirectory(target, '工作目录子项');
  }
  // 再验一次：existsSync/mkdir 与 chmod 之间仍可能被替换（TOCTOU 窗口）。
  assertNonSymlinkDirectory(target, '工作目录子项');
  try {
    fs.chmodSync(target, mode);
  } catch (err) {
    // 与旧实现一致：chmod 不受支持的 FS（FAT 等）上失败不阻断合法任务。
    logger.warn(`chmod ${target} failed (non-critical): ${String(err)}`);
  }
  return target;
}

/** 在 workDir 内创建一个文件：`wx` 保证不存在才创建，绝不跟随已存在的 symlink。
 *  返回写入的绝对路径。 */
export function writeFileInsideWorkDir(
  workDir: string,
  filePath: string,
  content: string,
  mode = 0o644,
): string {
  const target = assertDirectChildPath(workDir, filePath, '工作目录文件');
  const writeNew = (): void => {
    fs.writeFileSync(target, content, { encoding: 'utf-8', flag: 'wx', mode });
  };
  try {
    writeNew();
  } catch (err) {
    if (errnoCodeOf(err) !== 'EEXIST') throw err;
    const stats = fs.lstatSync(target);
    if (stats.isSymbolicLink()) {
      throw symlinkRejected(`拒绝写入符号链接：${target}`);
    }
    if (typeof stats.isDirectory === 'function' && stats.isDirectory()) {
      throw new Error(`写入目标是目录：${target}`);
    }
    // 已存在普通文件属于本 workDir 的合法预置内容：删除后重建（仍 wx）。
    fs.unlinkSync(target);
    writeNew();
  }
  // 权限位用 fd + fchmod：避免 chmod 按路径二次解析而跟随末级软链。
  let fd: number | undefined;
  try {
    fd = fs.openSync(
      target,
      (typeof fs.constants?.O_WRONLY === 'number' ? fs.constants.O_WRONLY : 1) |
        (typeof fs.constants?.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0),
    );
    if (typeof fd === 'number' && typeof fs.fchmodSync === 'function') {
      fs.fchmodSync(fd, mode);
    }
  } catch (err) {
    logger.warn(`chmod via fd failed for ${target} (non-critical): ${String(err)}`);
  } finally {
    if (typeof fd === 'number') {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
  return target;
}

/** artifacts 目录的 best-effort 版本：普通创建失败（EACCES 等）沿用既有语义
 *  （env 仍指向该路径，任务自己失败）；若确认是 symlink 逃逸（ELOOP），返回
 *  null——绝不能把 workDir 外路径注入任务 env。 */
export function safeArtifactsDirForEnv(workDir: string, artifactsDir: string): string | null {
  try {
    ensurePrivateDirInsideWorkDir(workDir, artifactsDir, 0o700);
    return artifactsDir;
  } catch (err) {
    logger.warn(`create artifacts dir failed (non-critical): ${String(err)}`);
    return errnoCodeOf(err) === 'ELOOP' ? null : artifactsDir;
  }
}

/** P2-D 的调用点：首次使用 WORK_DIR 前校验一次（config.ensureWorkDirSafe
 *  内部按路径缓存）。spec 里 `../config` 常被整模块替身化，导出的函数可能
 *  缺席——此时跳过，不影响被测逻辑；生产模块永远提供该函数。 */
export function ensureWorkDirForExecution(): void {
  if (typeof ensureWorkDirSafe === 'function') ensureWorkDirSafe(config.workDir);
}

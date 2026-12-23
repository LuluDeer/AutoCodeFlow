/**
 * 执行器任务键的路径安全栅栏。
 *
 * ## 为什么需要这个模块（第十一轮审计 R6，P0/P1）
 *
 * `routes/execute.ts` 此前把 `task.id`（以及空 id 时的 `executionId` 回退值）
 * **原样**拼进 `.node_modules/<taskId>` 与 `.venvs/<taskId>[-<X.Y>]`，并在失败
 * 清理时递归 `rmSync`。一个 `../../tmp/x` 形态的 id 因此可以写到 / 删掉
 * workDir 之外的目录——而 `task.id` 来自派发载荷，不能假设上游一定校验过
 * （pull 载荷 / 直连 /api/execute 都是入口）。
 *
 * ## 判据
 *
 * - `task.id` 白名单：`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`。生产 `tasks.id` 是
 *   PG uuid 主键（UUID 全通过）；既有直连载荷/测试大量使用 `task-a`、`t1`、
 *   `task-timeout`、`t-`、`x`、`probe-task` 一类 slug（全通过）。不允许点号/
 *   分隔符/盘符/NUL/空白/`.`/`..`——`..` 天然被"首字符必须字母数字"拒绝。
 * - 空 id（`''`/`null`/`undefined`）回落 `executionId` 是**既有语义**（不得
 *   更改）。`executionId` 已由请求协议闸限定为
 *   `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`（允许点号，历史值兼容），这里按同一
 *   字符集复核；回退值不是任务 id，不套用更严的 slug 白名单。
 * - 目录断言：`path.resolve` 后必须是目标根（`workDir/.node_modules` 或
 *   `workDir/.venvs`）的**直接子目录**（`path.dirname(resolved) === root`），
 *   且目录名不含分隔符/点段。调用点放在 mkdir / ensurePythonVenv / rmSync 之前，
 *   违反即抛错，由既有 prepare 失败路径（failed 回调 + 日志）收口。
 */

import * as fs from 'fs';
import * as path from 'path';

/** 任务 id 的安全 slug 白名单（uuid 与既有 slug 全通过；点号/分隔符一律拒绝）。 */
export const SAFE_TASK_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/**
 * executionId 回退值的安全字符集——**与 `packages/executor-protocol/protocol.json`
 * 的 `ExecuteRequest.executionId` pattern（`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`）
 * 逐字符一致**，也与 `routes/execute.ts::isSafeExecutionIdSegment` 共用本常量
 * （单一事实源，不再各写一份正则）。只用于"空 task.id 回落 executionId"这条
 * 兼容路径：允许点号是既有语义，不套用更严的 task.id slug 白名单。
 */
export const SAFE_EXECUTION_ID_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/**
 * RT-03：路径键在 Windows（及 macOS 默认大小写不敏感卷）上的归一化比较键。
 *
 * Windows 对路径分量裁掉尾随点/空格且大小写不敏感；macOS 默认 APFS 同样
 * 大小写不敏感 ⇒ `abc`、`ABC`、`abc.` 会指向同一个 `<workDir>/<id>` 或
 * `.venvs/<id>`。**只用于并发领取判重**：不改写真正的目录名，也不收紧白名单
 * 正则（`SAFE_EXECUTION_ID_KEY_PATTERN` 仍与 protocol.json 的 executionId
 * pattern 逐字符一致）。与 `zip-safety.ts::normalizeEntryNameForWin32` 的
 * 「裁尾随点 + 小写」同判据（这里键本身是单段，无需分隔符归一）。
 */
export function normalizePathKeyForWin32(key: string): string {
  return key.replace(/[. ]+$/, '').toLowerCase();
}

/** 任务键/目录不安全时抛出；由 prepare 失败路径转成 failed 回调。 */
export class UnsafeTaskKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeTaskKeyError';
  }
}

/** 校验 task.id 白名单（不 trim：空白不是合法历史形态，静默 trim 会改变目录名）。 */
export function assertSafeTaskKey(key: string, source = 'task.id'): string {
  if (typeof key !== 'string' || !SAFE_TASK_KEY_PATTERN.test(key)) {
    throw new UnsafeTaskKeyError(
      `无效的 ${source}：${JSON.stringify(key)}（期望 1-128 位字母/数字/下划线/连字符，` +
        '且必须字母或数字开头；不允许路径分隔符、点号、盘符、NUL、空白或 ..）',
    );
  }
  return key;
}

/**
 * 派生执行器内部任务键（`dispatchExecutionToWorker` 的唯一派生点）。
 *
 * 逐字节保留旧语义：`String(task.id || executionId)`——空串/None/undefined/0
 * 等 falsy 值回落 executionId；非字符串值按 String() 处理后再过白名单。
 */
export function deriveExecutionTaskId(executionId: string, rawTaskId: unknown): string {
  const raw = rawTaskId === undefined || rawTaskId === null ? '' : rawTaskId;
  const usedFallback = !raw;
  const key = String(raw || executionId);
  if (usedFallback) {
    if (!SAFE_EXECUTION_ID_KEY_PATTERN.test(key)) {
      throw new UnsafeTaskKeyError(
        `无效的 executionId：${JSON.stringify(key)}（期望 1-128 位字母/数字/下划线/点号/连字符，` +
          '且必须字母或数字开头）',
      );
    }
    return key;
  }
  return assertSafeTaskKey(key, 'task.id');
}

/**
 * 取一个**可能尚不存在**的路径的真实绝对路径：对最长已存在祖先做
 * `realpathSync`（跟随软链），再把不存在的尾部原样拼回。
 *
 * 为什么不能只对存在的路径取 realpath：`safeVenvDir`/`safeNodeModulesDir` 在
 * `mkdirSync` **之前**调用，候选目录通常还不存在；而 `.venvs` / `.node_modules`
 * 根也可能首次运行时不存在。只用 `path.resolve` 则软链完全不参与判定（F2 漏洞：
 * 预置 `.venvs/<key> -> workDir 外` 后，`mkdirSync`/uv 写入会穿透到软链目标）。
 *
 * 只解析到候选路径本身，**不递归进入**其内部：venv 内部（bin/python3、
 * lib64 → lib 等）本来就有大量软链，递归校验会把正常 venv 全部误杀。
 */
function realpathAllowMissing(target: string): string {
  let current = path.resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...tail);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      // ENOENT/ENOTDIR = 这一段还不存在，继续向父目录找；其它错误（EACCES…）
      // 无法证明路径安全 → 交给调用方 fail-closed。
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target); // 已到文件系统根
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
}

/**
 * 解析并断言 `candidatePath` 是 `rootDir` 的直接子目录。
 *
 * 同时要求 `path.basename` 与候选末段一致——`a/../b` 这种"解析后恰好落回"
 * 的形态也不放行（路径里出现分隔符本身就不是合法目录名）。
 *
 * F2（Round 2 task-12）：词法判定之外再做**真实路径**判定（跟随软链），与
 * python 侧 `venv_dir.resolve()`（`routers/execute.py:5558-5563`）同强度：
 * 预置 `.venvs/<taskKey>` / `.node_modules/<taskKey>` 为指向 workDir 之外的
 * 软链时，词法上它是直接子目录，`mkdirSync` / uv / npm --prefix 却会写到软链
 * 目标。realpath 后父目录不再是（realpath 后的）根 ⇒ 拒绝。
 *
 * 根同样取 realpath：`workDir/.venvs` 自身若是软链（部署把池挂到别处），
 * 与 python 的 `(work_dir/'.venvs').resolve()` 口径一致——以解析后的根为准。
 */
export function assertDirectChildPath(
  rootDir: string,
  candidatePath: string,
  label = 'venv',
): string {
  const root = path.resolve(rootDir);
  const resolved = path.resolve(candidatePath);
  const rawName = path.basename(candidatePath);
  const separatorInName = /[\\/\0:]/.test(rawName);
  if (
    separatorInName ||
    rawName === '' ||
    rawName === '.' ||
    rawName === '..' ||
    path.dirname(resolved) !== root ||
    path.basename(resolved) !== rawName
  ) {
    throw new UnsafeTaskKeyError(
      `不安全的${label}目录：${JSON.stringify(candidatePath)} 解析为 ${resolved}，` +
        `不是 ${root} 的直接子目录`,
    );
  }
  // F2：词法通过不代表真实落点通过——软链可以把「直接子目录」指到任意位置。
  let realRoot: string;
  let realResolved: string;
  try {
    realRoot = realpathAllowMissing(root);
    realResolved = realpathAllowMissing(resolved);
  } catch (error) {
    // 无法解析真实路径（权限/竞态）⇒ 不能证明安全 ⇒ fail-closed。
    throw new UnsafeTaskKeyError(
      `无法解析${label}目录的真实路径：${JSON.stringify(candidatePath)}（` +
        `${error instanceof Error ? error.message : String(error)}）`,
    );
  }
  if (path.dirname(realResolved) !== realRoot || path.basename(realResolved) !== rawName) {
    throw new UnsafeTaskKeyError(
      `不安全的${label}目录：${JSON.stringify(candidatePath)} 的真实路径为 ` +
        `${realResolved}，不是 ${realRoot} 的直接子目录（疑似软链逃逸）`,
    );
  }
  return resolved;
}

/** 构造并断言 `.node_modules/<taskId>`（mkdir / npm --prefix 之前调用）。 */
export function safeNodeModulesDir(workDir: string, taskId: string): string {
  return assertDirectChildPath(path.join(workDir, '.node_modules'), path.join(workDir, '.node_modules', taskId), ' .node_modules');
}

/** 构造并断言 `.venvs/<venvName>`（ensurePythonVenv 之前调用）。 */
export function safeVenvDir(workDir: string, venvName: string): string {
  return assertDirectChildPath(path.join(workDir, '.venvs'), path.join(workDir, '.venvs', venvName), ' .venvs');
}

/** 递归删除前的最后一道：拒绝任何不在 `.venvs` 直接子目录下的 venvDir。 */
export function assertSafeVenvDirForRemoval(workDir: string, venvDir: string): string {
  return assertDirectChildPath(path.join(workDir, '.venvs'), venvDir, ' .venvs 清理');
}

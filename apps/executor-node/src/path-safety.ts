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
 * 解析并断言 `candidatePath` 是 `rootDir` 的直接子目录。
 *
 * 同时要求 `path.basename` 与候选末段一致——`a/../b` 这种"解析后恰好落回"
 * 的形态也不放行（路径里出现分隔符本身就不是合法目录名）。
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

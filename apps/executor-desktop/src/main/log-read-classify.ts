/**
 * DL-12：主进程日志读取失败的**错误原因分类**（纯 Node/TS，零 Electron/React 依赖）。
 *
 * 背景：ipc-handlers.ts 的 readLogIncremental 把 `ENOENT` 与 `EACCES/EPERM`
 * 都折叠成 `missing: true` ⇒ 权限故障被渲染层误报「文件不存在」，且重试也
 * 无法区分。本模块是主进程侧的单一判据：按 Node `NodeJS.ErrnoException.code`
 * 给出稳定 reason，文案由渲染层按当前语言查表。
 *
 * 保守默认：未知错误码归 `permission`（宁可提示检查权限，也不谎报文件消失）；
 * 明确的 `ENOENT` 才归 `missing`。
 */

export type LogReadFailureReason = 'missing' | 'permission';

/** 明确的「文件不存在」错误码（只有这一类折叠成 missing）。 */
const MISSING_CODES = new Set([
  'ENOENT',
  'ENOTDIR',
]);

/**
 * 把 Node I/O 异常分类成稳定的失败原因码。
 * @param err catch 到的任意异常（非 Error 对象按 permission 处理）。
 */
export function classifyLogReadFailure(err: unknown): LogReadFailureReason {
  const code = err && typeof err === 'object' && 'code' in err
    ? (err as { code?: unknown }).code
    : undefined;
  return typeof code === 'string' && MISSING_CODES.has(code)
    ? 'missing'
    : 'permission';
}

/** DL-12：把失败原因组装成 IPC 返回值形状（单一出口，handler 只做一行调用）。 */
export function logReadFailureResult(err: unknown): {
  lines: string[];
  totalLines: number;
  reason: LogReadFailureReason;
  missing?: true;
} {
  const reason = classifyLogReadFailure(err);
  return { lines: [], totalLines: 0, reason, ...(reason === 'missing' ? { missing: true as const } : {}) };
}

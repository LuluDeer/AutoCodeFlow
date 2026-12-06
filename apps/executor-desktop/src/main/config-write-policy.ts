/**
 * P2-2：`config:save` / 向导 / 配置导入写入前的**语义校验**。
 *
 * 形状消毒（类型/枚举/数值）在 config-sanitize.ts；本模块只做「类型对了也不
 * 能收」的语义闸：
 *   · `adminApiUrl`：绝对 http(s)、无 userinfo/query/hash、非元数据段。
 *     它与 `sharedToken` 一起进执行器子进程 env（executor-process.ts），
 *     配错等于把执行器 token 注册到攻击者中台；
 *   · `uvPath`：绝对路径、存在、常规文件、可执行（作为 UV_BIN 直接执行）。
 *
 * origin 变更：现有 `config:save` 返回契约只有 `ok / reloadError /
 * restartDeferred`，没有「需要用户二次确认」的通道；`config:save-and-close-
 * wizard` 与 `config:import` 更没有。因此本模块**保留**变更（否则合法的中台
 * 迁移会被永久拒绝），但把 old/new origin 作为 warning 交给调用方写日志。
 * 产品若后续增加确认 UI，应把这里升级为 `requiresConfirmation` 契约，而不是
 * 在渲染层另写一份 origin 比较（必然漂移）。
 */

import { urlOrigin, validateAdminApiUrl } from './security-policy';
import { validateUvPathForSave } from './path-safety';

export interface ConfigWritePolicyInput {
  /** 已经过 sanitizeConfigInput 的补丁。 */
  patch: Record<string, unknown>;
  /** 保存前的已落盘配置（用于 origin 变更告警；AppConfig 对象即可）。 */
  before: object;
}

export type ConfigWritePolicyResult =
  | { ok: true; patch: Record<string, unknown>; warnings: string[] }
  | { ok: false; error: string; warnings: string[] };

/**
 * 执行语义校验并返回**可落盘补丁**（可能把 adminApiUrl/uvPath trim 后写回）。
 * 任何拒绝都带可读错误；调用方负责「拒绝即不落盘」。
 */
export function evaluateConfigWritePolicy(
  input: ConfigWritePolicyInput,
): ConfigWritePolicyResult {
  const warnings: string[] = [];
  const patch: Record<string, unknown> = { ...input.patch };
  const before = input.before as Record<string, unknown>;

  if ('adminApiUrl' in patch) {
    const verdict = validateAdminApiUrl(patch.adminApiUrl);
    if (!verdict.ok) return { ok: false, error: verdict.error, warnings };
    const beforeOrigin = urlOrigin(before.adminApiUrl);
    const nextOrigin = urlOrigin(verdict.value);
    if (beforeOrigin !== null && nextOrigin !== null && beforeOrigin !== nextOrigin) {
      // 只记 origin（不含 path / 任何凭据），避免日志成为新的泄漏点。
      warnings.push(
        `adminApiUrl origin changed: ${beforeOrigin} -> ${nextOrigin} ` +
          '（P2-2：config:save 返回契约无法表达二次确认，已保留新值并告警）',
      );
    }
    patch.adminApiUrl = verdict.value;
  }

  if ('uvPath' in patch) {
    const verdict = validateUvPathForSave(patch.uvPath);
    if (!verdict.ok) return { ok: false, error: verdict.error, warnings };
    patch.uvPath = verdict.value;
  }

  return { ok: true, patch, warnings };
}

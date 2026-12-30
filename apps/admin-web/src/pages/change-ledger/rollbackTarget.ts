/**
 * R93-G2（R16 范式 history-revert「回滚前先读将回滚到哪个版本」）：
 * 从变更账本条目的真实数据推导「将回滚到哪个版本」。拿不到就返回 null，**不猜**。
 *
 * - kb_article：beforeSnapshot 里带内容版本号（readKbDocSnapshot 的 version 列），
 *   回滚恢复的是该变更之前的内容 → 目标版本就是 beforeSnapshot.version。
 * - 其它资产（system_config 等）没有内容版本号：账本 assetVersion 逐条 +1，
 *   本条目的前一个账本版本 = assetVersion - 1（仅当 assetVersion > 1 才存在）。
 */
import type { LedgerEntry } from './api';

export type RollbackTarget =
  | { kind: 'asset-version'; version: number }
  | { kind: 'ledger-version'; version: number };

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : null;
}

export function resolveRollbackTarget(
  entry: Pick<LedgerEntry, 'assetVersion' | 'beforeSnapshot'> | null | undefined,
): RollbackTarget | null {
  if (!entry) return null;
  const contentVersion = positiveInt(entry.beforeSnapshot?.version);
  if (contentVersion !== null) {
    return { kind: 'asset-version', version: contentVersion };
  }
  const ledgerVersion = positiveInt(entry.assetVersion);
  if (ledgerVersion !== null && ledgerVersion > 1) {
    return { kind: 'ledger-version', version: ledgerVersion - 1 };
  }
  return null;
}
/**
 * R34 · AgentGrants 批量撤销状态机（选择 / 确认 / 逐项执行 / 结果 / 重试）。
 *
 * 口径：
 * · 只有 grantRevokeBlockReason(row)===null 的行可进入选择集；
 * · page/pageSize/筛选 scope 变化 ⇒ 清空选择；每次 load 成功 ⇒ 按最新 items 裁剪；
 * · 逐项串行调 agentApi.revokeSessionGrant（每项独立 try/catch），全部结束才 reload；
 * · 绝不乐观改行：行状态只由服务端重拉决定；
 * · runningRef 同步闸 + busy state：同一拍双击只跑一轮；行内撤销按钮不受影响。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Key } from 'react';
import { useTranslation } from 'react-i18next';
import type { TableRowSelection } from 'antd/es/table/interface';
import { agentApi, type AgentGrantInventoryItem } from '../../api/agent';
import { getErrMsg } from '../../utils/error';
import { confirmDanger } from '../../utils/confirmDanger';
import { message } from '../../utils/toast';
import GrantBatchConfirmContent from './GrantBatchConfirm';
import type { GrantBatchBarProps } from './GrantBatchBar';
import type { GrantBatchResultAlertProps } from './GrantBatchResultAlert';
import type { AgentGrantsMobileSelection } from './AgentGrantsMobileList';
import { grantRevokeBlockReason, grantRevokeBlockedTitle } from './shared';
import {
  invertGrantSelection,
  pruneGrantSelection,
  selectableGrantKeys,
  type GrantBatchFailure,
  type GrantBatchResult,
  type GrantBatchTarget,
} from './grantBatch';

export interface UseGrantBatchRevokeOptions {
  items: readonly AgentGrantInventoryItem[];
  /** page/pageSize/username/toolName/policyState 的稳定序列化；变化 ⇒ 清空选择。 */
  scopeKey: string;
  /** 一轮批量结束（无论成败）后重新拉取服务端数据。 */
  onReload: () => void;
}

export interface GrantBatchController {
  selectedKeys: ReadonlySet<string>;
  selectableCount: number;
  busy: boolean;
  result: GrantBatchResult | null;
  /** load 成功后调用：把选择裁剪为当前 items 中仍存在且可选的 key。 */
  pruneSelection: (items: readonly AgentGrantInventoryItem[]) => void;
  /** 桌面 Table rowSelection.onChange 的入口（自动过滤不可选 / 不可见 key）。 */
  replaceSelection: (keys: readonly Key[]) => void;
  toggleKey: (approvalKey: string, checked: boolean) => void;
  selectAllOnPage: () => void;
  invertOnPage: () => void;
  clearSelection: () => void;
  askRevokeSelected: () => void;
  askRetryFailed: () => void;
  dismissResult: () => void;
  rowSelection: TableRowSelection<AgentGrantInventoryItem>;
  mobileSelection: AgentGrantsMobileSelection;
  barProps: GrantBatchBarProps;
  resultProps: GrantBatchResultAlertProps | null;
}

export function useGrantBatchRevoke({
  items,
  scopeKey,
  onReload,
}: UseGrantBatchRevokeOptions): GrantBatchController {
  const { t } = useTranslation();
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<GrantBatchResult | null>(null);

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const onReloadRef = useRef(onReload);
  onReloadRef.current = onReload;
  /** 同步闸：setState 尚未刷新时，同一拍里的第二次 onOk / 点击也不得再跑一轮。 */
  const runningRef = useRef(false);
  /** 确认框打开期间锁住入口：连点不叠出第二个确认框。 */
  const confirmingRef = useRef(false);

  // scope（翻页 / 改 pageSize / 改筛选）任一变化 ⇒ 清空选择，避免误操作不可见行。
  useEffect(() => {
    setSelectedKeys((prev) => (prev.size === 0 ? prev : new Set<string>()));
  }, [scopeKey]);

  const pruneSelection = useCallback((nextItems: readonly AgentGrantInventoryItem[]) => {
    setSelectedKeys((prev) => pruneGrantSelection(prev, nextItems));
  }, []);

  const replaceSelection = useCallback((keys: readonly Key[]) => {
    const allowed = new Set(selectableGrantKeys(itemsRef.current));
    const next = new Set<string>();
    for (const key of keys) {
      const value = String(key);
      if (allowed.has(value)) next.add(value);
    }
    setSelectedKeys(next);
  }, []);

  const toggleKey = useCallback((approvalKey: string, checked: boolean) => {
    setSelectedKeys((prev) => {
      if (!checked) {
        if (!prev.has(approvalKey)) return prev;
        const next = new Set(prev);
        next.delete(approvalKey);
        return next;
      }
      if (prev.has(approvalKey)) return prev;
      const row = itemsRef.current.find((item) => item.approvalKey === approvalKey);
      if (!row || grantRevokeBlockReason(row) !== null) return prev;
      const next = new Set(prev);
      next.add(approvalKey);
      return next;
    });
  }, []);

  const selectAllOnPage = useCallback(() => {
    setSelectedKeys(new Set(selectableGrantKeys(itemsRef.current)));
  }, []);

  const invertOnPage = useCallback(() => {
    setSelectedKeys((prev) => invertGrantSelection(prev, itemsRef.current));
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedKeys((prev) => (prev.size === 0 ? prev : new Set<string>()));
  }, []);

  /** 串行逐项撤销；每项独立 try/catch；结束后无论成败都 reload。 */
  const runBatch = useCallback(async (targets: readonly GrantBatchTarget[], reason?: string) => {
    if (runningRef.current || targets.length === 0) return;
    runningRef.current = true;
    setBusy(true);
    setResult(null);
    const trimmed = reason?.trim() || undefined;
    const fallback = t('agents.grantInventory.revokeFailed');
    const succeeded: string[] = [];
    const failed: GrantBatchFailure[] = [];
    try {
      for (const target of targets) {
        try {
          const revoke = agentApi.revokeSessionGrant;
          // 旧测试替身 / 旧版本缺方法：按失败处理，绝不抛到渲染层。
          if (typeof revoke !== 'function') throw new Error(fallback);
          await revoke(target.sessionId, target.approvalKey, trimmed);
          succeeded.push(target.approvalKey);
        } catch (err: unknown) {
          failed.push({
            approvalKey: target.approvalKey,
            sessionId: target.sessionId,
            toolName: target.toolName,
            message: getErrMsg(err, fallback),
          });
        }
      }
    } finally {
      setResult({ total: targets.length, succeeded: succeeded.length, failed });
      if (failed.length === 0) {
        setSelectedKeys(new Set<string>());
        message.success(t('agents.grantBatch.allOk', { count: succeeded.length }));
      } else {
        // 成功项移出选择；失败项保留（并确保在选中集内）以便重试。
        const succeededSet = new Set(succeeded);
        const failedKeys = failed.map((item) => item.approvalKey);
        setSelectedKeys((prev) => {
          const next = new Set<string>();
          for (const key of prev) if (!succeededSet.has(key)) next.add(key);
          for (const key of failedKeys) next.add(key);
          return next;
        });
      }
      setBusy(false);
      runningRef.current = false;
      onReloadRef.current();
    }
  }, [t]);

  const openConfirm = useCallback((targets: readonly GrantBatchTarget[], retry: boolean) => {
    if (confirmingRef.current || runningRef.current || targets.length === 0) return;
    confirmingRef.current = true;
    const reasonRef = { current: '' };
    const count = targets.length;
    void confirmDanger({
      title: retry
        ? t('agents.grantBatch.retryTitle', { count })
        : t('agents.grantBatch.confirmTitle', { count }),
      content: <GrantBatchConfirmContent count={count} retry={retry} reasonRef={reasonRef} />,
      confirmText: retry
        ? t('agents.grantBatch.retryOk', { count })
        : t('agents.grantBatch.confirmOk', { count }),
      cancelText: t('common.cancel'),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await runBatch(targets, reasonRef.current);
        } finally {
          confirmingRef.current = false;
        }
      },
      onCancel: () => { confirmingRef.current = false; },
      afterClose: () => { confirmingRef.current = false; },
    });
  }, [runBatch, t]);

  /**
   * 选择集不随 Date.now() 自动裁剪：若选中项在页面上跨过 expiresAt，
   * targets 可能为空（而按钮仍可点）。此处显式提示并清选择，绝不静默返回。
   */
  const askRevokeSelected = useCallback(() => {
    const targets = itemsRef.current.filter(
      (row) => selectedKeys.has(row.approvalKey) && grantRevokeBlockReason(row) === null,
    );
    if (targets.length === 0) {
      if (selectedKeys.size > 0) {
        message.warning(t('agents.grantBatch.noneRevocable', { count: selectedKeys.size }));
        clearSelection();
      }
      return;
    }
    openConfirm(targets, false);
  }, [clearSelection, openConfirm, selectedKeys, t]);

  const askRetryFailed = useCallback(() => {
    const failed = result?.failed ?? [];
    if (failed.length === 0) return;
    openConfirm(failed, true);
  }, [openConfirm, result]);

  const dismissResult = useCallback(() => setResult(null), []);

  const rowSelection: TableRowSelection<AgentGrantInventoryItem> = {
    selectedRowKeys: [...selectedKeys],
    onChange: (keys) => replaceSelection(keys),
    getCheckboxProps: (row) => {
      const reason = grantRevokeBlockReason(row);
      return {
        disabled: busy || reason !== null,
        title: reason ? grantRevokeBlockedTitle(t, reason) : undefined,
        'aria-label': t('agents.grantBatch.selectRowAria', { tool: row.toolName }),
      };
    },
  };

  const mobileSelection: AgentGrantsMobileSelection = {
    selectedKeys,
    onToggle: toggleKey,
    disabled: busy,
  };

  const barProps: GrantBatchBarProps = {
    selectedCount: selectedKeys.size,
    selectableCount: selectableGrantKeys(items).length,
    busy,
    onSelectAll: selectAllOnPage,
    onInvert: invertOnPage,
    onClear: clearSelection,
    onRevoke: askRevokeSelected,
  };

  const resultProps: GrantBatchResultAlertProps | null = result
    ? { result, busy, onRetryFailed: askRetryFailed, onDismiss: dismissResult }
    : null;

  return {
    selectedKeys,
    selectableCount: selectableGrantKeys(items).length,
    busy,
    result,
    pruneSelection,
    replaceSelection,
    toggleKey,
    selectAllOnPage,
    invertOnPage,
    clearSelection,
    askRevokeSelected,
    askRetryFailed,
    dismissResult,
    rowSelection,
    mobileSelection,
    barProps,
    resultProps,
  };
}

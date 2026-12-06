/**
 * UI-07 ③：批量操作条（ADMIN 门控对齐 W2 既有前端门控模式）。
 *
 * 两个 ADMIN-only 操作，均复用既有单台端点（POST /executors/:id/reload-config、
 * /executors/:id/rotate-token），并行 + 逐台结果反馈：
 * - 批量配置热更新：空配置体推送（执行器按服务端默认配置 reload——单台
 *   配置热更新表单的空表单等价语义），在线台才可执行；
 * - 批量 Token 轮换：高危——二次确认 Modal 列出受影响执行器并明示
 *   「执行器将短暂重新注册」；确认后并行执行，逐台新 token 收集展示一次。
 *
 * B-13：confirm 弹窗 + 执行 + 汇总反馈的公共实现抽到 batchActions.tsx，
 * 卡片视图快捷按钮（单台直达）与本条复用同一流程；本组件只保留操作条
 * UI 与 loading 状态。rotate 成功台的 token 结果弹窗由父级
 * （ExecutorListPage）持有渲染——批量条在选中清空后会卸载，不能承载它。
 *
 * 门控语义：isAdmin=false 时本组件整体不渲染（由父级控制），组件内部仍
 * 保留 isAdmin 入参防御（测试断言门控用）。
 */
import { useState } from 'react';
import { Button, Space, Tooltip, Typography, theme } from 'antd';
import { ControlOutlined, DeleteOutlined, KeyOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { VISUALLY_HIDDEN_STYLE } from '../a11y/SrAnnouncement';
import type { Executor } from '../../api/executors';
import {
  confirmBatchReloadConfig,
  confirmBatchRemoveExecutors,
  confirmBatchRotateToken,
  type BatchSummary,
} from './batchActions';
import '../../i18n';

// 向后兼容既有导入面（executor-ui07 等测试从本文件 import runBatch）
export { runBatch } from './batchActions';
export type { BatchOutcome, BatchSummary } from './batchActions';

const { Text } = Typography;

interface BatchActionBarProps {
  selected: Executor[];
  isAdmin: boolean;
  onDone: () => void;
  /** B-13：rotate 有成功台时回调（token 结果弹窗由父级渲染） */
  onTokenSummary?: (summary: BatchSummary) => void;
}

export default function BatchActionBar({ selected, isAdmin, onDone, onTokenSummary }: BatchActionBarProps) {
  const { t } = useTranslation();
  // F-15（DEEP_REVIEW 0ef3bbe）：浅填充/分隔线走 antd token，暗色主题自适应。
  const { token } = theme.useToken();
  const [batchLoading, setBatchLoading] = useState(false);

  if (!isAdmin || selected.length === 0) return null;

  const online = selected.filter((ex) => ex.status === 'online');
  // 2026-10-23：批量删除只作用于离线台（在线台的记录删了它还在跑，只会把
  // 「谁在跑」的历史抹掉）。按钮上的数字即「将被删除的台数」。
  const offline = selected.filter((ex) => ex.status !== 'online');

  const shared = {
    t,
    onStart: () => setBatchLoading(true),
    onSettle: () => setBatchLoading(false),
    onTokenSummary,
    onDone,
  };

  return (
    <Space
      data-testid="executor-batch-bar"
      size={8}
      wrap
      style={{ marginBottom: 12, padding: '6px 12px', background: token.colorFillQuaternary, borderRadius: 6 }}
    >
      <Text type="secondary" style={{ fontSize: 12 }}>
        {t('batchAction.selected', { count: selected.length })}
      </Text>
      <Button
        size="small"
        icon={<ControlOutlined />}
        loading={batchLoading}
        disabled={batchLoading || online.length === 0}
        aria-busy={batchLoading}
        onClick={() => confirmBatchReloadConfig({ executors: online, ...shared })}
      >
        {t('batchAction.batchReload')}
      </Button>
      <Button
        size="small"
        danger
        icon={<KeyOutlined />}
        loading={batchLoading}
        disabled={batchLoading}
        aria-busy={batchLoading}
        onClick={() => confirmBatchRotateToken({ executors: selected, ...shared })}
      >
        {t('batchAction.batchRotate')}
      </Button>
      {/* 2026-10-23：离线台清理。此前 `DELETE /executors/:id` 只有详情页入口
          （一次一台），实测 demo 库积了 21 台历史残留，清理只能点 21 次。
          该按钮**只在选中集合里有离线台时**可用；确认框里逐台列出，
          并明示「在线台已跳过」（删除在线台会抹掉「谁在跑」的历史）。 */}
      <Tooltip title={offline.length === 0 ? t('batchAction.removeNoneOffline') : undefined}>
        <Button
          size="small"
          danger
          icon={<DeleteOutlined />}
          loading={batchLoading}
          disabled={batchLoading || offline.length === 0}
          aria-busy={batchLoading}
          data-testid="executor-batch-remove"
          onClick={() => confirmBatchRemoveExecutors({ executors: selected, ...shared })}
        >
          {t('batchAction.batchRemove', { count: offline.length })}
        </Button>
      </Tooltip>
      {online.length < selected.length && (
        <Text type="warning" style={{ fontSize: 12 }}>
          {t('batchAction.onlineHint', { count: online.length })}
        </Text>
      )}
      {/* A11Y-ASYNC-03：三个批量动作共用 batchLoading，antd v6 的 loading 只转圈、
          不会重读按钮名。补一条礼貌播报通道（形态同 ExecutionsBatchKillButton）：
          文字取既有「加载中」键，与可见 loading 状态同源；结束清空。不刷屏由
          React 对相同字符串不重写文本节点保证。视觉隐藏样式取
          components/a11y/SrAnnouncement 的唯一一份（本处保留自有 span：既有
          spec 断言的是本节点的 DOM 层级，不为换样式改结构）。 */}
      <span
        role="status"
        aria-live="polite"
        data-testid="executor-batch-announcement"
        style={VISUALLY_HIDDEN_STYLE}
      >
        {batchLoading ? t('feedback.loading.ariaLabel') : ''}
      </span>
    </Space>
  );
}

/**
 * R30 · 执行器列表桌面表格列集合（从 ExecutorListPage 外提，压 size-caps 棘轮）。
 *
 * <1440 紧凑列：执行器/状态/任务/心跳/操作（1024 首屏保住心跳与操作）；
 * <1024 用更小的 scroll.x；≥1440 六列全量恢复（信息不丢）。
 */
import { Badge, Button, Space, Tag, Tooltip, Typography, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { ComponentType } from 'react';
import { ClockCircleOutlined, DesktopOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { Executor } from '../../api/executors';
import { heartbeatFreshness } from '../../utils/executorLiveness';
import { formatDateTime } from '../../utils/timeFormat';
import RunningCountCell from '../../components/executor/RunningCountCell';
import ResourceMetricList from '../../components/executor/ResourceMetricList';
import { displayedRunningCount } from '../../utils/executor-metrics';
import type { OfflineReasonDiagnosisProps } from '../ExecutorListPage';

/** F-15：心跳语义色走 antd token（双主题自适应）。 */
type AntdToken = ReturnType<typeof theme.useToken>['token'];
function heartbeatLabel(
  t: TFunction,
  lastHeartbeat: string,
  token: AntdToken,
  staleTimeoutMs: number,
): { text: string; color: string } {
  const diffMs = Date.now() - new Date(lastHeartbeat).getTime();
  // P2-5：三档边界与卡片视图（ExecutorCardGrid）共用同一判据，避免同一份数据
  // 在列表视图与卡片视图里给出不同颜色。
  const freshness = heartbeatFreshness(diffMs, staleTimeoutMs);
  if (freshness === 'fresh') return { color: token.colorSuccessText, text: t('execList.hb.justNow') };
  if (freshness === 'recent') {
    return { color: token.colorWarningText, text: t('execList.hb.minAgo', { min: Math.floor(diffMs / 60000) }) };
  }
  return { color: token.colorErrorText, text: formatDateTime(lastHeartbeat) };
}

export interface BuildExecutorListColumnsArgs {
  t: TFunction;
  token: AntdToken;
  heartbeatTimeoutMs: number;
  navigate: (path: string) => void;
  isCompactTable: boolean;
  isNarrowTable: boolean;
  /** 状态列里的离线诊断徽标（页面导出的纯展示组件，避免循环运行时依赖）。 */
  Diagnosis: ComponentType<OfflineReasonDiagnosisProps>;
}

export function buildExecutorListColumns({
  t,
  token,
  heartbeatTimeoutMs,
  navigate,
  isCompactTable,
  isNarrowTable,
  Diagnosis,
}: BuildExecutorListColumnsArgs): { columns: ColumnsType<Executor>; scrollX: number } {
  const columns: ColumnsType<Executor> = [
    {
      title: t('execList.col.executor'),
      key: 'nameAddress',
      sorter: (a: Executor, b: Executor) => a.appName.localeCompare(b.appName),
      render: (_: unknown, r: Executor) => (
        // UI 打磨：名称/地址单行 ellipsis——此前长地址整列换行，行高忽高忽低
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <DesktopOutlined style={{ color: r.status === 'online' ? token.colorSuccess : token.colorBorder, flex: '0 0 auto' }} />
            <Typography.Text strong ellipsis={{ tooltip: r.appName }} style={{ minWidth: 0 }}>
              {r.appName}
            </Typography.Text>
          </div>
          <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block' }} ellipsis={{ tooltip: r.address }}>
            {r.address}
          </Typography.Text>
          {/* P1-4（ADR-017 阶段 3 复查补口）：行身份显性化。
              地址在 pull 模式下只是标签（会漂移、会撞），指纹才是稳定身份——
              此前前端**零渲染**它，导致「告警里的指纹短 ID」在界面上无对应物。 */}
          <Typography.Text
            type="secondary"
            style={{ fontSize: 11, display: 'block', opacity: 0.75 }}
            ellipsis={{ tooltip: `${t('execList.fingerprintLabel')}: ${r.deviceFingerprint ?? t('execList.fingerprintMissing')}` }}
          >
            {r.deviceFingerprint
              ? `${t('execList.fingerprintLabel')} ${r.deviceFingerprint.slice(0, 12)}`
              : t('execList.fingerprintMissing')}
          </Typography.Text>
        </div>
      ),
    },
    {
      title: t('execList.col.status'),
      dataIndex: 'status',
      key: 'status',
      // UI 打磨：110 只容得下状态点；DIAG-OFFLINE 原因徽标 + 诊断文案需要更宽，
      // 避免「心跳被 409 拒绝」「检查网络/执行器进程」在行内折成竖排。
      width: 168,
      // B-14：状态列本地排序（前端行数据，online/offline 字典序）
      sorter: (a: Executor, b: Executor) => a.status.localeCompare(b.status),
      render: (v: string, r: Executor) => (
        <Space orientation="vertical" size={0}>
          {/* 状态只有 online / offline 两态（executor.entity.ts:15-16）——原实现
              还判了一个 `busy` 分支，那是**永不可达**的死代码（admin 与
              executor-node/python 全仓无该取值），删掉以免下一位读者以为存在
              第三态。未知取值按 offline 渲染是刻意的保守选择：宁可把新状态
              显示成离线（有人来报），也不要显示成在线（把不可用藏起来）。 */}
          <Badge
            status={v === 'online' ? 'success' : 'default'}
            text={v === 'online' ? t('execList.status.online') : t('execList.status.offline')}
          />
          {/* DIAG-OFFLINE：状态点旁的原因徽标；离线行再给最后心跳/失败次数/建议动作。 */}
          <Diagnosis
            t={t}
            status={v}
            reason={r.offlineReason}
            lastHeartbeat={r.lastHeartbeat}
            consecutiveHeartbeatMisses={r.consecutiveHeartbeatMisses}
          />
          {/* U16: 死信积压仅 >0 时高亮（null=旧版未上报、0=无积压均不打扰，
              三态细分见详情页活性上报区） */}
          {r.deadLetterCount != null && r.deadLetterCount > 0 && (
            <Tooltip title={t('execList.deadLetterTooltip')}>
              <Tag color="orange" style={{ marginInlineEnd: 0 }}>{t('execList.deadLetter', { count: r.deadLetterCount })}</Tag>
            </Tooltip>
          )}
          {/* UI-17: pull 模式徽标（默认 push 不渲染防噪，U16 死信同款纪律） */}
          {r.dispatchMode === 'pull' && (
            <Tooltip title={t('execList.pullModeTooltip')}>
              <Tag color="purple" style={{ marginInlineEnd: 0 }}>{t('execList.pullMode')}</Tag>
            </Tooltip>
          )}
          {/* UI-17: 版本合规态（EXE-VER-1 门禁读面投影，true/undefined 不渲染） */}
          {r.versionCompliant === false && (
            <Tooltip title={t('execList.versionDriftTooltip')}>
              <Tag color="volcano" style={{ marginInlineEnd: 0 }}>{t('execList.versionDrift')}</Tag>
            </Tooltip>
          )}
        </Space>
      ),
    },
    {
      title: t('execList.col.groupTags'),
      key: 'groupTags',
      responsive: ['md'] as import('antd/es/_util/responsiveObserver').Breakpoint[],
      render: (_: unknown, r: Executor) => (
        <Space size={4} wrap>
          {r.groupName && <Tag color="geekblue">{r.groupName}</Tag>}
          {r.tags?.map(t2 => <Tag key={t2}>{t2}</Tag>)}
          {!r.groupName && !r.tags?.length && <Typography.Text type="secondary">—</Typography.Text>}
        </Space>
      ),
    },
    {
      title: t('execList.col.resources'),
      key: 'resources',
      width: 168,
      responsive: ['lg'] as import('antd/es/_util/responsiveObserver').Breakpoint[],
      // UI 打磨：此前 CPU/内存/磁盘是三行 11px 裸文本 + 56px 进度条，三列的
      // 数值不左对齐、扫描时读不出「哪一项在报警」。改为一个对齐网格：
      // 32px 标签 / 弹性细条 / 38px 右对齐数值，色阶仍走语义令牌。
      render: (_: unknown, r: Executor) => (
        <ResourceMetricList executor={r} />
      ),
    },
    {
      title: t('execList.col.tasks'),
      key: 'runningTaskCount',
      // TASKS-NOWRAP-01：100px——80px 会把「1/10任务」折成竖排三行
      width: 100,
      // B-14 本地排序；R62 排序键与显示值同口径（见 RunningCountCell）
      // 排序键与显示值同口径（R62：否则「看着是 0 的行排在 3 的后面」）
      sorter: (a: Executor, b: Executor) => displayedRunningCount(a) - displayedRunningCount(b),
      render: (_: unknown, r: Executor) => <RunningCountCell executor={r} />,
    },
    {
      title: t('execList.col.heartbeat'),
      dataIndex: 'lastHeartbeat',
      key: 'lastHeartbeat',
      // 136：离线回退的完整日期时间串（约 114px）+ 图标/间距后不折成两行。
      width: 136,
      // B-14：心跳列本地排序（无心跳按 0 = 最旧；新/旧快照 null 安全）
      sorter: (a: Executor, b: Executor) =>
        new Date(a.lastHeartbeat || 0).getTime() - new Date(b.lastHeartbeat || 0).getTime(),
      render: (v: string) => {
        if (!v) return '—';
        const hb = heartbeatLabel(t, v, token, heartbeatTimeoutMs);
        return (
          <Tooltip title={formatDateTime(v)}>
            <Space size={4}>
              <ClockCircleOutlined style={{ color: hb.color }} />
              <Typography.Text style={{ color: hb.color, fontSize: 12, whiteSpace: 'nowrap' }}>{hb.text}</Typography.Text>
            </Space>
          </Tooltip>
        );
      },
    },
    {
      title: t('execList.col.action'),
      key: 'action',
      width: 92,
      fixed: 'right' as const,
      render: (_: unknown, r: Executor) => (
        <Button type="link" size="small" onClick={() => navigate(`/executors/${r.id}`)}>{t('execList.action.detail')}</Button>
      ),
    },
  ];

  // R30：<1440 只留值班首查列（执行器/状态/任务/心跳/操作），分组与资源收进
  // 紧凑模式；≥1440 六列全量恢复（信息不丢）。1024 内容宽 762，紧凑 scroll.x
  // = 168+100+136+92+32(多选) + 名称最小 172 = 700。
  const tableColumns = isCompactTable
    ? columns.filter((column) => {
        const key = String(column.key);
        return key !== 'groupTags' && key !== 'resources';
      })
    : columns;

  const scrollX = isNarrowTable ? 600 : isCompactTable ? 700 : 956;
  return { columns: tableColumns, scrollX };
}

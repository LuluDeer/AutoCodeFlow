import type { FormInstance } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { Button, Popconfirm, Space, Tag, Tooltip, Typography } from 'antd';
import {
  CheckOutlined, CloseOutlined, DeleteOutlined, ReloadOutlined, RocketOutlined, StopOutlined, UndoOutlined,
} from '@ant-design/icons';
import type { AppDeployment } from '../../api/applications';
import { shortExecutorRowId } from '../../utils/executorRowId';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { formatDateTime, formatRelativeTime } from '../../utils/timeFormat';
import type { TFunction } from 'i18next';
import { DeployStatusMessage, DeploymentFailureDiagnosis, ROLLOUT_CONFIG } from './deploymentCellParts';

const { Text } = Typography;

export interface DeploymentColumnsDeps {
  t: TFunction;
  statusConfig: Record<string, { color: string; label: string }>;
  approvalConfig: Record<string, { color: string; label: string }>;
  nameOf: (r: AppDeployment) => string | null | undefined;
  isAdmin: boolean;
  me: { id?: number | null } | null | undefined;
  ownedExecutorIds: Set<string>;
  actingId: string | null;
  setRejectTarget: (r: AppDeployment) => void;
  handleApprove: (id: string) => void | Promise<void>;
  handleCancel: (id: string) => void | Promise<void>;
  handleUpgrade: (id: string) => void | Promise<void>;
  handleStop: (id: string) => void | Promise<void>;
  handleDelete: (id: string) => void | Promise<void>;
  deployForm: FormInstance;
  setDeployModalOpen: (open: boolean) => void;
  canOperateRow: (r: AppDeployment) => boolean;
}

export function buildDeploymentColumns({
  t, statusConfig, approvalConfig, nameOf, isAdmin, me, ownedExecutorIds, actingId,
  setRejectTarget, handleApprove, handleCancel, handleUpgrade, handleStop, handleDelete,
  deployForm, setDeployModalOpen, canOperateRow,
}: DeploymentColumnsDeps): ColumnsType<AppDeployment> {
  return [
    {
      title: t('appDeploy.col.executor'),
      key: 'executor',
      render: (_: unknown, r: AppDeployment) => {
        // 用户报障（中台显示看不出是哪个执行器）：本列此前只渲染
        // `executorAddress`（形如 192.168.4.54:8003），用户无法把它对应到
        // 「我给那台机器起的名字」。解析口径见 useExecutorNames（优先
        // executorId，回落 address，匹配不到则如实只显示地址）。
        const displayName = nameOf(r);
        // §8.3 工单 10：名字旁标注**行 id 前 8 位**，tooltip 给地址与完整 id。
        // 同址多行（pull 各自成行 / DHCP 复用同一 IP）时名字与地址都可能相同，
        // 只有行 id 能把两台区分开——它也正是告警/审计里出现的那个标识。
        const rowId = shortExecutorRowId(r.executorId);
        const tooltip = [
          r.executorAddress || null,
          r.executorId ? `${t('execShared.rowId')}: ${r.executorId}` : null,
        ]
          .filter(Boolean)
          .join('\n');
        return (
          // UI 打磨：弹性列内 minWidth:0 + display:block，长地址/状态信息单行省略
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
              <Text strong style={{ fontSize: 13, minWidth: 0 }} ellipsis={{ tooltip }}>
                {displayName ?? (r.executorAddress || r.executorId)}
              </Text>
              {rowId && (
                <Tooltip title={t('execShared.rowIdTooltip')}>
                  <Text type="secondary" style={{ fontSize: 11, flex: '0 0 auto' }}>
                    #{rowId}
                  </Text>
                </Tooltip>
              )}
            </div>
            {/* 名字与地址都给：名字用于识别，地址用于排查（且是执行器的唯一键）。
                只显示名字会让人无法在别处（日志/防火墙）对上这台机器。 */}
            {displayName && (r.executorAddress || r.executorId) && (
              <Text type="secondary" style={{ fontSize: 11, display: 'block' }} ellipsis>
                {r.executorAddress || r.executorId}
              </Text>
            )}
            {r.deployedVersion && <Tag color="blue" style={{ fontSize: 11 }}>v{r.deployedVersion}</Tag>}
            {r.statusMessage && <DeployStatusMessage text={r.statusMessage} />}
            {r.status === 'failed' && <DeploymentFailureDiagnosis row={r} isAdmin={isAdmin} />}
          </div>
        );
      },
    },
    {
      title: t('appDeploy.col.status'),
      key: 'status',
      dataIndex: 'status',
      width: 120,
      render: (s: string, r: AppDeployment) => {
        // UI 打磨：状态列收敛为单层 Tag（去掉 Badge+Tag 双重编码，宽 100→120 防审批徽标换行挤压）
        const cfg = statusConfig[s] || { color: 'default', label: s };
        return (
          <Space orientation="vertical" size={0}>
            {/* D-P2-08（设计审计）：删掉无效 `background: ${cfg.color}15`——antd
                预设色名拼成 'green15' 是非法 CSS，浏览器整段丢弃，底色从未生效；
                让 Tag 自身配色（color=）生效即可。 */}
            <Tag color={cfg.color} style={{ border: 'none', marginInlineEnd: 0 }}>
              {cfg.label}
            </Tag>
            {/* DEP-04: 审批状态徽标（待审批/已批准/已拒绝/已撤销） */}
            {r.approvalStatus && approvalConfig[r.approvalStatus] && (
              <Tag color={approvalConfig[r.approvalStatus].color} style={{ fontSize: 11 }}>
                {approvalConfig[r.approvalStatus].label}
              </Tag>
            )}
            {/* P1-9: 灰度发布状态（后端 RolloutState：pending/probing/promoted/failed/rolled_back）。
                旧实现部署表完全不展示灰度阶段——灰度发布在 UI 上不可见。 */}
            {r.rolloutState && ROLLOUT_CONFIG[r.rolloutState as keyof typeof ROLLOUT_CONFIG] && (
              <Tag
                color={ROLLOUT_CONFIG[r.rolloutState as keyof typeof ROLLOUT_CONFIG].color}
                style={{ fontSize: 11 }}
              >
                {ROLLOUT_CONFIG[r.rolloutState as keyof typeof ROLLOUT_CONFIG].label(t)}
              </Tag>
            )}
          </Space>
        );
      },
    },
    // UI-09 第三轮：运行模式是次要列——窄屏（≤768px）由媒体查询隐藏
    // （onHeaderCell/onCell 双端挂类，对齐 mobile-ui09 既有模式）。
    {
      title: t('appDeploy.col.runMode'),
      dataIndex: 'runMode',
      width: 120,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: string) => {
        const map: Record<string, { color: string; label: string }> = {
          once: { color: 'default', label: t('appDeploy.runMode.once') },
          daemon: { color: 'blue', label: t('appDeploy.runMode.daemon') },
          scheduled: { color: 'green', label: t('appDeploy.runMode.scheduled') },
        };
        const cfg = map[v] || { color: 'default', label: v || t('appDeploy.runMode.once') };
        return <Tag color={cfg.color}>{cfg.label}</Tag>;
      },
    },
    // UI-09 第三轮：部署时间是次要列（执行器列的相对时间已承担时效信息），
    // 窄屏隐藏，同上双端挂类。
    {
      title: t('appDeploy.col.deployedAt'),
      dataIndex: 'deployedAt',
      width: 150,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: string, r: AppDeployment) => {
        const d = v || r.createdAt;
        if (!d) return '—';
        // P2-9：旧实现手搓了一套相对时间（mins<1/<60 两档），与仓库共享
        // formatRelativeTime（含天/月档、统一 i18n 键 time.relative.*）不一致。
        // 改用共享工具，Tooltip 仍保留绝对时间（统一走 formatDateTime——
        // locale 跟随 i18n 而非浏览器，源码守卫禁裸调 toLocaleString）。
        return (
          <Tooltip title={formatDateTime(d)}>
            <Text type="secondary" style={{ fontSize: 12 }}>{formatRelativeTime(d, t)}</Text>
          </Tooltip>
        );
      },
    },
    {
      title: t('appDeploy.col.actions'),
      key: 'actions',
      width: 245,
      fixed: 'right' as const,
      render: (_: unknown, r: AppDeployment) => {
        // DEP-04: 待审批行——出口只有审批三动作（后端对 upgrade/stop 返回 409）
        if (r.approvalStatus === 'pending_approval') {
          const isRequester = me?.id != null && r.approvalMeta?.requestedBy != null && me.id === r.approvalMeta.requestedBy;
          const isOwner = r.executorId != null && ownedExecutorIds.has(r.executorId);
          const requesterName = r.approvalMeta?.requestedByName;
          const secondPersonHint = isRequester
            ? t('appDeploy.op.secondPersonSelf')
            : (isAdmin || isOwner)
              ? requesterName ? t('appDeploy.op.submitter', { name: requesterName }) : undefined
              : t('appDeploy.op.ownerOrAdminOnlyApprove');
          const approvalDisabled = (!isAdmin && !isOwner) || isRequester;
          return (
            <Space size={4} wrap>
              <Tooltip title={secondPersonHint}>
                <Button
                  size="small"
                  type="primary"
                  icon={<CheckOutlined />}
                  loading={actingId === r.id} aria-busy={actingId === r.id}
                  disabled={approvalDisabled}
                  onClick={() => handleApprove(r.id)}
                >
                  {t('appDeploy.action.approve')}
                </Button>
              </Tooltip>
              <Tooltip title={secondPersonHint}>
                <Button
                  size="small"
                  danger
                  icon={<CloseOutlined />}
                  disabled={approvalDisabled}
                  onClick={() => setRejectTarget(r)}
                >
                  {t('appDeploy.action.reject')}
                </Button>
              </Tooltip>
              {isRequester && (
                <Popconfirm
                  title={t('appDeploy.op.cancelConfirm')}
                  onConfirm={() => handleCancel(r.id)}
                  okText={t('appDeploy.action.cancel')}
                >
                  <Button size="small" icon={<UndoOutlined />} loading={actingId === r.id} aria-busy={actingId === r.id}>
                    {t('appDeploy.action.withdraw')}
                  </Button>
                </Popconfirm>
              )}
            </Space>
          );
        }
        return (
        <Space size={4} wrap>
          {r.status === 'running' && (
            <Tooltip title={canOperateRow(r) ? undefined : t('appDeploy.op.ownerOrAdminOnlyUpgrade')}>
              {/* R171 体量压缩：属性行合并（等价；本文件基线只减不增）。 */}
              <span>
                <Popconfirm
                  title={t('appDeploy.op.upgradeOneTitle')}
                  // R188（P3-8）：单行「升级」此前**零确认**⇒ 用户以为「像 npm update 那样无感」，不知道
                  // **设备上的常驻实例会被 git pull + 重启**（业务中断）。同页「升级所有」已有 Modal + 后果说明。
                  description={t('appDeploy.op.upgradeAllDesc')}
                  onConfirm={() => void handleUpgrade(r.id)}
                  okText={t('appDeploy.action.upgrade')} okButtonProps={{ danger: true }}
                  disabled={!canOperateRow(r) || actingId !== null}
                >
                  <Button size="small" icon={<ReloadOutlined />} loading={actingId === r.id} disabled={!canOperateRow(r) || actingId !== null}>{t('appDeploy.action.upgrade')}</Button>
                </Popconfirm>
              </span>
            </Tooltip>
          )}
          {(r.status === 'running' || r.status === 'deploying') && (
            <Tooltip title={canOperateRow(r) ? undefined : t('appDeploy.op.ownerOrAdminOnlyStop')}>
              <span>
                <Button
                  size="small"
                  danger
                  icon={<StopOutlined />}
                  loading={actingId === r.id}
                  disabled={!canOperateRow(r) || actingId !== null}
                  onClick={(event) => {
                    if (!canOperateRow(r) || actingId !== null) return;
                    void dangerPopconfirm({
                      title: t('appDeploy.op.stopConfirm'),
                      // R171（P2-4）：确认框必须写**后果**，而不是「确认停止？」——停的是什么、
                      // 什么会被中断、怎么才能恢复（重新部署）。正文见 zh/en 的
                      // appDeploy.op.stopConsequence（成对，禁硬编码）。
                      description: <span style={{ fontSize: 12 }}>{t('appDeploy.op.stopConsequence')}</span>,
                      okText: t('appDeploy.action.stop'),
                      event,
                    }).then((confirmed) => {
                      if (confirmed) void handleStop(r.id);
                    });
                  }}
                >
                  {t('appDeploy.action.stop')}
                </Button>
              </span>
            </Tooltip>
          )}
          {(r.status === 'stopped' || r.status === 'failed') && (
            <>
              <Tooltip
                title={
                  canOperateRow(r)
                    ? t('appDeploy.redeploy.reuseHint')
                    : t('appDeploy.op.ownerOrAdminOnlyDeploy')
                }
              >
                <span>
                  <Button
                    size="small"
                    type="primary"
                    icon={<RocketOutlined />}
                    onClick={() => { deployForm.setFieldValue('executorId', r.executorId); setDeployModalOpen(true); }}
                    disabled={!canOperateRow(r)}
                  >
                    {t('appDeploy.action.redeploy')}
                  </Button>
                </span>
              </Tooltip>
              {/* 用户报障：终态记录此前无任何删除出口，重试几次就叠几行。
                  仅终态行渲染（在途/运行中的行后端也会 409）。 */}
              <Tooltip title={canOperateRow(r) ? t('appDeploy.op.deleteHint') : t('appDeploy.op.ownerOrAdminOnlyDelete')}>
                <span>
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    loading={actingId === r.id}
                    disabled={!canOperateRow(r) || actingId !== null}
                    onClick={(event) => {
                      if (!canOperateRow(r) || actingId !== null) return;
                      void dangerPopconfirm({
                        title: t('appDeploy.op.deleteConfirm'),
                        description: t('appDeploy.op.deleteHint'),
                        okText: t('appDeploy.action.delete'),
                        event,
                      }).then((confirmed) => {
                        if (confirmed) void handleDelete(r.id);
                      });
                    }}
                  >
                    {t('appDeploy.action.delete')}
                  </Button>
                </span>
              </Tooltip>
            </>
          )}
        </Space>
        );
      },
    },
  ];
}

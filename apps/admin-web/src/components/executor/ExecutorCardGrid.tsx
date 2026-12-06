/**
 * UI-07 ①：执行器卡片视图（网格 Card）。
 *
 * 与表格视图同数据源（filtered），展示字段对齐表格列语义：
 * 名称/地址/状态 Badge/死信 Tag（U16：仅 >0 高亮）/CPU+内存双 Progress/
 * 任务数（maxConcurrentTasks 双形态）/分组+标签 Tag/心跳相对时间/快捷操作。
 * B-7 徽标对齐表格视图：pull 模式、版本漂移同款 Tag；磁盘未上报（null）
 * 显式标注「未上报」占位（0 是真实上报值，正常渲染进度行）。
 * B-7 空态：与表格空态同款动作（清除筛选/ADMIN 安装入口，经 emptyExtra 注入）。
 *
 * isAdmin 传入时追加 ADMIN 快捷操作（配置热更新/轮换 Token——与详情页
 * 既有入口同端点；B-13 起直达与批量操作条同一 confirm 流程，这里仅回调）。
 * 配置热更新按钮的禁用判据与详情页/批量条同源（isControlPlaneUnavailable）。
 * 选中复选框服务于批量操作条（表格 rowSelection 同语义）。
 */
import { Card, Checkbox, Tag, Typography, Badge, Tooltip, Space, Button, Empty, theme } from 'antd';
import {
  DesktopOutlined, ClockCircleOutlined, SettingOutlined, KeyOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { ReactNode } from 'react';
import type { Executor } from '../../api/executors';
// 时间展示统一走共享 formatDateTime（locale 跟随 i18n 而非浏览器，见 utils/timeFormat）
import { formatDateTime } from '../../utils/timeFormat';
// P2-5（executor lifecycle audit）：心跳着色阈值与后端判死阈值同源
import { heartbeatFreshness } from '../../utils/executorLiveness';
// ARCH-33（ADR-016）：pull 控制面可用性判据（与详情页/批量条同源）
import { isControlPlaneUnavailable } from '../../utils/control-plane';
// R62：与表格视图/详情页同一换算与同一判据（列表与详情两套口径是本任务要消灭的盲区）
import { resolveRunningCount } from '../../utils/executor-metrics';
import InconsistentMetricsTag from './InconsistentMetricsTag';
import ResourceMetricList from './ResourceMetricList';
import '../../i18n';

type TFunc = import('i18next').TFunction;

const { Text } = Typography;

// F-15（DEEP_REVIEW 0ef3bbe）：语义色/用量色走 antd token（双主题自适应）。
type AntdToken = ReturnType<typeof theme.useToken>['token'];
function heartbeatLabel(
  t: TFunc,
  lastHeartbeat: string,
  token: AntdToken,
  staleTimeoutMs: number,
): { text: string; color: string } {
  const diffMs = Date.now() - new Date(lastHeartbeat).getTime();
  const freshness = heartbeatFreshness(diffMs, staleTimeoutMs);
  if (freshness === 'fresh') return { color: token.colorSuccess, text: t('execCard.hb.justNow') };
  if (freshness === 'recent') {
    return { color: token.colorWarning, text: t('execCard.hb.minAgo', { min: Math.floor(diffMs / 60000) }) };
  }
  return { color: token.colorErrorText, text: formatDateTime(lastHeartbeat) };
}

// B-8：删除 status==='busy' 死分支——执行器状态只有 online/offline 两态
// （executor.entity.ts:15-16），全仓无第三态取值（与表格视图同口径）。
function statusBadge(status: string): 'success' | 'default' {
  return status === 'online' ? 'success' : 'default';
}

function statusText(t: TFunc, status: string): string {
  return status === 'online' ? t('execCard.status.online') : t('execCard.status.offline');
}

export interface ExecutorCardProps {
  executor: Executor;
  selected: boolean;
  onToggleSelect: (id: string, checked: boolean) => void;
  onOpenDetail: (id: string) => void;
  /** ADMIN 传入时渲染快捷操作（配置热更新/轮换 Token） */
  isAdmin?: boolean;
  onReloadConfig?: (executor: Executor) => void;
  onRotateToken?: (executor: Executor) => void;
  /** P2-5：心跳「新鲜」边界 = 后端有效判死阈值（runtime-config，默认 90s）。 */
  staleTimeoutMs: number;
}export function ExecutorCard({
  executor: r, selected, onToggleSelect, onOpenDetail, isAdmin, onReloadConfig, onRotateToken, staleTimeoutMs,
}: ExecutorCardProps) {
  const { t } = useTranslation();
  // F-15（DEEP_REVIEW 0ef3bbe）：语义色/边框走 antd token，暗色主题自适应。
  const { token } = theme.useToken();
  // R62：显示「实际在跑」= 已占槽位 − 取件预留（下限钳 0），与详情页/表格视图同源。
  // 此前直接取 runningTaskCount ⇒ 空闲 pull 执行器恒显「1/10」，与详情页的 0 冲突。
  const occupiedSlots = r.runningTaskCount ?? 0;
  const running = resolveRunningCount(occupiedSlots, r.reservedSlots);
  const max = r.maxConcurrentTasks;
  const taskLabel = max != null ? `${running}/${max}` : `${running}`;
  const hb = r.lastHeartbeat ? heartbeatLabel(t, r.lastHeartbeat, token, staleTimeoutMs) : null;
  const online = r.status === 'online';

  return (
    <Card
      data-testid={`executor-card-${r.id}`}
      size="small"
      // UI 打磨：选中态不再只靠 antd 的 1px 主色描边（在卡片网格里几乎看不出），
      // 改由外层 .cx-res-card 的选中底 + 描边双信号承担；这里保留边框色兜底。
      className={`cx-res-card${selected ? ' cx-res-card--selected' : ''}`}
      style={{ borderColor: selected ? token.colorPrimary : undefined }}
      title={
        // 资源域 V5：统一卡头 = 复选框 + 状态点 + 「名称 / 地址」两行。
        // 此前 title 里只有名称，地址挤在 body 第一行，卡片头与表格视图对不上。
        <div className="cx-res-card-title">
          <Checkbox
            checked={selected}
            onChange={(e) => onToggleSelect(r.id, e.target.checked)}
            aria-label={t('execCard.selectAria', { name: r.appName })}
          />
          <DesktopOutlined style={{ color: online ? token.colorSuccess : token.colorBorder, flex: '0 0 auto' }} />
          <span className="cx-res-card-title-main">
            <span
              className="cx-res-card-name"
              role="link"
              tabIndex={0}
              title={r.appName}
              style={{ cursor: 'pointer' }}
              onClick={() => onOpenDetail(r.id)}
              onKeyDown={(e) => { if (e.key === 'Enter') onOpenDetail(r.id); }}
            >
              {r.appName}
            </span>
            <span className="cx-res-card-meta" title={r.address}>{r.address}</span>
          </span>
        </div>
      }
      extra={
        // 375px 走查：超长名称省略号紧贴「在线」徽标——卡头 title(flex:1) 与
        // extra 之间无默认间距，补一档呼吸空隙（桌面卡片视图同款，仅间距）。
        <Space size={4} wrap style={{ marginLeft: 12 }}>
          <Badge status={statusBadge(r.status)} text={statusText(t, r.status)} />
          {r.deadLetterCount != null && r.deadLetterCount > 0 && (
            <Tooltip title={t('execCard.deadLetterTip')}>
              <Tag color="orange" style={{ marginInlineEnd: 0 }}>{t('execCard.deadLetter', { count: r.deadLetterCount })}</Tag>
            </Tooltip>
          )}
          {/* B-7：与表格视图（ExecutorListPage 状态列）对齐的徽标——pull 模式
              与版本漂移（EXE-VER-1），复用表格视图既有 i18n 键 */}
          {r.dispatchMode === 'pull' && (
            <Tooltip title={t('execList.pullModeTooltip')}>
              <Tag color="purple" style={{ marginInlineEnd: 0 }}>{t('execList.pullMode')}</Tag>
            </Tooltip>
          )}
          {r.versionCompliant === false && (
            <Tooltip title={t('execList.versionDriftTooltip')}>
              <Tag color="volcano" style={{ marginInlineEnd: 0 }}>{t('execList.versionDrift')}</Tag>
            </Tooltip>
          )}
        </Space>
      }
    >
      {/* P1-4（ADR-017 阶段 3 复查补口）：与表格视图同源——地址在 pull 模式下只是
          标签（会漂移/会撞），指纹才是稳定身份，也是「冲突告警」唯一可关联的行标识。
          地址已上移到卡头第二行，这里只留指纹。 */}
      <Text
        type="secondary"
        style={{ fontSize: 11, opacity: 0.75 }}
        ellipsis={{
          // 截断一致性：卡片只显示 12 位短指纹，但 tooltip 必须给**完整**指纹，否则
          // hover 看到的仍是已截断值（antd ellipsis 默认 title 取 children），完整
          // 身份不可达——与同页表格视图 ExecutorListPage 指纹列的 tooltip 口径对齐。
          tooltip: `${t('execList.fingerprintLabel')}: ${r.deviceFingerprint ?? t('execList.fingerprintMissing')}`,
        }}
      >
        {r.deviceFingerprint
          ? `${t('execList.fingerprintLabel')} ${r.deviceFingerprint.slice(0, 12)}`
          : t('execList.fingerprintMissing')}
      </Text>

      {/* 资源指标：与表格视图同一个组件（ResourceMetricList）——此前卡片用 12px
          标签 + 36px 数值、表格用 11px 裸文本，同一份数据在两视图两种排版。
          DISK-PLACEHOLDER-01 的「未上报 ≠ 0%」三态由该组件统一持有。 */}
      <div style={{ marginTop: 8 }}>
        <ResourceMetricList executor={r} />
      </div>

      <Space size={4} wrap style={{ marginTop: 8 }}>
        {/* 绿色只用于「有活」的正向信号，但文字必须可读：token.colorPrimary
              是 #22C55E（白底 2.28:1），改用 colorSuccessText（亮 #15803d）。 */}
        <Text strong style={{ color: running > 0 ? token.colorSuccessText : undefined }}>
          {t('execCard.tasks', { label: taskLabel })}
        </Text>
        {/* R62：矛盾计数在卡片视图同样要看得见（与表格视图同一个组件）。 */}
        <InconsistentMetricsTag occupiedSlots={occupiedSlots} reservedSlots={r.reservedSlots} />
        {r.groupName && <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>{r.groupName}</Tag>}
        {r.tags?.map((t) => <Tag key={t} style={{ marginInlineEnd: 0 }}>{t}</Tag>)}
      </Space>

      <div
        style={{
          marginTop: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        }}
      >
        {hb ? (
          <Tooltip title={formatDateTime(r.lastHeartbeat)}>
            <Space size={4}>
              <ClockCircleOutlined style={{ color: hb.color }} />
              <Text style={{ color: hb.color, fontSize: 12 }}>{hb.text}</Text>
            </Space>
          </Tooltip>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>{t('execCard.noHeartbeat')}</Text>
        )}
        <Space size={0}>
          <Button type="link" size="small" onClick={() => onOpenDetail(r.id)}>{t('execCard.detail')}</Button>
          {isAdmin && (
            <>
              {/* B-13：禁用判据与详情页/批量条同源（ARCH-33：pull 且协议 <2
                  会静默忽略 commands 字段，比失败更危险）——离线或控制面不可达
                  均禁用，Tooltip 分别说明 */}
              <Tooltip title={
                !online
                  ? t('execCard.reloadOfflineTip')
                  : isControlPlaneUnavailable(r)
                    ? t('executorDetail.config.pullDisabledTooltip')
                    : t('execCard.reloadTip')
              }>
                <Button
                  type="link" size="small" icon={<SettingOutlined />}
                  disabled={!online || isControlPlaneUnavailable(r)}
                  aria-label={t('execCard.reloadAria', { name: r.appName })}
                  onClick={() => onReloadConfig?.(r)}
                />
              </Tooltip>
              <Tooltip title={t('execCard.rotateTip')}>
                <Button
                  type="link" size="small" danger icon={<KeyOutlined />}
                  aria-label={t('execCard.rotateAria', { name: r.appName })}
                  onClick={() => onRotateToken?.(r)}
                />
              </Tooltip>
            </>
          )}
        </Space>
      </div>
    </Card>
  );
}

interface ExecutorCardGridProps {
  executors: Executor[];
  selectedIds: string[];
  onToggleSelect: (id: string, checked: boolean) => void;
  onOpenDetail: (id: string) => void;
  isAdmin?: boolean;
  onReloadConfig?: (executor: Executor) => void;
  onRotateToken?: (executor: Executor) => void;
  /** P2-5：透传给卡片的心跳判死阈值（与后端 runtime-config 同源）。 */
  staleTimeoutMs: number;
  /** B-7：空态动作（清除筛选/ADMIN 安装入口）——由父级注入，与表格空态同款 */
  emptyExtra?: ReactNode;
  /** 列表加载失败：错误块由父级渲染，这里抑制空态避免「失败被读成无匹配」。 */
  loadError?: unknown;
  /** 空态描述；不传时保持 execCard.empty 兼容既有调用方。 */
  emptyDescription?: string;
}

/** 网格容器：响应式三列（minmax 280px 自适应） */
export function ExecutorCardGrid({
  executors, selectedIds, onToggleSelect, onOpenDetail, isAdmin, onReloadConfig, onRotateToken, staleTimeoutMs, emptyExtra,
  loadError, emptyDescription,
}: ExecutorCardGridProps) {
  const { t } = useTranslation();
  if (executors.length === 0) {
    // P2-3：加载失败时页面上方已有统一错误块，不能再渲染空态（否则「失败」
    // 被读成「无匹配/空机群」，还会引导重复安装）。
    if (loadError) return null;
    // B-7：空态补动作入口（表格视图空态同款语义：筛选无匹配 → 清除筛选；
    // 机群确空 → ADMIN 安装第一个执行器）
    return (
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyDescription ?? t('execCard.empty')}>
        {emptyExtra}
      </Empty>
    );
  }
  return (
    <div data-testid="executor-card-grid" className="cx-res-card-grid">
      {executors.map((r) => (
        <ExecutorCard
          key={r.id}
          executor={r}
          selected={selectedIds.includes(r.id)}
          onToggleSelect={onToggleSelect}
          onOpenDetail={onOpenDetail}
          isAdmin={isAdmin}
          onReloadConfig={onReloadConfig}
          onRotateToken={onRotateToken}
          staleTimeoutMs={staleTimeoutMs}
        />
      ))}
    </div>
  );
}

export default ExecutorCardGrid;

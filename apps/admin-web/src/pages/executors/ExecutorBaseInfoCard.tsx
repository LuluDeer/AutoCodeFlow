/**
 * 执行器详情页的**基础信息面板**（Descriptions 三列）—— 从 `ExecutorDetailPage` 外提。
 *
 * 为什么单独成文件：`ExecutorDetailPage` 在 `scripts/source-size-baseline.json`
 * 里是**逐文件棘轮**（nonCommentLines 871 / functionLines 997，只减不增），
 * 本轮实测 915 / 1034 双双越线。这块 Descriptions 是页内**分支最密的一整段**
 * （沙箱三态、解释器三态、死信三态、心跳新旧、派发模式、磁盘水位——六组
 * 「未上报 ≠ 0」判据全挤在同一个渲染块里），而它只依赖 `executor` + `metrics`
 * 两个数据对象与 `t`/`token`，不碰任何页面状态或动作。
 *
 * 纯搬移：每个 `Descriptions.Item` 的 label、Tooltip 文案、Tag 颜色、三态
 * 分流判据（`undefined || null` / `''` / `'bwrap'`、`typeof === 'number'`、
 * `length === 0`）与 `data-testid` 一律逐字保留。
 */
import { Badge, Descriptions, Space, Tag, Tooltip, Typography } from 'antd';
import { InfoCircleOutlined, WarningOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { Executor, ExecutorMetrics } from '../../api/executors';
import { formatDateTime } from '../../utils/timeFormat';
import { runtimeLabel } from '../../utils/runtime-label';
import OwnerNoteItem from './OwnerNoteItem';

const { Text } = Typography;

export interface ExecutorBaseInfoCardProps {
  executor: Executor;
  metrics: ExecutorMetrics | undefined;
  isOnline: boolean;
  heartbeatText: string;
  heartbeatAbsolute: string;
  heartbeatStale: boolean;
  reportedIds: string[] | null | undefined;
  reportedCount: number | undefined;
  /** antd 主题 token（页面 `theme.useToken()` 的结果，随明暗切换） */
  token: { colorWarning: string };
}

export default function ExecutorBaseInfoCard({
  executor,
  metrics,
  isOnline,
  heartbeatText,
  heartbeatAbsolute,
  heartbeatStale,
  reportedIds,
  reportedCount,
  token,
}: ExecutorBaseInfoCardProps) {
  const { t } = useTranslation();

  return (
    <Descriptions column={{ xs: 1, sm: 2, md: 3 }}>
      <Descriptions.Item label={t('executorDetail.field.appName')}>{executor.appName}</Descriptions.Item>
      <Descriptions.Item label={t('executorDetail.field.address')}>{executor.address}</Descriptions.Item>
      <Descriptions.Item label={t('executorDetail.field.status')}>
        <Space wrap size={4}>
          {/* P1-28：详情页此前 text={executor.status} 直接渲染裸枚举（online/offline），
              与列表页同一概念两种措辞（列表页用 execList.status.online=在线）。
              执行器状态只有 online/offline 两态（executor.entity.ts:15-16），
              直接复用列表页 i18n 键。 */}
          <Badge
            status={isOnline ? 'success' : 'default'}
            text={isOnline ? t('execList.status.online') : t('execList.status.offline')}
          />
          {/* A7（第四轮审计）：磁盘水位徽标——复用 pendingPull 徽标样式，
              阈值与下方资源卡一致（warn 70 / critical 90，>=70 才高亮；
              未上报/低于阈值不打扰）。红色 = 临界水位（accept 阶段将拒新任务）。 */}
          {typeof executor.diskUsage === 'number' && executor.diskUsage >= 70 && (
            <Tooltip title={t('executorDetail.diskWatermark.tooltip', { percent: Math.round(executor.diskUsage) })}>
              <Tag color={executor.diskUsage >= 90 ? 'red' : 'orange'}>
                {t('executorDetail.diskWatermark.badge', { percent: Math.round(executor.diskUsage) })}
              </Tag>
            </Tooltip>
          )}
        </Space>
      </Descriptions.Item>
      <Descriptions.Item label={t('executorDetail.field.type')}>
        {executor.type ? <Tag>{runtimeLabel(executor.type, t)}</Tag> : '—'}
      </Descriptions.Item>
      <Descriptions.Item label={t('executorDetail.field.version')}>{executor.executorVersion || '—'}</Descriptions.Item>
      {/* UI-17/ARCH-32: 派发模式（pull = NAT 内零入站，长轮询取件） */}
      <Descriptions.Item label={t('executorDetail.field.dispatchMode')}>
        <Space wrap size={4}>
          {executor.dispatchMode === 'pull'
            ? <Tag color="purple">{t('executorDetail.dispatchMode.pull')}</Tag>
            : <Tag>{t('executorDetail.dispatchMode.push')}</Tag>}
          {/* DEEP-AUDIT B·1.5：pull 队列积压徽标——「派了却没人取」此前只有
              服务端日志；深度 >0 时高亮（0/push 执行器不打扰，U16 死信同款纪律） */}
          {(metrics?.current?.pendingPullItems ?? 0) > 0 && (
            <Tooltip title={t('executorDetail.pendingPull.tooltip')}>
              <Tag color="orange">{t('executorDetail.pendingPull.badge', { count: metrics?.current?.pendingPullItems ?? 0 })}</Tag>
            </Tooltip>
          )}
        </Space>
      </Descriptions.Item>
      <Descriptions.Item label={t('executorDetail.field.group')}>{executor.groupName || '—'}</Descriptions.Item>
      <Descriptions.Item label={t('executorDetail.field.tags')}><Text style={{ wordBreak: 'break-all' }}>{executor.tags?.join(', ') || '—'}</Text></Descriptions.Item>
      <Descriptions.Item label={t('executorDetail.field.maxConcurrent')}>{executor.maxConcurrentTasks ?? t('executorDetail.unlimited')}</Descriptions.Item>
      {/* S4-C4（沙箱姿态在控制面可见）：那台机器上的 TASK_SANDBOX 到底开没开。
          此前只能 SSH 上机看环境变量——「默认关」是运维的显式取舍还是疏忽，
          在控制面上不可区分，安全评审无法进行。

          三态**必须**各自独立渲染（塌成两态就退回原状）：
            · null/undefined = 未上报（旧执行器）→ 中性「未上报」+ 解释 tip，
              **绝不当成直跑**；
            · ''            = 已上报且直跑 → 「直跑（未沙箱）」+ 生产提示；
            · 'bwrap'       = 已上报且沙箱 → 「沙箱（bwrap）」。
          提示是**提示**不是告警：不加红色 Alert / 不弹通知 / 不自动开启
          （本项明确不做自动修复，也不加「无沙箱即拒绝派发」）。
          为什么不按「生产构建」条件渲染这句话：读面上没有服务端环境标记
          （admin-api 不回该字段），而按 `import.meta.env.PROD` 门控恰好会在
          最需要这句话的自建/开发部署里把它藏起来——「直跑」是事实，配一句
          措辞问「这是不是显式取舍」在任何环境下都成立。 */}
      <Descriptions.Item
        label={
          <Tooltip title={t('executorDetail.taskSandbox.labelTip')}>
            <span>{t('executorDetail.field.taskSandbox')} <InfoCircleOutlined aria-hidden="true" /></span>
          </Tooltip>
        }
      >
        {executor.taskSandbox === undefined || executor.taskSandbox === null ? (
          <Tooltip title={t('executorDetail.taskSandbox.notReportedTip')}>
            <Text type="secondary">{t('executorDetail.notReported')} <InfoCircleOutlined aria-hidden="true" /></Text>
          </Tooltip>
        ) : executor.taskSandbox === 'bwrap' ? (
          <Tooltip title={t('executorDetail.taskSandbox.bwrapTip')}>
            <Tag color="green">{t('executorDetail.taskSandbox.bwrap')}</Tag>
          </Tooltip>
        ) : (
          <Space orientation="vertical" size={0}>
            <Tooltip title={t('executorDetail.taskSandbox.directTip')}>
              <Tag>{t('executorDetail.taskSandbox.direct')}</Tag>
            </Tooltip>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('executorDetail.taskSandbox.directHint')}
            </Text>
          </Space>
        )}
      </Descriptions.Item>
      <Descriptions.Item label={t('executorDetail.field.lastHeartbeat')}>
        <Tooltip title={heartbeatAbsolute}>
          {heartbeatStale ? (
            <Text style={{ color: token.colorWarning }}>
              <WarningOutlined aria-hidden="true" style={{ marginRight: 4 }} />
              {heartbeatText}
            </Text>
          ) : (
            <Text>{heartbeatText}</Text>
          )}
        </Tooltip>
      </Descriptions.Item>
      {/* antd 6.6.5+：span="filled" 表达「填满当前行」——原写死 span={2} 在
          xs 单列超出列数（命中 rc Descriptions「Sum of column span not match
          column」告警）；filled 在 xs/sm/md 均与原渲染产物一致（md 下与
          心跳项同行 1+2 填满、sm/xs 独占整行）。 */}
      <Descriptions.Item label={t('executorDetail.field.description')} span="filled"><Text style={{ wordBreak: 'break-all' }}>{executor.description || '—'}</Text></Descriptions.Item>
      <OwnerNoteItem executor={executor} />
      <Descriptions.Item label={t('executorDetail.field.runningExecutions')}>
        {reportedIds === undefined || reportedIds === null ? (
          <Tooltip title={t('executorDetail.running.notReportedTip')}>
            <Text type="secondary">{t('executorDetail.notReported')} <InfoCircleOutlined aria-hidden="true" /></Text>
          </Tooltip>
        ) : reportedCount === 0 ? (
          <Text type="secondary">{t('executorDetail.running.idle')}</Text>
        ) : (
          <Tooltip title={
            <div style={{ maxHeight: 240, overflowY: 'auto' }}>
              {reportedIds.map((eid) => (
                <div key={eid} style={{ fontFamily: 'monospace', fontSize: 12 }}>{eid}</div>
              ))}
            </div>
          }>
            <Text>{t('executorDetail.running.count', { count: reportedCount })} <InfoCircleOutlined aria-hidden="true" /></Text>
          </Tooltip>
        )}
      </Descriptions.Item>
      {/* U16: 死信积压——回调持续失败的载荷落盘执行器本地 dead-letter。
          P2-05：标签「死信积压（活性上报·进页快照）」较长，独占一行（filled），
          避免在三列窄格里被挤成逐字竖排。 */}
      <Descriptions.Item label={t('executorDetail.field.deadLetter')} span="filled">
        {executor.deadLetterCount === undefined || executor.deadLetterCount === null ? (
          <Tooltip title={t('executorDetail.deadLetter.notReportedTip')}>
            <Text type="secondary">{t('executorDetail.notReported')} <InfoCircleOutlined aria-hidden="true" /></Text>
          </Tooltip>
        ) : executor.deadLetterCount === 0 ? (
          <Text type="success">{t('executorDetail.deadLetter.none')}</Text>
        ) : (
          <Tooltip title={t('executorDetail.deadLetter.tip')}>
            <Text type="warning">
              <WarningOutlined aria-hidden="true" style={{ marginRight: 4 }} />
              {t('executorDetail.deadLetter.count', { count: executor.deadLetterCount })} <InfoCircleOutlined aria-hidden="true" />
            </Text>
          </Tooltip>
        )}
      </Descriptions.Item>
      {/* P2-6（executor lifecycle audit）：Python 解释器池清单。
          后端随心跳三态上报（CONTRACT §2.2 D5）：null/缺字段 = 旧版执行器
          未上报（调度按未知处理，回退 ["3.12"]）；[] = 已上报但池内确实
          没有可用解释器（声明 runtimeVersion 的任务不应派到这台，会以
          interpreter_unavailable 失败）；非空 = 可用版本清单。此前该字段
          一直在响应体里却无任何 UI 渲染，只能在任务失败后从执行详情的
          快照里看到——派发前无核对入口。 */}
      <Descriptions.Item
        label={
          <Tooltip title={t('executorDetail.interpreters.labelTip')}>
            <span>{t('executorDetail.field.interpreters')} <InfoCircleOutlined aria-hidden="true" /></span>
          </Tooltip>
        }
      >
        {executor.interpreters === undefined || executor.interpreters === null ? (
          <Tooltip title={t('executorDetail.interpreters.notReportedTip')}>
            <Text type="secondary">{t('executorDetail.notReported')} <InfoCircleOutlined aria-hidden="true" /></Text>
          </Tooltip>
        ) : executor.interpreters.length === 0 ? (
          <Tooltip title={t('executorDetail.interpreters.emptyTip')}>
            <Text type="warning">
              <WarningOutlined aria-hidden="true" style={{ marginRight: 4 }} />
              {t('executorDetail.interpreters.empty')}
            </Text>
          </Tooltip>
        ) : (
          <Space size={4} wrap>
            {executor.interpreters.map((it) => {
              const ok = it.available !== false;
              const tipLines = [
                it.path ? it.path : t('executorDetail.interpreters.pathUnknown'),
                it.discoveredAt
                  ? `${t('executorDetail.interpreters.discoveredAt')} ${formatDateTime(it.discoveredAt)}`
                  : '',
                ok ? '' : t('executorDetail.interpreters.unavailableTip'),
              ].filter(Boolean);
              return (
                <Tooltip
                  key={`${it.version}-${it.path ?? ''}`}
                  title={(
                    <div>
                      {tipLines.map((line) => <div key={line} style={{ fontSize: 12 }}>{line}</div>)}
                    </div>
                  )}
                >
                  <Tag
                    color={ok ? 'green' : 'orange'}
                    style={{ marginInlineEnd: 0, textDecoration: ok ? undefined : 'line-through' }}
                  >
                    Python {it.version}
                  </Tag>
                </Tooltip>
              );
            })}
          </Space>
        )}
      </Descriptions.Item>
    </Descriptions>
  );
}

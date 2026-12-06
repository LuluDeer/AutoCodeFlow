/**
 * REFACTOR-TASKFORM-05：「执行器策略与超时重试」分区（原 TaskFormPage 内联区块
 * 原样迁出）。
 *
 * 覆盖：执行器调度模式单选（auto/group/pinned/broadcast，含 UI-06 ③ 互斥禁用
 * 态）/ pinned 的 executorId / group+tags 选择器 / NF-04 亲和与反亲和约束
 * （全模式挂载）/ FEAT-22 v2 部署约束模式 / CORE-04 超时与超时策略、预警阈值 /
 * maxRetry、retryDelay / CORE-02 可重试错误白名单 / 优先级 / NF-02 上游依赖。
 *
 * Form.Item 依赖外层 <Form> 上下文——本组件必须渲染在 TaskFormPage 的 <Form>
 * 内部（与原先内联形态一致），字段路径不变。executorMode 是页面自持 state
 * （编辑态由 deriveExecutorMode 推导、提交链路消费），经 props 受控下传。
 */
import { Alert, Card, Checkbox, Divider, Form, InputNumber, Radio, Select, Space, Tag, theme, Tooltip, Typography } from 'antd';
import { InfoCircleOutlined, ClusterOutlined, RocketOutlined, ApartmentOutlined, PushpinOutlined, LockOutlined, WarningOutlined } from '@ant-design/icons';
import type { CSSProperties } from 'react';
import { useMemo } from 'react';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import '../../i18n';
import { TIMEOUT_WARN_RATIO_MAX, ESTIMATED_DURATION_SEC_MAX, TIMEOUT_ACTION_OPTIONS } from '../../pages/timeout-policy';
import { RETRYABLE_ERROR_OPTIONS, RETRY_DELAY_MAX_SECONDS } from '../../pages/retry-policy';
import { buildDependencyAliasRows } from '../../pages/task-dependencies';
import { TASK_PRIORITY_OPTIONS } from '../../utils/priority';
import type { TaskFormExecutorOption } from '../../hooks/useTaskFormReferenceData';
import { LAYOUT_TOKENS } from '../../theme/tokens';

const { Text } = Typography;

// F-11：上游依赖下拉选项的 ellipsis 形态（对照表格侧既有形态：maxWidth +
// overflow hidden + nowrap + textOverflow；inline-block 让 span 在选项内容
// 容器内可收缩截断，超长任务名不再撑破下拉面板）。
const DEPENDENCY_OPTION_ELLIPSIS: CSSProperties = {
  maxWidth: 320,
  display: 'inline-block',
  verticalAlign: 'bottom',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

// Executor dispatch modes exposed to the user
const EXECUTOR_MODE_OPTIONS = (t: (k: string) => string) => [
  {
    value: 'auto',
    label: t('taskForm.executor.auto'),
    desc: t('taskForm.executor.autoDesc'),
    icon: <ClusterOutlined />,
  },
  {
    value: 'group',
    label: t('taskForm.executor.group'),
    desc: t('taskForm.executor.groupDesc'),
    icon: <ApartmentOutlined />,
  },
  {
    value: 'pinned',
    label: t('taskForm.executor.pinned'),
    desc: t('taskForm.executor.pinnedDesc'),
    icon: <PushpinOutlined />,
  },
  {
    value: 'broadcast',
    label: t('taskForm.executor.broadcast'),
    desc: t('taskForm.executor.broadcastDesc'),
    icon: <RocketOutlined />,
  },
];

// CORE-02/CORE-04：外部工具文件只承载 value 契约，展示文案统一按 value 走 i18n
const TIMEOUT_ACTION_LABELS = (t: (k: string) => string): Record<string, string> => ({
  kill: t('taskForm.timeoutAction.kill'),
  kill_retry: t('taskForm.timeoutAction.killRetry'),
  notify_only: t('taskForm.timeoutAction.notifyOnly'),
});

const PRIORITY_LABELS = (t: (k: string) => string): Record<string, string> => ({
  1: t('taskForm.priority.low'),
  2: t('taskForm.priority.normal'),
  3: t('taskForm.priority.high'),
  4: t('taskForm.priority.critical'),
});

export type ExecutorDispatchMode = 'auto' | 'group' | 'pinned' | 'broadcast';

export default function TaskFormExecutorSection({
  executorMode,
  onExecutorModeChange,
  executors,
  groups,
  allTags,
  taskOptions,
  editId,
  depNameSnapshotRef,
}: {
  /** 执行器调度模式（页面自持 state，受控下传；提交链路消费同一 state） */
  executorMode: ExecutorDispatchMode;
  onExecutorModeChange: (m: ExecutorDispatchMode) => void;
  /** pinned 候选（useTaskFormReferenceData 加载，含离线标注） */
  executors: TaskFormExecutorOption[];
  groups: string[];
  allTags: string[];
  /** NF-02：上游依赖候选（useTaskFormReferenceData 加载；渲染时按 editId 排除自身） */
  taskOptions: { id: string; name: string }[];
  /** 编辑态任务 id（上游依赖候选需排除自身） */
  editId?: string;
  /**
   * NF-02：依赖**别名快照**（id → 保存时的显示名，即 dependencies 的存量 key）。
   * 只用于只读展示 + 改名漂移判定——不写回、不参与提交载荷（提交链路仍读同一
   * 个 ref，见 TaskFormPage 的 applyDependenciesPayload 调用点）。
   */
  depNameSnapshotRef?: RefObject<Record<string, string>>;
}) {
  const { t } = useTranslation();
  const { token } = theme.useToken();

  // NF-02 / G6：已选依赖 → 只读别名清单。别名（dependencies 的 key）就是
  // `$upstream("…")` 认的键，而 Select 的标签只显示任务**当前**名——两者可能
  // 不一致（上游改名后快照不刷新）或退化（同名冲突时 key=id）。Form.useWatch
  // 让清单随选择变化重渲染；快照来自页面 ref（只读，不参与提交）。
  const selectedDependencies = Form.useWatch<string[] | undefined>('upstreamDependencies');
  const dependencyCandidates = useMemo(
    () => taskOptions.filter((o) => o.id !== editId),
    [taskOptions, editId],
  );
  const aliasRows = useMemo(
    () => buildDependencyAliasRows(
      Array.isArray(selectedDependencies) ? selectedDependencies : [],
      dependencyCandidates,
      depNameSnapshotRef?.current ?? {},
    ),
    [selectedDependencies, dependencyCandidates, depNameSnapshotRef],
  );
  // 候选里同名的任务名集合：这些名字形态的 key 必然冲突，别名会退化为 id。
  const duplicateDependencyNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const o of dependencyCandidates) counts.set(o.name, (counts.get(o.name) ?? 0) + 1);
    const dup = new Set<string>();
    for (const [name, n] of counts) if (n > 1) dup.add(name);
    return dup;
  }, [dependencyCandidates]);

  // UI-06 ③：互斥禁用态。broadcast 下 pinned 选择器禁用；pinned 下广播项禁用。
  // 数据层互斥由 deriveExecutorMode/buildExecutorPayload 保证（N17/N28），
  // 这里把冲突挡在输入期，不再等提交报错。
  const broadcastDisabledByPin = executorMode === 'pinned';
  const pinDisabledByBroadcast = executorMode === 'broadcast';

  const sectionTitleStyle = { margin: '0 0 4px' };

  return (
    <div id="sec-executor" data-testid="section-executor" role="region" aria-label={t('taskForm.section.executor')} style={{ scrollMarginTop: LAYOUT_TOKENS.anchorScrollOffset }}>
      <Typography.Title level={5} style={sectionTitleStyle}>{t('taskForm.section.executor')}</Typography.Title>
      <Card style={{ marginBottom: 20 }}>
        <Form.Item
          label={
            <Space size={4}>
              <span>{t('taskForm.executor.strategy')}</span>
              {(broadcastDisabledByPin || pinDisabledByBroadcast) && (
                <Tooltip title={t('taskForm.executor.mutexTooltip')}>
                  <LockOutlined style={{ color: token.colorWarning }} data-testid="executor-mutex-lock" />
                </Tooltip>
              )}
            </Space>
          }
          required
          tooltip={{ title: t('taskForm.executor.strategyTooltip'), icon: <InfoCircleOutlined /> }}
        >
          <Radio.Group
            value={executorMode}
            onChange={e => onExecutorModeChange(e.target.value)}
            style={{ width: '100%' }}
          >
            <Space orientation="vertical" style={{ width: '100%' }}>
              {EXECUTOR_MODE_OPTIONS(t).map(o => (
                <Radio
                  key={o.value}
                  value={o.value}
                  disabled={o.value === 'broadcast' && broadcastDisabledByPin}
                  style={{
                    border: `1px solid ${executorMode === o.value ? token.colorPrimary : token.colorBorder}`,
                    borderRadius: 8,
                    padding: '10px 14px',
                    width: '100%',
                    background: executorMode === o.value ? token.colorPrimaryBg : token.colorBgContainer,
                    transition: 'all var(--motion-normal) var(--motion-easing)',
                  }}
                >
                  <Space wrap>
                    {o.icon}
                    <span style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{o.label}</span>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {o.value === 'broadcast' && broadcastDisabledByPin
                        ? t('taskForm.executor.broadcastBlocked')
                        : o.desc}
                    </Text>
                  </Space>
                </Radio>
              ))}
            </Space>
          </Radio.Group>
        </Form.Item>

        {executorMode === 'pinned' && (
          <Form.Item name="executorId" label={t('taskForm.field.executorId')} required
            rules={[{ required: true, message: t('taskForm.field.executorId.required') }]}
            tooltip={{ title: t('taskForm.field.executorId.tooltip'), icon: <InfoCircleOutlined /> }}>
            <Select
              placeholder={t('taskForm.field.executorId.placeholder')}
              showSearch
              optionFilterProp="label"
              options={executors.map(e => ({
                value: e.id,
                label: `${e.appName}  (${e.address})${e.status === 'online' ? '' : ` ${t('taskForm.executor.offline')}`}`,
              }))}
            />
          </Form.Item>
        )}

        {executorMode === 'group' && (
          <>
            <Form.Item name="executorGroup" label={t('taskForm.field.executorGroup')}
              tooltip={{ title: t('taskForm.field.executorGroup.tooltip'), icon: <InfoCircleOutlined /> }}>
              <Select placeholder={t('taskForm.field.executorGroup.placeholder')} allowClear
                options={groups.map(g => ({ value: g, label: g }))} />
            </Form.Item>
            <Form.Item name="executorTags" label={t('taskForm.field.executorTags')}
              tooltip={{ title: t('taskForm.field.executorTags.tooltip'), icon: <InfoCircleOutlined /> }}>
              <Select
                mode="multiple"
                placeholder={t('taskForm.field.executorTags.placeholder')}
                allowClear
                options={allTags.map(tag => ({ value: tag, label: <Tag>{tag}</Tag> }))}
              />
            </Form.Item>
          </>
        )}

        {/* NF-04: affinity constraints are orthogonal to auto/group/broadcast
            and remain mounted in every mode so edit/save cannot clear a
            value merely because a mode-specific branch is not visible.
            Pinned dispatch bypasses all tag filters, so these controls are
            disabled there while their stored values are retained for a
            later switch back to a filtering mode. */}
        <Form.Item
          name="executorAffinityTags"
          label={t('taskForm.field.affinityTags')}
          tooltip={{
            title: t('taskForm.field.affinityTags.tooltip'),
            icon: <InfoCircleOutlined />,
          }}
        >
          <Select
            mode="multiple"
            allowClear
            disabled={executorMode === 'pinned'}
            placeholder={t('taskForm.field.affinityTags.placeholder')}
            options={allTags.map(tag => ({ value: tag, label: <Tag>{tag}</Tag> }))}
          />
        </Form.Item>
        <Form.Item
          name="executorAntiAffinityTags"
          label={t('taskForm.field.antiAffinityTags')}
          tooltip={{
            title: t('taskForm.field.antiAffinityTags.tooltip'),
            icon: <InfoCircleOutlined />,
          }}
        >
          <Select
            mode="multiple"
            allowClear
            disabled={executorMode === 'pinned'}
            placeholder={t('taskForm.field.antiAffinityTags.placeholder')}
            options={allTags.map(tag => ({ value: tag, label: <Tag>{tag}</Tag> }))}
          />
        </Form.Item>
        {/* FEAT-22 v2：任务级部署约束模式——与亲和约束同款的全模式挂载
            + pinned 禁用（pin 语义就是"只在这一台跑"，部署约束在 pin 下
            不参与；禁用仅表意，值保留，切回后继续生效）。 */}
        <Form.Item
          name="deploymentPolicy"
          label={t('taskForm.field.deploymentPolicy')}
          // 创建态默认「跟随全局」（编辑态由 setFieldsValue 覆盖）。
          initialValue="global"
          tooltip={{
            title: t('taskForm.field.deploymentPolicy.tooltip'),
            icon: <InfoCircleOutlined />,
          }}
        >
          <Select
            allowClear={false}
            disabled={executorMode === 'pinned'}
            options={[
              { value: 'global', label: t('taskForm.field.deploymentPolicy.followGlobal') },
              { value: 'strict', label: t('taskForm.field.deploymentPolicy.strict') },
              { value: 'prefer', label: t('taskForm.field.deploymentPolicy.prefer') },
            ]}
          />
        </Form.Item>
        {executorMode === 'pinned' && (
          <Alert
            type="info"
            showIcon
            title={t('taskForm.alert.pinnedAffinity')}
            data-testid="pinned-affinity-disabled"
            style={{ marginBottom: 16 }}
          />
        )}

        {pinDisabledByBroadcast && (
          <Alert
            type="warning"
            showIcon
            data-testid="broadcast-pin-cleared"
            title={t('taskForm.alert.broadcastPin')}
            style={{ marginBottom: 16 }}
          />
        )}

        <Divider style={{ margin: '16px 0' }} />

        <Form.Item name="timeout" label={<>{t('taskForm.field.timeout')} <Text type="secondary" style={{ fontSize: 12 }}>{t('taskForm.field.timeout.unit')}</Text></>} tooltip={{ title: t('taskForm.field.timeout.tooltip'), icon: <InfoCircleOutlined /> }}>
          {/*
            P0（UX-AUDIT-2026-09-21 §P0-6）：下限必须是 0（= 不限时）。

            后端 CreateTaskDto 是 `@Min(0)` 且描述明写 "0 = no limit"，
            timeout-policy.util 也以 `timeoutSec <= 0` 判"不限时"。此前
            前端写 min={10}，而编辑态回填是 `task.timeoutSeconds ?? task.timeout`
            ——存量 timeout=0（不限时）的任务打开编辑页显示 0，antd 在失焦时
            按 min 钳到 **10**：一个原本不限时的长任务被无声改成 10 秒超时，
            保存后执行必被杀。反向地，用户也无法表达"不限时"。
          */}
          <InputNumber min={0} max={86400} style={{ width: 160 }} placeholder="300" />
        </Form.Item>

        {/* CORE-04: 超时策略分级——超时后动作三选一。kill 为既有树杀
            语义；kill_retry 超时终态后按任务重试预算 re-enqueue 一次；
            notify_only 仅保证超时告警（执行器自身硬超时仍在，进程仍会
            被执行器杀掉——并非"永不超时"）。 */}
        <Form.Item
          name="timeoutAction"
          label={<>{t('taskForm.field.timeoutAction')} <Text type="secondary" style={{ fontSize: 12 }}>{t('taskForm.field.timeoutAction.hint')}</Text></>}
          // 缺省 kill 由 Form.initialValues 统一提供，与同组 timeout/maxRetry/
          // retryDelay/priority 一致。此处再声明 initialValue 会与之冲突
          // （antd 告警：Form already set 'initialValues' with path
          // 'timeoutAction'），两值相同故语义不变，仅为消除冗余声明。
          tooltip={{ title: t('taskForm.field.timeoutAction.tooltip'), icon: <InfoCircleOutlined /> }}
        >
          <Radio.Group optionType="button" buttonStyle="solid">
            {TIMEOUT_ACTION_OPTIONS.map((o) => (
              <Radio.Button key={o.value} value={o.value}>{TIMEOUT_ACTION_LABELS(t)[o.value]}</Radio.Button>
            ))}
          </Radio.Group>
        </Form.Item>

        {/* CORE-04: 超时预警——运行时长达到 超时时间×阈值% 时发一次
            WARNING 通知（每个执行至多一次）。留空 = 不启用。 */}
        <Form.Item
          name="timeoutWarnRatio"
          label={<>{t('taskForm.field.timeoutWarnRatio')} <Text type="secondary" style={{ fontSize: 12 }}>{t('taskForm.field.timeoutWarnRatio.hint')}</Text></>}
          tooltip={{ title: t('taskForm.field.timeoutWarnRatio.tooltip'), icon: <InfoCircleOutlined /> }}
        >
          <InputNumber min={0} max={TIMEOUT_WARN_RATIO_MAX} style={{ width: 160 }} placeholder={t('taskForm.field.timeoutWarnRatio.placeholder')} />
        </Form.Item>

        {/* CORE-05（F-9 本轮审计）：预估执行时长——调度侧执行器 loadScore 的
            加权输入（预估越长，繁忙执行器被惩罚越大）；执行链路（心跳/超时/
            统计）不消费。可选：0/留空 = 未知。清空提交归显式 null（PATCH
            缺省 = 保留旧值，null = 重置为未知），归一在
            applyTimeoutPolicyPayload（与 timeoutWarnRatio 的 null 透传同型）。 */}
        <Form.Item
          name="estimatedDurationSec"
          label={<>{t('taskForm.field.estimatedDurationSec')} <Text type="secondary" style={{ fontSize: 12 }}>{t('taskForm.field.estimatedDurationSec.hint')}</Text></>}
          tooltip={{ title: t('taskForm.field.estimatedDurationSec.tooltip'), icon: <InfoCircleOutlined /> }}
        >
          <InputNumber min={0} max={ESTIMATED_DURATION_SEC_MAX} style={{ width: 160 }} placeholder={t('taskForm.field.estimatedDurationSec.placeholder')} />
        </Form.Item>

        <Form.Item name="maxRetry" label={<>{t('taskForm.field.maxRetry')} <Text type="secondary" style={{ fontSize: 12 }}>{t('taskForm.field.maxRetry.hint')}</Text></>}>
          <InputNumber min={0} max={10} style={{ width: 120 }} />
        </Form.Item>

        <Form.Item
          name="retryDelay"
          label={<>{t('taskForm.field.retryDelay')} <Text type="secondary" style={{ fontSize: 12 }}>{t('taskForm.field.retryDelay.hint')}</Text></>}
          rules={[
            {
              // F-3（本轮审计）：后端 retryDelay @Max(86400)（DTO 注释：2^31
              // 量级的延迟会顶到 BullMQ/Node 定时器 int32 毫秒溢出线）的前端
              // 镜像——与同组 timeout(max=86400)/maxRetry(max=10)/
              // timeoutWarnRatio(max=90) 的既有镜像形态一致，超限即时提示。
              validator: (_rule, value: unknown) =>
                typeof value === 'number' && value > RETRY_DELAY_MAX_SECONDS
                  ? Promise.reject(new Error(t('taskForm.field.retryDelay.maxExceeded')))
                  : Promise.resolve(),
            },
          ]}
        >
          <InputNumber min={0} max={RETRY_DELAY_MAX_SECONDS} style={{ width: 160 }} />
        </Form.Item>

        {/* CORE-02: 可重试错误类型白名单——留空 = 全部可重试（既有语义）；
            勾选后仅白名单内的失败（错误消息子串或失败分类，大小写不敏感）
            会重试。timeout 类失败另有防双派发守卫，永不自动重试。 */}
        <Form.Item
          name="retryableErrors"
          label={<>{t('taskForm.field.retryableErrors')} <Text type="secondary" style={{ fontSize: 12 }}>{t('taskForm.field.retryableErrors.hint')}</Text></>}
          tooltip={{ title: t('taskForm.field.retryableErrors.tooltip'), icon: <InfoCircleOutlined /> }}
        >
          <Select
            mode="multiple"
            allowClear
            placeholder={t('taskForm.field.retryableErrors.placeholder')}
            // P3-2：选项只携带 i18n 键，标签在此统一 t() 解析——
            // 不再有硬编码中文兜底，英文界面不可能再漏出中文选项。
            options={RETRYABLE_ERROR_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
          />
        </Form.Item>

        <Form.Item name="priority" label={<>{t('taskForm.field.priority')} <Text type="secondary" style={{ fontSize: 12 }}>{t('taskForm.field.priority.hint')}</Text></>}>
          <Select
            style={{ width: 200 }}
            options={TASK_PRIORITY_OPTIONS.map((o) => ({ value: o.value, label: PRIORITY_LABELS(t)[String(o.value)] }))}
          />
        </Form.Item>

        {/* NF-02: 上游依赖（编排）。后端 tasks.dependencies jsonb =
            **Record<显示名快照, 上游任务id>**——value=id 才是语义位，key 既是
            展示名也是 G6 的 `$upstream("别名")` 别名来源（改 key 就改了下游
            脚本能引用的别名，详见 pages/task-dependencies.ts 头注）。上游全部
            最近执行 SUCCESS 时由 admin-api 自动扇出触发本任务
            （triggerDependentTasks，环检测/深度上限在 create/update 侧强制）。
            Select 只显示任务**当前**名；已存的 key（= 真正的别名）在下方
            「别名」清单里只读展示，并就地提示改名漂移 / 同名退化。 */}
        <Form.Item
          name="upstreamDependencies"
          label={t('taskForm.field.upstreamDependencies')}
          tooltip={{
            title:
              t('taskForm.field.upstreamDependencies.tooltip'),
            icon: <InfoCircleOutlined />,
          }}
        >
          <Select
            mode="multiple"
            showSearch
            allowClear
            placeholder={t('taskForm.field.upstreamDependencies.placeholder')}
            options={dependencyCandidates
              .map((opt) => ({
                value: opt.id, title: opt.name, // F-11: ReactNode label 无自动 title；显式给全文（名称上限 255 会被 CSS 截断）
                // F-11（本轮审计）：超长任务名在下拉面板溢出——label 用与表格
                // 侧既有形态同款的 ellipsis 截断（maxWidth + nowrap +
                // textOverflow）。content 容器（.ant-select-item-option-content）
                // 仍由 rc-select 默认渲染，span 只是其内层；依赖选项文本的
                // 测试选择器相应带 span 层级。
                // NF-02 别名可见性：同名候选就地标注——这类名字形态的 key 必然
                // 冲突，选中后别名会退化为任务 id（脚本只能用 id 形态引用）。
                // Tag 是兄弟节点（不套外层 span），选项文本节点仍是纯任务名。
                label: (
                  <>
                    <span style={DEPENDENCY_OPTION_ELLIPSIS}>{opt.name}</span>
                    {duplicateDependencyNames.has(opt.name) && (
                      <Tag
                        color="warning"
                        style={{ marginInlineStart: 6, marginInlineEnd: 0 }}
                        data-testid="dependency-option-duplicate"
                      >
                        {t('taskForm.dependency.alias.duplicate')}
                      </Tag>
                    )}
                  </>
                ),
                // 过滤数据源：label 现在是元素，filterOption 改读纯文本字段。
                name: opt.name,
              }))}
            filterOption={(input, opt) =>
              String(opt?.name ?? '').toLowerCase().includes(input.toLowerCase())
            }
          />
        </Form.Item>
        {/* NF-02 / G6：只读别名清单。别名 = 已存/将存的 dependencies key，即
            `$upstream("…")` 引用的键；Select 里的名字只是上游**当前**名。
            改 key 等于改下游脚本的取数契约，所以这里只展示 + 提示，绝不自动
            改（漂移与同名退化见 buildDependencyAliasRows 的判据）。 */}
        {aliasRows.length > 0 && (
          <div
            data-testid="dependency-alias-list"
            style={{ marginTop: -8, marginBottom: 16 }}
          >
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('taskForm.dependency.alias.title')}
            </Text>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 2 }}>
              {aliasRows.map((row) => (
                <div
                  key={row.id}
                  data-testid="dependency-alias-row"
                  data-alias={row.alias}
                  data-tid={row.id}
                  style={{ fontSize: 12, display: 'flex', flexWrap: 'wrap', gap: 8 }}
                >
                  <Text strong style={{ fontSize: 12 }}>
                    {row.currentName ?? row.id}
                  </Text>
                  <Text
                    type="secondary"
                    style={{ fontSize: 12 }}
                    data-testid="dependency-alias-value"
                  >
                    {row.aliasIsId
                      ? t('taskForm.dependency.alias.idForm', { alias: row.alias })
                      : t('taskForm.dependency.alias.nameForm', { alias: row.alias })}
                  </Text>
                  {row.duplicateName && (
                    <Tooltip title={t('taskForm.dependency.alias.duplicateTooltip')}>
                      <Text
                        type="warning"
                        style={{ fontSize: 12 }}
                        data-testid="dependency-alias-duplicate"
                      >
                        <WarningOutlined /> {t('taskForm.dependency.alias.duplicate')}
                      </Text>
                    </Tooltip>
                  )}
                  {row.drifted && (
                    <Tooltip title={t('taskForm.dependency.alias.driftTooltip')}>
                      <Text
                        type="warning"
                        style={{ fontSize: 12 }}
                        data-testid="dependency-alias-drift"
                      >
                        <WarningOutlined />{' '}
                        {t('taskForm.dependency.alias.drift', {
                          currentName: row.currentName,
                          alias: row.alias,
                        })}
                      </Text>
                    </Tooltip>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
        {/* G6（OSS 对照审计）：失败边——上游进入失败终态时也触发本任务。
            默认关闭（既有语义：只有上游 SUCCESS 才触发）。用于「失败补偿/
            清理」链；与 dependencies 一起持久化。 */}
        <Form.Item
          name="runOnUpstreamFailure"
          valuePropName="checked"
          label={t('taskForm.field.runOnUpstreamFailure')}
          tooltip={{
            title: t('taskForm.field.runOnUpstreamFailure.tooltip'),
            icon: <InfoCircleOutlined />,
          }}
        >
          <Checkbox>{t('taskForm.field.runOnUpstreamFailure.checkbox')}</Checkbox>
        </Form.Item>
      </Card>
    </div>
  );
}

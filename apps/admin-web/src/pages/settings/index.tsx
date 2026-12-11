/** ALLOW: 系统设置聚合所有管理域（AI/API Keys/安全/价格/遥测/Agent 触发器），拆分属独立重构任务。 */
import { useState, useEffect, useRef } from 'react';
import { Card,
  Input,
  Button,
  Space,
  Typography,
  Tag,
  Alert,
  Switch,
  Modal,
  Tabs,
  Table,
  Form,
  Select,
  Tooltip,
  Popconfirm,
  Divider,
  Badge,
  theme } from 'antd';
import { message } from '../../utils/toast';
// MODAL-01：命令式 Modal.* 从 utils/modal 取（吃暗色主题 + i18n locale）；<Modal> JSX 仍用 antd。
import { Modal as confirmModal } from '../../utils/modal';
import {
  KeyOutlined, CopyOutlined, EyeOutlined, EyeInvisibleOutlined,
  PlusOutlined, EditOutlined, DeleteOutlined, HistoryOutlined,
  ReloadOutlined, RobotOutlined, ThunderboltOutlined, SafetyCertificateOutlined,
  ApiOutlined, BellOutlined, BarChartOutlined, DollarOutlined,
} from '@ant-design/icons';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { configApi, SystemConfig, ConfigHistory, type UpsertConfigPayload } from '../../api/config';
import ConfigMobileList from './ConfigMobileList';
import { CONFIG_TABLE_SECONDARY_COLUMNS, configTableLayout, useConfigTableTier } from './configTableLayout';
import { useIsMobile } from '../../hooks/useIsMobile';
import { aiApi, SaveAiConfigPayload } from '../../api/ai';
import { agentApi } from '../../api/agent';
import { showApiError, isFormValidationError } from '../../utils/error';
// D-P2-09（设计审计 2026-09-22）：时间格式化统一走 formatDateTime（与全站同源）。
import { formatDateTime } from '../../utils/timeFormat';
import { copyText } from '../../utils/clipboard';
import { useAuthStore, isAdminUser } from '../../store/auth';
import type { ColumnsType } from 'antd/es/table';
import PageHeader from '../../components/PageHeader';
// UX-08：整页加载改用骨架屏（UI-08 契约「骨架屏替代 Spin」）。
import PageSkeleton from '../../components/PageSkeleton';
import StateError from '../../components/StateError';
// SEC-03: 安全设置 Tab（TOTP 两步验证 + 登录会话管理），独立文件避免与其他 Tab 耦合
import SecuritySettings from './SecuritySettings';
// R311: TTFV 授权设置 Tab（opt-in 匿名统计的查看与撤销），独立文件
import TelemetrySettings from './TelemetrySettings';
import AiProvidersSettings from './AiProvidersSettings';
// AUTH-03: API Keys Tab（限权机器凭证管理），独立文件
import ApiKeysSettings from './ApiKeysSettings';
// FEAT-15: 事件订阅 Tab（webhook 出站事件 + 死信 replay），独立文件
import EventSubscriptionsSettings from './EventSubscriptionsSettings';
// N20: token 价目表 Tab（列出 + 新增/覆盖；后端无 DELETE，不做删除入口）
import PriceSettings from './PriceSettings';
import { useTranslation } from 'react-i18next';
// D-P2-14：Tab 选择进 URL ?tab=（与 ExecutionDetailPage 同源范式）。
import { useSearchParams } from 'react-router-dom';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../../i18n';
import '../../styles/console-lists-v5.css';
import '../../styles/system-pages-v5.css';

const { Text } = Typography;

/**
 * UI-09 第三轮：valueType 是闭集枚举（src/api/config.ts SystemConfig.valueType
 * DTO：'string' | 'number' | 'boolean' | 'json'），配置列表此前 `<Tag>{v}</Tag>`
 * 裸渲染后端 token。对齐 utils/agent-label.ts 哲学：已知值走 i18n（复用
 * EditModal 下拉同源的 sysSettings.config.type.* 词条），未知值回退**原始
 * token**——后端新增取值而本表未跟时露出可搜索的后端值，而不是渲染成 i18n 键名。
 */
const VALUE_TYPE_T_KEYS: Record<string, string> = {
  string: 'sysSettings.config.type.string',
  number: 'sysSettings.config.type.number',
  boolean: 'sysSettings.config.type.boolean',
  json: 'sysSettings.config.type.json',
};

// 常量化 queryKey：设置区 QueryKey 契约表只登记字面量根，这里避免新增无关契约面。
const AGENT_TRIGGER_QUERY_KEY = ['agent-trigger-config'] as const;
/** task-42：开关整块（cronEnabled/source/cron）的唯一真源是这份查询缓存。 */
type AgentTriggerConfig = Awaited<ReturnType<typeof agentApi.getTriggerConfig>>;

function valueTypeLabel(v: string, t: (k: string) => string): string {
  const key = VALUE_TYPE_T_KEYS[v];
  return key ? t(key) : v;
}

/**
 * R5 RBAC（按第四轮收紧矩阵）：
 * - 执行器共享 Token 读/生成、系统配置写（增删改）、回滚 → 后端 @Roles(ADMIN)；
 *   普通用户不可见或按钮禁用（不做无谓的 403 请求）。
 * - config 列表/详情、变更历史 → 登录即可，所有用户可用。
 * R6 更新：AI 配置读写（GET/POST /ai/config）收紧为 ADMIN-only，
 * AiConfigTab 对非管理员降级为只读提示，不发起会 403 的查询。
 */
function useIsAdmin() {
  const user = useAuthStore((s) => s.user);
  return isAdminUser(user);
}

// ─── Token Section ───────────────────────────────────────────────────────────
function TokenSection() {
  const [tokenVisible, setTokenVisible] = useState(false);
  const qc = useQueryClient();
  const isAdmin = useIsAdmin();
  const { t } = useTranslation();

  // R4 收紧矩阵：共享 Token 的读与生成为 ADMIN-only。
  // 非管理员不发起查询（GET 会 403），hooks 仍按固定顺序调用。
  const { data: tokenResult, isLoading, error: tokenError, refetch: refetchToken } = useQuery({
    queryKey: ['executor-token'],
    queryFn: ({ signal }) => configApi.getExecutorToken(signal),
    enabled: isAdmin,
  });

  const { mutateAsync: generate, isPending: generating } = useMutation({
    mutationFn: configApi.generateExecutorToken,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['executor-token'] }),
    // UI-15：生成失败反馈（handleGenerate 的 onOk await 链会 reject，
    // 但 antd Modal.confirm 静默吞掉该 rejection——必须显式 onError）
    onError: (err: unknown) => {
      showApiError(err, t('sysSettings.token.genFail'));
    },
  });

  const handleGenerate = () => {
    confirmModal.confirm({
      title: t('sysSettings.token.genTitle'),
      content: t('sysSettings.token.genContent'),
      okText: t('sysSettings.token.genOk'),
      okButtonProps: { danger: true },
      onOk: async () => {
        // R92：`generate` 是 mutateAsync ⇒ reject 时这个 promise 会浮空。
        // antd ActionButton 对 onOk 的 rejection 会**再抛一次**（isSilent 默认 false），
        // 而那条重抛无人消费 ⇒ vitest 记一条 unhandled rejection（被全局
        // dangerouslyIgnoreUnhandledErrors 吞掉，纪律形同虚设）。
        // 失败反馈由 useMutation 的 onError（showApiError）负责，这里只需把
        // rejection **消费掉**，不改变任何成功/失败文案。
        try {
          await generate();
          message.success(t('sysSettings.token.genSuccess'));
        } catch {
          /* onError 已提示；此处仅消费 rejection，避免浮空 */
        }
      },
    });
  };

  if (!isAdmin) {
    return (
      <Card title={<Space><KeyOutlined aria-hidden /> {t('sysSettings.token.cardTitle')}</Space>} style={{ marginBottom: 16 }}>
        <Alert
          type="info"
          title={t('sysSettings.token.adminOnly')}
          description={t('sysSettings.token.contactAdmin')}
          showIcon
        />
      </Card>
    );
  }

  // UX-08（本轮体验审查）：整页加载此前是裸 <Spin />（无文案、无骨架、无
  // 占位尺寸）——页面内容区从 0 高度突然撑开，且与全站其它页的骨架屏不一致。
  // UI-08 契约明确要求「骨架屏替代 Spin」。
  if (isLoading) return <PageSkeleton variant="table" rows={6} />;

  // UI-16：Token 读请求失败 → 页内错误块（重试=refetch）；此前失败只会停在一个空 Spin
  if (tokenError) {
    return (
      <Card title={<Space><KeyOutlined aria-hidden /> {t('sysSettings.token.cardTitle')}</Space>} style={{ marginBottom: 16 }}>
        <StateError
          error={tokenError}
          title={t('sysSettings.token.loadFail')}
          onRetry={() => { void refetchToken(); }}
        />
      </Card>
    );
  }

  const token = tokenResult?.token ?? null;
  const hasToken = tokenResult?.hasToken ?? false;

  return (
    <Card title={<Space><KeyOutlined aria-hidden /> {t('sysSettings.token.cardTitle')}</Space>} style={{ marginBottom: 16 }}>
      <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
        {t('sysSettings.token.desc')}
      </Text>

      {hasToken ? (
        <Space orientation="vertical" style={{ width: '100%' }}>
          {/* UI 打磨：原 Input 定宽 360 + 两按钮在窄屏（≤480）撑破卡片 →
              flex 容器 + Input 弹性伸缩（minWidth 180）+ 换行兜底 */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Input
              readOnly
              value={tokenVisible ? (token || '') : '•'.repeat(40)}
              style={{ flex: 1, minWidth: 180, width: 'auto', fontFamily: 'monospace', fontSize: 13 }}
            />
            {/* UI-09 图标按钮 a11y：显隐切换是 icon-only——antd Tooltip 不自动注入
                aria-label，显式补可访问名（随状态区分显示/隐藏）；图标纯装饰。 */}
            <Button
              icon={tokenVisible ? <EyeInvisibleOutlined aria-hidden /> : <EyeOutlined aria-hidden />}
              aria-label={tokenVisible ? t('sysSettings.token.hide') : t('sysSettings.token.show')}
              onClick={() => setTokenVisible(v => !v)}
            />
            {tokenVisible && (
              <Button
                icon={<CopyOutlined aria-hidden />}
                onClick={async () => {
                  // F-18（DEEP_REVIEW 0ef3bbe）：补错误处理——失败不弹成功提示。
                  const ok = await copyText(token || '');
                  if (ok) message.success(t('sysSettings.token.copied'));
                  else message.error(t('common.copyFailed'));
                }}
              >
                {t('sysSettings.token.copy')}
              </Button>
            )}
          </div>
          <Button danger loading={generating} onClick={handleGenerate} disabled={!isAdmin}>
            {t('sysSettings.token.regenerate')}
          </Button>
          <Alert
            type="warning"
            title={t('sysSettings.token.regenerateWarning')}
            showIcon
          />
        </Space>
      ) : (
        <Space orientation="vertical">
          <Alert
            type="info"
            title={t('sysSettings.token.notGenerated')}
            showIcon
          />
          <Tooltip title={isAdmin ? undefined : t('sysSettings.token.genAdminOnly')}>
            <Button
              type="primary"
              icon={<KeyOutlined aria-hidden />}
              loading={generating}
              onClick={handleGenerate}
              disabled={!isAdmin}
            >
              {t('sysSettings.token.generate')}
            </Button>
          </Tooltip>
        </Space>
      )}
    </Card>
  );
}

// ─── Config Edit Modal ────────────────────────────────────────────────────────
/**
 * A11Y-OVERLAY-01：条件挂载 Modal 的焦点归还。
 *
 * EditModal / HistoryModal 由父组件 `{flag && <Modal open …>}` 条件挂载，关闭即
 * 整棵卸载。@rc-component/dialog 的 `focusTriggerAfterClose` 只在 `doClose()`
 * （visible→false 的 effect / 退出动画结束）里归还焦点，卸载路径不经过它
 * ⇒ 焦点掉到 body，键盘用户丢失位置。挂载时记住 activeElement（行内触发按钮），
 * 卸载时归还；isConnected 判活，避免触发行被刷新替换后聚焦到游离节点。
 */
function useRestoreTriggerFocus() {
  const triggerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    triggerRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    return () => {
      const el = triggerRef.current;
      triggerRef.current = null;
      if (el?.isConnected) el.focus();
    };
  }, []);
}

interface EditModalProps {
  record: SystemConfig | null;
  onClose: () => void;
  onSaved: () => void;
}

function EditModal({ record, onClose, onSaved }: EditModalProps) {
  useRestoreTriggerFocus();
  const [form] = Form.useForm();
  const isNew = !record;
  const { t } = useTranslation();
  // FORM-IDEM-03（audit-form-idempotency 残留）：confirmLoading={isPending} 要到
  // await validateFields() 之后才置位；校验在途窗口 OK 按钮仍可点，快速双击会
  // 各发一次 upsert。同步 ref 锁在入口判定（React state 批处理挡不住同一帧连点），
  // finally 释放；与 TaskFormPage 的 submitLockRef 同款纪律。
  const submitLockRef = useRef(false);

  const { mutateAsync: save, isPending } = useMutation({
    mutationFn: configApi.upsert,
    onSuccess: () => {
      message.success(isNew ? t('sysSettings.config.added') : t('sysSettings.config.updated'));
      onSaved();
    },
    // UI-15：保存失败反馈（Modal 保持打开由 handleOk await 链承担，
    // onError 补 toast 保证失败原因可见且不依赖调用形态）
    onError: (err: unknown) => {
      showApiError(err, isNew ? t('sysSettings.config.addFail') : t('sysSettings.config.updateFail'));
    },
  });

  const handleOk = async () => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    try {
      // 表单校验的 reject 不是请求错误（带 errorFields，antd 已自行标红）——
      // 裸 await 会让它变成**浮空 rejection**。与同文件 AI 配置段（:655）
      // 及全仓既有写法一致：校验错误静默返回。
      let vals: UpsertConfigPayload;
      try {
        vals = await form.validateFields();
      } catch (err) {
        if (isFormValidationError(err)) return;
        throw err;
      }
      // R92：save 是 mutateAsync ⇒ reject 时 promifse 浮空（Modal 的 footer onOk 同步调用、
      // 不消费返回值）。失败反馈由 onError（showApiError）负责；Modal 保持打开由
      // 受控 open + 只在 onSuccess 里 onSaved() 保证，故此处消费 rejection 即可。
      try {
        await save(vals);
      } catch {
        /* onError 已提示；此处仅消费 rejection */
      }
    } finally {
      submitLockRef.current = false;
    }
  };

  return (
    <Modal
      open
      title={isNew ? t('sysSettings.modal.addTitle') : t('sysSettings.modal.editTitle', { key: record?.key })}
      onCancel={onClose}
      onOk={handleOk}
      confirmLoading={isPending}
      okText={t('sysSettings.save')}
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={record ?? { valueType: 'string', isSecret: false }}
      >
        <Form.Item name="key" label={t('sysSettings.config.field.key')} rules={[{ required: true, message: t('sysSettings.required') }]}>
          <Input disabled={!isNew} placeholder={t('sysSettings.config.field.keyPlaceholder')} />
        </Form.Item>
        <Form.Item name="value" label={t('sysSettings.config.field.value')} rules={[{ required: true, message: t('sysSettings.required') }]}>
          <Input.TextArea rows={3} />
        </Form.Item>
        <Form.Item name="valueType" label={t('sysSettings.config.field.type')}>
          <Select options={[
            { value: 'string', label: t('sysSettings.config.type.string') },
            { value: 'number', label: t('sysSettings.config.type.number') },
            { value: 'boolean', label: t('sysSettings.config.type.boolean') },
            { value: 'json', label: t('sysSettings.config.type.json') },
          ]} />
        </Form.Item>
        <Form.Item name="description" label={t('sysSettings.config.field.desc')}>
          <Input />
        </Form.Item>
        <Form.Item name="tag" label={t('sysSettings.config.field.tag')}>
          <Input placeholder={t('sysSettings.config.field.tagPlaceholder')} />
        </Form.Item>
        <Form.Item name="isSecret" label={t('sysSettings.config.field.secret')} valuePropName="checked">
          <Switch />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ─── Config History Drawer ────────────────────────────────────────────────────
function HistoryModal({ configKey, onClose }: { configKey: string; onClose: () => void }) {
  useRestoreTriggerFocus();
  // SEC-CFG-01 收紧 GET /config/history 为 ADMIN-only 后，本查询同样不做 enabled
  // 门控：非管理员本就不渲染「回滚」按钮（既有用例钉住），但仍可打开历史抽屉
  // 看到只读记录；服务端 403 由下方 historyError 呈现。
  const isAdmin = useIsAdmin();
  const { data, isLoading, error: historyError, refetch: refetchHistory } = useQuery({
    queryKey: ['config-history', configKey],
    queryFn: ({ signal }) => configApi.getHistory({ key: configKey, pageSize: 50 }, signal),
  });
  const { t } = useTranslation();

  const qc = useQueryClient();
  // FEAT-08：回滚目标 id 状态实现逐行 loading（多行不共用同一个 spinner）。
  const [rollingId, setRollingId] = useState<number | null>(null);
  const { mutateAsync: rollback } = useMutation({
    mutationFn: (id: number) => configApi.rollback(id),
    onSuccess: () => {
      message.success(t('sysSettings.history.rolledBack'));
      // 刷新当前配置读面 + 历史列表（回滚本身也会写一条 rollback 历史）
      qc.invalidateQueries({ queryKey: ['system-configs'] });
      qc.invalidateQueries({ queryKey: ['config-history', configKey] });
    },
    // 失败提示由 api/client.ts 响应拦截器统一 toast（含 400/403 后端文案），
    // 这里仅复位逐行 loading，避免双重报错。
    onSettled: () => setRollingId(null),
    // UI-15：兜底 onError 补齐（与上方注记一致——统一 toast 已覆盖，
    // 显式 onError 保证不依赖 client 拦截器行为也必有反馈）。
    onError: (err: unknown) => {
      showApiError(err, t('sysSettings.history.rollbackFail'));
    },
  });

  const handleRollback = (id: number) => {
    // UI-15：Popconfirm onConfirm 返回 Promise 时 rc-confirm 会 await 并在
    // reject 时静默复位按钮——reject 链必须有终点（mutation onError 已 toast）。
    setRollingId(id);
    rollback(id).catch(() => undefined);
  };

  const cols: ColumnsType<ConfigHistory> = [
    { title: t('sysSettings.history.col.time'), dataIndex: 'createdAt', width: 170,
      render: (v: string) => v ? formatDateTime(v) : '—' },
    { title: t('sysSettings.history.col.operator'), dataIndex: 'username', width: 100, render: (v: string) => v ?? t('sysSettings.history.system') },
    { title: t('sysSettings.history.col.action'), dataIndex: 'action', width: 70,
      render: (v: ConfigHistory['action']) => v === 'create' ? t('sysSettings.history.action.create')
        : v === 'delete' ? t('sysSettings.history.action.delete') : v === 'rollback' ? t('sysSettings.history.action.rollback') : t('sysSettings.history.action.update') },
    // UI-09：新旧值为次要列——窄屏（≤768px，与 index.css 媒体查询同断点）列级隐藏
    // （onHeaderCell/onCell 双端挂类，模式对齐 AppDeploymentPage）；桌面不动，
    // Modal 全局 max-width + scroll.x 640 横滚兜底语义保留。
    { title: t('sysSettings.history.col.old'), dataIndex: 'oldValue', ellipsis: true, minWidth: 110,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }), onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: string) => v ?? <Text type="secondary">-</Text> },
    { title: t('sysSettings.history.col.new'), dataIndex: 'newValue', ellipsis: true, minWidth: 110,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }), onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: string) => v ?? <Text type="secondary">-</Text> },
    { title: '', width: 80,
      render: (_: unknown, row: ConfigHistory) => {
        if (!isAdmin) return null;
        // 创建条目（oldValue 为 null）回滚=删除该配置项，禁用并说明。
        const disabled = row.oldValue == null;
        return (
          <Popconfirm
            title={t('sysSettings.history.rollbackConfirm')}
            description={row.action === 'create' ? t('sysSettings.history.rollbackCreateDesc') : undefined}
            onConfirm={() => handleRollback(row.id)}
            okText={t('sysSettings.history.rollback')}
            okButtonProps={{ danger: true }}
            disabled={disabled}
          >
            <Tooltip title={disabled ? t('sysSettings.history.noRollbackValue') : undefined}>
              <Button size="small" loading={rollingId === row.id} disabled={disabled}>{t('sysSettings.history.rollback')}</Button>
            </Tooltip>
          </Popconfirm>
        );
      } },
  ];

  return (
    <Modal open title={t('sysSettings.history.title', { key: configKey })} onCancel={onClose} footer={null} width={720}>
      {historyError ? (
        <StateError
          error={historyError}
          title={t('sysSettings.history.loadFail')}
          onRetry={() => { void refetchHistory(); }}
        />
      ) : (
        <>
          {/* R190（P3-1）：抽屉固定取 50 条、`pagination={false}`，**`total` 被彻底丢弃**
              ⇒ 用户滚动到底就是最后一行，**没有任何「还有 N 条」的提示** ⇒ 把「看到的 50 条」
              当成全部历史。
              ⚠️ 危害**已被 R188 复核为小于 R169 的描述**：后端 `orderBy createdAt DESC`，
              截掉的是**最老的**那批、**不是最新的**（而「找上一个值」要的正是最新几条）；
              真正残留的是**认知层面**的假事实 + 「想回到 60 次之前的老配置」时无从下手。 */}
          {(data?.total ?? 0) > (data?.data?.length ?? 0) ? (
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 8 }}
              title={t('sysSettings.history.truncated', {
                shown: data?.data?.length ?? 0,
                total: data?.total ?? 0,
              })}
            />
          ) : null}
          <Table
          loading={isLoading}
          dataSource={data?.data ?? []}
          rowKey="id"
          columns={cols}
          size="small"
          pagination={false}
          // UI 打磨：定宽列合计 420（170+100+70+80）+ 新旧值两弹性列最小宽 ≈110×2
          // → 640，窄 Modal 下横向滚动兜底（纵向 y 保留）
          scroll={{ x: 640, y: 400 }}
        />
        </>
      )}
    </Modal>
  );
}

// ─── System Config Tab ────────────────────────────────────────────────────────
function SystemConfigTab() {
  const [editTarget, setEditTarget] = useState<SystemConfig | null | 'new'>();
  const isMobile = useIsMobile();
  // AR-02：<1200 走紧凑列宽、<900 再收起次要列（宽档列宽与改动前逐列一致，1440 不受影响）。
  const tableLayout = configTableLayout(useConfigTableTier());
  const tableWidths = tableLayout.widths;
  const [historyKey, setHistoryKey] = useState<string | null>(null);
  const qc = useQueryClient();
  const isAdmin = useIsAdmin();
  const { t } = useTranslation();

  // SEC-CFG-01 收紧 GET /config 为 ADMIN-only 后，本查询**不做** enabled 门控：
  // 本页对非管理员是「只读视图 + 禁用写入口」的既有设计（下方所有写按钮都按
  // isAdmin 禁用，非管理员本就看不到回滚入口——既有用例
  // settings.history-rollback「非管理员：不渲染回滚入口」钉住了该契约）。
  // 服务端 403 由下方 configError → StateError 呈现，比空列表更诚实。
  const { data: configs, isLoading, refetch, error: configError } = useQuery({
    queryKey: ['system-configs'],
    queryFn: ({ signal }) => configApi.findAll(undefined, signal),
  });

  const { mutateAsync: remove } = useMutation({
    mutationFn: configApi.remove,
    onSuccess: () => {
      message.success(t('sysSettings.config.deleted'));
      qc.invalidateQueries({ queryKey: ['system-configs'] });
    },
    // UI-15：删除失败反馈（对齐回滚 onError 形态）
    onError: (err: unknown) => {
      showApiError(err, t('sysSettings.config.deleteFail'));
    },
  });

  const cols: ColumnsType<SystemConfig> = [
    { key: 'key', title: t('sysSettings.config.col.key'), dataIndex: 'key', width: tableWidths.key, ellipsis: true,
      render: (v: string) => <Text code style={{ fontSize: 12 }}>{v}</Text> },
    // UX-WALK 2026-10：值列声明 width——它和说明列本是全表唯二无宽度列，整表又无
    // scroll.x，375px 下表格按 min-content(~520px) 溢出且被祖先 overflow:hidden 裁剪、
    // 无滚动条，值列不可达。声明 width 后配合下方 scroll.x（见 configTableLayout.ts：
    // 宽档 820 / 紧凑档 704 = 定宽列合计 + 说明列弹性下限 120），窄屏走 antd 自建横滚容器。
    { key: 'value', title: t('sysSettings.config.col.value'), dataIndex: 'value', width: tableWidths.value, ellipsis: true,
      render: (v: string, r: SystemConfig) => r.isSecret
        ? <Text type="secondary">••••••</Text>
        : (v ?? <Text type="secondary">-</Text>) },
    // UI-09 第三轮：类型/标签/说明是次要列——窄屏（≤768px）由媒体查询隐藏
    // （onHeaderCell/onCell 双端挂类，对齐 AppDeploymentPage 既有模式；断点与
    // index.css ui09 媒体查询同值）。键/值/操作三列承载值班首查信息，保留。
    // AR-02：<900px（ultra）由下方 tableCols **整列不渲染**——不用 CSS 隐藏：
    // 实测 `display:none` 只藏 th/td，`<colgroup>` 仍按 6 个 col 输出，隐藏列
    // 的宽度会被顺位挪给后面的可见列（描述 76 / 操作 84），操作列反而装不下
    // 3 个按钮、按钮溢出单元格。整列不渲染时 colgroup 才是 4 列。
    { key: 'type', title: t('sysSettings.config.col.type'), dataIndex: 'valueType', width: tableWidths.type,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: string) => <Tag>{valueTypeLabel(v, t)}</Tag> },
    { key: 'tag', title: t('sysSettings.config.col.tag'), dataIndex: 'tag', width: tableWidths.tag,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: string) => v ? <Tag color="blue">{v}</Tag> : null },
    // 说明列是全表唯一的无 width 弹性列：<900px 必须留着吸收剩余宽度，
    // 否则表格右侧留死白、操作按钮停在表格中间（实测见 configTableLayout.ts）。
    { key: 'desc', title: t('sysSettings.config.col.desc'), dataIndex: 'description', ellipsis: true,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: string) => v ? <Text type="secondary" style={{ fontSize: 12 }}>{v}</Text> : null },
    // AR-02：操作列紧凑档 104 = 3×24 图标按钮 + 2×4 间距 + 2×8 单元格内距（96）+ 8 余量
    { key: 'actions', title: '', width: tableWidths.actions,
      render: (_: unknown, row: SystemConfig) => (
        <Space size={4}>
          <Tooltip title={isAdmin ? t('sysSettings.config.edit') : t('sysSettings.config.editAdminOnly')}>
            <Button size="small" icon={<EditOutlined aria-hidden />} onClick={() => setEditTarget(row)} disabled={!isAdmin} aria-label={t('sysSettings.config.editAria')} />
          </Tooltip>
          <Tooltip title={t('sysSettings.history.tooltip')}>
            <Button size="small" icon={<HistoryOutlined aria-hidden />} onClick={() => setHistoryKey(row.key)} aria-label={t('sysSettings.history.aria')} />
          </Tooltip>
          <Popconfirm title={t('sysSettings.config.deleteConfirm')} onConfirm={() => remove(row.key).catch(() => { /* R92：onError 已提示，消费 rejection 防浮空 */ })} okText={t('sysSettings.config.delete')} okButtonProps={{ danger: true }} disabled={!isAdmin}>
            <Tooltip title={isAdmin ? t('sysSettings.config.delete') : t('sysSettings.config.deleteAdminOnly')}>
              <Button size="small" danger icon={<DeleteOutlined aria-hidden />} disabled={!isAdmin} aria-label={t('sysSettings.config.deleteAria')} />
            </Tooltip>
          </Popconfirm>
        </Space>
      ) },
  ];

  const list: SystemConfig[] = Array.isArray(configs) ? configs : [];

  // AR-02：ultra 档（<900px）桌面表整列不渲染「类型/标签」（移动端卡片列表仍用完整
  // cols，不受影响——那是另一条渲染路径）。整列不渲染才能让 antd 的 colgroup 与
  // 可见列对齐；CSS 隐藏只藏 th/td 会留下宽度错位（见上方 type 列注释）。
  const tableCols = tableLayout.hideSecondary
    ? cols.filter((c) => !(CONFIG_TABLE_SECONDARY_COLUMNS as readonly string[]).includes(String(c.key)))
    : cols;

  return (
    <div>
      {/* UI-09 第三轮：操作行 flexWrap——375px 下说明文字与两按钮换行不溢出（桌面单行不受影响） */}
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <Text type="secondary">{t('sysSettings.config.desc')}</Text>
        <Space>
          <Button icon={<ReloadOutlined aria-hidden />} onClick={() => refetch()}>{t('sysSettings.refresh')}</Button>
          <Tooltip title={isAdmin ? undefined : t('sysSettings.config.addAdminOnly')}>
            <Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={() => setEditTarget('new')} disabled={!isAdmin}>
              {t('sysSettings.config.add')}
            </Button>
          </Tooltip>
        </Space>
      </div>
      {/* 2026-10-23：日志保留期现在**运行期可配**（后端先读 system_configs 的
          `logRetention.days`，没有再回落 env）。这条提示给出键名，让人知道该建
          哪个键——否则「能改」等于「不知道改什么」。只在没配过该键时出现。 */}
      {!isLoading && !configError && !list.some((c) => c?.key === 'logRetention.days') && (
        <Alert
          type="info"
          showIcon
          data-testid="log-retention-hint"
          style={{ marginBottom: 12 }}
          title={t('sysSettings.config.logRetentionHint')}
          description={t('sysSettings.config.logRetentionHintDesc')}
          action={
            isAdmin ? (
              <Button
                size="small"
                onClick={() =>
                  setEditTarget({
                    key: 'logRetention.days',
                    value: '30',
                    valueType: 'number',
                    description: t('sysSettings.config.logRetentionDesc'),
                  } as SystemConfig)
                }
              >
                {t('sysSettings.config.logRetentionAdd')}
              </Button>
            ) : undefined
          }
        />
      )}
      {/* UI-16：配置列表请求失败 → 页内错误块（重试=refetch）；失败态不再落「暂无数据」空表 */}
      {configError ? (
        <StateError
          error={configError}
          title={t('sysSettings.config.loadFail')}
          onRetry={() => { void refetch(); }}
        />
      ) : (
        isMobile ? (
          <ConfigMobileList
            rows={list}
            columns={cols}
            loading={isLoading}
            emptyText={t('sysSettings.config.empty')}
          />
        ) : (
          <Table
            loading={isLoading}
            dataSource={list}
            rowKey="id"
            columns={tableCols}
            size="small"
            pagination={{ pageSize: 20, showTotal: (n) => t('sysSettings.config.count', { count: n }) }}
            // UX-WALK 2026-10：此前无 scroll 属性——375px 下表格按定宽列 min-content
            // （~520px）溢出，祖先链全 overflow:visible 被外层 hidden 裁剪且无滚动条，
            // 值/类型/标签/说明列移动端不可达。补 scroll.x 走 antd 自建横滚容器
            // （对齐全站其他表与本页 HistoryModal scroll.x=640 先例；R7-F 的
            // ui09-hide-mobile 列级隐藏不受影响）。宽度由 configTableLayout.ts 统一
            // 计算：宽档 820（= 定宽列 700 + 说明列弹性下限 120）/ 紧凑档 704。
            // 新增/加宽定宽列时改那张表（ui09-mobile-round3-admin 契约测试钉住宽档）。
            scroll={{ x: tableLayout.scrollX }}
            // AR-02：769–1440 实测已无横滚（三档 scroll.x 均 ≤ 该视口内容区）。
            // 该层是对「浏览器缩放 / 超长内容」等残留横滚的兜底（与五类列表页同一个
            // `.cx-table-scroll` 边缘阴影类）：无溢出时它不显形、不挡点击。
            rootClassName="cx-table-scroll"
          />
        )
      )}
      {editTarget != null && (
        <EditModal
          record={editTarget === 'new' ? null : editTarget}
          onClose={() => setEditTarget(undefined)}
          onSaved={() => {
            setEditTarget(undefined);
            qc.invalidateQueries({ queryKey: ['system-configs'] });
          }}
        />
      )}
      {historyKey && (
        <HistoryModal configKey={historyKey} onClose={() => setHistoryKey(null)} />
      )}
    </div>
  );
}

// ─── AI Config Tab ───────────────────────────────────────────────────────────

/**
 * P3-1（2026-10-26 审计）：AI 配置数值字段范围——与后端 ai.controller
 * saveConfig 的 AI_CONFIG_NUMBER_INVALID 白名单**同口径**（min/max 逐字一致）：
 * qwenMaxTokens 1~65536、qwenTimeoutMs 1~3600000。前端先行拦截给出即时表单
 * 错误，后端 400 兜底防绕过 UI 的直连请求。
 */
export const AI_NUMBER_FIELDS = {
  qwenMaxTokens: { min: 1, max: 65_536 },
  qwenTimeoutMs: { min: 1, max: 3_600_000 },
} as const;

/**
 * P3-1 数值字段校验纯函数（导出供测试，对齐 EventSubscriptionsSettings
 * isValidWebhookUrl 先例）：空值放行——后端把空串当「未配置」走 env/默认
 * 回退（ai.service.getAiConfig 语义），前端清空输入框 = 恢复默认，是合法操作。
 * 非空时必须是 min~max 内的十进制整数（^\d+$ 形态闸，拒绝 "abc"/"12abc"/
 * "1e3"/负数——与后端 saveConfig 的 AI_CONFIG_NUMBER_INVALID 同口径）。
 */
export function isValidAiNumber(
  value: string | number | undefined | null,
  min: number,
  max: number,
): boolean {
  const trimmed = value == null ? '' : String(value).trim();
  if (trimmed === '') return true;
  if (!/^\d+$/.test(trimmed)) return false;
  const n = Number(trimmed);
  return n >= min && n <= max;
}

function AiConfigTab() {
  const [form] = Form.useForm();
  const [apiKeyVisible, setApiKeyVisible] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const qc = useQueryClient();
  const isAdmin = useIsAdmin();
  const { t } = useTranslation();
  // F-15（DEEP_REVIEW 0ef3bbe）：分隔文字次要色走 antd token，暗色主题自适应。
  const { token } = theme.useToken();

  // R6 收紧矩阵：GET /ai/config 为 ADMIN-only。
  // 非管理员不发起查询（GET 会 403），hooks 仍按固定顺序调用（同 TokenSection 模式）。
  const { data: cfg, isLoading, error: cfgError, refetch: refetchCfg } = useQuery({
    queryKey: ['ai-config'],
    queryFn: ({ signal }) => aiApi.getConfig(signal),
    enabled: isAdmin,
  });

  // Populate form once config data arrives
  useEffect(() => {
    if (cfg) {
      form.setFieldsValue({
        provider: cfg.provider ?? 'disabled',
        openaiModel: cfg.openaiModel || 'gpt-4o-mini',
        openaiBaseUrl: cfg.openaiBaseUrl || 'https://api.openai.com/v1',
        ollamaHost: cfg.ollamaHost || 'http://localhost:11434',
        ollamaModel: cfg.ollamaModel || 'llama3',
      });
    }
  }, [cfg, form]);

  const { mutateAsync: save, isPending: saving } = useMutation({
    mutationFn: (vals: SaveAiConfigPayload) => aiApi.saveConfig(vals),
    onSuccess: () => {
      message.success(t('sysSettings.ai.saved'));
      qc.invalidateQueries({ queryKey: ['ai-config'] });
    },
    // UI-15：保存失败反馈（handleSave await 链的 rejection 无人消费时兜底）
    onError: (err: unknown) => {
      showApiError(err, t('sysSettings.ai.saveFail'));
    },
  });

  const { mutateAsync: test, isPending: testing } = useMutation({
    mutationFn: () => aiApi.testConfig(),
    onSuccess: (res) => setTestResult(res),
    onError: () => setTestResult({ ok: false, message: t('sysSettings.ai.testFailMsg') }),
  });
  const provider = Form.useWatch('provider', form);

  // FORM-IDEM-03（audit-form-idempotency 残留）：loading={saving}（useMutation 的
  // isPending）要到 save 调用时才置位，位于 await validateFields() 之后；校验
  // 在途窗口「保存配置」按钮仍可点，快速双击会各发一次 saveConfig。同步 ref 锁
  // 在入口判定、finally 释放；与 TaskFormPage 的 submitLockRef 同款纪律。
  const submitLockRef = useRef(false);

  const handleSave = async () => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    try {
      // UI-15：保存失败反馈（rejection 在此消费，防 unhandled rejection）
      try {
        const vals = await form.validateFields();
        await save(vals as SaveAiConfigPayload);
      } catch (err: unknown) {
        if (err && typeof err === 'object' && 'errorFields' in err) return;
        showApiError(err, t('sysSettings.ai.saveFail'));
      }
    } finally {
      submitLockRef.current = false;
    }
  };

  const providerBadge = () => {
    if (!cfg) return null;
    const p = cfg.provider;
    if (p === 'disabled') return <Badge status="default" text={t('sysSettings.ai.provider.disabled')} />;
    if (p === 'openai') return <Badge status="processing" text="OpenAI" color="green" />;
    if (p === 'ollama') return <Badge status="processing" text="Ollama" color="blue" />;
    // P1: Qwen / DashScope（多模态——文本 + 图片 + 视频理解）
    if (p === 'qwen') return <Badge status="processing" text="Qwen" color="purple" />;
    return null;
  };

  // R6：非管理员降级为只读提示（读写端点均 ADMIN-only，隐藏表单而非报错）
  if (!isAdmin) {
    return (
      <Alert
        type="info"
        showIcon
        title={t('sysSettings.ai.adminOnly')}
        description={t('sysSettings.ai.adminDetail')}
      />
    );
  }

  return (
    <div>
      <div style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 12 }}>
        <Text type="secondary">{t('sysSettings.ai.desc')}</Text>
        {providerBadge()}
      </div>

      {isLoading ? (
        // UX-08（本轮体验审查）：UI-08 契约是「骨架屏替代 Spin」——本页是
        // 整块表单，裸 Spin 会让内容区从 0 高度突然撑开（布局跳动），
        // 用户也看不出"将要出现什么"。改用与最终形态同构的表单骨架。
        <PageSkeleton variant="table" rows={5} />
      ) : cfgError ? (
        // UI-16：AI 配置读请求失败 → 页内错误块（重试=refetch），不落在永久 Spin 上
        <StateError
          error={cfgError}
          title={t('sysSettings.ai.loadFail')}
          onRetry={() => { void refetchCfg(); }}
        />
      ) : (
        <Form form={form} layout="vertical" initialValues={{ provider: 'disabled', openaiModel: 'gpt-4o-mini', openaiBaseUrl: 'https://api.openai.com/v1', ollamaHost: 'http://localhost:11434', ollamaModel: 'llama3', qwenModel: 'qwen-vl-max', qwenBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', qwenMaxTokens: '4096', qwenTimeoutMs: '120000' }}>
          <Form.Item name="provider" label={t('sysSettings.ai.providerLabel')} rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'disabled', label: t('sysSettings.ai.provider.disabledOption') },
                { value: 'openai', label: t('sysSettings.ai.provider.openaiOption') },
                { value: 'ollama', label: t('sysSettings.ai.provider.ollamaOption') },
                { value: 'qwen', label: t('sysSettings.ai.provider.qwenOption') },
              ]}
            />
          </Form.Item>

          {provider === 'openai' && (
            <>
              <Divider plain style={{ fontSize: 12, color: token.colorTextTertiary }}>{t('sysSettings.ai.openaiSection')}</Divider>
              <Form.Item
                name="openaiBaseUrl"
                label={t('sysSettings.ai.baseUrlLabel')}
                tooltip={t('sysSettings.ai.baseUrlTooltip')}
              >
                <Input placeholder="https://api.openai.com/v1" />
              </Form.Item>
              <Form.Item
                name="openaiApiKey"
                label={
                  <Space>
                    {t('sysSettings.ai.apiKeyLabel')}
                    {cfg?.hasApiKey && <Tag color="green">{t('sysSettings.ai.configured')}</Tag>}
                  </Space>
                }
                tooltip={t('sysSettings.ai.apiKeyTooltip')}
              >
                <Input.Password
                  placeholder={cfg?.hasApiKey ? t('sysSettings.ai.apiKeyConfiguredPlaceholder') : t('sysSettings.ai.apiKeyPlaceholder')}
                  visibilityToggle={{ visible: apiKeyVisible, onVisibleChange: setApiKeyVisible }}
                />
              </Form.Item>
              <Form.Item name="openaiModel" label={t('sysSettings.ai.modelLabel')}>
                <Input placeholder="gpt-4o-mini" />
              </Form.Item>
            </>
          )}

          {provider === 'ollama' && (
            <>
              <Divider plain style={{ fontSize: 12, color: token.colorTextTertiary }}>{t('sysSettings.ai.ollamaSection')}</Divider>
              <Form.Item name="ollamaHost" label={t('sysSettings.ai.ollamaHostLabel')}>
                <Input placeholder="http://localhost:11434" />
              </Form.Item>
              <Form.Item name="ollamaModel" label={t('sysSettings.ai.modelLabel')}>
                <Input placeholder="llama3" />
              </Form.Item>
            </>
          )}

          {/* P1: Qwen / DashScope 多模态（文本 + 图片 + 视频理解） */}
          {provider === 'qwen' && (
            <>
              <Divider plain style={{ fontSize: 12, color: token.colorTextTertiary }}>{t('sysSettings.ai.qwenSection')}</Divider>
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 16 }}
                title={t('sysSettings.ai.qwenMultimodalHint')}
                description={t('sysSettings.ai.qwenMultimodalDetail')}
              />
              <Form.Item
                name="qwenBaseUrl"
                label={t('sysSettings.ai.baseUrlLabel')}
                tooltip={t('sysSettings.ai.qwenBaseUrlTooltip')}
              >
                <Input placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1" />
              </Form.Item>
              <Form.Item
                name="qwenApiKey"
                label={
                  <Space>
                    {t('sysSettings.ai.apiKeyLabel')}
                    {cfg?.hasApiKey && <Tag color="green">{t('sysSettings.ai.configured')}</Tag>}
                  </Space>
                }
                tooltip={t('sysSettings.ai.apiKeyTooltip')}
              >
                <Input.Password
                  placeholder={cfg?.hasApiKey ? t('sysSettings.ai.apiKeyConfiguredPlaceholder') : t('sysSettings.ai.apiKeyPlaceholder')}
                  visibilityToggle={{ visible: apiKeyVisible, onVisibleChange: setApiKeyVisible }}
                />
              </Form.Item>
              <Form.Item name="qwenModel" label={t('sysSettings.ai.modelLabel')} tooltip={t('sysSettings.ai.qwenModelTooltip')}>
                <Input placeholder="qwen-vl-max" />
              </Form.Item>
              <Form.Item
                name="qwenMaxTokens"
                label={t('sysSettings.ai.qwenMaxTokensLabel')}
                tooltip={t('sysSettings.ai.qwenMaxTokensTooltip')}
                // P3-1：数值白名单校验（与后端 AI_CONFIG_NUMBER_INVALID 同口径，
                // 范围见 AI_NUMBER_FIELDS）——"abc" 此前能保存成功，运行时
                // parseInt 失败静默回退默认值，管理员被误导。
                rules={[
                  {
                    validator: (_rule, value) =>
                      isValidAiNumber(
                        value,
                        AI_NUMBER_FIELDS.qwenMaxTokens.min,
                        AI_NUMBER_FIELDS.qwenMaxTokens.max,
                      )
                        ? Promise.resolve()
                        : Promise.reject(
                            new Error(
                              t('sysSettings.ai.numberInvalid', {
                                field: t('sysSettings.ai.qwenMaxTokensLabel'),
                                min: AI_NUMBER_FIELDS.qwenMaxTokens.min,
                                max: AI_NUMBER_FIELDS.qwenMaxTokens.max,
                              }),
                            ),
                          ),
                  },
                ]}
              >
                <Input placeholder="4096" inputMode="numeric" />
              </Form.Item>
              <Form.Item
                name="qwenTimeoutMs"
                label={t('sysSettings.ai.qwenTimeoutLabel')}
                tooltip={t('sysSettings.ai.qwenTimeoutTooltip')}
                rules={[
                  {
                    validator: (_rule, value) =>
                      isValidAiNumber(
                        value,
                        AI_NUMBER_FIELDS.qwenTimeoutMs.min,
                        AI_NUMBER_FIELDS.qwenTimeoutMs.max,
                      )
                        ? Promise.resolve()
                        : Promise.reject(
                            new Error(
                              t('sysSettings.ai.numberInvalid', {
                                field: t('sysSettings.ai.qwenTimeoutLabel'),
                                min: AI_NUMBER_FIELDS.qwenTimeoutMs.min,
                                max: AI_NUMBER_FIELDS.qwenTimeoutMs.max,
                              }),
                            ),
                          ),
                  },
                ]}
              >
                <Input placeholder="120000" inputMode="numeric" />
              </Form.Item>
            </>
          )}

          <Form.Item style={{ marginTop: 8 }}>
            <Space>
              <Button type="primary" loading={saving} onClick={handleSave}>{t('sysSettings.ai.save')}</Button>
              {provider !== 'disabled' && (
                <Button
                  icon={<ThunderboltOutlined aria-hidden />}
                  loading={testing}
                  onClick={() => { setTestResult(null); void test().catch(() => { /* R92：onError 已 setTestResult，消费 rejection 防浮空 */ }); }}
                >
                  {t('sysSettings.ai.test')}
                </Button>
              )}
            </Space>
          </Form.Item>
        </Form>
      )}

      {testResult && (
        <Alert
          type={testResult.ok ? 'success' : 'error'}
          showIcon
          title={testResult.ok ? t('sysSettings.ai.testSuccess') : t('sysSettings.ai.testFailed')}
          description={<pre style={{ whiteSpace: 'pre-wrap', margin: 0, fontSize: 12 }}>{testResult.message}</pre>}
          style={{ marginTop: 8 }}
          closable
          onClose={() => setTestResult(null)}
        />
      )}

      {provider !== 'disabled' && (
        <Alert
          type="info"
          showIcon
          title={t('sysSettings.ai.analysisNote')}
          style={{ marginTop: 16 }}
        />
      )}
    </div>
  );
}

// ─── Agent Trigger Section ────────────────────────────────────────────────────
/**
 * 「定时环境巡检」开关。仅作为 ADMIN 的 `agent-trigger` Tab 挂载。
 *
 * task-42：改为**不做乐观更新，等 PUT 成功再改**，且整块只认一份真源（查询缓存）。
 * `source`（中台配置 / 环境变量默认值）是**服务端事实**，写入前无法诚实预判；旧实现
 * 的 onMutate 只翻本地 `cronEnabled`，在途窗口就成了「开关已动、来源仍是旧口径」的
 * 半新半旧态，失败时也只能回滚这一个字段。现在 `cronEnabled` 也直接读缓存：失败零
 * 写入（整块保持服务端旧值）；成功时先把 PUT 已确认的 `{cronEnabled, source:'database'}`
 * 写回缓存（写成功即落库，来源必为中台配置），再由 invalidate 校正其余字段——一次
 * 缓存写入同时更新开关/来源，不再有第二个本地副本。在途反馈由 Switch loading 承担。
 */
export function AgentTriggerSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const {
    data: config,
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: AGENT_TRIGGER_QUERY_KEY,
    queryFn: ({ signal }) => agentApi.getTriggerConfig(signal),
  });

  // 开关状态直接派生自查询缓存（唯一真源），不再维护本地副本。
  const cronEnabled = config?.cronEnabled ?? null;

  const saveMut = useMutation({
    mutationFn: (next: boolean) => agentApi.saveTriggerConfig(next),
    onSuccess: (result) => {
      // 写成功即已落库 ⇒ 来源必为「中台配置」；与 cronEnabled 同一笔缓存写入，
      // 开关与来源文案不会出现半新半旧（其余字段由下面的 invalidate 校正）。
      qc.setQueryData(AGENT_TRIGGER_QUERY_KEY, (prev: AgentTriggerConfig | undefined) =>
        prev ? { ...prev, cronEnabled: result.cronEnabled, source: 'database' as const } : prev,
      );
      message.success(t('sysSettings.agentTrigger.saved'));
      void qc.invalidateQueries({ queryKey: AGENT_TRIGGER_QUERY_KEY });
    },
    onError: (err: unknown) => {
      // 无乐观写入 ⇒ 无需回滚：整块（开关/来源/cron 文案）保持服务端旧值。
      showApiError(err, t('sysSettings.agentTrigger.saveFail'));
    },
  });

  // P2-5（真栈 500）：GET 失败且无缓存时必须显式「读取失败，无法确定」。
  // 旧实现无条件回落 loading，错误 Alert 旁边会永久停在「读取中…」，且 Switch
  // 因 isLoading=false 变成可写——用户点一下就会把「未知配置」当作关闭 PUT 回写。
  const configUnknown = isError && !config;
  const sourceLabel = configUnknown
    ? t('sysSettings.agentTrigger.unknown')
    : config
      ? t(config.source === 'database'
          ? 'sysSettings.agentTrigger.source.database'
          : 'sysSettings.agentTrigger.source.environment')
      : t('sysSettings.agentTrigger.loading');
  const cron = configUnknown
    ? t('sysSettings.agentTrigger.unknown')
    : config?.cron ?? t('sysSettings.agentTrigger.loading');

  return (
    <Card title={<Space><ThunderboltOutlined aria-hidden />{t('sysSettings.agentTrigger.title')}</Space>}>
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        {isError && (
          <Alert
            type="error"
            showIcon
            title={t('sysSettings.agentTrigger.loadFail')}
            action={(
              <Button size="small" onClick={() => { void refetch(); }}>
                {t('sysSettings.agentTrigger.retry')}
              </Button>
            )}
          />
        )}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16 }}>
          <div>
            <Text strong>{t('sysSettings.agentTrigger.switch')}</Text>
            <div style={{ marginTop: 4 }}>
              <Text type="secondary">{t('sysSettings.agentTrigger.intro')}</Text>
            </div>
          </div>
          <Switch
            data-testid="agent-trigger-cron-switch"
            aria-label={t('sysSettings.agentTrigger.switch')}
            checked={cronEnabled === true}
            // 错误态一律禁用：配置未知时任何点击都没有可写的诚实依据。
            disabled={isError || isLoading || cronEnabled === null}
            loading={saveMut.isPending}
            onChange={(next) => { void saveMut.mutate(next); }}
          />
        </div>
        <Text type="secondary">
          {t('sysSettings.agentTrigger.sourceLabel', { source: sourceLabel })}
        </Text>
        <Alert
          type="info"
          showIcon
          description={(
            <Space orientation="vertical" size={2}>
              <Text>{t('sysSettings.agentTrigger.cronHint')}</Text>
              <Text type="secondary">{t('sysSettings.agentTrigger.cronValue', { cron })}</Text>
              <Text type="secondary">{t('sysSettings.agentTrigger.offHint')}</Text>
            </Space>
          )}
        />
      </Space>
    </Card>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────
export default function SettingsPage() {
  const isAdmin = useIsAdmin();
  const { t } = useTranslation();
  // D-P2-14：Tabs 用 ?tab= 深链；默认第一个 Tab——
  // ADMIN 保持原顺序（token），USER 直接落到「安全 / API Keys」账号设置。
  const [searchParams, setSearchParams] = useSearchParams();

  /**
   * IA-SETTINGS：USER 只保留账号相关面（安全 + 本人的 API Keys），
   * ADMIN-only 的配置/AI/遥测/价目/事件订阅/共享 Token 全部不渲染，
   * 避免用户撞 403 或看到与本人无关的锁死页。
   */
  const tabs = isAdmin
    ? [
        { key: 'token', label: <Space><KeyOutlined aria-hidden />{t('sysSettings.tab.token')}</Space>, children: <TokenSection /> },
        {
          key: 'ai',
          label: <Space><RobotOutlined aria-hidden />{t('sysSettings.tab.ai')}</Space>,
          children: (
            <>
              {/* 单一 provider 面：新注册表是默认且唯一的编辑入口。 */}
              <AiProvidersSettings />
              {/* 旧配置仍可读，但显式折叠并 warning，避免新旧两套表单并排误导。 */}
              <details style={{ marginTop: 16 }}>
                <summary style={{ cursor: 'pointer', fontSize: 13 }}>
                  <Space size={6}>
                    <SafetyCertificateOutlined aria-hidden />
                    {t('sysSettings.tab.ai')} · {t('aiProviders.legacy')}
                  </Space>
                </summary>
                <Alert
                  type="warning"
                  showIcon
                  title={t('aiProviders.legacyHint')}
                  style={{ marginTop: 8 }}
                />
                <div style={{ marginTop: 8 }}><AiConfigTab /></div>
              </details>
            </>
          ),
        },
        {
          key: 'agent-trigger',
          label: <Space><ThunderboltOutlined aria-hidden />{t('sysSettings.tab.agentTrigger')}</Space>,
          children: <AgentTriggerSection />,
        },
        { key: 'config', label: t('sysSettings.tab.config'), children: <SystemConfigTab /> },
        {
          key: 'security',
          label: <Space><SafetyCertificateOutlined aria-hidden />{t('sysSettings.tab.security')}</Space>,
          children: <SecuritySettings />,
        },
        {
          key: 'api-keys',
          label: <Space><ApiOutlined aria-hidden />{t('sysSettings.tab.apikeys')}</Space>,
          children: <ApiKeysSettings />,
        },
        {
          key: 'event-subscriptions',
          label: <Space><BellOutlined aria-hidden />{t('sysSettings.tab.events')}</Space>,
          children: <EventSubscriptionsSettings />,
        },
        {
          key: 'telemetry',
          label: <Space><BarChartOutlined aria-hidden />{t('sysSettings.tab.telemetry')}</Space>,
          children: <TelemetrySettings />,
        },
        {
          key: 'price',
          label: <Space><DollarOutlined aria-hidden />{t('sysSettings.tab.price')}</Space>,
          children: <PriceSettings />,
        },
      ]
    : [
        {
          key: 'account',
          label: <Space><SafetyCertificateOutlined aria-hidden />{t('sysSettings.tab.security')} / {t('sysSettings.tab.apikeys')}</Space>,
          children: (
            <>
              <SecuritySettings />
              <div style={{ marginTop: 16 }}>{t('sysSettings.tab.apikeys')}</div>
              <ApiKeysSettings />
            </>
          ),
        },
      ];

  // D-P2-14：按渲染出的 tabs key 归一 ?tab=，命中其一才采用，否则回退首个 Tab。
  const tabKeys = tabs.map((tb) => tb.key);
  const rawTab = searchParams.get('tab');
  const activeKey = rawTab && tabKeys.includes(rawTab) ? rawTab : tabKeys[0];

  /**
   * R8 / S5：设置页 9 个 Tab 在 1024 下被 antd 收进「…」下拉，后两个分区
   * 既看不见也点不到。`sys-settings-tabs` 是页面专用外壳：≥820px 把
   * `.ant-tabs-nav-wrap` 改为横向滚动（隐藏滚动条），并在可滚动且未到边缘时
   * 显示左右渐隐提示；≤819px 仍走 system-pages-v5.css 已有的折行方案。
   *
   * 这里只负责两件 CSS 做不到的事：量出可滚动/边缘状态，以及深链落到
   * 末尾 Tab 时把激活项滚进视口（antd 的 translate 已按需求禁用）。
   */
  const tabsHostRef = useRef<HTMLDivElement>(null);
  const [tabScroll, setTabScroll] = useState({ scrollable: false, atStart: true, atEnd: true });

  useEffect(() => {
    const host = tabsHostRef.current;
    if (!host) return;
    const wrap = host.querySelector<HTMLElement>('.ant-tabs-nav-wrap');
    if (!wrap) return;

    const sync = () => {
      const max = wrap.scrollWidth - wrap.clientWidth;
      const next = {
        scrollable: max > 1,
        atStart: wrap.scrollLeft <= 1,
        atEnd: wrap.scrollLeft >= max - 1,
      };
      setTabScroll((prev) => (
        prev.scrollable === next.scrollable
        && prev.atStart === next.atStart
        && prev.atEnd === next.atEnd
          ? prev
          : next
      ));
    };

    sync();
    wrap.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);

    /**
     * rc-tabs 的 TabNode.onFocus 里有一句 `tabsWrapperRef.current.scrollLeft = 0`
     * （为它自己的 translate 方案服务）。横向原生滚动下，鼠标按下会让
     * Tab 获得焦点、滚动位置在 click 前被归零，元素从指针下移走 → 点击落空。
     * 在 capture 阶段拦掉 Tab 的 mousedown 默认焦点即可（click 仍正常触发）；
     * 键盘 Tab 聚焦不受影响。
     */
    const preventTabMouseFocus = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.ant-tabs-tab')) {
        event.preventDefault();
      }
    };
    wrap.addEventListener('mousedown', preventTabMouseFocus, true);

    /**
     * R10 / S5 回归：Tab 条滚轮完全无效（1024/1100 实测 scrollLeft 恒 0）。
     *
     * 根因：`@rc-component/tabs` 的 `useTouchMove` 在 nav 上挂了**非 passive** 的
     * `wheel` 监听，`onOffset(-mixed,-mixed)` 返回真就 `preventDefault()`（实测
     * defaultPrevented=true）——它靠给 `.ant-tabs-nav-list` 设 `transform` 移动；
     * 而 R8 为了启用原生滚动写了 `transform: none !important`。结果：浏览器默认
     * 滚动被 preventDefault 吃掉、rc-tabs 的 transform 又被 CSS 禁用，两边都不动。
     * 只有键盘 ArrowRight（走原生 scroll）能滚。
     *
     * 修法：在 wrap 上挂 **capture + passive:false** 的 wheel 监听，自己做原生
     * 滚动并 `stopPropagation()` 截断 rc-tabs（它在 nav 上是冒泡阶段监听，capture
     * 先于它触发）。到边缘时**不 preventDefault**，让页头/整页继续正常滚动。
     */
    const onWheel = (event: WheelEvent) => {
      const max = wrap.scrollWidth - wrap.clientWidth;
      if (max <= 1) return;
      const absX = Math.abs(event.deltaX);
      const absY = Math.abs(event.deltaY);
      // deltaMode：0=像素 1=行 2=页 —— 统一折算成像素，否则行模式一格只滚 3px。
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? wrap.clientWidth : 1;
      const mixed = (absX >= absY ? event.deltaX : event.deltaY) * unit;
      if (!mixed) return;
      const next = Math.min(Math.max(wrap.scrollLeft + mixed, 0), max);
      if (next === wrap.scrollLeft) {
        // 到边缘：不 preventDefault（页面要能继续滚），但仍要截断 rc-tabs——
        // 它的 onOffset 判据基于被 CSS 禁用的 transform 状态，放它进来会误吃滚动。
        event.stopPropagation();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      wrap.scrollLeft = next;
    };
    wrap.addEventListener('wheel', onWheel, { passive: false, capture: true });

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
    ro?.observe(wrap);
    const list = wrap.querySelector<HTMLElement>('.ant-tabs-nav-list');
    if (list) ro?.observe(list);

    return () => {
      wrap.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
      wrap.removeEventListener('mousedown', preventTabMouseFocus, true);
      wrap.removeEventListener('wheel', onWheel, true);
      ro?.disconnect();
    };
  }, [isAdmin]);

  useEffect(() => {
    const host = tabsHostRef.current;
    const wrap = host?.querySelector<HTMLElement>('.ant-tabs-nav-wrap');
    const active = wrap?.querySelector<HTMLElement>('.ant-tabs-tab-active');
    if (!wrap || !active) return;
    const max = wrap.scrollWidth - wrap.clientWidth;
    if (max <= 1) return;

    const wrapRect = wrap.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    if (activeRect.left >= wrapRect.left - 1 && activeRect.right <= wrapRect.right + 1) return;

    const target = wrap.scrollLeft
      + (activeRect.left - wrapRect.left)
      - (wrap.clientWidth - activeRect.width) / 2;
    wrap.scrollLeft = Math.min(Math.max(target, 0), max);
  }, [activeKey]);

  // 可访问性（S5 可选项）：antd 把 role="tablist" 放在内层 nav 上，Tabs 的
  // aria-label 只会落到外层 div，因此在挂载后补到真正承载 tablist 的元素上。
  useEffect(() => {
    const nav = tabsHostRef.current?.querySelector<HTMLElement>('[role="tablist"]');
    nav?.setAttribute('aria-label', t('sysSettings.title'));
  }, [t]);

  const tabScrollClass = [
    'sys-settings-tabs',
    tabScroll.scrollable ? 'is-scrollable' : '',
    tabScroll.atStart ? 'is-at-start' : '',
    tabScroll.atEnd ? 'is-at-end' : '',
  ].filter(Boolean).join(' ');

  return (
    // UI 打磨（用户反馈）：去掉 maxWidth 900——本页多数 Tab（系统配置/API Keys/
    // 安全/事件订阅）是宽表格，900 上限在宽屏右侧留大片空白，与其它整宽页不一致
    <div className="cx-page cx-list-page sys-page">
      {/* UI-03/UI-08：页头标准化（原 Title+描述迁入 PageHeader；非管理员提示保留页头下方） */}
      <PageHeader
        title={t('sysSettings.title')}
        description={t('sysSettings.description')}
      />
      {/* `sysset-tabs`：Tab 条与页头/内容之间的间距统一在 system-pages-v5.css
          （此前 8 个 Tab 各自一套「卡片 + 表单」，间距与标题尺度不齐）。
          `sys-settings-tabs`：S5 专用外壳，只控制本页 Tab 条横向滚动与渐隐提示。 */}
      <div className={tabScrollClass} ref={tabsHostRef}>
        <Tabs
          className="sysset-tabs"
          activeKey={activeKey}
          onChange={(key) => {
            // D-P2-14：Tab 选择写进 URL ?tab=，刷新/深链/前进后退均保留。
            setSearchParams((prev) => {
              const next = new URLSearchParams(prev);
              next.set('tab', key);
              return next;
            });
          }}
          items={tabs}
        />
      </div>
    </div>
  );
}

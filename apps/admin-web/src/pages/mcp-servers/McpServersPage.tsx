/**
 * R40-W2：入站 MCP 服务器管理面（/mcp-servers，ADMIN）。
 *
 * 登记外部团队的 MCP 服务器（Streamable HTTP）：列表 / 新建 / 编辑 / 删除 /
 * 测试连接并刷新工具清单 / 查看工具明细 / 管理员手动试调。
 *
 * 安全口径（与后端一致）：
 * - Bearer Token 明文不下发，读面只见 `hasToken`；编辑时留空 = 不改既有 secret；
 * - 私网 / 回环目标需显式开启 `allowPrivateNetwork`，云元数据地址恒拒；
 * - 本页面不展示、不 console 任何凭据明文。
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  CheckOutlined,
  CloudServerOutlined,
  DeleteOutlined,
  EditOutlined,
  ExperimentOutlined,
  EyeOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';
import { mcpServersApi } from './api';
import { McpHealthAndToolsPanel } from './McpHealthAndToolsPanel';
import { McpOAuthActionButton } from './McpOAuthActionButton';
import {
  McpToolPlaygroundDrawer,
  type McpCachedToolItem,
  type McpPlaygroundTarget,
} from './McpToolPlaygroundDrawer';
import {
  hasOAuthEndpointConfig,
  type McpOAuthConfigSummary,
} from '../../api/mcpOAuth';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { getErrMsg, showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import LoadingState from '../../components/LoadingState';
import PageHeader from '../../components/PageHeader';
import PageSkeleton from '../../components/PageSkeleton';
import { PageCanvas } from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import type {
  McpCachedTool,
  McpClientStatus,
  McpClientView,
  McpInvokeResult,
} from './types';

const McpHubProfilesPanel = lazy(() => import('./McpHubProfilesPanel'));

const { Text, Paragraph } = Typography;

/** 后端 pageSize 默认 20、上限 100：显式送参数，避免超一页静默截断。 */
const DEFAULT_PAGE_SIZE = 20;

type ListState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; items: McpClientView[]; total: number };

const STATUS_TAG: Record<McpClientStatus, { color: string; key: string }> = {
  disconnected: { color: 'default', key: 'mcpServers.statusDisconnected' },
  connecting: { color: 'blue', key: 'mcpServers.statusConnecting' },
  connected: { color: 'green', key: 'mcpServers.statusConnected' },
  error: { color: 'red', key: 'mcpServers.statusError' },
};

// ───────────────────────── 表单弹窗 ─────────────────────────

interface FormValues {
  name: string;
  url: string;
  bearerToken?: string;
  enabled: boolean;
  allowPrivateNetwork: boolean;
}

interface ServerFormModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  target: McpClientView | null;
  onClose: () => void;
  onSaved: () => void;
}

function ServerFormModal({
  open,
  mode,
  target,
  onClose,
  onSaved,
}: ServerFormModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (mode === 'edit' && target) {
      form.setFieldsValue({
        name: target.name,
        url: target.url,
        bearerToken: '',
        enabled: target.enabled,
        allowPrivateNetwork: target.allowPrivateNetwork,
      });
    } else {
      form.resetFields();
      form.setFieldsValue({ enabled: true, allowPrivateNetwork: false });
    }
  }, [open, mode, target, form]);

  const handleSubmit = async () => {
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    const body = {
      name: values.name.trim(),
      url: values.url.trim(),
      enabled: values.enabled,
      allowPrivateNetwork: values.allowPrivateNetwork,
      ...(values.bearerToken && values.bearerToken.trim() !== '***'
        ? { bearerToken: values.bearerToken.trim() }
        : {}),
    };

    setSubmitting(true);
    try {
      if (mode === 'create') {
        await mcpServersApi.create(body);
        message.success(t('mcpServers.createSuccess'));
      } else if (target) {
        await mcpServersApi.update(target.id, body);
        message.success(t('mcpServers.updateSuccess'));
      }
      onSaved();
      onClose();
    } catch (err: unknown) {
      showApiError(err, t('mcpServers.saveFail'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={t(mode === 'create' ? 'mcpServers.createTitle' : 'mcpServers.editTitle')}
      open={open}
      onOk={handleSubmit}
      onCancel={onClose}
      confirmLoading={submitting}
      okText={t('mcpServers.save')}
      cancelText={t('common.cancel')}
      destroyOnHidden
      width={560}
    >
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item
          name="name"
          label={t('mcpServers.fieldName')}
          rules={[
            { required: true, message: t('mcpServers.fieldRequired') },
            { max: 100, message: t('mcpServers.fieldTooLong') },
          ]}
        >
          <Input placeholder={t('mcpServers.namePlaceholder')} />
        </Form.Item>
        <Form.Item
          name="url"
          label={t('mcpServers.fieldUrl')}
          rules={[
            { required: true, message: t('mcpServers.fieldRequired') },
            { max: 500, message: t('mcpServers.fieldTooLong') },
            { pattern: /^https?:\/\//, message: t('mcpServers.urlProtocolHint') },
          ]}
        >
          <Input placeholder="https://example.com/mcp" />
        </Form.Item>
        <Form.Item
          name="bearerToken"
          label={t('mcpServers.fieldToken')}
          extra={mode === 'edit' ? t('mcpServers.tokenKeepHint') : undefined}
        >
          <Input.Password
            autoComplete="new-password"
            placeholder={mode === 'edit' ? t('mcpServers.tokenPlaceholderEdit') : t('mcpServers.tokenPlaceholderCreate')}
          />
        </Form.Item>
        <Space orientation="vertical" size={8} style={{ width: '100%' }}>
          <Form.Item name="enabled" label={t('mcpServers.fieldEnabled')} valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="allowPrivateNetwork" label={t('mcpServers.fieldAllowPrivate')} valuePropName="checked">
            <Switch />
          </Form.Item>
          <Alert type="warning" showIcon title={t('mcpServers.privateRiskTitle')} description={t('mcpServers.privateRiskDesc')} />
        </Space>
      </Form>
    </Modal>
  );
}

// ───────────────────────── 工具明细抽屉 ─────────────────────────

interface ToolsDrawerProps {
  target: McpClientView | null;
  isEn: boolean;
  onClose: () => void;
  onOpenPlayground: (server: McpClientView, tool: McpCachedTool) => void;
}

interface SchemaProperty {
  type?: string;
  description?: string;
}

function schemaProps(
  schema: Record<string, unknown>,
): { name: string; prop: SchemaProperty; required: boolean }[] {
  const properties = (schema.properties ?? {}) as Record<
    string,
    SchemaProperty
  >;
  const required = Array.isArray(schema.required)
    ? (schema.required as string[])
    : [];
  return Object.entries(properties).map(([name, prop]) => ({
    name,
    prop: prop ?? {},
    required: required.includes(name),
  }));
}

function ToolsDrawer({
  target,
  isEn,
  onClose,
  onOpenPlayground,
}: ToolsDrawerProps) {
  const { t } = useTranslation();
  const tools = target?.toolsCache ?? [];

  return (
    <Drawer
      title={target ? t('mcpServers.toolsTitle', { name: target.name }) : ''}
      open={target != null}
      onClose={onClose}
      size={520}
    >
      {tools.length === 0 ? (
        <Empty description={t('mcpServers.toolsEmpty')} />
      ) : (
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          {tools.map((tool) => (
            <div key={tool.name} className="acf-mcp-tool-card">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <Space size={6} wrap>
                  <Text strong code>{tool.name}</Text>
                  {tool.readOnlyHint && (
                    <Tag color="cyan" icon={<EyeOutlined />} style={{ marginInlineEnd: 0 }}>readOnly</Tag>
                  )}
                </Space>
                {target && (
                  <Button
                    size="small"
                    type="primary"
                    ghost
                    icon={<ExperimentOutlined />}
                    data-testid={`mcp-tools-drawer-playground-btn-${tool.name}`}
                    onClick={() => {
                      onClose();
                      onOpenPlayground(target, tool);
                    }}
                  >
                    {isEn ? 'Tool Playground' : '工具调试'}
                  </Button>
                )}
              </div>
              <Paragraph type="secondary" style={{ margin: '4px 0 8px' }}>
                {tool.description || '—'}
              </Paragraph>
              <SchemaTable tool={tool} />
            </div>
          ))}
        </Space>
      )}
    </Drawer>
  );
}

// ───────────────────────── 展开行工具清单 ─────────────────────────

interface ExpandedServerToolsProps {
  row: McpClientView;
  isEn: boolean;
  onOpenPlayground: (server: McpClientView, tool: McpCachedTool) => void;
}

function ExpandedServerTools({
  row,
  isEn,
  onOpenPlayground,
}: ExpandedServerToolsProps) {
  const { token } = theme.useToken();
  const tools = row.toolsCache ?? [];

  if (tools.length === 0) {
    return (
      <Text type="secondary" style={{ fontSize: 12 }}>
        {isEn
          ? 'No cached tools yet. Test connection to refresh.'
          : '暂无已缓存工具，请先点击测试连接刷新。'}
      </Text>
    );
  }

  return (
      <Space orientation="vertical" size={8} style={{ width: '100%', paddingBlock: 4 }} data-testid={`mcp-expanded-tools-${row.id}`}>
        {tools.map((tool) => {
          const paramCount = schemaProps(tool.inputSchema ?? {}).length;
          return (
            <div
              key={tool.name}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
                padding: '8px 12px',
                borderRadius: token.borderRadiusLG,
                backgroundColor: token.colorFillQuaternary,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <Space orientation="vertical" size={2} style={{ flex: 1, minWidth: 220 }}>
                <Space size={6} wrap>
                  <Text code strong>{tool.name}</Text>
                  <Tag style={{ marginInlineEnd: 0 }}>
                    {isEn ? `${paramCount} param(s)` : `${paramCount} 个参数`}
                  </Tag>
                  {tool.readOnlyHint && (
                    <Tag color="cyan" icon={<EyeOutlined />} style={{ marginInlineEnd: 0 }}>readOnly</Tag>
                  )}
                </Space>
                {tool.description && (
                  <Text type="secondary" style={{ fontSize: 12 }}>{tool.description}</Text>
                )}
              </Space>
              <Button
                size="small"
                type="primary"
                ghost
                icon={<ExperimentOutlined />}
                data-testid={`mcp-expanded-playground-btn-${row.id}-${tool.name}`}
                onClick={() => onOpenPlayground(row, tool)}
              >
                {isEn ? 'Tool Playground' : '工具调试'}
              </Button>
            </div>
          );
        })}
      </Space>
  );
}

function SchemaTable({ tool }: { tool: McpCachedTool }) {
  const { t } = useTranslation();
  const props = schemaProps(tool.inputSchema ?? {});
  if (props.length === 0) {
    return <Text type="secondary">{t('mcpServers.schemaNoProps')}</Text>;
  }
  return (
    <Table
      size="small"
      pagination={false}
      rowKey="name"
      dataSource={props}
      columns={[
        { title: t('mcpServers.colPropName'), dataIndex: 'name' },
        {
          title: t('mcpServers.colPropType'),
          dataIndex: ['prop', 'type'],
          render: (type?: string) => type ?? '—',
        },
        {
          title: t('mcpServers.colPropRequired'),
          dataIndex: 'required',
          render: (required: boolean) =>
            required ? <CheckOutlined /> : <Text type="secondary">—</Text>,
        },
        {
          title: t('mcpServers.colPropDesc'),
          dataIndex: ['prop', 'description'],
          render: (desc?: string) => desc ?? '—',
        },
      ]}
    />
  );
}

// ───────────────────────── 手动试调弹窗 ─────────────────────────

interface InvokeModalProps {
  target: McpClientView | null;
  onClose: () => void;
  onRefreshed: () => void;
}

function InvokeModal({ target, onClose, onRefreshed }: InvokeModalProps) {
  const { t } = useTranslation();
  const [toolName, setToolName] = useState<string | undefined>(undefined);
  const [argsText, setArgsText] = useState('{}');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<McpInvokeResult | null>(null);

  const tools = target?.toolsCache ?? [];

  useEffect(() => {
    if (!target) return;
    setToolName(tools[0]?.name);
    setArgsText('{}');
    setResult(null);
  }, [target]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleInvoke = async () => {
    if (!target || !toolName) return;
    let args: Record<string, unknown> | undefined;
    if (argsText.trim()) {
      try {
        const parsed = JSON.parse(argsText);
        if (
          parsed === null ||
          typeof parsed !== 'object' ||
          Array.isArray(parsed)
        ) {
          message.error(t('mcpServers.argsObjectHint'));
          return;
        }
        args = parsed as Record<string, unknown>;
      } catch {
        message.error(t('mcpServers.argsJsonInvalid'));
        return;
      }
    }

    setSubmitting(true);
    setResult(null);
    try {
      const res = await mcpServersApi.invoke(target.id, { toolName, args });
      setResult(res);
      onRefreshed();
    } catch (err: unknown) {
      showApiError(err, t('mcpServers.invokeFail'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={t('mcpServers.invokeTitle', { name: target?.name ?? '' })}
      open={target != null}
      onCancel={onClose}
      onOk={handleInvoke}
      okText={t('mcpServers.invokeRun')}
      cancelText={t('common.cancel')}
      confirmLoading={submitting}
      destroyOnHidden
      width={560}
    >
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        <Select
          style={{ width: '100%' }}
          value={toolName}
          onChange={setToolName}
          placeholder={t('mcpServers.toolSelectPlaceholder')}
          options={tools.map((tool) => ({
            value: tool.name,
            label: tool.name,
          }))}
        />
        <Input.TextArea
          rows={6}
          value={argsText}
          onChange={(e) => setArgsText(e.target.value)}
          placeholder='{"key": "value"}'
        />
        {result && (
          <div className="acf-mcp-invoke-result">
            <Space size={8}>
              <Tag color={result.isError ? 'red' : 'green'}>
                {t(
                  result.isError
                    ? 'mcpServers.invokeIsError'
                    : 'mcpServers.invokeOk',
                )}
              </Tag>
              {result.truncated && <Tag>{t('mcpServers.invokeTruncated')}</Tag>}
            </Space>
            <pre style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>
              {result.content}
            </pre>
          </div>
        )}
      </Space>
    </Modal>
  );
}

// ───────────────────────── 主页面辅助 ─────────────────────────

type McpClientRow = McpClientView & {
  oauthConfigJson?: McpOAuthConfigSummary | null;
};

interface PlaygroundState {
  target: McpPlaygroundTarget;
  tool: McpCachedToolItem | null;
  tools: McpCachedToolItem[];
  trustReadOnlyAnnotations?: boolean;
}

function shouldShowOAuthControls(row: McpClientRow): boolean {
  return Boolean(row.authRequired) || hasOAuthEndpointConfig(row.oauthConfigJson);
}

function toCachedToolItem(item: McpCachedTool): McpCachedToolItem {
  return {
    name: item.name,
    description: item.description,
    inputSchema: item.inputSchema,
    readOnlyHint: item.readOnlyHint,
    destructiveHint: item.destructiveHint,
    openWorldHint: item.openWorldHint,
    idempotentHint: item.idempotentHint,
    annotations: item.annotations ?? null,
  };
}

function buildPlaygroundState(
  row: McpClientView,
  specificTool?: McpCachedTool,
): PlaygroundState {
  const cachedTools = (row.toolsCache ?? []).map(toCachedToolItem);
  const chosenTool = specificTool ? toCachedToolItem(specificTool) : (cachedTools[0] ?? null);
  return {
    target: {
      serverId: row.id,
      serverName: row.name,
      name: chosenTool?.name ?? '',
      description: chosenTool?.description ?? null,
      inputSchema: chosenTool?.inputSchema ?? null,
      readOnlyHint: chosenTool?.readOnlyHint,
      destructiveHint: chosenTool?.destructiveHint,
      openWorldHint: chosenTool?.openWorldHint,
      idempotentHint: chosenTool?.idempotentHint,
      annotations: chosenTool?.annotations ?? null,
      trustReadOnlyAnnotations: row.trustReadOnlyAnnotations,
      serverUrl: row.url,
      serverEnabled: row.enabled,
    },
    tool: chosenTool,
    tools: cachedTools,
    trustReadOnlyAnnotations: row.trustReadOnlyAnnotations,
  };
}

interface ServerColumnsArgs {
  t: TFunction;
  isEn: boolean;
  connectingId: string | null;
  deletingId: string | null;
  onToggleEnabled: (row: McpClientView, enabled: boolean) => void;
  onOpenPlayground: (row: McpClientView) => void;
  onConnect: (row: McpClientView) => void;
  onOpenTools: (row: McpClientView) => void;
  onOpenInvoke: (row: McpClientView) => void;
  onOpenEdit: (row: McpClientView) => void;
  onDelete: (row: McpClientView) => void;
  onReload: () => void;
}

function buildServerColumns(args: ServerColumnsArgs) {
  const { t, isEn, connectingId, deletingId } = args;
  return [
    {
      title: t('mcpServers.colName'),
      dataIndex: 'name',
      key: 'name',
      render: (_: unknown, row: McpClientRow) => (
        <Space orientation="vertical" size={0}>
          <Text strong>{row.name}</Text>
          <Text type="secondary" code>{row.url}</Text>
        </Space>
      ),
    },
    {
      title: t('mcpServers.colEnabled'),
      dataIndex: 'enabled',
      key: 'enabled',
      render: (enabled: boolean, row: McpClientRow) => (
        <Switch
          checked={enabled}
          loading={deletingId === row.id}
          onChange={(val) => args.onToggleEnabled(row, val)}
        />
      ),
    },
    {
      title: t('mcpServers.colStatus'),
      key: 'status',
      render: (_: unknown, row: McpClientRow) => {
        const tag = STATUS_TAG[row.status];
        const tagColor = tag?.color ?? 'default';
        const tagLabel = tag
          ? t(tag.key)
          : typeof row.status === 'string' && row.status.trim()
            ? row.status
            : '—';
        return (
          <Space size={[4, 4]} wrap>
            <Tag color={tagColor}>{tagLabel}</Tag>
            {row.lastError && (
              <Tooltip title={row.lastError}>
                <Tag color="red">{t('mcpServers.lastErrorTag')}</Tag>
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    { title: t('mcpServers.colToolCount'), dataIndex: 'toolCount', key: 'toolCount' },
    {
      title: t('mcpServers.colLastConnected'),
      dataIndex: 'lastConnectedAt',
      key: 'lastConnectedAt',
      render: (value: string | null) =>
        value ? formatDateTime(value) : <Text type="secondary">—</Text>,
    },
    {
      title: t('mcpServers.colToken'),
      key: 'hasToken',
      render: (_: unknown, row: McpClientRow) => {
        if (row.hasToken) {
          return <Tag icon={<CheckOutlined />}>{t('mcpServers.hasToken')}</Tag>;
        }
        if (shouldShowOAuthControls(row)) {
          return <Tag color="blue">OAuth 2.1</Tag>;
        }
        return <Text type="secondary">—</Text>;
      },
    },
    {
      title: t('mcpServers.colActions'),
      key: 'actions',
      render: (_: unknown, row: McpClientRow) => (
        <Space size={4} wrap>
          {shouldShowOAuthControls(row) && (
            <McpOAuthActionButton
              serverId={row.id}
              serverName={row.name}
              authRequired={row.authRequired}
              oauthConfigJson={row.oauthConfigJson}
              onChanged={args.onReload}
            />
          )}
          <Tooltip
            title={
              isEn
                ? 'Open interactive JSON Schema form & live tool tester'
                : '打开 JSON Schema 参数表单与实时工具调试台'
            }
          >
            <Button
              size="small"
              type="link"
              icon={<ExperimentOutlined />}
              data-testid={`mcp-server-playground-btn-${row.id}`}
              onClick={() => args.onOpenPlayground(row)}
            >
              {isEn ? 'Tool Playground' : '工具调试'}
            </Button>
          </Tooltip>
          <Tooltip title={t('mcpServers.actionConnect')}>
            <Button size="small" type="text" icon={<ReloadOutlined />} loading={connectingId === row.id} onClick={() => args.onConnect(row)} />
          </Tooltip>
          <Tooltip title={t('mcpServers.actionTools')}>
            <Button size="small" type="text" icon={<UnorderedListOutlined />} onClick={() => args.onOpenTools(row)} />
          </Tooltip>
          <Tooltip title={t('mcpServers.actionInvoke')}>
            <Button size="small" type="text" icon={<PlayCircleOutlined />} onClick={() => args.onOpenInvoke(row)} />
          </Tooltip>
          <Tooltip title={t('mcpServers.actionEdit')}>
            <Button size="small" type="text" icon={<EditOutlined />} onClick={() => args.onOpenEdit(row)} />
          </Tooltip>
          <Button size="small" type="text" danger icon={<DeleteOutlined />} loading={deletingId === row.id}
            onClick={(event) => {
              void dangerPopconfirm({ title: t('mcpServers.deleteConfirm'), okText: t('common.confirm'), cancelText: t('common.cancel'), event })
                .then((confirmed) => confirmed && args.onDelete(row));
            }}
          />
        </Space>
      ),
    },
  ];
}

// ───────────────────────── 主页面 ─────────────────────────

export function McpServersPage() {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const isAdmin = isAdminUser(useAuthStore((s) => s.user));
  const [activeTab, setActiveTab] = useState<'servers' | 'health' | 'hub'>('servers');
  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<'create' | 'edit'>('create');
  const [formTarget, setFormTarget] = useState<McpClientView | null>(null);

  const [toolsTarget, setToolsTarget] = useState<McpClientView | null>(null);
  const [invokeTarget, setInvokeTarget] = useState<McpClientView | null>(null);
  const [playgroundState, setPlaygroundState] = useState<PlaygroundState | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const openPlayground = useCallback((row: McpClientView, specificTool?: McpCachedTool) => {
    setPlaygroundState(buildPlaygroundState(row, specificTool));
  }, []);

  const reload = useCallback(() => setReloadToken((v) => v + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setList({ status: 'loading' });
    mcpServersApi
      .list({ page, pageSize }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setList({ status: 'ready', items: res.items, total: res.total });
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setList({ status: 'error', message: getErrMsg(err) });
        }
      });
    return () => controller.abort();
  }, [page, pageSize, reloadToken]);

  const openCreate = () => {
    setFormMode('create');
    setFormTarget(null);
    setFormOpen(true);
  };

  const openEdit = (row: McpClientView) => {
    setFormMode('edit');
    setFormTarget(row);
    setFormOpen(true);
  };

  const handleToggleEnabled = async (row: McpClientView, enabled: boolean) => {
    try {
      await mcpServersApi.update(row.id, { enabled });
      message.success(t('mcpServers.enabledUpdated'));
      reload();
    } catch (err: unknown) {
      showApiError(err, t('mcpServers.enabledUpdateFail'));
    }
  };

  const handleConnect = async (row: McpClientView) => {
    setConnectingId(row.id);
    try {
      const res = await mcpServersApi.connect(row.id);
      if (res.ok) {
        message.success(t('mcpServers.connectSuccess', { count: res.toolCount }));
      } else {
        showApiError(new Error(res.lastError ?? t('mcpServers.connectFail')), t('mcpServers.connectFail'));
      }
      reload();
    } catch (err: unknown) {
      showApiError(err, t('mcpServers.connectFail'));
      reload();
    } finally {
      setConnectingId(null);
    }
  };

  const handleDelete = async (row: McpClientView) => {
    setDeletingId(row.id);
    try {
      await mcpServersApi.remove(row.id);
      message.success(t('mcpServers.deleteSuccess'));
      reload();
    } catch (err: unknown) {
      showApiError(err, t('mcpServers.deleteFail'));
    } finally {
      setDeletingId(null);
    }
  };

  const columns = useMemo(
    () =>
      buildServerColumns({
        t,
        isEn,
        connectingId,
        deletingId,
        onToggleEnabled: handleToggleEnabled,
        onOpenPlayground: openPlayground,
        onConnect: handleConnect,
        onOpenTools: setToolsTarget,
        onOpenInvoke: setInvokeTarget,
        onOpenEdit: openEdit,
        onDelete: handleDelete,
        onReload: reload,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, isEn, connectingId, deletingId, openPlayground, reload],
  );

  return (
    <PageCanvas testId="mcp-servers">
      <PageHeader
        title={t('mcpServers.title')}
        description={t('mcpServers.subtitle')}
        extra={
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            {t('mcpServers.create')}
          </Button>
        }
      />

      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as 'servers' | 'health' | 'hub')}
        destroyOnHidden
        items={[
          {
            key: 'servers',
            label: isEn ? 'MCP Servers' : '服务器列表',
            children: (
              <>
                {list.status === 'loading' && <LoadingState />}
                {list.status === 'error' && (
                  <Alert
                    type="error"
                    title={t('mcpServers.loadFail')}
                    description={list.message}
                  />
                )}
                {list.status === 'ready' && (
                  <Table
                    rowKey="id"
                    size="middle"
                    scroll={{ x: 'max-content' }}
                    dataSource={list.items}
                    columns={columns}
                    expandable={{
                      rowExpandable: (row) => (row.toolsCache?.length ?? 0) > 0,
                      expandedRowRender: (row) => (
                        <ExpandedServerTools
                          row={row}
                          isEn={isEn}
                          onOpenPlayground={openPlayground}
                        />
                      ),
                    }}
                    pagination={{
                      current: page,
                      pageSize,
                      total: list.total,
                      showSizeChanger: true,
                      onChange: (p, ps) => {
                        setPage(p);
                        setPageSize(ps);
                      },
                    }}
                  />
                )}
              </>
            ),
          },
          {
            key: 'health',
            label: isEn ? 'Health & Tools' : '健康探活与工具目录',
            children:
              activeTab === 'health' ? (
                <McpHealthAndToolsPanel
                  servers={list.status === 'ready' ? list.items : undefined}
                  onProbed={reload}
                />
              ) : null,
          },
          {
            key: 'hub',
            label: isEn ? 'Virtual Hub Profiles' : '虚拟 Hub 配置',
            children:
              activeTab === 'hub' ? (
                <Suspense fallback={<PageSkeleton />}>
                  <McpHubProfilesPanel canManage={isAdmin} />
                </Suspense>
              ) : null,
          },
        ]}
      />

      <ServerFormModal
        open={formOpen}
        mode={formMode}
        target={formTarget}
        onClose={() => setFormOpen(false)}
        onSaved={reload}
      />
      <ToolsDrawer
        target={toolsTarget}
        isEn={isEn}
        onClose={() => setToolsTarget(null)}
        onOpenPlayground={openPlayground}
      />
      <InvokeModal
        target={invokeTarget}
        onClose={() => setInvokeTarget(null)}
        onRefreshed={reload}
      />
      <McpToolPlaygroundDrawer
        target={playgroundState?.target ?? null}
        tool={playgroundState?.tool ?? null}
        tools={playgroundState?.tools}
        trustReadOnlyAnnotations={playgroundState?.trustReadOnlyAnnotations}
        onClose={() => setPlaygroundState(null)}
      />

      <div className="acf-mcp-page-meta">
        <CloudServerOutlined />{' '}
        <Text type="secondary">{t('mcpServers.metaHint')}</Text>
      </div>
    </PageCanvas>
  );
}

/**
 * Wave 51 统一多层策略溯源诊断抽屉（"为何被拦截？/ Policy Explain"）。
 *
 * 对接只读零副作用后端接口：
 *  - `GET  /api/governance/policy-explain/layers` —— 7 层治理防线优先级目录与服务装配状态
 *  - `POST /api/governance/policy-explain`        —— 贯穿 7 层模拟裁决、定位决定层与管理后台修复跳转
 */
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Alert, Badge, Button, Collapse, Drawer, Empty, Input, Segmented, Space, Spin, Tag, Typography,
} from 'antd';
import {
  ArrowRightOutlined, CheckCircleOutlined, CloseCircleOutlined,
  ExclamationCircleOutlined, ExperimentOutlined, LinkOutlined,
  MinusCircleOutlined, QuestionCircleOutlined, ReloadOutlined,
  SafetyCertificateOutlined, SearchOutlined, ToolOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useNavigate, type NavigateFunction } from 'react-router-dom';
import {
  explainPolicy, listPolicyLayers,
  type PolicyDecidingLayer, type PolicyExplainRequest, type PolicyExplainResponse,
  type PolicyExplainVerdict, type PolicyFileAccessMode, type PolicyFixItHint,
  type PolicyGuardrailDirection, type PolicyLayerCatalogResponse,
  type PolicyLayerTraceItem, type PolicyLayerTraceVerdict,
} from '../../api/policyExplain';
import { useIsMobile } from '../../hooks/useIsMobile';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';

const { Text, Paragraph } = Typography;
type BiFn = (zh: string, en: string) => string;

interface DiagnosticPreset { key: string; zh: string; en: string; values: Partial<PolicyExplainRequest>; }

const PRESETS: ReadonlyArray<DiagnosticPreset> = [
  { key: 'rm-root', zh: '破坏性命令 (rm -rf /)', en: 'Destructive Cmd (rm -rf /)', values: { toolName: 'execute_command', command: 'rm -rf /', filePath: '', targetHost: '', sampleOutputText: '' } },
  { key: 'sensitive-path', zh: '敏感路径写入 (/etc/passwd)', en: 'Sensitive Path (/etc/passwd)', values: { toolName: 'write_file', filePath: '/etc/passwd', fileAccessMode: 'write', command: '', targetHost: '', sampleOutputText: '' } },
  { key: 'egress-host', zh: '外网/元数据访问', en: 'Egress / Metadata Host', values: { toolName: 'http_request', targetHost: '169.254.169.254', command: '', filePath: '', sampleOutputText: '' } },
];

const VERDICT_META: Record<PolicyExplainVerdict, { bg: string; border: string; text: string; tagColor: string; label: string }> = {
  allow: { bg: 'var(--acf-color-success-bg)', border: 'var(--acf-color-success-border)', text: 'var(--acf-color-success-text)', tagColor: 'success', label: 'ALLOW' },
  require_approval: { bg: 'var(--acf-color-warning-bg)', border: 'var(--acf-color-warning-border)', text: 'var(--acf-color-warning-text)', tagColor: 'warning', label: 'REQUIRE_APPROVAL' },
  deny: { bg: 'var(--acf-color-danger-bg)', border: 'var(--acf-color-danger-border)', text: 'var(--acf-color-danger-text)', tagColor: 'error', label: 'DENY' },
};

const TRACE_TAG: Record<PolicyLayerTraceVerdict, { color: string; label: string }> = {
  allow: { color: 'success', label: 'ALLOW' },
  require_approval: { color: 'warning', label: 'REQUIRE_APPROVAL' },
  deny: { color: 'error', label: 'DENY' },
  skipped: { color: 'default', label: 'SKIPPED' },
  unavailable: { color: 'default', label: 'UNAVAILABLE' },
};

const PANEL: CSSProperties = { borderRadius: 'var(--acf-radius-md)', border: '1px solid var(--acf-color-border)', background: 'var(--acf-color-surface)', padding: '12px 14px' };
const LABEL: CSSProperties = { display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--acf-color-text-secondary)', marginBottom: 4 };
const MONO: CSSProperties = { fontFamily: 'var(--acf-font-family-mono)' };
const TAG_TIGHT: CSSProperties = { marginInlineEnd: 0 };

export interface PolicyExplainDrawerProps {
  open: boolean;
  onClose: () => void;
  initialValues?: Partial<PolicyExplainRequest> | null;
}

function verdictIcon(verdict: PolicyLayerTraceVerdict, size = 16): ReactNode {
  if (verdict === 'allow') return <CheckCircleOutlined style={{ fontSize: size, color: 'var(--acf-color-success)' }} />;
  if (verdict === 'require_approval') return <ExclamationCircleOutlined style={{ fontSize: size, color: 'var(--acf-color-warning)' }} />;
  if (verdict === 'deny') return <CloseCircleOutlined style={{ fontSize: size, color: 'var(--acf-color-danger)' }} />;
  if (verdict === 'unavailable') return <QuestionCircleOutlined style={{ fontSize: size, color: 'var(--acf-color-text-tertiary)' }} />;
  return <MinusCircleOutlined style={{ fontSize: size, color: 'var(--acf-color-text-tertiary)' }} />;
}

function decidingLayerText(layer: PolicyDecidingLayer, trace: PolicyLayerTraceItem[], bi: BiFn): string {
  if (layer === 'default_allow') return bi('默认放行 (default_allow)', 'Default Allow (default_allow)');
  const hit = trace.find((i) => i.layerKey === layer);
  return hit ? `L${hit.precedence} · ${hit.layerName} (${layer})` : layer;
}

// ── Verdict Banner & Fix-It Hints ────────────────────────────────────────────

function VerdictBanner({ result, bi }: { result: PolicyExplainResponse; bi: BiFn }) {
  const m = VERDICT_META[result.effectiveVerdict];
  const ctx = result.resolvedContext;
  return (
    <div data-testid="policy-explain-verdict-banner" style={{ borderRadius: 'var(--acf-radius-md)', border: `1px solid ${m.border}`, background: m.bg, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <Space size={8} align="center">
          {verdictIcon(result.effectiveVerdict, 20)}
          <Text strong style={{ ...MONO, fontSize: 16, letterSpacing: '0.03em', color: m.text }}>{m.label}</Text>
          <Tag color={m.tagColor} data-testid="policy-explain-deciding-layer" style={{ ...TAG_TIGHT, fontWeight: 600 }}>
            {bi('决定层', 'Deciding')}: {decidingLayerText(result.decidingLayer, result.trace, bi)}
          </Tag>
        </Space>
        <Text style={{ fontSize: 11, color: m.text, opacity: 0.85 }}>{formatDateTime(result.evaluatedAt)}</Text>
      </div>
      <Text style={{ color: m.text, fontSize: 13, lineHeight: 1.55 }}>{result.summary}</Text>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        <Tag style={TAG_TIGHT}>{bi('会话类型', 'Session')}: {ctx.sessionKind}</Tag>
        {ctx.effectiveToolName && <Tag style={{ ...TAG_TIGHT, ...MONO }}>tool={ctx.effectiveToolName}{ctx.toolTier ? ` (${ctx.toolTier})` : ''}</Tag>}
        {ctx.targetHost && <Tag style={{ ...TAG_TIGHT, ...MONO }}>host={ctx.targetHost}</Tag>}
        {ctx.executorId && <Tag style={{ ...TAG_TIGHT, ...MONO }}>executor={ctx.executorId}</Tag>}
      </div>
    </div>
  );
}

function FixItHintsSection({ hints, bi, onNavigateRoute }: { hints: PolicyFixItHint[]; bi: BiFn; onNavigateRoute: (route: string) => void }) {
  if (hints.length === 0) return null;
  return (
    <div style={{ ...PANEL, display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="policy-explain-fix-hints">
      <Space size={6}><ToolOutlined style={{ color: 'var(--acf-color-primary)' }} /><Text strong style={{ fontSize: 13 }}>{bi('一键修复指引（直达责任治理页）', 'Actionable Fix-It Hints')}</Text></Space>
      {hints.map((hint, idx) => (
        <div key={`${hint.route}-${hint.layerKey ?? idx}`} style={{ borderRadius: 'var(--acf-radius-sm)', border: '1px solid var(--acf-color-border)', background: 'var(--acf-color-surface-raised)', padding: '10px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <Space size={6} wrap><Text strong style={{ fontSize: 13 }}>{hint.label}</Text><Text code style={{ fontSize: 11 }}>{hint.route}</Text></Space>
            <Text type="secondary" style={{ display: 'block', fontSize: 12, marginTop: 2 }}>{hint.detail}</Text>
          </div>
          <Button size="small" type="primary" ghost icon={<ArrowRightOutlined />} data-testid={`policy-fix-hint-btn-${idx}`} onClick={() => onNavigateRoute(hint.route)}>{bi('前往处理', 'Open Page')}</Button>
        </div>
      ))}
    </div>
  );
}

// ── Ordered 7-Layer Provenance Stepper / Timeline ────────────────────────────

function LayerProvenanceTimeline({ trace, bi, onNavigateRoute }: { trace: PolicyLayerTraceItem[]; bi: BiFn; onNavigateRoute: (route: string) => void }) {
  const ordered = useMemo(() => [...trace].sort((a, b) => a.precedence - b.precedence), [trace]);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="policy-explain-trace-timeline">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text strong style={{ fontSize: 13 }}>{bi('7 层运行时治理链路溯源（优先级 1 → 7）', '7-Layer Provenance Timeline (Precedence 1 → 7)')}</Text>
        <Text type="secondary" style={{ fontSize: 11 }}>{bi('按运行时严格顺序逐层求值', 'Evaluated strictly in runtime precedence order')}</Text>
      </div>
      {ordered.map((item, idx) => {
        const tm = TRACE_TAG[item.verdict];
        const hasEvidence = item.evidence && Object.keys(item.evidence).length > 0;
        const border = item.decided
          ? item.verdict === 'deny' ? 'var(--acf-color-danger-border)' : item.verdict === 'require_approval' ? 'var(--acf-color-warning-border)' : 'var(--acf-color-success-border)'
          : 'var(--acf-color-border)';
        return (
          <div key={item.layerKey} data-testid={`policy-trace-layer-${item.layerKey}`} style={{ display: 'flex', gap: 10, alignItems: 'stretch' }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 22, flexShrink: 0 }}>
              <div style={{ marginTop: 10 }}>{verdictIcon(item.verdict, 16)}</div>
              {idx < ordered.length - 1 && <div style={{ width: 2, flex: 1, minHeight: 16, background: 'var(--acf-color-border)', marginTop: 4 }} />}
            </div>
            <div style={{ flex: 1, minWidth: 0, borderRadius: 'var(--acf-radius-md)', border: `${item.decided ? 2 : 1}px solid ${border}`, background: item.decided ? 'var(--acf-color-surface-raised)' : 'var(--acf-color-surface)', padding: '10px 12px' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <Space size={6} wrap>
                  <Badge count={`L${item.precedence}`} color={item.decided ? 'var(--acf-color-primary)' : 'var(--acf-color-text-tertiary)'} />
                  <Text strong style={{ fontSize: 13 }}>{item.layerName}</Text>
                  <Text code style={{ fontSize: 11 }}>{item.layerKey}</Text>
                  {item.decided && <Tag color="blue" style={{ ...TAG_TIGHT, fontWeight: 600 }}>{bi('最终决定层', 'Deciding Layer')}</Tag>}
                </Space>
                <Tag color={tm.color} style={{ ...TAG_TIGHT, ...MONO }}>{tm.label}</Tag>
              </div>
              <Text style={{ display: 'block', marginTop: 6, fontSize: 12, color: 'var(--acf-color-text)' }}>{item.reason}</Text>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 6 }}>
                <Space size={6} wrap>
                  {item.matchedRule && <Tag style={{ ...TAG_TIGHT, ...MONO }}>rule: {item.matchedRule}</Tag>}
                  {!item.applicable && <Text type="secondary" style={{ fontSize: 11 }}>{bi('本层对当前输入未触发', 'Not applicable to current input')}</Text>}
                </Space>
                {item.fixItRoute && <Button size="small" type="link" icon={<LinkOutlined />} style={{ paddingInline: 4, height: 'auto', fontSize: 12 }} onClick={() => onNavigateRoute(item.fixItRoute!)}>{item.fixItRoute}</Button>}
              </div>
              {hasEvidence && (
                <Collapse
                  ghost
                  size="small"
                  style={{ marginTop: 4 }}
                  items={[{
                    key: 'evidence',
                    label: <Text type="secondary" style={{ fontSize: 11 }}>{bi('查看脱敏诊断证据', 'Inspect Redacted Evidence')}</Text>,
                    children: (
                      <pre style={{ ...MONO, margin: 0, padding: '8px 10px', borderRadius: 'var(--acf-radius-sm)', background: 'var(--acf-color-bg)', border: '1px solid var(--acf-color-border)', color: 'var(--acf-color-text)', fontSize: 11, overflowX: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                        {JSON.stringify(item.evidence, null, 2)}
                      </pre>
                    ),
                  }]}
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── 7-Layer Catalog Overview ─────────────────────────────────────────────────

function LayerCatalogOverview({ catalog, loading, bi, onNavigateRoute }: {
  catalog: PolicyLayerCatalogResponse | null; loading: boolean; bi: BiFn; onNavigateRoute: (route: string) => void;
}) {
  if (loading && !catalog) return <div style={{ textAlign: 'center', padding: '18px 0' }}><Spin size="small" /></div>;
  if (!catalog || catalog.layers.length === 0) return null;
  return (
    <Collapse
      size="small"
      defaultActiveKey={['layers']}
      items={[{
        key: 'layers',
        label: <Space size={6}><SafetyCertificateOutlined style={{ color: 'var(--acf-color-primary)' }} /><Text strong style={{ fontSize: 12 }}>{bi(`运行时 ${catalog.totalLayers} 层治理防线目录与冲突裁决规则`, `Runtime ${catalog.totalLayers}-Layer Precedence Catalog`)}</Text></Space>,
        children: (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {catalog.layers.map((layer) => (
              <div key={layer.layerKey} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 'var(--acf-radius-sm)', border: '1px solid var(--acf-color-border)', background: 'var(--acf-color-surface)' }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <Space size={6} wrap>
                    <Tag style={TAG_TIGHT}>L{layer.precedence}</Tag>
                    <Text strong style={{ fontSize: 12 }}>{layer.name}</Text>
                    <Badge status={layer.serviceAvailable ? 'success' : 'default'} text={<Text type="secondary" style={{ fontSize: 11 }}>{layer.serviceAvailable ? bi('已就绪', 'Ready') : bi('未装配', 'N/A')}</Text>} />
                  </Space>
                  <Paragraph type="secondary" style={{ margin: '2px 0 0', fontSize: 11 }} ellipsis={{ rows: 2 }}>{layer.overrideBehavior}</Paragraph>
                </div>
                <Button size="small" type="link" onClick={() => onNavigateRoute(layer.adminRoute)}>{layer.adminRoute}</Button>
              </div>
            ))}
          </div>
        ),
      }]}
    />
  );
}

// ── Router Bridge + Main Drawer ──────────────────────────────────────────────

function PolicyExplainRouterBridge({ children }: { children: (navigate: NavigateFunction) => ReactNode }) {
  const navigate = useNavigate();
  return <>{children(navigate)}</>;
}

function PolicyExplainDrawerInner({
  open, onClose, initialValues, navigate,
}: PolicyExplainDrawerProps & { navigate: NavigateFunction | null }) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const bi: BiFn = useCallback((zh, en) => (isEn ? en : zh), [isEn]);
  const isMobile = useIsMobile();

  const [toolName, setToolName] = useState('');
  const [command, setCommand] = useState('');
  const [filePath, setFilePath] = useState('');
  const [fileAccessMode, setFileAccessMode] = useState<PolicyFileAccessMode>('read');
  const [targetHost, setTargetHost] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [executorId, setExecutorId] = useState('');
  const [sampleOutputText, setSampleOutputText] = useState('');
  const [guardrailDirection, setGuardrailDirection] = useState<PolicyGuardrailDirection>('output');
  const [catalog, setCatalog] = useState<PolicyLayerCatalogResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<PolicyExplainResponse | null>(null);

  useEffect(() => {
    if (!open || !initialValues) return;
    if (initialValues.toolName !== undefined) setToolName(initialValues.toolName);
    if (initialValues.command !== undefined) setCommand(initialValues.command);
    if (initialValues.filePath !== undefined) setFilePath(initialValues.filePath);
    if (initialValues.targetHost !== undefined) setTargetHost(initialValues.targetHost);
    if (initialValues.employeeId !== undefined) setEmployeeId(initialValues.employeeId);
    if (initialValues.projectId !== undefined) setProjectId(initialValues.projectId);
    if (initialValues.executorId !== undefined) setExecutorId(initialValues.executorId);
    if (initialValues.sampleOutputText !== undefined) setSampleOutputText(initialValues.sampleOutputText);
  }, [initialValues, open]);

  useEffect(() => {
    if (!open || catalog) return;
    const ctrl = new AbortController();
    setCatalogLoading(true);
    void listPolicyLayers(ctrl.signal)
      .then((res) => { if (!ctrl.signal.aborted) setCatalog(res); })
      .catch((err) => { if (!ctrl.signal.aborted) showApiError(err, bi('加载治理层目录失败', 'Failed to load policy layers catalog')); })
      .finally(() => { if (!ctrl.signal.aborted) setCatalogLoading(false); });
    return () => ctrl.abort();
  }, [bi, catalog, open]);

  const applyPreset = (p: DiagnosticPreset) => {
    setToolName(p.values.toolName ?? '');
    setCommand(p.values.command ?? '');
    setFilePath(p.values.filePath ?? '');
    if (p.values.fileAccessMode) setFileAccessMode(p.values.fileAccessMode);
    setTargetHost(p.values.targetHost ?? '');
    setSampleOutputText(p.values.sampleOutputText ?? '');
  };

  const resetForm = () => {
    setToolName(''); setCommand(''); setFilePath(''); setFileAccessMode('read');
    setTargetHost(''); setEmployeeId(''); setProjectId(''); setExecutorId('');
    setSampleOutputText(''); setGuardrailDirection('output'); setResult(null);
  };

  const handleRunExplain = async () => {
    setRunning(true);
    try {
      const res = await explainPolicy({
        toolName: toolName.trim() || undefined,
        command: command.trim() || undefined,
        filePath: filePath.trim() || undefined,
        fileAccessMode: filePath.trim() ? fileAccessMode : undefined,
        targetHost: targetHost.trim() || undefined,
        employeeId: employeeId.trim() || undefined,
        projectId: projectId.trim() || undefined,
        executorId: executorId.trim() || undefined,
        sampleOutputText: sampleOutputText.trim() || undefined,
        guardrailDirection: sampleOutputText.trim() ? guardrailDirection : undefined,
      });
      setResult(res);
    } catch (err) {
      showApiError(err, bi('多层策略溯源诊断失败', 'Policy explain diagnostic failed'));
    } finally {
      setRunning(false);
    }
  };

  const handleNavigateRoute = useCallback((route: string) => {
    if (!route.startsWith('/')) return;
    onClose();
    if (navigate) navigate(route); else if (typeof window !== 'undefined') window.location.assign(route);
  }, [navigate, onClose]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={isMobile ? '100%' : 760}
      destroyOnHidden={false}
      title={<Space size={8}><SearchOutlined style={{ color: 'var(--acf-color-primary)' }} /><span>{bi('为何被拦截？· 全链路策略溯源诊断', 'Why Was This Blocked? · Policy Explain')}</span></Space>}
      extra={
        <Space size={6}>
          <Button size="small" icon={<ReloadOutlined />} onClick={resetForm}>{bi('清空', 'Reset')}</Button>
          <Button size="small" type="primary" icon={<ExperimentOutlined />} loading={running} data-testid="policy-explain-run-btn" onClick={() => void handleRunExplain()}>{bi('执行溯源诊断', 'Run Explain')}</Button>
        </Space>
      }
      styles={{ body: { paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 14 } }}
    >
      <Alert type="info" showIcon title={bi('100% 只读零副作用预演：不执行命令、不写入审计记录、不消耗持久化审批额度，贯穿 7 层治理防线精准定位决定层。', '100% read-only dry run: executes nothing, writes zero rows, and evaluates all 7 governance layers in strict precedence order.')} />

      <div style={{ ...PANEL, display: 'flex', flexDirection: 'column', gap: 10 }} data-testid="policy-explain-form">
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <Text strong style={{ fontSize: 13 }}>{bi('诊断输入参数（全部可选，可单字段或组合模拟）', 'Diagnostic Inputs (All Optional)')}</Text>
          <Space size={6} wrap>{PRESETS.map((p) => <Button key={p.key} size="small" onClick={() => applyPreset(p)}>{bi(p.zh, p.en)}</Button>)}</Space>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 10 }}>
          <div><span style={LABEL}>{bi('工具名 (toolName)', 'Tool Name (toolName)')}</span><Input placeholder="e.g. trigger_task / execute_command / write_file" value={toolName} onChange={(e) => setToolName(e.target.value)} data-testid="policy-explain-tool-input" /></div>
          <div><span style={LABEL}>{bi('目标主机 / URL (targetHost)', 'Target Host / URL (targetHost)')}</span><Input placeholder="e.g. api.github.com / 169.254.169.254" value={targetHost} onChange={(e) => setTargetHost(e.target.value)} data-testid="policy-explain-host-input" /></div>
          <div><span style={LABEL}>{bi('待检命令 (command)', 'Command (command)')}</span><Input placeholder="e.g. git status / rm -rf /" value={command} onChange={(e) => setCommand(e.target.value)} style={{ ...MONO, fontSize: 12 }} data-testid="policy-explain-command-input" /></div>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <span style={{ ...LABEL, marginBottom: 0 }}>{bi('文件路径 (filePath)', 'File Path (filePath)')}</span>
              <Segmented size="small" value={fileAccessMode} onChange={(v) => setFileAccessMode(v as PolicyFileAccessMode)} options={[{ value: 'read', label: bi('读', 'Read') }, { value: 'write', label: bi('写', 'Write') }]} />
            </div>
            <Input placeholder="e.g. /workspace/app/index.ts or /etc/passwd" value={filePath} onChange={(e) => setFilePath(e.target.value)} style={{ ...MONO, fontSize: 12 }} data-testid="policy-explain-filepath-input" />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr 1fr', gap: 10 }}>
          <div><span style={LABEL}>{bi('数字员工 ID (employeeId)', 'Employee ID (employeeId)')}</span><Input placeholder="UUID" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} style={{ ...MONO, fontSize: 12 }} data-testid="policy-explain-employee-input" /></div>
          <div><span style={LABEL}>{bi('项目 ID (projectId)', 'Project ID (projectId)')}</span><Input placeholder="UUID" value={projectId} onChange={(e) => setProjectId(e.target.value)} style={{ ...MONO, fontSize: 12 }} data-testid="policy-explain-project-input" /></div>
          <div><span style={LABEL}>{bi('执行器 ID (executorId)', 'Executor ID (executorId)')}</span><Input placeholder="e.g. exec-prod-01" value={executorId} onChange={(e) => setExecutorId(e.target.value)} style={{ ...MONO, fontSize: 12 }} data-testid="policy-explain-executor-input" /></div>
        </div>

        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <span style={{ ...LABEL, marginBottom: 0 }}>{bi('样本内容文本 (sampleOutputText · 内容护栏预演)', 'Sample Text (sampleOutputText · Guardrail Dry-Run)')}</span>
            <Segmented size="small" value={guardrailDirection} onChange={(v) => setGuardrailDirection(v as PolicyGuardrailDirection)} options={[{ value: 'output', label: bi('输出方向', 'Output') }, { value: 'input', label: bi('输入方向', 'Input') }]} />
          </div>
          <Input.TextArea rows={2} placeholder={bi('粘贴模型输出或输入样本文本，用于只读内容护栏检查（绝不落库）', 'Paste sample output/input text for read-only content guardrail dry-run')} value={sampleOutputText} onChange={(e) => setSampleOutputText(e.target.value)} data-testid="policy-explain-sample-text-input" />
        </div>
      </div>

      {running ? (
        <div style={{ textAlign: 'center', padding: '28px 0', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
          <Spin /><Text type="secondary" style={{ fontSize: 12 }}>{bi('正在贯穿 7 层治理策略进行只读溯源…', 'Evaluating all 7 governance layers…')}</Text>
        </div>
      ) : result ? (
        <>
          <VerdictBanner result={result} bi={bi} />
          <FixItHintsSection hints={result.fixItHints} bi={bi} onNavigateRoute={handleNavigateRoute} />
          <LayerProvenanceTimeline trace={result.trace} bi={bi} onNavigateRoute={handleNavigateRoute} />
        </>
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={bi('填写任意上下文参数或点击上方快捷场景，再点击「执行溯源诊断」查看 7 层判定轨迹', 'Fill any context fields or choose a quick preset, then click Run Explain to trace all 7 layers')} />
      )}

      <LayerCatalogOverview catalog={catalog} loading={catalogLoading} bi={bi} onNavigateRoute={handleNavigateRoute} />
    </Drawer>
  );
}

export default function PolicyExplainDrawer(props: PolicyExplainDrawerProps) {
  const inRouter = useInRouterContext();
  return inRouter
    ? <PolicyExplainRouterBridge>{(navigate) => <PolicyExplainDrawerInner {...props} navigate={navigate} />}</PolicyExplainRouterBridge>
    : <PolicyExplainDrawerInner {...props} navigate={null} />;
}

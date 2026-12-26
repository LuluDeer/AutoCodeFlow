import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  Alert, Badge, Button, Card, Collapse, Descriptions, Drawer, Empty,
  Input, Progress, Space, Spin, Table, Tabs, Tag, Typography, theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AuditOutlined, CheckCircleFilled, CheckCircleOutlined, CloseCircleFilled,
  CloseCircleOutlined, CodeOutlined, CopyOutlined, ExclamationCircleOutlined,
  FileTextOutlined, FormatPainterOutlined, KeyOutlined, PlayCircleOutlined,
  RocketOutlined, SafetyCertificateOutlined, SearchOutlined, SecurityScanOutlined,
  SettingOutlined, SlidersOutlined, StopOutlined, ToolOutlined,
  WarningFilled, WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { runEmployeePreflight } from '../../api/employeePreflight';
import StateError from '../../components/StateError';
import { useReducedMotion } from '../../components/feedback/useReducedMotion';
import { useIsMobile } from '../../hooks/useIsMobile';
import { selectResolvedTheme, useThemeStore } from '../../theme/store';
import { FONT_STACKS, LOG_PANEL_COLORS, SEMANTIC_TEXT } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { useRaceGuard } from '../../utils/raceGuard';
import { message } from '../../utils/toast';
import '../../i18n';

const { Text, Paragraph } = Typography;

// ─── 契约类型（单源定义，由 src/api/employeePreflight.ts 重导出） ────────────

export type PreflightReadiness = 'ready' | 'warnings' | 'blocked';
export type PreflightToolDecision = 'allow' | 'require_approval' | 'deny';
export type PreflightEnvCheckStatus = 'ok' | 'expiring' | 'expiring_soon' | 'missing' | 'revoked' | 'expired' | 'refresh_failed' | 'disabled';

export interface PreflightIssueItem {
  code: string; dimension?: string; field?: string | null; remediation?: string | null;
  messageZh?: string; messageEn?: string; message?: string;
}
export interface PreflightToolMatrixRow {
  toolName: string; tier?: string; decision: PreflightToolDecision; decidedBy?: string; reason?: string;
}
export interface PreflightEnvCheckRow {
  key?: string; envKey?: string; kind?: string; valueKind?: string;
  status: PreflightEnvCheckStatus; detail?: string; message?: string;
}
export interface PreflightInputValidationError { field: string; label?: string; code?: string; message: string; }
export interface PreflightInputValidation { hasSchema: boolean; valid: boolean; errors?: PreflightInputValidationError[]; }
export interface PreflightSandboxPreview {
  available?: boolean; mode?: string | null; networkMode?: string | null;
  failClosedWhenUnavailable?: boolean | null; matchedPolicyCount?: number; appliedPolicyCount?: number; note?: string | null;
}
export interface EmployeePreflightRequest {
  versionId?: string; sampleInputs?: Record<string, unknown>; projectId?: string; samplePrompt?: string;
}
export interface EmployeePreflightResponse {
  employeeName?: string; version?: number | null; readiness: PreflightReadiness; score: number;
  blockers: PreflightIssueItem[]; warnings: PreflightIssueItem[];
  toolMatrix: PreflightToolMatrixRow[]; envChecks: PreflightEnvCheckRow[];
  inputValidation?: PreflightInputValidation; sandboxPreview?: PreflightSandboxPreview | null;
  renderedPromptPreview?: string;
}
export interface EmployeePreflightDrawerProps {
  open: boolean; onClose: () => void; employeeId: string;
  employeeName?: string; versionId?: string; versionLabel?: string; projectId?: string;
  onProceedPublish?: () => void;
}

// ─── 内置双语词典 [zh, en]（自适应全局 i18n.language，零未注册全局 key） ────

const COPY = {
  drawerTitle: ['发布前体检', 'Release Preflight Check'],
  loadingTip: ['正在执行发布前体检演练…', 'Running preflight rehearsal…'],
  loadErrorTitle: ['发布前体检执行失败', 'Preflight check failed'],
  rerun: ['重新演练', 'Re-run Preflight'],
  proceedPublish: ['继续发布', 'Proceed to Publish'],
  scoreUnit: ['分', 'pts'],
  readinessReadyTitle: ['就绪可发布', 'Ready to publish'],
  readinessReadyDesc: ['所有核心检查项均已满足发布条件，未发现阻塞或高风险异常。', 'All core checks passed with no blockers or elevated risk findings.'],
  readinessWarningsTitle: ['存在告警，请复核后发布', 'Warnings detected — review before publishing'],
  readinessWarningsDesc: ['未发现硬阻塞项，但存在 {{warnings}} 项告警，建议确认影响后再发布。', 'No hard blockers found, but {{warnings}} warning(s) require attention before release.'],
  readinessBlockedTitle: ['存在阻塞项，暂不建议发布', 'Blocked — resolve blockers before publishing'],
  readinessBlockedDesc: ['检测到 {{blockers}} 项发布阻塞与 {{warnings}} 项告警，请先修复阻塞项。', 'Found {{blockers}} blocker(s) and {{warnings}} warning(s). Resolve all blockers first.'],
  statBlockers: ['阻塞 {{count}}', 'Blockers {{count}}'],
  statWarnings: ['告警 {{count}}', 'Warnings {{count}}'],
  statTools: ['工具 {{count}}', 'Tools {{count}}'],
  statEnvIssues: ['环境异常 {{count}}', 'Env Issues {{count}}'],
  paramsTitle: ['演练参数与测试提示词（可选）', 'Simulation Inputs & Test Prompt (Optional)'],
  paramsJsonActive: ['已填样例 JSON', 'Sample JSON set'],
  paramsPromptActive: ['已填测试提示词', 'Test prompt set'],
  fieldSampleInputs: ['样例入参 JSON（sampleInputs）', 'Sample Inputs JSON (sampleInputs)'],
  fieldSampleInputsPlaceholder: ['{\n  "environment": "staging",\n  "ticketId": "INC-1024"\n}', '{\n  "environment": "staging",\n  "ticketId": "INC-1024"\n}'],
  fieldSamplePrompt: ['测试提示词（samplePrompt）', 'Sample Prompt (samplePrompt)'],
  fieldSamplePromptPlaceholder: ['输入一条模拟用户指令，验证上下文与渲染后 Prompt 效果…', 'Enter a simulated user instruction to preview the rendered prompt…'],
  formatJson: ['格式化 JSON', 'Format JSON'],
  clearParams: ['清空参数', 'Clear'],
  applyAndRerun: ['带参数重新演练', 'Re-run with Inputs'],
  jsonInvalidSyntax: ['样例入参不是合法的 JSON 格式，请修正后再演练。', 'Sample inputs must be valid JSON syntax.'],
  jsonMustBeObject: ['样例入参必须为 JSON 对象（例如 {"key": "value"}）。', 'Sample inputs must be a JSON object (e.g. {"key": "value"}).'],
  tabIssues: ['阻塞与告警', 'Blockers & Warnings'],
  tabTools: ['工具权限矩阵', 'Tool Matrix'],
  tabEnvSandbox: ['环境凭据与沙箱', 'Env & Sandbox'],
  tabPromptInputs: ['入参校验与 Prompt', 'Schema & Prompt'],
  blockersCardTitle: ['阻塞项清单', 'Blockers'],
  warningsCardTitle: ['告警项清单', 'Warnings'],
  noBlockersHint: ['未发现发布阻塞项。', 'No release blockers detected.'],
  noWarningsHint: ['未发现发布告警项。', 'No release warnings detected.'],
  allClearTitle: ['全部检查项已通过', 'All preflight checks passed'],
  allClearDesc: ['当前版本配置无阻塞项与告警项，可直接进入发布流程。', 'No blockers or warnings found for this version. Ready for release.'],
  toolFilterAll: ['全部', 'All'],
  toolFilterAllow: ['允许', 'Allowed'],
  toolFilterApproval: ['需审批', 'Approval Required'],
  toolFilterDeny: ['已拒绝', 'Denied'],
  toolSearchPlaceholder: ['按工具名或原因筛选…', 'Filter by tool name or reason…'],
  colToolName: ['工具名称', 'Tool Name'],
  colToolTier: ['风险等级', 'Risk Tier'],
  colToolDecision: ['权限决策', 'Decision'],
  colToolReason: ['决策原因', 'Reason'],
  decisionAllow: ['允许', 'Allowed'],
  decisionApproval: ['需审批', 'Approval Required'],
  decisionDeny: ['已拒绝', 'Denied'],
  toolsEmpty: ['当前版本未声明任何工具能力。', 'No tools declared for this employee version.'],
  toolsFilteredEmpty: ['当前筛选条件下无匹配的工具策略。', 'No tool policies match the current filter.'],
  resetFilter: ['重置筛选', 'Reset filters'],
  sandboxCardTitle: ['沙箱交集姿态', 'Sandbox Intersection Posture'],
  sandboxEmpty: ['未命中额外的沙箱策略交集配置，将沿用默认运行姿态。', 'No sandbox policy intersection preview returned; default runtime posture applies.'],
  sandboxMode: ['沙箱模式', 'Sandbox Mode'],
  sandboxNetwork: ['网络策略', 'Network Policy'],
  sandboxFailClosed: ['不可用时 Fail-Closed', 'Fail-Closed When Unavailable'],
  sandboxMatchedPolicies: ['命中策略数', 'Matched Policies'],
  sandboxFailClosedOn: ['开启（不可用时阻断）', 'Enabled (block when unavailable)'],
  sandboxFailClosedOff: ['关闭（允许降级）', 'Disabled (allow fallback)'],
  sandboxNotSet: ['未配置', 'Not configured'],
  sandboxPoliciesCount: ['{{count}} 条策略', '{{count}} policy(ies)'],
  envCardTitle: ['环境变量与凭据健康', 'Environment & Credential Health'],
  envEmpty: ['当前数字员工未绑定受控环境变量或凭据引用。', 'No controlled environment variables or credential bindings configured.'],
  colEnvKey: ['变量键名', 'Variable Key'],
  colEnvKind: ['类型', 'Kind'],
  colEnvStatus: ['健康状态', 'Health Status'],
  colEnvDetail: ['检查详情', 'Detail'],
  envStatusOk: ['就绪', 'Ready'],
  envStatusExpiring: ['临期', 'Expiring'],
  envStatusMissing: ['缺失', 'Missing'],
  envStatusRevoked: ['已吊销', 'Revoked'],
  envStatusExpired: ['已过期', 'Expired'],
  envStatusRefreshFailed: ['刷新失败', 'Refresh Failed'],
  envStatusDisabled: ['已停用', 'Disabled'],
  envKindPlain: ['明文配置', 'Plain Config'],
  envKindCred: ['凭据引用', 'Credential Ref'],
  schemaCardTitle: ['入参 Schema 校验', 'Input Schema Validation'],
  schemaNoneTitle: ['未定义入参 Schema', 'No Input Schema Defined'],
  schemaNoneDesc: ['当前版本未配置结构化入参 Schema，跳过字段级校验。', 'This version does not declare a structured input schema; field validation is skipped.'],
  schemaValidTitle: ['样例入参校验通过', 'Sample Inputs Valid'],
  schemaValidDesc: ['所提供的样例参数完全符合当前版本的入参 Schema 约束。', 'The supplied sample inputs satisfy all input schema constraints.'],
  schemaInvalidTitle: ['样例入参校验未通过（{{count}} 项错误）', 'Sample Inputs Invalid ({{count}} error(s))'],
  schemaInvalidDesc: ['请根据下方字段错误调整样例 JSON 参数后重新演练。', 'Fix the field errors below in your sample JSON and re-run preflight.'],
  colSchemaField: ['字段路径', 'Field Path'],
  colSchemaMessage: ['校验错误信息', 'Validation Message'],
  promptCardTitle: ['渲染后 Prompt 预览', 'Rendered Prompt Preview'],
  promptCopy: ['复制 Prompt', 'Copy Prompt'],
  promptCopied: ['已复制渲染后 Prompt', 'Rendered prompt copied'],
  promptCopyFail: ['复制失败，请手动选中复制', 'Copy failed; please copy manually'],
  promptCharsCount: ['{{count}} 字符', '{{count}} chars'],
  promptEmpty: ['本次演练未返回渲染后的 Prompt 预览内容。', 'No rendered prompt preview returned from this preflight run.'],
} as const;

type MessageKey = keyof typeof COPY;
type TextFn = (key: MessageKey, params?: Record<string, string | number>) => string;

function usePreflightText(): { isZh: boolean; tx: TextFn } {
  const { i18n } = useTranslation();
  const isZh = !(i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const tx = useCallback<TextFn>(
    (key, params) => {
      const tpl = COPY[key][isZh ? 0 : 1];
      if (!params) return tpl;
      return tpl.replace(/\{\{(\w+)\}\}/g, (_m, k: string) =>
        params[k] !== undefined ? String(params[k]) : `{{${k}}}`,
      );
    },
    [isZh],
  );
  return { isZh, tx };
}

// ─── 内部纯辅助函数与通用表格单元 ────────────────────────────────────────────

const monoCell = (val: string) => <Text code style={{ fontFamily: FONT_STACKS.mono }}>{val}</Text>;
const textOrDash = (val?: string) => (val ? <Text style={{ wordBreak: 'break-word' }}>{val}</Text> : <Text type="secondary">—</Text>);

function normalizeResponse(raw: EmployeePreflightResponse): EmployeePreflightResponse {
  const scoreRaw = typeof raw.score === 'number' && Number.isFinite(raw.score) ? Math.round(raw.score) : 0;
  const readiness: PreflightReadiness =
    raw.readiness === 'ready' || raw.readiness === 'warnings' || raw.readiness === 'blocked'
      ? raw.readiness
      : 'blocked';
  const envChecks: PreflightEnvCheckRow[] = Array.isArray(raw.envChecks)
    ? raw.envChecks.map((row) => ({
        ...row,
        key: row.key ?? row.envKey ?? '',
        kind: row.kind ?? row.valueKind,
        detail: row.detail ?? row.message,
      }))
    : [];
  const sp = raw.sandboxPreview;
  const sandboxPreview: PreflightSandboxPreview | null = sp
    ? {
        ...sp,
        matchedPolicyCount: sp.matchedPolicyCount ?? sp.appliedPolicyCount,
      }
    : null;
  return {
    employeeName: raw.employeeName,
    version: raw.version,
    readiness,
    score: Math.max(0, Math.min(100, scoreRaw)),
    blockers: Array.isArray(raw.blockers) ? raw.blockers : [],
    warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
    toolMatrix: Array.isArray(raw.toolMatrix) ? raw.toolMatrix : [],
    envChecks,
    inputValidation: raw.inputValidation,
    sandboxPreview,
    renderedPromptPreview: raw.renderedPromptPreview,
  };
}

function resolveIssueMessage(item: PreflightIssueItem, isZh: boolean): string {
  return isZh
    ? item.messageZh || item.message || item.messageEn || item.code
    : item.messageEn || item.message || item.messageZh || item.code;
}

function parseSampleInputs(rawText: string, tx: TextFn): { value?: Record<string, unknown>; error: string | null } {
  const trimmed = rawText.trim();
  if (!trimmed) return { value: undefined, error: null };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { value: undefined, error: tx('jsonMustBeObject') };
    }
    return { value: parsed as Record<string, unknown>, error: null };
  } catch {
    return { value: undefined, error: tx('jsonInvalidSyntax') };
  }
}

// ─── 子组件 1：顶部就绪度得分环 + 绿/橙/红状态横幅 ───────────────────────────

function ReadinessHeroBanner({
  data, loading, isDark, reducedMotion, tx, onRerun, onProceedPublish,
}: {
  data: EmployeePreflightResponse; loading: boolean; isDark: boolean;
  reducedMotion: boolean; tx: TextFn; onRerun: () => void; onProceedPublish?: () => void;
}) {
  const { token } = theme.useToken();
  const tone = {
    ready: {
      bg: token.colorSuccessBg, border: token.colorSuccessBorder, accent: token.colorSuccess,
      text: isDark ? SEMANTIC_TEXT.success.dark : SEMANTIC_TEXT.success.light,
      tagColor: 'success' as const, icon: <CheckCircleFilled />,
      title: tx('readinessReadyTitle'), desc: tx('readinessReadyDesc'),
    },
    warnings: {
      bg: token.colorWarningBg, border: token.colorWarningBorder, accent: token.colorWarning,
      text: isDark ? SEMANTIC_TEXT.warning.dark : SEMANTIC_TEXT.warning.light,
      tagColor: 'warning' as const, icon: <WarningFilled />,
      title: tx('readinessWarningsTitle'),
      desc: tx('readinessWarningsDesc', { warnings: data.warnings.length }),
    },
    blocked: {
      bg: token.colorErrorBg, border: token.colorErrorBorder, accent: token.colorError,
      text: isDark ? SEMANTIC_TEXT.danger.dark : SEMANTIC_TEXT.danger.light,
      tagColor: 'error' as const, icon: <CloseCircleFilled />,
      title: tx('readinessBlockedTitle'),
      desc: tx('readinessBlockedDesc', { blockers: data.blockers.length, warnings: data.warnings.length }),
    },
  }[data.readiness];

  const envIssueCount = data.envChecks.filter((e) => e.status !== 'ok' && e.status !== 'disabled').length;
  const heroStyle: CSSProperties = {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 20, padding: '16px 20px',
    borderRadius: token.borderRadiusLG, backgroundColor: tone.bg, border: `1px solid ${tone.border}`,
    borderInlineStart: `4px solid ${tone.accent}`,
    transition: reducedMotion ? 'none' : 'background-color 150ms ease, border-color 150ms ease',
  };

  return (
    <div style={heroStyle} role="status" aria-live="polite" data-testid="preflight-readiness-banner" data-readiness={data.readiness}>
      <div data-testid="preflight-score-ring" style={{ flexShrink: 0 }}>
        <Progress
          type="dashboard" percent={data.score} size={94} strokeWidth={9}
          strokeColor={tone.accent} railColor={token.colorFillSecondary}
          format={(p) => (
            <div style={{ lineHeight: 1.1 }}>
              <div style={{ fontSize: 22, fontWeight: 700, color: tone.text, fontVariantNumeric: 'tabular-nums' }}>{p ?? 0}</div>
              <div style={{ fontSize: 11, color: token.colorTextSecondary }}>{tx('scoreUnit')}</div>
            </div>
          )}
        />
      </div>
      <div style={{ flex: 1, minWidth: 220 }}>
        <Space size={8} align="center" wrap style={{ marginBottom: 6 }}>
          <Tag color={tone.tagColor} icon={tone.icon} style={{ marginInlineEnd: 0 }}>{tone.title}</Tag>
        </Space>
        <Paragraph style={{ marginBottom: 10, color: token.colorText }}>{tone.desc}</Paragraph>
        <Space size={6} wrap>
          <Tag color={data.blockers.length > 0 ? 'error' : 'default'}>{tx('statBlockers', { count: data.blockers.length })}</Tag>
          <Tag color={data.warnings.length > 0 ? 'warning' : 'default'}>{tx('statWarnings', { count: data.warnings.length })}</Tag>
          <Tag color="blue">{tx('statTools', { count: data.toolMatrix.length })}</Tag>
          <Tag color={envIssueCount > 0 ? 'orange' : 'success'}>{tx('statEnvIssues', { count: envIssueCount })}</Tag>
        </Space>
      </div>
      <Space orientation="vertical" size={8} style={{ flexShrink: 0 }}>
        <Button type="primary" icon={<PlayCircleOutlined />} loading={loading} onClick={onRerun} data-testid="preflight-rerun-btn">
          {tx('rerun')}
        </Button>
        {onProceedPublish && data.readiness !== 'blocked' && (
          <Button icon={<RocketOutlined />} onClick={onProceedPublish} data-testid="preflight-proceed-publish-btn">
            {tx('proceedPublish')}
          </Button>
        )}
      </Space>
    </div>
  );
}

// ─── 子组件 2：演练参数折叠区（可选样例 JSON + 测试提示词） ──────────────────

function SimulationParamsCard({
  sampleInputsText, samplePrompt, jsonError, loading, tx,
  onSampleInputsChange, onSamplePromptChange, onFormatJson, onClear, onRun,
}: {
  sampleInputsText: string; samplePrompt: string; jsonError: string | null; loading: boolean; tx: TextFn;
  onSampleInputsChange: (val: string) => void; onSamplePromptChange: (val: string) => void;
  onFormatJson: () => void; onClear: () => void; onRun: () => void;
}) {
  const hasJson = sampleInputsText.trim().length > 0;
  const hasPrompt = samplePrompt.trim().length > 0;
  return (
    <Collapse
      size="small"
      data-testid="preflight-params-collapse"
      items={[{
        key: 'params',
        label: (
          <Space size={8} wrap>
            <SlidersOutlined />
            <Text strong>{tx('paramsTitle')}</Text>
            {hasJson && <Tag color="blue">{tx('paramsJsonActive')}</Tag>}
            {hasPrompt && <Tag color="purple">{tx('paramsPromptActive')}</Tag>}
          </Space>
        ),
        children: (
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8 }}>
                <Text strong style={{ fontSize: 13 }}>{tx('fieldSampleInputs')}</Text>
                <Button size="small" type="text" icon={<FormatPainterOutlined />} disabled={!hasJson} onClick={onFormatJson} data-testid="preflight-format-json-btn">
                  {tx('formatJson')}
                </Button>
              </div>
              <Input.TextArea
                rows={4} value={sampleInputsText} onChange={(e) => onSampleInputsChange(e.target.value)}
                placeholder={tx('fieldSampleInputsPlaceholder')} status={jsonError ? 'error' : undefined}
                style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }} data-testid="preflight-sample-inputs-textarea"
              />
              {jsonError && <Alert type="error" showIcon title={jsonError} style={{ marginTop: 8 }} data-testid="preflight-json-error" />}
            </div>
            <div>
              <Text strong style={{ fontSize: 13, display: 'block', marginBottom: 6 }}>{tx('fieldSamplePrompt')}</Text>
              <Input.TextArea
                rows={2} value={samplePrompt} onChange={(e) => onSamplePromptChange(e.target.value)}
                placeholder={tx('fieldSamplePromptPlaceholder')} data-testid="preflight-sample-prompt-textarea"
              />
            </div>
            <Space wrap>
              <Button type="primary" size="small" icon={<PlayCircleOutlined />} loading={loading} onClick={onRun} data-testid="preflight-apply-params-btn">
                {tx('applyAndRerun')}
              </Button>
              {(hasJson || hasPrompt) && (
                <Button size="small" onClick={onClear} data-testid="preflight-clear-params-btn">{tx('clearParams')}</Button>
              )}
            </Space>
          </Space>
        ),
      }]}
    />
  );
}

// ─── 分区 1：阻塞与告警清单 ──────────────────────────────────────────────────

function IssueListCard({ kind, title, emptyHint, items, isZh }: {
  kind: 'blocker' | 'warning'; title: string; emptyHint: string; items: PreflightIssueItem[]; isZh: boolean;
}) {
  const { token } = theme.useToken();
  const isBlocker = kind === 'blocker';
  const accent = isBlocker ? token.colorError : token.colorWarning;
  const bg = isBlocker ? token.colorErrorBg : token.colorWarningBg;
  const border = isBlocker ? token.colorErrorBorder : token.colorWarningBorder;

  return (
    <Card
      size="small"
      title={
        <Space size={8}>
          {isBlocker ? <CloseCircleFilled style={{ color: accent }} /> : <WarningFilled style={{ color: accent }} />}
          <span>{title}</span>
          <Badge count={items.length} showZero color={items.length > 0 ? accent : token.colorTextQuaternary} />
        </Space>
      }
    >
      {items.length === 0 ? (
        <Text type="secondary">{emptyHint}</Text>
      ) : (
        <Space orientation="vertical" size={8} style={{ width: '100%' }}>
          {items.map((item, idx) => (
            <div
              key={`${item.code}-${idx}`}
              data-testid={`preflight-${kind}-${item.code}`}
              style={{
                display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 12px',
                borderRadius: token.borderRadius, backgroundColor: bg, border: `1px solid ${border}`,
              }}
            >
              {isBlocker
                ? <CloseCircleOutlined style={{ color: accent, marginTop: 3, flexShrink: 0 }} />
                : <WarningOutlined style={{ color: accent, marginTop: 3, flexShrink: 0 }} />}
              <div style={{ flex: 1, minWidth: 0 }}>
                <Space size={6} wrap style={{ marginBottom: 4 }}>
                  <Tag color={isBlocker ? 'error' : 'warning'} style={{ fontFamily: FONT_STACKS.mono, marginInlineEnd: 0 }}>{item.code}</Tag>
                  {item.field && <Text code style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>{item.field}</Text>}
                </Space>
                <div style={{ color: token.colorText, wordBreak: 'break-word' }}>{resolveIssueMessage(item, isZh)}</div>
                {item.remediation && <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 4 }}>{item.remediation}</Text>}
              </div>
            </div>
          ))}
        </Space>
      )}
    </Card>
  );
}

function IssuesSection({ blockers, warnings, isZh, tx }: {
  blockers: PreflightIssueItem[]; warnings: PreflightIssueItem[]; isZh: boolean; tx: TextFn;
}) {
  if (blockers.length === 0 && warnings.length === 0) {
    return (
      <Alert
        type="success" showIcon icon={<CheckCircleFilled />}
        title={tx('allClearTitle')} description={tx('allClearDesc')}
        data-testid="preflight-issues-all-clear"
      />
    );
  }
  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }} data-testid="preflight-section-issues">
      <IssueListCard kind="blocker" title={tx('blockersCardTitle')} emptyHint={tx('noBlockersHint')} items={blockers} isZh={isZh} />
      <IssueListCard kind="warning" title={tx('warningsCardTitle')} emptyHint={tx('noWarningsHint')} items={warnings} isZh={isZh} />
    </Space>
  );
}

// ─── 分区 2：工具权限矩阵 ────────────────────────────────────────────────────

type ToolFilterKey = 'all' | PreflightToolDecision;
type KeyedToolRow = PreflightToolMatrixRow & { _rowKey: string };

function ToolMatrixSection({ toolMatrix, reducedMotion, tx }: {
  toolMatrix: PreflightToolMatrixRow[]; reducedMotion: boolean; tx: TextFn;
}) {
  const { token } = theme.useToken();
  const [decisionFilter, setDecisionFilter] = useState<ToolFilterKey>('all');
  const [query, setQuery] = useState('');

  const counts = useMemo(() => {
    const out = { all: toolMatrix.length, allow: 0, require_approval: 0, deny: 0 };
    for (const row of toolMatrix) {
      if (row.decision in out) out[row.decision] += 1;
    }
    return out;
  }, [toolMatrix]);

  const filteredRows = useMemo<KeyedToolRow[]>(() => {
    const kw = query.trim().toLowerCase();
    return toolMatrix
      .map((row, idx) => ({ ...row, _rowKey: `${row.toolName}-${idx}` }))
      .filter((row) => {
        if (decisionFilter !== 'all' && row.decision !== decisionFilter) return false;
        if (!kw) return true;
        return [row.toolName, row.tier ?? '', row.reason ?? ''].some((s) => s.toLowerCase().includes(kw));
      });
  }, [toolMatrix, decisionFilter, query]);

  const decisionMeta: Record<PreflightToolDecision, { color: 'success' | 'warning' | 'error'; icon: ReactNode; label: string }> = {
    allow: { color: 'success', icon: <CheckCircleOutlined />, label: tx('decisionAllow') },
    require_approval: { color: 'warning', icon: <AuditOutlined />, label: tx('decisionApproval') },
    deny: { color: 'error', icon: <StopOutlined />, label: tx('decisionDeny') },
  };

  const columns: ColumnsType<KeyedToolRow> = [
    { title: tx('colToolName'), dataIndex: 'toolName', key: 'toolName', width: 200, render: monoCell },
    { title: tx('colToolTier'), dataIndex: 'tier', key: 'tier', width: 100, render: (tier?: string) => (tier ? <Tag>{tier}</Tag> : <Text type="secondary">—</Text>) },
    {
      title: tx('colToolDecision'), dataIndex: 'decision', key: 'decision', width: 130,
      render: (decision: PreflightToolDecision) => {
        const meta = decisionMeta[decision] ?? { color: 'error' as const, icon: <ExclamationCircleOutlined />, label: decision };
        return <Tag color={meta.color} icon={meta.icon}>{meta.label}</Tag>;
      },
    },
    { title: tx('colToolReason'), dataIndex: 'reason', key: 'reason', render: textOrDash },
  ];

  const filterButtons: Array<{ key: ToolFilterKey; label: string; count: number }> = [
    { key: 'all', label: tx('toolFilterAll'), count: counts.all },
    { key: 'allow', label: tx('toolFilterAllow'), count: counts.allow },
    { key: 'require_approval', label: tx('toolFilterApproval'), count: counts.require_approval },
    { key: 'deny', label: tx('toolFilterDeny'), count: counts.deny },
  ];

  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }} data-testid="preflight-section-tools">
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <Space size={6} wrap>
          {filterButtons.map((item) => {
            const active = decisionFilter === item.key;
            return (
              <Button
                key={item.key} size="small" type={active ? 'primary' : 'default'} aria-pressed={active}
                onClick={() => setDecisionFilter(item.key)} data-testid={`preflight-tool-filter-${item.key}`}
                style={{ transition: reducedMotion ? 'none' : 'border-color 150ms ease, background-color 150ms ease' }}
              >
                {`${item.label} (${item.count})`}
              </Button>
            );
          })}
        </Space>
        <Input
          allowClear size="small" prefix={<SearchOutlined style={{ color: token.colorTextQuaternary }} />}
          placeholder={tx('toolSearchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)}
          style={{ width: 220, maxWidth: '100%' }} data-testid="preflight-tool-search"
        />
      </div>

      {toolMatrix.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tx('toolsEmpty')} />
      ) : filteredRows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tx('toolsFilteredEmpty')}>
          <Button size="small" onClick={() => { setDecisionFilter('all'); setQuery(''); }} data-testid="preflight-tool-reset-filter">
            {tx('resetFilter')}
          </Button>
        </Empty>
      ) : (
        <Table<KeyedToolRow>
          size="small" rowKey="_rowKey" columns={columns} dataSource={filteredRows}
          pagination={filteredRows.length > 10 ? { pageSize: 10, hideOnSinglePage: true } : false}
          scroll={{ x: 560 }} data-testid="preflight-tool-table"
        />
      )}
    </Space>
  );
}

// ─── 分区 3：环境变量与凭据健康 + 沙箱交集姿态卡 ─────────────────────────────

type KeyedEnvRow = PreflightEnvCheckRow & { _rowKey: string };

function EnvAndSandboxSection({ envChecks, sandboxPreview, tx }: {
  envChecks: PreflightEnvCheckRow[]; sandboxPreview?: PreflightSandboxPreview | null; tx: TextFn;
}) {
  const { token } = theme.useToken();
  const envRows = useMemo<KeyedEnvRow[]>(
    () => envChecks.map((row, idx) => ({ ...row, _rowKey: `${row.key ?? row.envKey ?? 'env'}-${idx}` })),
    [envChecks],
  );
  const envCounts = useMemo(() => {
    const out = { ok: 0, expiring: 0, missing: 0, revoked: 0, critical: 0 };
    for (const row of envChecks) {
      if (row.status === 'ok') out.ok += 1;
      else if (row.status === 'expiring' || row.status === 'expiring_soon') out.expiring += 1;
      else if (row.status === 'missing') { out.missing += 1; out.critical += 1; }
      else if (row.status === 'revoked') { out.revoked += 1; out.critical += 1; }
      else if (row.status === 'expired' || row.status === 'refresh_failed') out.critical += 1;
    }
    return out;
  }, [envChecks]);

  const statusMeta: Record<PreflightEnvCheckStatus, { color: 'success' | 'warning' | 'error' | 'default'; icon: ReactNode; label: string }> = {
    ok: { color: 'success', icon: <CheckCircleOutlined />, label: tx('envStatusOk') },
    expiring: { color: 'warning', icon: <WarningOutlined />, label: tx('envStatusExpiring') },
    expiring_soon: { color: 'warning', icon: <WarningOutlined />, label: tx('envStatusExpiring') },
    missing: { color: 'error', icon: <CloseCircleOutlined />, label: tx('envStatusMissing') },
    revoked: { color: 'error', icon: <StopOutlined />, label: tx('envStatusRevoked') },
    expired: { color: 'error', icon: <CloseCircleOutlined />, label: tx('envStatusExpired') },
    refresh_failed: { color: 'error', icon: <ExclamationCircleOutlined />, label: tx('envStatusRefreshFailed') },
    disabled: { color: 'default', icon: <SettingOutlined />, label: tx('envStatusDisabled') },
  };

  const envColumns: ColumnsType<KeyedEnvRow> = [
    { title: tx('colEnvKey'), dataIndex: 'key', key: 'key', width: 190, render: monoCell },
    {
      title: tx('colEnvKind'), dataIndex: 'kind', key: 'kind', width: 120,
      render: (kind?: string) => {
        if (!kind) return <Text type="secondary">—</Text>;
        const isCred = kind === 'credential_ref' || kind === 'credential';
        const label = isCred ? tx('envKindCred') : kind === 'plain_config' || kind === 'plain' ? tx('envKindPlain') : kind;
        return <Tag color={isCred ? 'purple' : 'blue'} icon={isCred ? <KeyOutlined /> : <SettingOutlined />}>{label}</Tag>;
      },
    },
    {
      title: tx('colEnvStatus'), dataIndex: 'status', key: 'status', width: 110,
      render: (status: PreflightEnvCheckStatus) => {
        const meta = statusMeta[status] ?? { color: 'error' as const, icon: <ExclamationCircleOutlined />, label: status };
        return <Tag color={meta.color} icon={meta.icon} data-testid={`preflight-env-status-${status}`}>{meta.label}</Tag>;
      },
    },
    { title: tx('colEnvDetail'), dataIndex: 'detail', key: 'detail', render: textOrDash },
  ];

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }} data-testid="preflight-section-env-sandbox">
      <Card
        size="small" data-testid="preflight-sandbox-card"
        title={<Space size={8}><SecurityScanOutlined style={{ color: token.colorPrimary }} /><span>{tx('sandboxCardTitle')}</span></Space>}
      >
        {sandboxPreview ? (
          <Descriptions column={{ xs: 1, sm: 2 }} size="small">
            <Descriptions.Item label={tx('sandboxMode')}>
              <Tag color="geekblue">{sandboxPreview.mode || tx('sandboxNotSet')}</Tag>
            </Descriptions.Item>
            <Descriptions.Item label={tx('sandboxNetwork')}>
              <Tag color={sandboxPreview.networkMode === 'deny' ? 'green' : 'blue'}>{sandboxPreview.networkMode || tx('sandboxNotSet')}</Tag>
            </Descriptions.Item>
            <Descriptions.Item label={tx('sandboxFailClosed')}>
              {sandboxPreview.failClosedWhenUnavailable === undefined || sandboxPreview.failClosedWhenUnavailable === null ? (
                <Text type="secondary">{tx('sandboxNotSet')}</Text>
              ) : sandboxPreview.failClosedWhenUnavailable ? (
                <Tag color="success" icon={<SafetyCertificateOutlined />}>{tx('sandboxFailClosedOn')}</Tag>
              ) : (
                <Tag color="warning" icon={<WarningOutlined />}>{tx('sandboxFailClosedOff')}</Tag>
              )}
            </Descriptions.Item>
            <Descriptions.Item label={tx('sandboxMatchedPolicies')}>
              <Tag>{sandboxPreview.matchedPolicyCount !== undefined ? tx('sandboxPoliciesCount', { count: sandboxPreview.matchedPolicyCount }) : tx('sandboxNotSet')}</Tag>
            </Descriptions.Item>
          </Descriptions>
        ) : (
          <Text type="secondary" data-testid="preflight-sandbox-empty">{tx('sandboxEmpty')}</Text>
        )}
      </Card>

      <Card
        size="small" data-testid="preflight-env-card"
        title={
          <Space size={8} wrap>
            <KeyOutlined style={{ color: token.colorPrimary }} />
            <span>{tx('envCardTitle')}</span>
            {envChecks.length > 0 && (
              <Space size={4} wrap>
                <Tag color="success">{`${tx('envStatusOk')} ${envCounts.ok}`}</Tag>
                {envCounts.expiring > 0 && <Tag color="warning">{`${tx('envStatusExpiring')} ${envCounts.expiring}`}</Tag>}
                {envCounts.missing > 0 && <Tag color="error">{`${tx('envStatusMissing')} ${envCounts.missing}`}</Tag>}
                {envCounts.revoked > 0 && <Tag color="error">{`${tx('envStatusRevoked')} ${envCounts.revoked}`}</Tag>}
              </Space>
            )}
          </Space>
        }
      >
        {envChecks.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tx('envEmpty')} />
        ) : (
          <Table<KeyedEnvRow>
            size="small" rowKey="_rowKey" columns={envColumns} dataSource={envRows}
            pagination={envRows.length > 10 ? { pageSize: 10, hideOnSinglePage: true } : false}
            scroll={{ x: 560 }} data-testid="preflight-env-table"
          />
        )}
      </Card>
    </Space>
  );
}

// ─── 分区 4：入参 Schema 校验与渲染后 Prompt 预览 ────────────────────────────

type KeyedSchemaError = PreflightInputValidationError & { _rowKey: string };

function InputAndPromptSection({ inputValidation, renderedPromptPreview, isDark, tx }: {
  inputValidation?: PreflightInputValidation; renderedPromptPreview?: string; isDark: boolean; tx: TextFn;
}) {
  const { token } = theme.useToken();
  const promptText = renderedPromptPreview ?? '';
  const hasPrompt = promptText.length > 0;
  const panelColors = isDark ? LOG_PANEL_COLORS.dark : LOG_PANEL_COLORS.light;
  const schemaErrors = useMemo<KeyedSchemaError[]>(
    () => (inputValidation?.errors ?? []).map((row, idx) => ({ ...row, _rowKey: `${row.field}-${idx}` })),
    [inputValidation?.errors],
  );
  const schemaColumns: ColumnsType<KeyedSchemaError> = [
    { title: tx('colSchemaField'), dataIndex: 'field', key: 'field', width: 180, render: monoCell },
    { title: tx('colSchemaMessage'), dataIndex: 'message', key: 'message', render: textOrDash },
  ];
  const handleCopyPrompt = async () => {
    if (!hasPrompt) return;
    if (await copyText(promptText)) message.success(tx('promptCopied'));
    else message.error(tx('promptCopyFail'));
  };

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }} data-testid="preflight-section-prompt-inputs">
      <Card size="small" data-testid="preflight-schema-card" title={<Space size={8}><CodeOutlined style={{ color: token.colorPrimary }} /><span>{tx('schemaCardTitle')}</span></Space>}>
        {!inputValidation || !inputValidation.hasSchema ? (
          <Alert type="info" showIcon title={tx('schemaNoneTitle')} description={tx('schemaNoneDesc')} data-testid="preflight-schema-none" />
        ) : inputValidation.valid ? (
          <Alert type="success" showIcon title={tx('schemaValidTitle')} description={tx('schemaValidDesc')} data-testid="preflight-schema-valid" />
        ) : (
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            <Alert type="error" showIcon title={tx('schemaInvalidTitle', { count: schemaErrors.length })} description={tx('schemaInvalidDesc')} data-testid="preflight-schema-invalid" />
            {schemaErrors.length > 0 && (
              <Table<KeyedSchemaError> size="small" rowKey="_rowKey" columns={schemaColumns} dataSource={schemaErrors} pagination={false} data-testid="preflight-schema-errors-table" />
            )}
          </Space>
        )}
      </Card>

      <Card
        size="small" data-testid="preflight-prompt-card"
        title={
          <Space size={8} wrap>
            <FileTextOutlined style={{ color: token.colorPrimary }} />
            <span>{tx('promptCardTitle')}</span>
            {hasPrompt && <Tag>{tx('promptCharsCount', { count: promptText.length })}</Tag>}
          </Space>
        }
        extra={hasPrompt && (
          <Button size="small" icon={<CopyOutlined />} onClick={() => void handleCopyPrompt()} data-testid="preflight-copy-prompt-btn">
            {tx('promptCopy')}
          </Button>
        )}
      >
        {hasPrompt ? (
          <pre
            data-testid="preflight-rendered-prompt"
            style={{
              margin: 0, padding: '12px 14px', borderRadius: token.borderRadius,
              border: `1px solid ${token.colorBorderSecondary}`, backgroundColor: panelColors.bg, color: panelColors.text,
              fontFamily: FONT_STACKS.mono, fontSize: 12, lineHeight: 1.6,
              whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 360, overflowY: 'auto',
            }}
          >
            {promptText}
          </pre>
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tx('promptEmpty')} />
        )}
      </Card>
    </Space>
  );
}

// ─── 主抽屉组件：数字员工发布前体检抽屉 ──────────────────────────────────────

export function EmployeePreflightDrawer({
  open, onClose, employeeId, employeeName, versionId, versionLabel, projectId, onProceedPublish,
}: EmployeePreflightDrawerProps) {
  const { isZh, tx } = usePreflightText();
  const { token } = theme.useToken();
  const isDark = useThemeStore(selectResolvedTheme) === 'dark';
  const isMobile = useIsMobile();
  const reducedMotion = useReducedMotion();
  const raceGuard = useRaceGuard();
  const abortRef = useRef<AbortController | null>(null);

  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<EmployeePreflightResponse | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [sampleInputsText, setSampleInputsText] = useState('');
  const [samplePrompt, setSamplePrompt] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<string>('issues');

  const executePreflight = useCallback(
    async (inputsRaw: string, promptRaw: string) => {
      if (!employeeId) return;
      const parsed = parseSampleInputs(inputsRaw, tx);
      if (parsed.error) { setJsonError(parsed.error); return; }
      setJsonError(null);
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = raceGuard.next();

      setLoading(true);
      setLoadError(null);
      const payload: EmployeePreflightRequest = {};
      if (versionId) payload.versionId = versionId;
      if (projectId) payload.projectId = projectId;
      if (parsed.value !== undefined) payload.sampleInputs = parsed.value;
      if (promptRaw.trim()) payload.samplePrompt = promptRaw.trim();

      try {
        const res = await runEmployeePreflight(employeeId, payload, controller.signal);
        if (!raceGuard.isLatest(seq)) return;
        setData(normalizeResponse(res));
      } catch (err: unknown) {
        if (controller.signal.aborted || !raceGuard.isLatest(seq)) return;
        setLoadError(err);
      } finally {
        if (raceGuard.isLatest(seq)) setLoading(false);
      }
    },
    [employeeId, versionId, projectId, raceGuard, tx],
  );

  useEffect(() => {
    if (!open || !employeeId) { abortRef.current?.abort(); return undefined; }
    setActiveTab('issues');
    setData(null);
    setLoadError(null);
    void executePreflight(sampleInputsText, samplePrompt);
    return () => { abortRef.current?.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, employeeId, versionId, projectId]);

  const handleRerun = useCallback(() => { void executePreflight(sampleInputsText, samplePrompt); }, [executePreflight, sampleInputsText, samplePrompt]);
  const handleFormatJson = useCallback(() => {
    const parsed = parseSampleInputs(sampleInputsText, tx);
    if (parsed.error) { setJsonError(parsed.error); return; }
    if (parsed.value !== undefined) { setSampleInputsText(JSON.stringify(parsed.value, null, 2)); setJsonError(null); }
  }, [sampleInputsText, tx]);

  const issueCount = (data?.blockers.length ?? 0) + (data?.warnings.length ?? 0);
  const envIssueCount = (data?.envChecks ?? []).filter((e) => e.status !== 'ok' && e.status !== 'disabled').length;
  const schemaInvalid = Boolean(data?.inputValidation?.hasSchema && !data.inputValidation.valid);
  const displayName = employeeName || data?.employeeName;
  const displayVersion = versionLabel || (data?.version !== undefined && data?.version !== null ? `v${data.version}` : undefined);

  return (
    <Drawer
      open={open} onClose={onClose} size={isMobile ? '100%' : 820} destroyOnHidden
      title={
        <Space size={8} wrap data-testid="preflight-drawer-title">
          <SafetyCertificateOutlined style={{ color: token.colorPrimary }} />
          <span>{tx('drawerTitle')}</span>
          {displayName && <Tag>{displayName}</Tag>}
          {displayVersion && <Tag color="blue">{displayVersion}</Tag>}
        </Space>
      }
    >
      <div data-testid="employee-preflight-drawer" data-reduced-motion={reducedMotion ? 'true' : 'false'} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {loading && data === null ? (
          <div role="status" aria-live="polite" aria-busy="true" data-testid="preflight-loading" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '48px 16px', gap: 12 }}>
            <Spin size="medium" />
            <Text type="secondary">{tx('loadingTip')}</Text>
          </div>
        ) : loadError !== null && data === null ? (
          <StateError error={loadError} title={tx('loadErrorTitle')} onRetry={handleRerun} />
        ) : (
          <>
            {loadError !== null && data !== null && <StateError error={loadError} title={tx('loadErrorTitle')} onRetry={handleRerun} />}
            {data && (
              <ReadinessHeroBanner
                data={data} loading={loading} isDark={isDark} reducedMotion={reducedMotion}
                tx={tx} onRerun={handleRerun} onProceedPublish={onProceedPublish}
              />
            )}
            <SimulationParamsCard
              sampleInputsText={sampleInputsText} samplePrompt={samplePrompt} jsonError={jsonError}
              loading={loading} tx={tx}
              onSampleInputsChange={(val) => { setSampleInputsText(val); if (jsonError) setJsonError(null); }}
              onSamplePromptChange={setSamplePrompt} onFormatJson={handleFormatJson}
              onClear={() => { setSampleInputsText(''); setSamplePrompt(''); setJsonError(null); }}
              onRun={handleRerun}
            />
            {data && (
              <Spin spinning={loading}>
                <Tabs
                  activeKey={activeTab} onChange={setActiveTab} animated={!reducedMotion} data-testid="preflight-sections"
                  items={[
                    {
                      key: 'issues',
                      label: (
                        <Space size={6} data-testid="preflight-tab-issues">
                          <WarningOutlined /><span>{tx('tabIssues')}</span>
                          <Badge count={issueCount} showZero color={data.blockers.length > 0 ? token.colorError : data.warnings.length > 0 ? token.colorWarning : token.colorSuccess} />
                        </Space>
                      ),
                      children: <IssuesSection blockers={data.blockers} warnings={data.warnings} isZh={isZh} tx={tx} />,
                    },
                    {
                      key: 'tools',
                      label: (
                        <Space size={6} data-testid="preflight-tab-tools">
                          <ToolOutlined /><span>{tx('tabTools')}</span>
                          <Tag style={{ marginInlineEnd: 0 }}>{data.toolMatrix.length}</Tag>
                        </Space>
                      ),
                      children: <ToolMatrixSection toolMatrix={data.toolMatrix} reducedMotion={reducedMotion} tx={tx} />,
                    },
                    {
                      key: 'envSandbox',
                      label: (
                        <Space size={6} data-testid="preflight-tab-env-sandbox">
                          <KeyOutlined /><span>{tx('tabEnvSandbox')}</span>
                          <Badge count={envIssueCount} showZero={false} color={token.colorError} />
                        </Space>
                      ),
                      children: <EnvAndSandboxSection envChecks={data.envChecks} sandboxPreview={data.sandboxPreview} tx={tx} />,
                    },
                    {
                      key: 'promptInputs',
                      label: (
                        <Space size={6} data-testid="preflight-tab-prompt-inputs">
                          <FileTextOutlined /><span>{tx('tabPromptInputs')}</span>
                          {schemaInvalid && <Tag color="error" style={{ marginInlineEnd: 0 }}>!</Tag>}
                        </Space>
                      ),
                      children: <InputAndPromptSection inputValidation={data.inputValidation} renderedPromptPreview={data.renderedPromptPreview} isDark={isDark} tx={tx} />,
                    },
                  ]}
                />
              </Spin>
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}

export default EmployeePreflightDrawer;

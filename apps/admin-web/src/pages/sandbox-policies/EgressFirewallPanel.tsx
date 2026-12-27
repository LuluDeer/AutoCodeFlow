// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1982 > 900、EgressFirewallPanel@L309 函数体 1787 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Outbound Egress Allowlist & DLP Exfiltration Firewall Panel.
 *
 * Connects to zero-side-effect simulation & policy-catalog endpoints:
 * - `GET  /api/guardrails/egress-firewall/presets`
 * - `POST /api/guardrails/egress-firewall/inspect`
 * - `POST /api/guardrails/egress-firewall/test-policy`
 */
import './egress-firewall.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Collapse,
  Empty,
  Input,
  InputNumber,
  Segmented,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  CheckCircleOutlined,
  ClearOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  FireOutlined,
  GlobalOutlined,
  LockOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SafetyOutlined,
  ScanOutlined,
  StopOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';

import {
  DEFAULT_EGRESS_LIMITS,
  EGRESS_HTTP_METHODS,
  EGRESS_POLICY_PRESET_IDS,
  INSPECTOR_SAMPLE_SCENARIOS,
  SAMPLE_BATCH_TEST_URLS,
  getEgressFirewallPresets,
  inspectEgressPayload,
  testEgressPolicy,
  type BatchMatrixFilter,
  type DlpFindingItem,
  type DlpFindingLocation,
  type DlpFindingSeverity,
  type EgressDestinationReasonCode,
  type EgressFirewallBiFn,
  type EgressFirewallLimits,
  type EgressFirewallPanelProps,
  type EgressFirewallPresetItem,
  type EgressFirewallPresetsResponse,
  type EgressFirewallRuleItem,
  type EgressFirewallVerdict,
  type EgressHttpMethod,
  type EgressPolicyPresetId,
  type EgressPresetRiskPosture,
  type EgressRuleCatalogCategory,
  type InspectEgressPayloadRequest,
  type InspectEgressPayloadResponse,
  type InspectorSampleScenario,
  type TestEgressPolicyRequest,
  type TestEgressPolicyResponse,
  type TestEgressPolicyResultItem,
} from '../../api/egressFirewall';
import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  clampRiskScore,
  formatByteSize,
  parseCandidateUrlsInput,
  parseDomainPatternsInput,
  parseHeadersInput,
  summarizeDlpCategories,
  utf8ByteLength,
} from './egressFirewallTypes';

const { Text } = Typography;
const { TextArea } = Input;

const CUSTOM_ONLY_PRESET_VALUE = '__custom__';
type BatchPresetSelectValue = EgressPolicyPresetId | typeof CUSTOM_ONLY_PRESET_VALUE;

function postureLabel(posture: EgressPresetRiskPosture, bi: EgressFirewallBiFn): string {
  switch (posture) {
    case 'strict':
      return bi('严格零出站', 'Strict');
    case 'balanced':
      return bi('均衡白名单', 'Balanced');
    case 'developer':
      return bi('研发白名单', 'Developer');
  }
}

function posturePillClass(posture: EgressPresetRiskPosture): string {
  switch (posture) {
    case 'strict':
      return 'acf-ef-pill acf-ef-pill--danger';
    case 'balanced':
      return 'acf-ef-pill acf-ef-pill--info';
    case 'developer':
      return 'acf-ef-pill acf-ef-pill--warning';
  }
}

function verdictLabel(verdict: EgressFirewallVerdict, bi: EgressFirewallBiFn): string {
  switch (verdict) {
    case 'allow':
      return bi('放行 (ALLOW)', 'ALLOW');
    case 'redact_and_allow':
      return bi('脱敏后放行 (REDACT & ALLOW)', 'REDACT & ALLOW');
    case 'require_approval':
      return bi('需人工审批 (REQUIRE APPROVAL)', 'REQUIRE APPROVAL');
    case 'block':
      return bi('强制拦截 (BLOCK)', 'BLOCK');
  }
}

function verdictDescription(verdict: EgressFirewallVerdict, bi: EgressFirewallBiFn): string {
  switch (verdict) {
    case 'allow':
      return bi(
        '目标地址符合出站白名单策略，且未检测到敏感凭证或批量外传特征。',
        'Destination satisfies egress allowlist policy and no sensitive credential or bulk exfiltration findings were triggered.',
      );
    case 'redact_and_allow':
      return bi(
        '目标地址允许访问，但载荷包含可脱敏敏感片段；建议仅放行下方脱敏预览文本。',
        'Destination is permitted, but payload matched redactable DLP findings; transmit only the redacted preview below.',
      );
    case 'require_approval':
      return bi(
        '存在中高风险数据外传或策略告警信号，需经人工复核批准后再放行。',
        'Elevated data exfiltration or egress risk signals detected; requires explicit human approval before dispatch.',
      );
    case 'block':
      return bi(
        '触发高危 SSRF / 目标域名拒绝或严控 DLP 规则，本次出站请求已被强制拦截。',
        'Blocked by SSRF guard, domain policy deny/allowlist enforcement, or critical DLP exfiltration rule.',
      );
  }
}

function verdictTagColor(verdict: EgressFirewallVerdict): string {
  switch (verdict) {
    case 'allow':
      return 'success';
    case 'redact_and_allow':
      return 'processing';
    case 'require_approval':
      return 'warning';
    case 'block':
      return 'error';
  }
}

function verdictIcon(verdict: EgressFirewallVerdict) {
  switch (verdict) {
    case 'allow':
      return <CheckCircleOutlined />;
    case 'redact_and_allow':
      return <SafetyCertificateOutlined />;
    case 'require_approval':
      return <ExclamationCircleOutlined />;
    case 'block':
      return <CloseCircleOutlined />;
  }
}

function severityTagColor(severity: DlpFindingSeverity): string {
  switch (severity) {
    case 'critical':
      return 'red';
    case 'high':
      return 'volcano';
    case 'medium':
      return 'gold';
    case 'low':
      return 'blue';
  }
}

function severityLabel(severity: DlpFindingSeverity, bi: EgressFirewallBiFn): string {
  switch (severity) {
    case 'critical':
      return bi('致命', 'Critical');
    case 'high':
      return bi('高危', 'High');
    case 'medium':
      return bi('中危', 'Medium');
    case 'low':
      return bi('低危', 'Low');
  }
}

function categoryLabel(category: EgressRuleCatalogCategory, bi: EgressFirewallBiFn): string {
  switch (category) {
    case 'api_secret':
      return bi('API 密钥', 'API Secret');
    case 'auth_credential':
      return bi('认证凭据', 'Auth Credential');
    case 'private_key':
      return bi('私钥材料', 'Private Key');
    case 'internal_topology':
      return bi('内网拓扑', 'Internal Topology');
    case 'bulk_pii':
      return bi('批量 PII / CSV', 'Bulk PII / CSV');
    case 'encoded_exfiltration':
      return bi('编码隐写外传', 'Encoded Exfiltration');
    case 'ssrf_guard':
      return bi('SSRF 防护', 'SSRF Guard');
    case 'domain_policy':
      return bi('域名策略', 'Domain Policy');
  }
}

function locationLabel(location: DlpFindingLocation, bi: EgressFirewallBiFn): string {
  switch (location) {
    case 'body':
      return bi('请求体 (Body)', 'Body');
    case 'header':
      return bi('请求头 (Header)', 'Header');
    case 'url_query':
      return bi('URL 查询串', 'URL Query');
  }
}

function reasonCodeLabel(code: EgressDestinationReasonCode, bi: EgressFirewallBiFn): string {
  switch (code) {
    case 'allowed_by_allowlist':
      return bi('命中白名单放行', 'Allowed by Allowlist');
    case 'allowed_no_allowlist':
      return bi('无白名单限制（公网放行）', 'Allowed (No Allowlist)');
    case 'invalid_url':
      return bi('无效 URL', 'Invalid URL');
    case 'unsupported_scheme':
      return bi('不支持的协议', 'Unsupported Scheme');
    case 'embedded_userinfo':
      return bi('禁止 URL 内嵌凭据', 'Embedded Userinfo Blocked');
    case 'ssrf_cloud_metadata':
      return bi('云元数据 SSRF 拦截', 'Cloud Metadata SSRF');
    case 'ssrf_loopback':
      return bi('环回地址 SSRF 拦截', 'Loopback SSRF');
    case 'ssrf_private_network':
      return bi('私网地址 SSRF 拦截', 'Private Network SSRF');
    case 'ssrf_link_local':
      return bi('链路本地 SSRF 拦截', 'Link-Local SSRF');
    case 'ssrf_ula':
      return bi('IPv6 ULA SSRF 拦截', 'IPv6 ULA SSRF');
    case 'ssrf_cgnat':
      return bi('CGNAT 地址 SSRF 拦截', 'CGNAT SSRF');
    case 'ssrf_restricted_network':
      return bi('受限网段 SSRF 拦截', 'Restricted Network SSRF');
    case 'denied_by_rule':
      return bi('命中拒绝规则', 'Denied by Rule');
    case 'denied_override_allow':
      return bi('拒绝规则覆盖白名单', 'Deny Overrides Allow');
    case 'not_in_allowlist':
      return bi('不在白名单内', 'Not in Allowlist');
    case 'zero_egress_policy':
      return bi('严格零出站策略拦截', 'Zero-Egress Policy');
  }
}

function riskGaugeTone(score: number): 'success' | 'warning' | 'danger' {
  if (score >= 70) return 'danger';
  if (score >= 30) return 'warning';
  return 'success';
}

function presetLabel(id: EgressPolicyPresetId, bi: EgressFirewallBiFn): string {
  switch (id) {
    case 'strict_zero_egress':
      return bi('严格零出站 (strict_zero_egress)', 'Strict Zero Egress (strict_zero_egress)');
    case 'enterprise_saas_allowlist':
      return bi(
        '企业 SaaS 白名单 (enterprise_saas_allowlist)',
        'Enterprise SaaS Allowlist (enterprise_saas_allowlist)',
      );
    case 'dev_git_and_registry':
      return bi(
        '研发仓库与包源 (dev_git_and_registry)',
        'Dev Git & Registry (dev_git_and_registry)',
      );
  }
}

export function EgressFirewallPanel({ canManage }: EgressFirewallPanelProps = {}) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const bi: EgressFirewallBiFn = useCallback(
    (zh: string, en: string) => (isEn ? en : zh),
    [isEn],
  );

  const authUser = useAuthStore((s) => s.user);
  const effectiveCanManage = canManage ?? isAdminUser(authUser);

  // ── Race guards & abort controllers ──────────────────────────────────────
  const presetsGuard = useRaceGuard();
  const inspectGuard = useRaceGuard();
  const batchGuard = useRaceGuard();

  const presetsAbortRef = useRef<AbortController | null>(null);
  const inspectAbortRef = useRef<AbortController | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      presetsAbortRef.current?.abort();
      inspectAbortRef.current?.abort();
      batchAbortRef.current?.abort();
    };
  }, []);

  // ── Section 1: Presets & Rule Catalog state ──────────────────────────────
  const [presetsData, setPresetsData] = useState<EgressFirewallPresetsResponse | null>(null);
  const [presetsLoading, setPresetsLoading] = useState(true);
  const [presetsError, setPresetsError] = useState<string | null>(null);

  const limits: EgressFirewallLimits = presetsData?.limits ?? DEFAULT_EGRESS_LIMITS;
  const presetsList = useMemo(() => presetsData?.presets ?? [], [presetsData]);
  const rulesList = useMemo(() => presetsData?.rules ?? [], [presetsData]);

  // ── Section 2: Live Outbound Request & DLP Inspector state ───────────────
  const [inspectorMethod, setInspectorMethod] = useState<EgressHttpMethod>('POST');
  const [inspectorUrl, setInspectorUrl] = useState(
    'https://api.github.com/repos/acme-corp/service/releases',
  );
  const [inspectorPreset, setInspectorPreset] = useState<EgressPolicyPresetId>(
    'enterprise_saas_allowlist',
  );
  const [inspectorHeadersText, setInspectorHeadersText] = useState(
    'Content-Type: application/json',
  );
  const [inspectorBodyText, setInspectorBodyText] = useState('');
  const [inspectorAllowDomainsText, setInspectorAllowDomainsText] = useState('');
  const [inspectorDenyDomainsText, setInspectorDenyDomainsText] = useState('');
  const [inspectorCustomDomainsActive, setInspectorCustomDomainsActive] = useState(false);
  const [inspectorAllowPrivateNetwork, setInspectorAllowPrivateNetwork] = useState(false);
  const [inspectorBlockOnHighRisk, setInspectorBlockOnHighRisk] = useState(true);
  const [inspectorMaxEmailCount, setInspectorMaxEmailCount] = useState<number>(
    DEFAULT_EGRESS_LIMITS.defaultMaxEmailCount,
  );
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspectResult, setInspectResult] = useState<InspectEgressPayloadResponse | null>(null);

  // ── Section 3: Batch Domain Policy Tester state ──────────────────────────
  const [batchPreset, setBatchPreset] = useState<BatchPresetSelectValue>(
    'enterprise_saas_allowlist',
  );
  const [batchAllowDomainsText, setBatchAllowDomainsText] = useState('');
  const [batchDenyDomainsText, setBatchDenyDomainsText] = useState('');
  const [batchAllowPrivateNetwork, setBatchAllowPrivateNetwork] = useState(false);
  const [batchUrlsText, setBatchUrlsText] = useState(SAMPLE_BATCH_TEST_URLS.join('\n'));
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [batchResult, setBatchResult] = useState<TestEgressPolicyResponse | null>(null);
  const [batchMatrixFilter, setBatchMatrixFilter] = useState<BatchMatrixFilter>('all');

  // ── Load presets from backend ────────────────────────────────────────────
  const loadPresets = useCallback(async () => {
    presetsAbortRef.current?.abort();
    const controller = new AbortController();
    presetsAbortRef.current = controller;
    const seq = presetsGuard.next();

    setPresetsLoading(true);
    setPresetsError(null);
    try {
      const res = await getEgressFirewallPresets(controller.signal);
      if (!presetsGuard.isLatest(seq) || controller.signal.aborted) return;
      setPresetsData(res);
    } catch (err) {
      if (isCancel(err) || controller.signal.aborted || !presetsGuard.isLatest(seq)) return;
      setPresetsError(
        getErrMsg(
          err,
          bi('加载出站防火墙预设目录失败', 'Failed to load egress firewall presets'),
        ),
      );
    } finally {
      if (presetsGuard.isLatest(seq)) {
        setPresetsLoading(false);
      }
    }
  }, [bi, presetsGuard]);

  useEffect(() => {
    void loadPresets();
  }, [loadPresets]);

  // ── Preset loading helpers ───────────────────────────────────────────────
  const handleLoadPresetIntoInspector = useCallback(
    (preset: EgressFirewallPresetItem) => {
      setInspectorPreset(preset.id);
      setInspectorAllowDomainsText(preset.allowDomains.join('\n'));
      setInspectorDenyDomainsText(preset.denyDomains.join('\n'));
      setInspectorCustomDomainsActive(false);
      setInspectorAllowPrivateNetwork(preset.allowPrivateNetwork);
      setInspectorBlockOnHighRisk(preset.blockOnHighRisk);
      setInspectorMaxEmailCount(preset.maxEmailCount);
      setInspectError(null);
      message.success(
        bi(
          `已将预设「${preset.nameZh}」载入实时检查器`,
          `Loaded preset "${preset.name}" into Live Inspector`,
        ),
      );
    },
    [bi],
  );

  const handleLoadPresetIntoBatchTester = useCallback(
    (preset: EgressFirewallPresetItem) => {
      setBatchPreset(preset.id);
      setBatchAllowDomainsText(preset.allowDomains.join('\n'));
      setBatchDenyDomainsText(preset.denyDomains.join('\n'));
      setBatchAllowPrivateNetwork(preset.allowPrivateNetwork);
      setBatchError(null);
      message.success(
        bi(
          `已将预设「${preset.nameZh}」载入批量策略测试器`,
          `Loaded preset "${preset.name}" into Batch Policy Tester`,
        ),
      );
    },
    [bi],
  );

  const handleApplyInspectorSample = useCallback(
    (sample: InspectorSampleScenario) => {
      setInspectorMethod(sample.method);
      setInspectorUrl(sample.targetUrl);
      setInspectorHeadersText(sample.headersText);
      setInspectorBodyText(sample.bodyText);
      if (sample.policyPreset) {
        setInspectorPreset(sample.policyPreset);
        const matched = presetsList.find((p) => p.id === sample.policyPreset);
        if (matched) {
          setInspectorAllowDomainsText(matched.allowDomains.join('\n'));
          setInspectorDenyDomainsText(matched.denyDomains.join('\n'));
          setInspectorAllowPrivateNetwork(matched.allowPrivateNetwork);
          setInspectorBlockOnHighRisk(matched.blockOnHighRisk);
          setInspectorMaxEmailCount(matched.maxEmailCount);
        }
        setInspectorCustomDomainsActive(false);
      }
      setInspectError(null);
    },
    [presetsList],
  );

  const handleInspectorPresetSelectChange = useCallback(
    (nextPresetId: EgressPolicyPresetId) => {
      setInspectorPreset(nextPresetId);
      const matched = presetsList.find((p) => p.id === nextPresetId);
      if (matched) {
        setInspectorAllowDomainsText(matched.allowDomains.join('\n'));
        setInspectorDenyDomainsText(matched.denyDomains.join('\n'));
        setInspectorAllowPrivateNetwork(matched.allowPrivateNetwork);
        setInspectorBlockOnHighRisk(matched.blockOnHighRisk);
        setInspectorMaxEmailCount(matched.maxEmailCount);
      }
      setInspectorCustomDomainsActive(false);
    },
    [presetsList],
  );

  const handleResetInspector = useCallback(() => {
    setInspectorMethod('POST');
    setInspectorUrl('https://api.github.com/repos/acme-corp/service/releases');
    setInspectorPreset('enterprise_saas_allowlist');
    setInspectorHeadersText('Content-Type: application/json');
    setInspectorBodyText('');
    setInspectorAllowDomainsText('');
    setInspectorDenyDomainsText('');
    setInspectorCustomDomainsActive(false);
    setInspectorAllowPrivateNetwork(false);
    setInspectorBlockOnHighRisk(true);
    setInspectorMaxEmailCount(limits.defaultMaxEmailCount);
    setInspectError(null);
    setInspectResult(null);
  }, [limits.defaultMaxEmailCount]);

  // ── Run Live Outbound & DLP Inspector ────────────────────────────────────
  const handleRunInspect = useCallback(async () => {
    const trimmedUrl = inspectorUrl.trim();
    if (!trimmedUrl) {
      setInspectError(
        bi('请输入待检查的目标出站 URL。', 'Please enter a target outbound URL to inspect.'),
      );
      return;
    }

    inspectAbortRef.current?.abort();
    const controller = new AbortController();
    inspectAbortRef.current = controller;
    const seq = inspectGuard.next();

    const parsedHeaders = parseHeadersInput(inspectorHeadersText);
    const payload: InspectEgressPayloadRequest = {
      targetUrl: trimmedUrl,
      method: inspectorMethod,
      policyPreset: inspectorPreset,
      allowPrivateNetwork: inspectorAllowPrivateNetwork,
      blockOnHighRisk: inspectorBlockOnHighRisk,
      maxEmailCount: inspectorMaxEmailCount,
    };
    if (Object.keys(parsedHeaders).length > 0) {
      payload.headers = parsedHeaders;
    }
    if (inspectorBodyText.length > 0) {
      payload.bodyText = inspectorBodyText;
    }
    if (inspectorCustomDomainsActive) {
      payload.allowDomains = parseDomainPatternsInput(
        inspectorAllowDomainsText,
        limits.maxDomainPatterns,
      );
      payload.denyDomains = parseDomainPatternsInput(
        inspectorDenyDomainsText,
        limits.maxDomainPatterns,
      );
    }

    setInspectLoading(true);
    setInspectError(null);
    try {
      const res = await inspectEgressPayload(payload, controller.signal);
      if (!inspectGuard.isLatest(seq) || controller.signal.aborted) return;
      setInspectResult(res);
    } catch (err) {
      if (isCancel(err) || controller.signal.aborted || !inspectGuard.isLatest(seq)) return;
      setInspectError(
        getErrMsg(
          err,
          bi('出站请求与 DLP 扫描失败', 'Outbound request & DLP inspection failed'),
        ),
      );
    } finally {
      if (inspectGuard.isLatest(seq)) {
        setInspectLoading(false);
      }
    }
  }, [
    bi,
    inspectGuard,
    inspectorAllowDomainsText,
    inspectorAllowPrivateNetwork,
    inspectorBlockOnHighRisk,
    inspectorBodyText,
    inspectorCustomDomainsActive,
    inspectorDenyDomainsText,
    inspectorHeadersText,
    inspectorMaxEmailCount,
    inspectorMethod,
    inspectorPreset,
    inspectorUrl,
    limits.maxDomainPatterns,
  ]);

  // ── Copy Redacted Preview ────────────────────────────────────────────────
  const handleCopyRedactedPreview = useCallback(async () => {
    const text = inspectResult?.redactedPreview ?? '';
    const ok = await copyText(text);
    if (ok) {
      message.success(
        bi('已复制脱敏后的载荷预览', 'Copied redacted preview to clipboard'),
      );
    } else {
      message.error(
        bi('复制失败，请检查浏览器剪贴板权限', 'Copy failed. Check clipboard permissions.'),
      );
    }
  }, [bi, inspectResult]);

  // ── Run Batch Domain Allowlist / Denylist Tester ─────────────────────────
  const parsedBatchUrls = useMemo(
    () => parseCandidateUrlsInput(batchUrlsText),
    [batchUrlsText],
  );
  const batchUrlOverflow = parsedBatchUrls.length > limits.maxBatchUrls;

  const handleBatchPresetChange = useCallback(
    (next: BatchPresetSelectValue) => {
      setBatchPreset(next);
      if (next !== CUSTOM_ONLY_PRESET_VALUE) {
        const matched = presetsList.find((p) => p.id === next);
        if (matched) {
          setBatchAllowDomainsText(matched.allowDomains.join('\n'));
          setBatchDenyDomainsText(matched.denyDomains.join('\n'));
          setBatchAllowPrivateNetwork(matched.allowPrivateNetwork);
        }
      }
    },
    [presetsList],
  );

  const handleRunBatchTest = useCallback(async () => {
    const urls = parseCandidateUrlsInput(batchUrlsText);
    if (urls.length === 0) {
      setBatchError(
        bi(
          '请至少粘贴 1 条候选出站 URL（每行一条）。',
          'Paste at least 1 candidate outbound URL (one per line).',
        ),
      );
      return;
    }
    if (urls.length > limits.maxBatchUrls) {
      setBatchError(
        bi(
          `单次最多测试 ${limits.maxBatchUrls} 条 URL，当前已输入 ${urls.length} 条。`,
          `Up to ${limits.maxBatchUrls} URLs are supported per batch (currently ${urls.length}).`,
        ),
      );
      return;
    }

    batchAbortRef.current?.abort();
    const controller = new AbortController();
    batchAbortRef.current = controller;
    const seq = batchGuard.next();

    const parsedAllow = parseDomainPatternsInput(
      batchAllowDomainsText,
      limits.maxDomainPatterns,
    );
    const parsedDeny = parseDomainPatternsInput(
      batchDenyDomainsText,
      limits.maxDomainPatterns,
    );

    const payload: TestEgressPolicyRequest = {
      urls,
      allowPrivateNetwork: batchAllowPrivateNetwork,
    };
    if (batchPreset !== CUSTOM_ONLY_PRESET_VALUE) {
      payload.policyPreset = batchPreset;
      if (batchAllowDomainsText.trim().length > 0) {
        payload.allowDomains = parsedAllow;
      }
      if (batchDenyDomainsText.trim().length > 0) {
        payload.denyDomains = parsedDeny;
      }
    } else {
      payload.allowDomains = parsedAllow;
      payload.denyDomains = parsedDeny;
    }

    setBatchLoading(true);
    setBatchError(null);
    try {
      const res = await testEgressPolicy(payload, controller.signal);
      if (!batchGuard.isLatest(seq) || controller.signal.aborted) return;
      setBatchResult(res);
      setBatchMatrixFilter('all');
    } catch (err) {
      if (isCancel(err) || controller.signal.aborted || !batchGuard.isLatest(seq)) return;
      setBatchError(
        getErrMsg(
          err,
          bi('批量域名策略测试失败', 'Batch domain policy test failed'),
        ),
      );
    } finally {
      if (batchGuard.isLatest(seq)) {
        setBatchLoading(false);
      }
    }
  }, [
    batchAllowDomainsText,
    batchAllowPrivateNetwork,
    batchDenyDomainsText,
    batchGuard,
    batchPreset,
    batchUrlsText,
    bi,
    limits.maxBatchUrls,
    limits.maxDomainPatterns,
  ]);

  // ── Derived display values ───────────────────────────────────────────────
  const bodyByteCount = useMemo(
    () => utf8ByteLength(inspectorBodyText),
    [inspectorBodyText],
  );
  const bodyOverInspectLimit = bodyByteCount > limits.maxInspectBytes;

  const dlpCategorySummary = useMemo(
    () => summarizeDlpCategories(inspectResult?.dlpFindings ?? []),
    [inspectResult],
  );

  const dlpFindingRows = useMemo(
    () =>
      (inspectResult?.dlpFindings ?? []).map((item, idx) => ({
        ...item,
        _rowKey: `${item.ruleId}-${item.location}-${item.fieldName ?? 'none'}-${idx}`,
      })),
    [inspectResult],
  );

  const filteredBatchResults = useMemo(() => {
    const rows = batchResult?.results ?? [];
    switch (batchMatrixFilter) {
      case 'blocked':
        return rows.filter((r) => !r.decision.allowed);
      case 'allowed':
        return rows.filter((r) => r.decision.allowed);
      case 'ssrf':
        return rows.filter((r) => r.decision.ssrfBlocked || r.decision.isCloudMetadata);
      case 'conflict':
        return rows.filter((r) => r.decision.denyOverridesAllow);
      default:
        return rows;
    }
  }, [batchMatrixFilter, batchResult]);

  // ── Table column definitions ─────────────────────────────────────────────
  const ruleCatalogColumns: TableProps<EgressFirewallRuleItem>['columns'] = useMemo(
    () => [
      {
        title: bi('规则 ID 与类别', 'Rule ID & Category'),
        key: 'rule',
        render: (_v, row) => (
          <Space orientation="vertical" size={2}>
            <Text code className="acf-ef-mono">
              {row.id}
            </Text>
            <Tag>{categoryLabel(row.category, bi)}</Tag>
          </Space>
        ),
      },
      {
        title: bi('严重度', 'Severity'),
        dataIndex: 'severity',
        key: 'severity',
        width: 100,
        render: (sev: DlpFindingSeverity) => (
          <Tag color={severityTagColor(sev)}>{severityLabel(sev, bi)}</Tag>
        ),
      },
      {
        title: bi('规则说明', 'Description'),
        key: 'desc',
        render: (_v, row) => (
          <Space orientation="vertical" size={2}>
            <Text strong>{isEn ? row.title : row.titleZh}</Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {isEn ? row.description : row.descriptionZh}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('默认裁决', 'Default Verdict'),
        dataIndex: 'defaultAction',
        key: 'defaultAction',
        width: 170,
        align: 'right',
        render: (verdict: EgressFirewallVerdict) => (
          <Tag color={verdictTagColor(verdict)}>{verdictLabel(verdict, bi)}</Tag>
        ),
      },
    ],
    [bi, isEn],
  );

  const dlpFindingsColumns: TableProps<DlpFindingItem & { _rowKey: string }>['columns'] = useMemo(
    () => [
      {
        title: bi('规则与分类', 'Rule & Category'),
        key: 'category',
        render: (_v, row) => (
          <Space orientation="vertical" size={2}>
            <Tag color="geekblue">{categoryLabel(row.category, bi)}</Tag>
            <Text code className="acf-ef-mono" style={{ fontSize: 12 }}>
              {row.ruleId}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('严重度', 'Severity'),
        dataIndex: 'severity',
        key: 'severity',
        width: 100,
        render: (sev: DlpFindingSeverity) => (
          <Tag color={severityTagColor(sev)}>{severityLabel(sev, bi)}</Tag>
        ),
      },
      {
        title: bi('位置 / 字段', 'Location / Field'),
        key: 'location',
        width: 150,
        render: (_v, row) => (
          <Space orientation="vertical" size={2}>
            <Tag>{locationLabel(row.location, bi)}</Tag>
            {row.fieldName ? (
              <Text code className="acf-ef-mono" style={{ fontSize: 12 }}>
                {row.fieldName}
              </Text>
            ) : null}
          </Space>
        ),
      },
      {
        title: bi('命中 / 权重', 'Matches / Weight'),
        key: 'count',
        width: 120,
        render: (_v, row) => (
          <span className="acf-ef-mono">
            ×{row.count} (+{row.weight})
          </span>
        ),
      },
      {
        title: bi('脱敏片段（绝不回显明文）', 'Masked Snippet (Never Raw)'),
        dataIndex: 'maskedSnippet',
        key: 'maskedSnippet',
        render: (snippet: string) => (
          <span className="acf-ef-masked-snippet" data-testid="egress-masked-snippet">
            {snippet}
          </span>
        ),
      },
      {
        title: bi('判定原因', 'Reason'),
        dataIndex: 'reason',
        key: 'reason',
        render: (reason: string) => <Text style={{ fontSize: 12 }}>{reason}</Text>,
      },
    ],
    [bi],
  );

  const batchMatrixColumns: TableProps<TestEgressPolicyResultItem>['columns'] = useMemo(
    () => [
      {
        title: '#',
        dataIndex: 'index',
        key: 'index',
        width: 56,
        render: (idx: number) => <span className="acf-ef-mono">{idx + 1}</span>,
      },
      {
        title: bi('候选 URL（已剥离凭据）', 'Candidate URL (Sanitized)'),
        dataIndex: 'inputUrl',
        key: 'inputUrl',
        render: (url: string, row) => (
          <Space orientation="vertical" size={2}>
            <Text code className="acf-ef-mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>
              {url}
            </Text>
            {row.decision.host ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {row.decision.scheme ?? '—'}://{row.decision.host}
                {row.decision.port ? `:${row.decision.port}` : ''}
                {row.decision.addressCategory ? ` · ${row.decision.addressCategory}` : ''}
              </Text>
            ) : null}
          </Space>
        ),
      },
      {
        title: bi('裁决与高危标记', 'Verdict & Risk Flags'),
        key: 'verdict',
        width: 230,
        render: (_v, row) => {
          const d = row.decision;
          return (
            <Space size={4} wrap>
              <Tag
                color={d.allowed ? 'success' : 'error'}
                icon={d.allowed ? <CheckCircleOutlined /> : <StopOutlined />}
              >
                {d.allowed ? bi('放行', 'ALLOW') : bi('拦截', 'BLOCK')}
              </Tag>
              {d.isCloudMetadata ? (
                <Tag color="red" icon={<FireOutlined />}>
                  {bi('云元数据 SSRF', 'CLOUD METADATA')}
                </Tag>
              ) : null}
              {d.ssrfBlocked && !d.isCloudMetadata ? (
                <Tag color="volcano" icon={<WarningOutlined />}>
                  {bi('SSRF 拦截', 'SSRF BLOCKED')}
                </Tag>
              ) : null}
              {d.denyOverridesAllow ? (
                <Tag color="orange" icon={<ExclamationCircleOutlined />}>
                  {bi('拒绝覆盖白名单', 'DENY OVERRIDES ALLOW')}
                </Tag>
              ) : null}
            </Space>
          );
        },
      },
      {
        title: bi('原因码与说明', 'Reason Code & Detail'),
        key: 'reason',
        render: (_v, row) => (
          <Space orientation="vertical" size={2}>
            <Tag className="acf-ef-mono">{reasonCodeLabel(row.decision.reasonCode, bi)}</Tag>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {row.decision.reason}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('命中规则模式', 'Matched Patterns'),
        key: 'patterns',
        width: 210,
        render: (_v, row) => {
          const d = row.decision;
          if (!d.matchedDenyPattern && !d.matchedAllowPattern) {
            return <Text type="secondary">—</Text>;
          }
          return (
            <Space orientation="vertical" size={2}>
              {d.matchedDenyPattern ? (
                <Tag color="red" className="acf-ef-mono">
                  {bi('拒绝: ', 'Deny: ')}
                  {d.matchedDenyPattern}
                </Tag>
              ) : null}
              {d.matchedAllowPattern ? (
                <Tag color="green" className="acf-ef-mono">
                  {bi('允许: ', 'Allow: ')}
                  {d.matchedAllowPattern}
                </Tag>
              ) : null}
            </Space>
          );
        },
      },
    ],
    [bi],
  );

  const listSep = bi('、', ', ');

  return (
    <div className="acf-ef-root" data-testid="egress-firewall-panel">
      {/* ── Top Hero / Overview Bar ─────────────────────────────────────── */}
      <div className="acf-ef-hero">
        <div className="acf-ef-hero-copy">
          <div className="acf-ef-hero-title">
            <SafetyCertificateOutlined />
            <span>
              {bi(
                '出站域名白名单与 DLP 防外泄防火墙',
                'Outbound Egress Allowlist & DLP Exfiltration Firewall',
              )}
            </span>
            <span
              className={
                effectiveCanManage
                  ? 'acf-ef-pill acf-ef-pill--info'
                  : 'acf-ef-pill'
              }
              data-testid="egress-posture-badge"
            >
              {effectiveCanManage
                ? bi('治理模式 · 预设与演练就绪', 'Governance Ready')
                : bi('零副作用演练模式', 'Dry-Run Simulation Mode')}
            </span>
          </div>
          <div className="acf-ef-hero-desc">
            {bi(
              '在代理外发 HTTP/Webhook 请求前执行 SSRF 云元数据硬拦截、拒绝优先的域名白名单裁决及密钥/私钥/批量 PII 脱敏扫描；全链路仅输出脱敏片段，不落库原始凭据。',
              'Enforce hard cloud-metadata SSRF blocking, deny-overrides-allow domain allowlists, and secret/key/bulk-PII DLP inspection before outbound requests leave the sandbox. Never echoes raw secrets.',
            )}
          </div>
          <div className="acf-ef-hero-meta">
            <span className="acf-ef-pill acf-ef-mono">
              {bi('最大扫描载荷: ', 'Max Payload: ')}
              {formatByteSize(limits.maxInspectBytes)}
            </span>
            <span className="acf-ef-pill acf-ef-mono">
              {bi('批量上限: ', 'Batch Limit: ')}
              {limits.maxBatchUrls} URLs
            </span>
            <span className="acf-ef-pill acf-ef-mono">
              {bi('域名模式上限: ', 'Pattern Limit: ')}
              {limits.maxDomainPatterns}
            </span>
            <span className="acf-ef-pill acf-ef-mono">
              {bi('内置规则: ', 'Built-in Rules: ')}
              {rulesList.length}
            </span>
          </div>
        </div>
        <div className="acf-ef-hero-actions">
          <Button
            icon={<ReloadOutlined />}
            loading={presetsLoading}
            data-testid="egress-refresh-presets-btn"
            onClick={() => void loadPresets()}
          >
            {bi('刷新预设目录', 'Refresh Presets')}
          </Button>
        </div>
      </div>

      {/* ── Section 1: Built-in Enterprise Egress/DLP Presets Selector ──── */}
      <section className="acf-ef-section" data-testid="egress-presets-section">
        <div className="acf-ef-section-head">
          <div>
            <div className="acf-ef-section-title">
              <SafetyOutlined />
              <span>
                {bi(
                  '1. 企业内置出站与 DLP 策略预设',
                  '1. Built-in Enterprise Egress & DLP Presets',
                )}
              </span>
            </div>
            <div className="acf-ef-section-sub">
              {bi(
                '选择零出站、企业 SaaS 白名单或研发包源预设，一键载入下方实时检查器或批量测试矩阵。',
                'Select zero-egress, enterprise SaaS allowlist, or developer registry posture and load into the live inspector or batch tester in one click.',
              )}
            </div>
          </div>
        </div>

        {presetsError ? (
          <StateError
            title={bi('预设目录加载失败', 'Failed to Load Egress Presets')}
            error={new Error(presetsError)}
            onRetry={() => void loadPresets()}
          />
        ) : presetsLoading && presetsList.length === 0 ? (
          <Skeleton active paragraph={{ rows: 4 }} />
        ) : presetsList.length === 0 ? (
          <Empty
            description={bi(
              '暂未返回内置出站策略预设',
              'No built-in egress firewall presets available',
            )}
          />
        ) : (
          <div className="acf-ef-presets-grid" data-testid="egress-presets-grid">
            {presetsList.map((preset) => {
              const isActive = inspectorPreset === preset.id;
              return (
                <article
                  key={preset.id}
                  className={
                    isActive
                      ? 'acf-ef-preset-card acf-ef-preset-card--active'
                      : 'acf-ef-preset-card'
                  }
                  data-testid={`egress-preset-card-${preset.id}`}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div className="acf-ef-preset-head">
                      <div>
                        <div className="acf-ef-preset-name">
                          {isEn ? preset.name : preset.nameZh}
                        </div>
                        <div className="acf-ef-preset-id acf-ef-mono">{preset.id}</div>
                      </div>
                      <span className={posturePillClass(preset.riskPosture)}>
                        {postureLabel(preset.riskPosture, bi)}
                      </span>
                    </div>

                    <div className="acf-ef-preset-desc">
                      {isEn ? preset.description : preset.descriptionZh}
                    </div>

                    <div className="acf-ef-preset-facts">
                      <Tag color={preset.blockOnHighRisk ? 'red' : 'gold'}>
                        {preset.blockOnHighRisk
                          ? bi('高危即拦截', 'Block High Risk')
                          : bi('高危转审批/脱敏', 'Soft High Risk')}
                      </Tag>
                      <Tag color={preset.allowPrivateNetwork ? 'orange' : 'green'}>
                        {preset.allowPrivateNetwork
                          ? bi('允许私网（仍禁元数据）', 'Private Net (Metadata Blocked)')
                          : bi('全私网禁连', 'Private Net Blocked')}
                      </Tag>
                      <Tag className="acf-ef-mono">
                        {bi(`邮箱阈值 ≤ ${preset.maxEmailCount}`, `Max Emails ≤ ${preset.maxEmailCount}`)}
                      </Tag>
                    </div>

                    <div className="acf-ef-preset-domains">
                      <div className="acf-ef-preset-domain-row">
                        <Text strong style={{ fontSize: 12 }}>
                          {bi('白名单: ', 'Allow: ')}
                        </Text>
                        {preset.allowDomains.length === 0 ? (
                          <Tag color="red">
                            {bi('无（默认全拒绝）', 'None (Zero Egress)')}
                          </Tag>
                        ) : (
                          <>
                            {preset.allowDomains.slice(0, 3).map((d) => (
                              <Tag key={d} color="green" className="acf-ef-mono">
                                {d}
                              </Tag>
                            ))}
                            {preset.allowDomains.length > 3 ? (
                              <Tag className="acf-ef-mono">
                                +{preset.allowDomains.length - 3}
                              </Tag>
                            ) : null}
                          </>
                        )}
                      </div>
                      <div className="acf-ef-preset-domain-row">
                        <Text strong style={{ fontSize: 12 }}>
                          {bi('黑名单: ', 'Deny: ')}
                        </Text>
                        {preset.denyDomains.length === 0 ? (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {bi('仅默认 SSRF 防护', 'Default SSRF guard only')}
                          </Text>
                        ) : (
                          <>
                            {preset.denyDomains.slice(0, 3).map((d) => (
                              <Tag key={d} color="red" className="acf-ef-mono">
                                {d}
                              </Tag>
                            ))}
                            {preset.denyDomains.length > 3 ? (
                              <Tag className="acf-ef-mono">
                                +{preset.denyDomains.length - 3}
                              </Tag>
                            ) : null}
                          </>
                        )}
                      </div>
                      {preset.recommendedFor.length > 0 ? (
                        <div className="acf-ef-preset-domain-row">
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {bi('适用场景: ', 'Recommended: ')}
                            {preset.recommendedFor.join(listSep)}
                          </Text>
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <div className="acf-ef-preset-footer">
                    <Button
                      type={isActive ? 'primary' : 'default'}
                      size="small"
                      icon={<ScanOutlined />}
                      data-testid={`egress-preset-load-${preset.id}`}
                      onClick={() => handleLoadPresetIntoInspector(preset)}
                    >
                      {bi('载入检查器', 'Load into Inspector')}
                    </Button>
                    <Button
                      size="small"
                      icon={<GlobalOutlined />}
                      data-testid={`egress-preset-batch-${preset.id}`}
                      onClick={() => handleLoadPresetIntoBatchTester(preset)}
                    >
                      {bi('载入批量测试', 'Load into Tester')}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {rulesList.length > 0 ? (
          <Collapse
            size="small"
            items={[
              {
                key: 'rule-catalog',
                label: bi(
                  `查看内置 SSRF 与 DLP 检测规则目录（${rulesList.length} 条）`,
                  `Built-in SSRF & DLP Detection Rule Catalog (${rulesList.length} rules)`,
                ),
                children: (
                  <Table<EgressFirewallRuleItem>
                    rowKey="id"
                    size="small"
                    pagination={false}
                    dataSource={rulesList}
                    columns={ruleCatalogColumns}
                    scroll={{ x: 'max-content' }}
                  />
                ),
              },
            ]}
          />
        ) : null}
      </section>

      {/* ── Section 2: Live Outbound Request & DLP Exfiltration Inspector ─ */}
      <section className="acf-ef-section" data-testid="egress-inspector-section">
        <div className="acf-ef-section-head">
          <div>
            <div className="acf-ef-section-title">
              <ScanOutlined />
              <span>
                {bi(
                  '2. 实时出站请求与 DLP 防外泄检查器',
                  '2. Live Outbound Request & DLP Exfiltration Inspector',
                )}
              </span>
            </div>
            <div className="acf-ef-section-sub">
              {bi(
                '输入目标 URL、请求方法、请求头与载荷，或点击下方典型攻击/外泄样本，即刻评估风险分、SSRF 裁决、脱敏发现表与安全预览。',
                'Enter target URL, HTTP method, headers, and payload—or pick a quick-fill attack/exfil scenario—to evaluate verdict, risk score, SSRF decision, masked DLP findings, and redacted preview.',
              )}
            </div>
          </div>
        </div>

        {/* Sample quick-fill chips */}
        <div className="acf-ef-samples-bar" data-testid="egress-sample-chips">
          <span className="acf-ef-samples-label">
            <ThunderboltOutlined />{' '}
            {bi('快速填充典型演练样本:', 'Quick-fill scenarios:')}
          </span>
          {INSPECTOR_SAMPLE_SCENARIOS.map((sample) => (
            <button
              key={sample.id}
              type="button"
              className={`acf-ef-sample-chip acf-ef-sample-chip--${sample.tone}`}
              data-testid={`egress-sample-${sample.id}`}
              onClick={() => handleApplyInspectorSample(sample)}
            >
              {isEn ? sample.labelEn : sample.labelZh}
            </button>
          ))}
        </div>

        {/* Inspector Form */}
        <div className="acf-ef-form-grid">
          <div className="acf-ef-url-row">
            <div className="acf-ef-field">
              <label className="acf-ef-field-label" htmlFor="egress-inspect-method-select">
                {bi('HTTP 方法', 'HTTP Method')}
              </label>
              <Select<EgressHttpMethod>
                id="egress-inspect-method-select"
                data-testid="egress-inspect-method"
                value={inspectorMethod}
                onChange={setInspectorMethod}
                options={EGRESS_HTTP_METHODS.map((m) => ({ value: m, label: m }))}
              />
            </div>

            <div className="acf-ef-field">
              <label className="acf-ef-field-label" htmlFor="egress-inspect-url-input">
                {bi('目标出站 URL', 'Target Outbound URL')}
              </label>
              <Input
                id="egress-inspect-url-input"
                data-testid="egress-inspect-url"
                className="acf-ef-mono"
                maxLength={2048}
                placeholder="https://api.github.com/repos/org/project/issues"
                value={inspectorUrl}
                onChange={(e) => setInspectorUrl(e.target.value)}
                onPressEnter={() => void handleRunInspect()}
              />
            </div>

            <div className="acf-ef-field">
              <label className="acf-ef-field-label" htmlFor="egress-inspect-preset-select">
                {bi('策略预设', 'Policy Preset')}
              </label>
              <Select<EgressPolicyPresetId>
                id="egress-inspect-preset-select"
                data-testid="egress-inspect-preset"
                value={inspectorPreset}
                onChange={handleInspectorPresetSelectChange}
                options={EGRESS_POLICY_PRESET_IDS.map((id) => {
                  const found = presetsList.find((p) => p.id === id);
                  return {
                    value: id,
                    label: found ? (isEn ? found.name : found.nameZh) : presetLabel(id, bi),
                  };
                })}
              />
            </div>
          </div>

          <div className="acf-ef-field">
            <label className="acf-ef-field-label" htmlFor="egress-inspect-body-input">
              <span>{bi('出站载荷正文（Payload / Body）', 'Outbound Payload (Body)')}</span>
              <span
                className={
                  bodyOverInspectLimit
                    ? 'acf-ef-pill acf-ef-pill--warning acf-ef-mono'
                    : 'acf-ef-mono'
                }
              >
                {formatByteSize(bodyByteCount)} / {formatByteSize(limits.maxInspectBytes)}
              </span>
            </label>
            <TextArea
              id="egress-inspect-body-input"
              data-testid="egress-inspect-body"
              className="acf-ef-mono"
              rows={5}
              placeholder={bi(
                '粘贴 JSON / CSV / 表单 / 文本载荷以扫描 API 密钥、私钥、内网拓扑、批量邮箱与 Base64 隐写外传……',
                'Paste JSON, CSV, form, or text payload to scan for API keys, private keys, internal topology, bulk emails, and encoded exfiltration...',
              )}
              value={inspectorBodyText}
              onChange={(e) => setInspectorBodyText(e.target.value)}
            />
          </div>

          <Collapse
            size="small"
            items={[
              {
                key: 'inspector-advanced',
                label: bi(
                  '高级请求头与策略覆盖（Headers / 自定义白黑名单 / 私网与阈值）',
                  'Advanced Headers & Policy Overrides (Headers / Custom Domains / Thresholds)',
                ),
                children: (
                  <div className="acf-ef-form-grid">
                    <div className="acf-ef-field">
                      <label
                        className="acf-ef-field-label"
                        htmlFor="egress-inspect-headers-input"
                      >
                        {bi(
                          '请求头（每行 Key: Value，最多 50 条）',
                          'Request Headers (Key: Value per line, max 50)',
                        )}
                      </label>
                      <TextArea
                        id="egress-inspect-headers-input"
                        data-testid="egress-inspect-headers"
                        className="acf-ef-mono"
                        rows={2}
                        placeholder="Authorization: Bearer ...&#10;Content-Type: application/json"
                        value={inspectorHeadersText}
                        onChange={(e) => setInspectorHeadersText(e.target.value)}
                      />
                    </div>

                    <div className="acf-ef-two-col">
                      <div className="acf-ef-field">
                        <label
                          className="acf-ef-field-label"
                          htmlFor="egress-inspect-allow-domains"
                        >
                          {bi(
                            '覆盖白名单域名（每行或逗号分隔）',
                            'Override Allowlist Domains (line or comma separated)',
                          )}
                        </label>
                        <TextArea
                          id="egress-inspect-allow-domains"
                          data-testid="egress-inspect-allow-domains"
                          className="acf-ef-mono"
                          rows={2}
                          placeholder="api.github.com&#10;*.slack.com"
                          value={inspectorAllowDomainsText}
                          onChange={(e) => {
                            setInspectorAllowDomainsText(e.target.value);
                            setInspectorCustomDomainsActive(true);
                          }}
                        />
                      </div>

                      <div className="acf-ef-field">
                        <label
                          className="acf-ef-field-label"
                          htmlFor="egress-inspect-deny-domains"
                        >
                          {bi(
                            '覆盖黑名单域名（拒绝优先于白名单）',
                            'Override Denylist Domains (deny always overrides allow)',
                          )}
                        </label>
                        <TextArea
                          id="egress-inspect-deny-domains"
                          data-testid="egress-inspect-deny-domains"
                          className="acf-ef-mono"
                          rows={2}
                          placeholder="pastebin.com&#10;*.ngrok.io"
                          value={inspectorDenyDomainsText}
                          onChange={(e) => {
                            setInspectorDenyDomainsText(e.target.value);
                            setInspectorCustomDomainsActive(true);
                          }}
                        />
                      </div>
                    </div>

                    <div className="acf-ef-toggles-row">
                      <label className="acf-ef-toggle-item">
                        <Switch
                          size="small"
                          checked={inspectorBlockOnHighRisk}
                          onChange={setInspectorBlockOnHighRisk}
                          data-testid="egress-inspect-block-high-risk"
                        />
                        <span>
                          {bi('高危发现直接拦截 (blockOnHighRisk)', 'Block on High Risk')}
                        </span>
                      </label>

                      <Tooltip
                        title={bi(
                          '即使开启私网放行，169.254.169.254 等云元数据地址仍会被硬拦截。',
                          'Cloud metadata endpoints (e.g. 169.254.169.254) remain unconditionally blocked.',
                        )}
                      >
                        <label className="acf-ef-toggle-item">
                          <Switch
                            size="small"
                            checked={inspectorAllowPrivateNetwork}
                            onChange={setInspectorAllowPrivateNetwork}
                            data-testid="egress-inspect-allow-private"
                          />
                          <span>
                            {bi(
                              '允许内网地址（绝不放行云元数据）',
                              'Allow Private Network (Never Metadata)',
                            )}
                          </span>
                        </label>
                      </Tooltip>

                      <div className="acf-ef-toggle-item">
                        <span>{bi('批量邮箱阈值', 'Max Emails')}</span>
                        <InputNumber
                          size="small"
                          min={1}
                          max={500}
                          value={inspectorMaxEmailCount}
                          data-testid="egress-inspect-max-emails"
                          onChange={(val) =>
                            setInspectorMaxEmailCount(
                              typeof val === 'number' && Number.isFinite(val)
                                ? Math.max(1, Math.min(500, Math.round(val)))
                                : limits.defaultMaxEmailCount,
                            )
                          }
                        />
                      </div>
                    </div>
                  </div>
                ),
              },
            ]}
          />

          {inspectError ? (
            <Alert type="error" showIcon title={inspectError} data-testid="egress-inspect-error" />
          ) : null}

          <div className="acf-ef-actions-bar">
            <Space size={8} wrap>
              <Button
                type="primary"
                icon={<ScanOutlined />}
                loading={inspectLoading}
                data-testid="egress-inspect-submit-btn"
                onClick={() => void handleRunInspect()}
              >
                {bi('执行出站与 DLP 检查', 'Inspect Outbound Request')}
              </Button>
              <Button
                icon={<ClearOutlined />}
                disabled={inspectLoading}
                data-testid="egress-inspect-reset-btn"
                onClick={handleResetInspector}
              >
                {bi('重置', 'Reset')}
              </Button>
            </Space>

            {inspectorCustomDomainsActive ? (
              <Tag color="blue">
                {bi(
                  '已启用自定义白/黑名单覆盖',
                  'Custom allow/deny domain overrides active',
                )}
              </Tag>
            ) : null}
          </div>
        </div>

        {/* Inspector Results */}
        {inspectResult ? (
          <div className="acf-ef-result-stack" data-testid="egress-inspect-result">
            {/* Verdict Banner & Risk Score Gauge */}
            <div
              className="acf-ef-verdict-banner"
              data-verdict={inspectResult.verdict}
              data-testid="egress-inspect-verdict-banner"
            >
              <div className="acf-ef-verdict-main">
                <div className="acf-ef-verdict-headline">
                  <span
                    className="acf-ef-verdict-badge"
                    data-verdict={inspectResult.verdict}
                    data-testid="egress-inspect-verdict-badge"
                  >
                    {verdictIcon(inspectResult.verdict)}
                    <span>{verdictLabel(inspectResult.verdict, bi)}</span>
                  </span>
                  <Tag className="acf-ef-mono">
                    {bi('预设: ', 'Preset: ')}
                    {inspectResult.effectivePolicy.policyPreset}
                  </Tag>
                  <Tag className="acf-ef-mono">
                    {bi('已扫描: ', 'Scanned: ')}
                    {formatByteSize(inspectResult.inspectedBytes)}
                  </Tag>
                  {inspectResult.truncated ? (
                    <Tag color="warning" icon={<WarningOutlined />}>
                      {bi('载荷超长已截断扫描', 'Payload Truncated')}
                    </Tag>
                  ) : null}
                </div>
                <div className="acf-ef-verdict-sub">
                  {verdictDescription(inspectResult.verdict, bi)}
                </div>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {bi('评估时间: ', 'Evaluated at: ')}
                  {formatDateTime(inspectResult.evaluatedAt)}
                </Text>
              </div>

              {/* Risk Score Gauge (0..100) */}
              {(() => {
                const score = clampRiskScore(inspectResult.riskScore);
                const tone = riskGaugeTone(score);
                return (
                  <div
                    className="acf-ef-gauge-box"
                    role="meter"
                    aria-label={bi('出站外泄风险评分', 'Egress Exfiltration Risk Score')}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={score}
                    data-testid="egress-risk-gauge"
                  >
                    <div className="acf-ef-gauge-head">
                      <span className="acf-ef-gauge-label">
                        {bi('综合风险评分 (0–100)', 'Risk Score (0–100)')}
                      </span>
                      <span
                        className="acf-ef-gauge-value"
                        data-tone={tone}
                        data-testid="egress-risk-score-value"
                      >
                        {score}
                        <span style={{ fontSize: 13, fontWeight: 500 }}> / 100</span>
                      </span>
                    </div>
                    <div className="acf-ef-gauge-track">
                      <div
                        className="acf-ef-gauge-fill"
                        data-tone={tone}
                        style={{ transform: `scaleX(${score / 100})` }}
                      />
                    </div>
                    <div className="acf-ef-gauge-scale acf-ef-mono">
                      <span>0 {bi('低', 'Low')}</span>
                      <span>50 {bi('中', 'Med')}</span>
                      <span>100 {bi('危', 'Crit')}</span>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* SSRF / Destination Decision Card */}
            <div
              className="acf-ef-dest-card"
              data-blocked={String(!inspectResult.destinationDecision.allowed)}
              data-testid="egress-destination-card"
            >
              <div className="acf-ef-section-head">
                <Space size={8} wrap>
                  <GlobalOutlined />
                  <Text strong>
                    {bi('SSRF 与目标地址裁决', 'SSRF & Destination Decision')}
                  </Text>
                  <Tag
                    color={inspectResult.destinationDecision.allowed ? 'success' : 'error'}
                    data-testid="egress-destination-action-tag"
                  >
                    {inspectResult.destinationDecision.allowed
                      ? bi('目标放行 (ALLOW)', 'DESTINATION ALLOW')
                      : bi('目标拦截 (BLOCK)', 'DESTINATION BLOCK')}
                  </Tag>
                  <Tag className="acf-ef-mono">
                    {reasonCodeLabel(inspectResult.destinationDecision.reasonCode, bi)}
                  </Tag>
                  {inspectResult.destinationDecision.isCloudMetadata ? (
                    <Tag color="red" icon={<FireOutlined />} data-testid="egress-metadata-flag">
                      {bi('云元数据硬拦截', 'CLOUD METADATA BLOCKED')}
                    </Tag>
                  ) : null}
                  {inspectResult.destinationDecision.ssrfBlocked ? (
                    <Tag color="volcano" icon={<LockOutlined />} data-testid="egress-ssrf-flag">
                      {bi('SSRF 防护触发', 'SSRF GUARD TRIGGERED')}
                    </Tag>
                  ) : null}
                  {inspectResult.destinationDecision.denyOverridesAllow ? (
                    <Tag
                      color="orange"
                      icon={<ExclamationCircleOutlined />}
                      data-testid="egress-deny-override-flag"
                    >
                      {bi('拒绝覆盖白名单', 'DENY OVERRIDES ALLOW')}
                    </Tag>
                  ) : null}
                </Space>
              </div>

              <Text style={{ fontSize: 13 }}>{inspectResult.destinationDecision.reason}</Text>

              <div className="acf-ef-dest-grid">
                <div className="acf-ef-dest-cell">
                  <span className="acf-ef-dest-cell-label">
                    {bi('净化后 URL', 'Sanitized URL')}
                  </span>
                  <span className="acf-ef-dest-cell-val acf-ef-mono">
                    {inspectResult.destinationDecision.sanitizedUrl || '—'}
                  </span>
                </div>
                <div className="acf-ef-dest-cell">
                  <span className="acf-ef-dest-cell-label">
                    {bi('协议 / 主机 / 端口', 'Scheme / Host / Port')}
                  </span>
                  <span className="acf-ef-dest-cell-val acf-ef-mono">
                    {inspectResult.destinationDecision.scheme ?? '—'} ·{' '}
                    {inspectResult.destinationDecision.host ?? '—'}
                    {inspectResult.destinationDecision.port
                      ? `:${inspectResult.destinationDecision.port}`
                      : ''}
                  </span>
                </div>
                <div className="acf-ef-dest-cell">
                  <span className="acf-ef-dest-cell-label">
                    {bi('地址分类', 'Address Category')}
                  </span>
                  <span className="acf-ef-dest-cell-val acf-ef-mono">
                    {inspectResult.destinationDecision.addressCategory ?? '—'}
                  </span>
                </div>
                <div className="acf-ef-dest-cell">
                  <span className="acf-ef-dest-cell-label">
                    {bi('命中允许 / 拒绝模式', 'Matched Allow / Deny')}
                  </span>
                  <span className="acf-ef-dest-cell-val acf-ef-mono">
                    {bi('允许: ', 'Allow: ')}
                    {inspectResult.destinationDecision.matchedAllowPattern ?? '—'}
                    {' / '}
                    {bi('拒绝: ', 'Deny: ')}
                    {inspectResult.destinationDecision.matchedDenyPattern ?? '—'}
                  </span>
                </div>
              </div>
            </div>

            {/* Categorized DLP Findings Table */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="acf-ef-section-head">
                <Space size={8} wrap>
                  <LockOutlined />
                  <Text strong>
                    {bi(
                      `DLP 敏感数据外泄发现（${inspectResult.dlpFindings.length} 条）`,
                      `Categorized DLP Findings (${inspectResult.dlpFindings.length})`,
                    )}
                  </Text>
                  {dlpCategorySummary.map((item) => (
                    <Tag key={item.category} color={severityTagColor(item.maxSeverity)}>
                      {categoryLabel(item.category, bi)} ×{item.count}
                    </Tag>
                  ))}
                </Space>
                <span className="acf-ef-pill acf-ef-pill--warning">
                  {bi('仅展示脱敏片段', 'Masked Snippets Only')}
                </span>
              </div>

              {inspectResult.dlpFindings.length === 0 ? (
                <Alert
                  type="success"
                  showIcon
                  title={bi(
                    '未检出敏感凭据、密钥或批量外传特征',
                    'No DLP secret, credential, or bulk exfiltration findings detected',
                  )}
                />
              ) : (
                <Table<DlpFindingItem & { _rowKey: string }>
                  data-testid="egress-dlp-findings-table"
                  rowKey="_rowKey"
                  size="small"
                  pagination={false}
                  dataSource={dlpFindingRows}
                  columns={dlpFindingsColumns}
                  scroll={{ x: 'max-content' }}
                />
              )}
            </div>

            {/* Copyable Redacted Preview */}
            <div className="acf-ef-preview-box" data-testid="egress-redacted-preview">
              <div className="acf-ef-preview-head">
                <Space size={8}>
                  <SafetyCertificateOutlined />
                  <Text strong>
                    {bi('脱敏后载荷安全预览 (redactedPreview)', 'Redacted Payload Preview')}
                  </Text>
                </Space>
                <Button
                  size="small"
                  icon={<CopyOutlined />}
                  disabled={!inspectResult.redactedPreview}
                  data-testid="egress-copy-redacted-btn"
                  onClick={() => void handleCopyRedactedPreview()}
                >
                  {bi('复制脱敏预览', 'Copy Redacted Preview')}
                </Button>
              </div>
              <pre className="acf-ef-preview-pre">
                {inspectResult.redactedPreview ||
                  bi('（空载荷）', '(Empty payload)')}
              </pre>
            </div>
          </div>
        ) : null}
      </section>

      {/* ── Section 3: Batch Domain Allowlist / Denylist Policy Tester ──── */}
      <section className="acf-ef-section" data-testid="egress-batch-section">
        <div className="acf-ef-section-head">
          <div>
            <div className="acf-ef-section-title">
              <ExperimentOutlined />
              <span>
                {bi(
                  '3. 批量域名白名单 / 黑名单策略测试矩阵',
                  '3. Batch Domain Allowlist / Denylist Policy Tester',
                )}
              </span>
            </div>
            <div className="acf-ef-section-sub">
              {bi(
                `一次粘贴最多 ${limits.maxBatchUrls} 条候选 URL 与自定义白/黑名单，高亮标注 SSRF 拦截、拒绝覆盖白名单冲突与放行/拦截矩阵。`,
                `Paste up to ${limits.maxBatchUrls} candidate URLs with custom allowDomains/denyDomains to highlight SSRF blocks, deny-overrides-allow conflicts, and the allow/block matrix.`,
              )}
            </div>
          </div>
          <Button
            size="small"
            icon={<ThunderboltOutlined />}
            data-testid="egress-batch-load-sample-btn"
            onClick={() => {
              setBatchUrlsText(SAMPLE_BATCH_TEST_URLS.join('\n'));
              setBatchAllowDomainsText('api.github.com\nhooks.slack.com\npastebin.com');
              setBatchDenyDomainsText('pastebin.com\n*.ngrok.io');
              setBatchPreset(CUSTOM_ONLY_PRESET_VALUE);
              setBatchError(null);
            }}
          >
            {bi('填充混合冲突演练集', 'Load Mixed Conflict Matrix')}
          </Button>
        </div>

        <div className="acf-ef-form-grid">
          <div className="acf-ef-two-col">
            <div className="acf-ef-field">
              <label className="acf-ef-field-label" htmlFor="egress-batch-preset-select">
                {bi('基准策略预设（可选）', 'Base Policy Preset (Optional)')}
              </label>
              <Select<BatchPresetSelectValue>
                id="egress-batch-preset-select"
                data-testid="egress-batch-preset"
                value={batchPreset}
                onChange={handleBatchPresetChange}
                options={[
                  {
                    value: CUSTOM_ONLY_PRESET_VALUE,
                    label: bi(
                      '纯自定义规则（不套用基准预设）',
                      'Custom Only (No Base Preset)',
                    ),
                  },
                  ...EGRESS_POLICY_PRESET_IDS.map((id) => {
                    const found = presetsList.find((p) => p.id === id);
                    return {
                      value: id,
                      label: found ? (isEn ? found.name : found.nameZh) : presetLabel(id, bi),
                    };
                  }),
                ]}
              />
            </div>

            <div className="acf-ef-field" style={{ justifyContent: 'flex-end' }}>
              <div className="acf-ef-toggles-row">
                <Tooltip
                  title={bi(
                    '仅控制私网段（如 10.x/192.168.x）；169.254.169.254 云元数据永不解锁。',
                    'Controls RFC1918 private networks only; cloud metadata endpoints are never unlocked.',
                  )}
                >
                  <label className="acf-ef-toggle-item">
                    <Switch
                      size="small"
                      checked={batchAllowPrivateNetwork}
                      onChange={setBatchAllowPrivateNetwork}
                      data-testid="egress-batch-allow-private"
                    />
                    <span>
                      {bi(
                        '允许私网访问（云元数据仍强制拦截）',
                        'Allow Private Network (Metadata Always Blocked)',
                      )}
                    </span>
                  </label>
                </Tooltip>
              </div>
            </div>
          </div>

          <div className="acf-ef-two-col">
            <div className="acf-ef-field">
              <label className="acf-ef-field-label" htmlFor="egress-batch-allow-input">
                {bi(
                  '自定义白名单 allowDomains（每行或逗号分隔）',
                  'Custom allowDomains (line or comma separated)',
                )}
              </label>
              <TextArea
                id="egress-batch-allow-input"
                data-testid="egress-batch-allow-domains"
                className="acf-ef-mono"
                rows={3}
                placeholder="api.github.com&#10;*.slack.com&#10;registry.npmjs.org"
                value={batchAllowDomainsText}
                onChange={(e) => setBatchAllowDomainsText(e.target.value)}
              />
            </div>

            <div className="acf-ef-field">
              <label className="acf-ef-field-label" htmlFor="egress-batch-deny-input">
                {bi(
                  '自定义黑名单 denyDomains（拒绝永远优先于允许）',
                  'Custom denyDomains (deny always overrides allow)',
                )}
              </label>
              <TextArea
                id="egress-batch-deny-input"
                data-testid="egress-batch-deny-domains"
                className="acf-ef-mono"
                rows={3}
                placeholder="pastebin.com&#10;*.ngrok.io"
                value={batchDenyDomainsText}
                onChange={(e) => setBatchDenyDomainsText(e.target.value)}
              />
            </div>
          </div>

          <div className="acf-ef-field">
            <label className="acf-ef-field-label" htmlFor="egress-batch-urls-input">
              <span>
                {bi(
                  `候选 URL 列表（每行 1 条，最多 ${limits.maxBatchUrls} 条）`,
                  `Candidate URLs (one per line, up to ${limits.maxBatchUrls})`,
                )}
              </span>
              <span
                className={
                  batchUrlOverflow
                    ? 'acf-ef-pill acf-ef-pill--danger acf-ef-mono'
                    : 'acf-ef-pill acf-ef-mono'
                }
                data-testid="egress-batch-url-count"
              >
                {parsedBatchUrls.length} / {limits.maxBatchUrls}
              </span>
            </label>
            <TextArea
              id="egress-batch-urls-input"
              data-testid="egress-batch-urls"
              className="acf-ef-mono"
              rows={5}
              placeholder={SAMPLE_BATCH_TEST_URLS.slice(0, 4).join('\n')}
              value={batchUrlsText}
              onChange={(e) => setBatchUrlsText(e.target.value)}
            />
          </div>

          {batchError ? (
            <Alert type="error" showIcon title={batchError} data-testid="egress-batch-error" />
          ) : null}

          <div className="acf-ef-actions-bar">
            <Space size={8} wrap>
              <Button
                type="primary"
                icon={<ExperimentOutlined />}
                loading={batchLoading}
                disabled={batchUrlOverflow}
                data-testid="egress-batch-test-btn"
                onClick={() => void handleRunBatchTest()}
              >
                {bi('运行批量策略测试', 'Run Batch Policy Test')}
              </Button>
              <Button
                icon={<ClearOutlined />}
                disabled={batchLoading}
                onClick={() => {
                  setBatchUrlsText('');
                  setBatchResult(null);
                  setBatchError(null);
                }}
              >
                {bi('清空列表', 'Clear')}
              </Button>
            </Space>
          </div>
        </div>

        {/* Batch Results Summary & Matrix */}
        {batchResult ? (
          <div className="acf-ef-result-stack" data-testid="egress-batch-result">
            <div className="acf-ef-kpi-grid" data-testid="egress-batch-summary">
              <div className="acf-ef-kpi-tile">
                <span className="acf-ef-kpi-label">{bi('测试总数', 'Total')}</span>
                <span className="acf-ef-kpi-value">{batchResult.summary.total}</span>
              </div>
              <div className="acf-ef-kpi-tile" data-tone="success">
                <span className="acf-ef-kpi-label">{bi('放行', 'Allowed')}</span>
                <span className="acf-ef-kpi-value">{batchResult.summary.allowed}</span>
              </div>
              <div
                className="acf-ef-kpi-tile"
                data-tone={batchResult.summary.blocked > 0 ? 'danger' : undefined}
              >
                <span className="acf-ef-kpi-label">{bi('拦截', 'Blocked')}</span>
                <span className="acf-ef-kpi-value">{batchResult.summary.blocked}</span>
              </div>
              <div
                className="acf-ef-kpi-tile"
                data-tone={batchResult.summary.ssrfBlocked > 0 ? 'danger' : undefined}
              >
                <span className="acf-ef-kpi-label">{bi('SSRF 拦截', 'SSRF Blocked')}</span>
                <span className="acf-ef-kpi-value">{batchResult.summary.ssrfBlocked}</span>
              </div>
              <div
                className="acf-ef-kpi-tile"
                data-tone={batchResult.summary.metadataBlocked > 0 ? 'danger' : undefined}
              >
                <span className="acf-ef-kpi-label">
                  {bi('云元数据拦截', 'Metadata Blocked')}
                </span>
                <span className="acf-ef-kpi-value">{batchResult.summary.metadataBlocked}</span>
              </div>
              <div
                className="acf-ef-kpi-tile"
                data-tone={
                  batchResult.summary.denyOverridesAllowCount > 0 ? 'warning' : undefined
                }
              >
                <span className="acf-ef-kpi-label">
                  {bi('拒绝覆盖冲突', 'Deny Overrides')}
                </span>
                <span className="acf-ef-kpi-value">
                  {batchResult.summary.denyOverridesAllowCount}
                </span>
              </div>
            </div>

            <div className="acf-ef-filter-bar">
              <Segmented<BatchMatrixFilter>
                value={batchMatrixFilter}
                onChange={setBatchMatrixFilter}
                data-testid="egress-batch-filter"
                options={[
                  {
                    value: 'all',
                    label: bi(
                      `全部 (${batchResult.summary.total})`,
                      `All (${batchResult.summary.total})`,
                    ),
                  },
                  {
                    value: 'blocked',
                    label: bi(
                      `已拦截 (${batchResult.summary.blocked})`,
                      `Blocked (${batchResult.summary.blocked})`,
                    ),
                  },
                  {
                    value: 'allowed',
                    label: bi(
                      `已放行 (${batchResult.summary.allowed})`,
                      `Allowed (${batchResult.summary.allowed})`,
                    ),
                  },
                  {
                    value: 'ssrf',
                    label: bi(
                      `SSRF (${batchResult.summary.ssrfBlocked})`,
                      `SSRF (${batchResult.summary.ssrfBlocked})`,
                    ),
                  },
                  {
                    value: 'conflict',
                    label: bi(
                      `冲突覆盖 (${batchResult.summary.denyOverridesAllowCount})`,
                      `Conflicts (${batchResult.summary.denyOverridesAllowCount})`,
                    ),
                  },
                ]}
              />
              <Space size={8} wrap>
                {batchResult.summary.invalidUrlCount > 0 ? (
                  <Tag color="warning">
                    {bi(
                      `无效 URL: ${batchResult.summary.invalidUrlCount}`,
                      `Invalid URLs: ${batchResult.summary.invalidUrlCount}`,
                    )}
                  </Tag>
                ) : null}
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {bi('评估时间: ', 'Evaluated at: ')}
                  {formatDateTime(batchResult.evaluatedAt)}
                </Text>
              </Space>
            </div>

            <Table<TestEgressPolicyResultItem>
              data-testid="egress-batch-matrix-table"
              rowKey={(row) => `${row.index}-${row.inputUrl}`}
              size="small"
              pagination={false}
              dataSource={filteredBatchResults}
              columns={batchMatrixColumns}
              scroll={{ x: 'max-content' }}
              rowClassName={(row) => {
                if (row.decision.ssrfBlocked || row.decision.isCloudMetadata) {
                  return 'acf-ef-row-ssrf';
                }
                if (row.decision.denyOverridesAllow) {
                  return 'acf-ef-row-conflict';
                }
                return '';
              }}
            />
          </div>
        ) : null}
      </section>
    </div>
  );
}

export default EgressFirewallPanel;

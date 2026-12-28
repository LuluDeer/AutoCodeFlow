// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1077 > 900、WebSearchSettingsPanel@L447 函数体 692 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  Col,
  Divider,
  Empty,
  Input,
  InputNumber,
  Row,
  Select,
  Skeleton,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  DeleteOutlined,
  GlobalOutlined,
  KeyOutlined,
  LinkOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SaveOutlined,
  SearchOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import {
  WEB_SEARCH_DEFAULT_MAX_RESULTS,
  WEB_SEARCH_DEFAULT_PROVIDER,
  WEB_SEARCH_DEFAULT_TIMEOUT_MS,
  WEB_SEARCH_MAX_DOMAINS,
  WEB_SEARCH_MAX_QUERY_CHARS,
  WEB_SEARCH_MAX_RESULTS_CAP,
  WEB_SEARCH_MAX_TIMEOUT_MS,
  WEB_SEARCH_MIN_TIMEOUT_MS,
  WEB_SEARCH_PROVIDERS,
  webSearchApi,
  type WebSearchConfigView,
  type WebSearchProvider,
  type WebSearchResultItem,
  type WebSearchTestResponse,
} from '../../../api/webSearch';
import StateError from '../../../components/StateError';
import { showApiError } from '../../../utils/error';
import { message } from '../../../utils/toast';

interface ProviderMeta {
  requiresEndpointUrl: boolean;
  requiresApiKeyForDefaultEndpoint: boolean;
  defaultEndpointPlaceholder: string;
}

const PROVIDER_META: Record<WebSearchProvider, ProviderMeta> = {
  searxng: {
    requiresEndpointUrl: true,
    requiresApiKeyForDefaultEndpoint: false,
    defaultEndpointPlaceholder: 'https://searxng.corp.example.com',
  },
  tavily: {
    requiresEndpointUrl: false,
    requiresApiKeyForDefaultEndpoint: true,
    defaultEndpointPlaceholder: 'https://api.tavily.com/search',
  },
  brave: {
    requiresEndpointUrl: false,
    requiresApiKeyForDefaultEndpoint: true,
    defaultEndpointPlaceholder: 'https://api.search.brave.com/res/v1/web/search',
  },
  bing: {
    requiresEndpointUrl: false,
    requiresApiKeyForDefaultEndpoint: true,
    defaultEndpointPlaceholder: 'https://api.bing.microsoft.com/v7.0/search',
  },
  custom_json: {
    requiresEndpointUrl: true,
    requiresApiKeyForDefaultEndpoint: false,
    defaultEndpointPlaceholder: 'https://search-gateway.corp.example.com/v1/search',
  },
};

const COPY = {
  zh: {
    pageTitle: '企业受控 Web 检索配置',
    pageDesc:
      '为数字员工（Agent）提供受控联网检索能力，所有出站请求均受 SSRF 校验、DNS Pinning、域名白/黑名单与响应脱敏治理约束。',
    statusEnabled: '已启用',
    statusDisabled: '未启用',
    unsavedBadge: '有未保存修改',
    refresh: '刷新',
    securityBannerTitle: '企业级安全出站保护已生效',
    securityBannerDesc:
      'API Key 静态加密存储且永不回显明文；端点地址保存与运行时强制通过 SSRF 校验与禁重定向策略；支持域名白/黑名单单调收窄。',
    configCardTitle: '检索源与治理策略',
    enabledLabel: '启用受控 Web 检索',
    enabledHint:
      '开启后 Agent 可调用 web_search 工具；关闭状态下仍可使用右侧「在线连通性试跑」提前验证连通性。',
    providerLabel: '检索引擎（Provider）',
    providers: {
      searxng: {
        label: 'SearXNG（企业自托管 / 内网首选）',
        hint: '启用时必须填写端点 URL（自动补全 /search 路径）；可选配置 Bearer API Key。内网私网地址需服务端开启 WEB_SEARCH_ALLOW_PRIVATE_NETWORK=true。',
      },
      tavily: {
        label: 'Tavily Search API',
        hint: '留空端点将使用官方默认地址（https://api.tavily.com/search），或填写企业代理网关；使用默认地址时需提供 API Key。',
      },
      brave: {
        label: 'Brave Search API',
        hint: '留空端点将使用官方默认地址（https://api.search.brave.com/res/v1/web/search）；使用默认地址时需提供 API Key。',
      },
      bing: {
        label: 'Bing Web Search API',
        hint: '留空端点将使用官方默认地址（https://api.bing.microsoft.com/v7.0/search）；使用默认地址时需提供 Subscription Key。',
      },
      custom_json: {
        label: 'Custom JSON（自定义企业检索网关）',
        hint: '启用时必须填写端点 URL；将发送 POST JSON { query, maxResults, domains?, blockedDomains? }，可选 Bearer API Key。',
      },
    } as Record<WebSearchProvider, { label: string; hint: string }>,
    endpointLabel: '检索端点 URL',
    endpointRequiredTag: '启用时必填',
    endpointOptionalTag: '可留空用官方默认',
    apiKeyLabel: 'API Key（安全不回显明文）',
    apiKeyConfigured: '已配置掩码',
    apiKeyNotSet: '当前未配置密钥',
    apiKeyWillClear: '将在保存后清空已存 API Key',
    apiKeyClearBtn: '清除已存密钥',
    apiKeyUndoClearBtn: '取消清除',
    apiKeyPlaceholderKeep: '留空保持当前已保存密钥；输入新密钥将覆盖原密钥',
    apiKeyPlaceholderNew: '输入检索源 API Key（可选，商业默认端点必填）',
    maxResultsLabel: '单次最大结果数',
    maxResultsHint: `1–${WEB_SEARCH_MAX_RESULTS_CAP} 条（默认 ${WEB_SEARCH_DEFAULT_MAX_RESULTS}）`,
    timeoutLabel: '上游检索超时 (ms)',
    timeoutHint: (ms: number) =>
      `${WEB_SEARCH_MIN_TIMEOUT_MS}–${WEB_SEARCH_MAX_TIMEOUT_MS} ms（当前 ${(ms / 1000).toFixed(1)} 秒）`,
    allowedDomainsLabel: '域名白名单（Allowed Domains）',
    allowedDomainsHint:
      '留空表示不限制目标域名；非空时仅放行白名单及其子域名（如 gov.cn、docs.nestjs.com）。最多 200 条。',
    allowedDomainsPlaceholder: '输入域名后回车或点添加（支持逗号分隔批量粘贴）',
    blockedDomainsLabel: '域名黑名单（Blocked Domains）',
    blockedDomainsHint:
      '优先级高于白名单与单次请求过滤，命中即剔除。支持精确域名与子域名匹配。',
    blockedDomainsPlaceholder: '输入禁止域名后回车或点添加（如 example-spam.invalid）',
    domainAddBtn: '添加',
    domainClearAllBtn: '清空',
    domainEmptyAllowed: '未设置白名单（允许所有非黑名单域名）',
    domainEmptyBlocked: '未设置黑名单',
    domainLimitReached: `最多允许 ${WEB_SEARCH_MAX_DOMAINS} 个域名`,
    saveBtn: '保存配置',
    resetBtn: '撤销修改',
    savedToast: '受控 Web 检索配置已保存',
    validationEndpointRequired: '当前检索源启用时必须填写有效的端点 URL',
    validationApiKeyRequired: '使用官方默认端点且启用时，请填写 API Key',
    // ── Live Connectivity Test ────────────────────────────────────────────
    testCardTitle: '在线连通性试跑',
    testCardDesc:
      '使用当前已保存配置实时调用上游检索源并返回耗时、标准化来源引用或降级排障信息。',
    testQueryLabel: '测试查询词',
    testQueryPlaceholder: '输入关键词（例如 NestJS security best practices）',
    testMaxResultsLabel: '返回条数',
    testRunBtn: '立即试跑',
    testQueryRequiredToast: '请输入测试查询词',
    testEmpty: '输入测试查询词并点击「立即试跑」，立即验证检索端点连通性、耗时与域名过滤效果。',
    testStatusOk: '连通正常',
    testStatusDegraded: '降级 / 异常',
    testLatencyPrefix: '耗时',
    testCountPrefix: '命中',
    testCountSuffix: '条',
    testTruncatedTag: '结果已截断',
    testBypassTag: '当前未启用（试跑已旁路总开关）',
    degradedAlertTitle: '试跑返回降级 / 排障提示（degradedReason）',
    degradedTroubleshootHint:
      '排障建议：请核对端点 URL 是否满足 SSRF 出站策略（内网 SearXNG 需开启 WEB_SEARCH_ALLOW_PRIVATE_NETWORK）、API Key 是否有效、上游超时时间及域名白/黑名单交集。',
    testZeroResults:
      '上游检索连通成功，但未返回符合当前域名治理规则的结果。',
    resultPublishedPrefix: '发布时间：',
  },
  en: {
    pageTitle: 'Controlled Enterprise Web Search',
    pageDesc:
      'Provide governed web search capabilities for Agents with strict SSRF validation, DNS pinning, domain allow/block lists, and sanitized citations.',
    statusEnabled: 'Enabled',
    statusDisabled: 'Disabled',
    unsavedBadge: 'Unsaved changes',
    refresh: 'Refresh',
    securityBannerTitle: 'Enterprise Outbound Security Guard Active',
    securityBannerDesc:
      'API keys are encrypted at rest and never echoed in plaintext. Endpoint URLs undergo SSRF checks with redirects disabled, and domain allow/block lists are enforced monotonically.',
    configCardTitle: 'Provider & Governance Policy',
    enabledLabel: 'Enable Controlled Web Search',
    enabledHint:
      'Allows Agents to invoke the web_search tool. Live connectivity testing still works while disabled so you can verify settings first.',
    providerLabel: 'Search Provider',
    providers: {
      searxng: {
        label: 'SearXNG (Self-hosted / Intranet)',
        hint: 'Endpoint URL required when enabled (/search appended automatically). Optional Bearer API key. For RFC1918 intranet hosts, enable WEB_SEARCH_ALLOW_PRIVATE_NETWORK=true on server.',
      },
      tavily: {
        label: 'Tavily Search API',
        hint: 'Leave endpoint blank to use the official default (https://api.tavily.com/search), or set an enterprise proxy. API key required for default endpoint.',
      },
      brave: {
        label: 'Brave Search API',
        hint: 'Leave endpoint blank to use the official default (https://api.search.brave.com/res/v1/web/search). API key required for default endpoint.',
      },
      bing: {
        label: 'Bing Web Search API',
        hint: 'Leave endpoint blank to use the official default (https://api.bing.microsoft.com/v7.0/search). Subscription key required for default endpoint.',
      },
      custom_json: {
        label: 'Custom JSON (Enterprise Search Gateway)',
        hint: 'Endpoint URL required when enabled. Sends POST JSON { query, maxResults, domains?, blockedDomains? } with optional Bearer API key.',
      },
    } as Record<WebSearchProvider, { label: string; hint: string }>,
    endpointLabel: 'Endpoint URL',
    endpointRequiredTag: 'Required when enabled',
    endpointOptionalTag: 'Optional (uses default)',
    apiKeyLabel: 'API Key (Masked, never echoed in plaintext)',
    apiKeyConfigured: 'Saved (masked)',
    apiKeyNotSet: 'No API key configured',
    apiKeyWillClear: 'Saved API key will be cleared on save',
    apiKeyClearBtn: 'Clear Key',
    apiKeyUndoClearBtn: 'Undo Clear',
    apiKeyPlaceholderKeep: 'Leave blank to keep existing key, or enter a new key to replace it',
    apiKeyPlaceholderNew: 'Enter provider API key (required for commercial default endpoints)',
    maxResultsLabel: 'Max Results',
    maxResultsHint: `1–${WEB_SEARCH_MAX_RESULTS_CAP} results (default ${WEB_SEARCH_DEFAULT_MAX_RESULTS})`,
    timeoutLabel: 'Upstream Timeout (ms)',
    timeoutHint: (ms: number) =>
      `${WEB_SEARCH_MIN_TIMEOUT_MS}–${WEB_SEARCH_MAX_TIMEOUT_MS} ms (${(ms / 1000).toFixed(1)}s)`,
    allowedDomainsLabel: 'Allowed Domains (Allowlist)',
    allowedDomainsHint:
      'Empty allows all non-blocked domains. When non-empty, only listed domains and their subdomains are permitted (e.g. gov.cn, docs.nestjs.com). Max 200.',
    allowedDomainsPlaceholder: 'Type domain(s) and press Enter (comma-separated supported)',
    blockedDomainsLabel: 'Blocked Domains (Blocklist)',
    blockedDomainsHint:
      'Takes precedence over allowlist and per-request filters. Matching domains and subdomains are always dropped.',
    blockedDomainsPlaceholder: 'Type blocked domain(s) and press Enter (e.g. example-spam.invalid)',
    domainAddBtn: 'Add',
    domainClearAllBtn: 'Clear',
    domainEmptyAllowed: 'No allowlist configured (all non-blocked domains permitted)',
    domainEmptyBlocked: 'No blocked domains',
    domainLimitReached: `Maximum ${WEB_SEARCH_MAX_DOMAINS} domains allowed`,
    saveBtn: 'Save Configuration',
    resetBtn: 'Revert Changes',
    savedToast: 'Web search configuration saved',
    validationEndpointRequired: 'Endpoint URL is required for this provider when enabled',
    validationApiKeyRequired: 'API key is required for the default endpoint when enabled',
    // ── Live Connectivity Test ────────────────────────────────────────────
    testCardTitle: 'Live Connectivity Test',
    testCardDesc:
      'Runs a live query against your saved configuration to verify reachability, latency, real search citations, or degraded diagnostics.',
    testQueryLabel: 'Test Query',
    testQueryPlaceholder: 'Enter a query (e.g. NestJS security best practices)',
    testMaxResultsLabel: 'Limit',
    testRunBtn: 'Run Test',
    testQueryRequiredToast: 'Please enter a test query',
    testEmpty:
      'Enter a search query and click "Run Test" to check latency, sanitized source links, and domain filtering.',
    testStatusOk: 'Connected',
    testStatusDegraded: 'Degraded / Failed',
    testLatencyPrefix: 'Latency',
    testCountPrefix: 'Results',
    testCountSuffix: '',
    testTruncatedTag: 'Truncated',
    testBypassTag: 'Disabled (test bypassed switch)',
    degradedAlertTitle: 'Degraded / Diagnostic Reason (degradedReason)',
    degradedTroubleshootHint:
      'Troubleshooting: Verify endpoint SSRF eligibility (intranet SearXNG requires WEB_SEARCH_ALLOW_PRIVATE_NETWORK=true), API key validity, timeout budget, and domain allow/block overlap.',
    testZeroResults:
      'Upstream connection succeeded, but returned 0 results matching current domain governance rules.',
    resultPublishedPrefix: 'Published: ',
  },
} as const;

type CopyPack = (typeof COPY)['zh'] | (typeof COPY)['en'];

interface DraftFormState {
  enabled: boolean;
  provider: WebSearchProvider;
  endpointUrl: string;
  newApiKey: string;
  clearApiKey: boolean;
  maxResults: number;
  timeoutMs: number;
  allowedDomains: string[];
  blockedDomains: string[];
}

const EMPTY_CONFIG: WebSearchConfigView = {
  enabled: false,
  provider: WEB_SEARCH_DEFAULT_PROVIDER,
  endpointUrl: '',
  apiKey: '',
  hasApiKey: false,
  maxResults: WEB_SEARCH_DEFAULT_MAX_RESULTS,
  timeoutMs: WEB_SEARCH_DEFAULT_TIMEOUT_MS,
  allowedDomains: [],
  blockedDomains: [],
};

function configToDraft(cfg: WebSearchConfigView): DraftFormState {
  return {
    enabled: cfg.enabled,
    provider: cfg.provider,
    endpointUrl: cfg.endpointUrl,
    newApiKey: '',
    clearApiKey: false,
    maxResults: cfg.maxResults,
    timeoutMs: cfg.timeoutMs,
    allowedDomains: [...cfg.allowedDomains],
    blockedDomains: [...cfg.blockedDomains],
  };
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, idx) => item === b[idx]);
}

function isSafeHttpHref(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

function parseDomainInput(raw: string): string[] {
  return raw
    .split(/[\n,，;\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

interface DomainTagEditorProps {
  value: string[];
  onChange: (next: string[]) => void;
  tagColor: string;
  placeholder: string;
  emptyText: string;
  addLabel: string;
  clearLabel: string;
  limitWarning: string;
}

function DomainTagEditor({
  value,
  onChange,
  tagColor,
  placeholder,
  emptyText,
  addLabel,
  clearLabel,
  limitWarning,
}: DomainTagEditorProps) {
  const [inputValue, setInputValue] = useState('');

  const handleAdd = () => {
    const tokens = parseDomainInput(inputValue);
    if (tokens.length === 0) return;
    const seen = new Set(value.map((d) => d.toLowerCase()));
    const next = [...value];
    let hitCap = false;
    for (const token of tokens) {
      if (seen.has(token)) continue;
      if (next.length >= WEB_SEARCH_MAX_DOMAINS) {
        hitCap = true;
        break;
      }
      seen.add(token);
      next.push(token);
    }
    if (hitCap) {
      message.warning(limitWarning);
    }
    onChange(next);
    setInputValue('');
  };

  const handleRemove = (domain: string) => {
    onChange(value.filter((item) => item !== domain));
  };

  return (
    <Space orientation="vertical" size={8} style={{ width: '100%' }}>
      <Space.Compact style={{ width: '100%' }}>
        <Input
          value={inputValue}
          aria-label={placeholder}
          placeholder={placeholder}
          onChange={(e) => setInputValue(e.target.value)}
          onPressEnter={(e) => {
            e.preventDefault();
            handleAdd();
          }}
        />
        <Button icon={<PlusOutlined />} onClick={handleAdd}>
          {addLabel}
        </Button>
        {value.length > 0 && (
          <Button danger onClick={() => onChange([])}>
            {clearLabel}
          </Button>
        )}
      </Space.Compact>

      {value.length === 0 ? (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {emptyText}
        </Typography.Text>
      ) : (
        <Space size={[6, 6]} wrap>
          {value.map((domain) => (
            <Tag
              key={domain}
              color={tagColor}
              closable
              onClose={(e) => {
                e.preventDefault();
                handleRemove(domain);
              }}
            >
              {domain}
            </Tag>
          ))}
        </Space>
      )}
    </Space>
  );
}

/**
 * W44-13：企业受控 Web 检索配置与在线连通性试跑面板。
 *
 * 自包含组件，不依赖父级注入数据；可直接挂载至系统设置 Tab 或 AI 配置页。
 */
export default function WebSearchSettingsPanel() {
  const { t, i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? '')
    .toLowerCase()
    .startsWith('zh');
  const copy: CopyPack = isZh ? COPY.zh : COPY.en;

  const [savedConfig, setSavedConfig] = useState<WebSearchConfigView>(EMPTY_CONFIG);
  const [draft, setDraft] = useState<DraftFormState>(() => configToDraft(EMPTY_CONFIG));
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  // ── Live Connectivity Test State ────────────────────────────────────────
  const [testQuery, setTestQuery] = useState('');
  const [testMaxResults, setTestMaxResults] = useState<number>(
    WEB_SEARCH_DEFAULT_MAX_RESULTS,
  );
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<unknown>(null);
  const [testResult, setTestResult] = useState<WebSearchTestResponse | null>(null);

  const loadConfig = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const cfg = await webSearchApi.getConfig(signal);
      if (signal?.aborted) return;
      setSavedConfig(cfg);
      setDraft(configToDraft(cfg));
      setTestMaxResults(cfg.maxResults || WEB_SEARCH_DEFAULT_MAX_RESULTS);
    } catch (err) {
      if (isCancel(err) || signal?.aborted) return;
      setLoadError(err);
      showApiError(err);
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    void loadConfig(ac.signal);
    return () => ac.abort();
  }, [loadConfig]);

  const providerMeta = PROVIDER_META[draft.provider];

  const isDirty = useMemo(() => {
    return (
      draft.enabled !== savedConfig.enabled ||
      draft.provider !== savedConfig.provider ||
      draft.endpointUrl.trim() !== savedConfig.endpointUrl.trim() ||
      draft.newApiKey.trim().length > 0 ||
      draft.clearApiKey ||
      draft.maxResults !== savedConfig.maxResults ||
      draft.timeoutMs !== savedConfig.timeoutMs ||
      !sameStringArray(draft.allowedDomains, savedConfig.allowedDomains) ||
      !sameStringArray(draft.blockedDomains, savedConfig.blockedDomains)
    );
  }, [draft, savedConfig]);

  const handleSave = async () => {
    const trimmedEndpoint = draft.endpointUrl.trim();
    const trimmedNewKey = draft.newApiKey.trim();
    const effectiveHasKey =
      trimmedNewKey.length > 0 || (savedConfig.hasApiKey && !draft.clearApiKey);

    if (draft.enabled && providerMeta.requiresEndpointUrl && !trimmedEndpoint) {
      message.warning(copy.validationEndpointRequired);
      return;
    }
    if (
      draft.enabled &&
      providerMeta.requiresApiKeyForDefaultEndpoint &&
      !trimmedEndpoint &&
      !effectiveHasKey
    ) {
      message.warning(copy.validationApiKeyRequired);
      return;
    }

    setSaving(true);
    try {
      const payload = {
        enabled: draft.enabled,
        provider: draft.provider,
        endpointUrl: trimmedEndpoint,
        maxResults: draft.maxResults,
        timeoutMs: draft.timeoutMs,
        allowedDomains: draft.allowedDomains,
        blockedDomains: draft.blockedDomains,
        ...(trimmedNewKey
          ? { apiKey: trimmedNewKey, clearApiKey: false }
          : draft.clearApiKey
            ? { clearApiKey: true }
            : {}),
      };
      const updated = await webSearchApi.updateConfig(payload);
      setSavedConfig(updated);
      setDraft(configToDraft(updated));
      setTestMaxResults(updated.maxResults || WEB_SEARCH_DEFAULT_MAX_RESULTS);
      message.success(copy.savedToast);
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    setDraft(configToDraft(savedConfig));
  };

  const handleRunTest = async () => {
    const q = testQuery.trim();
    if (!q) {
      message.warning(copy.testQueryRequiredToast);
      return;
    }
    setTesting(true);
    setTestError(null);
    try {
      const res = await webSearchApi.testSearch({
        query: q,
        maxResults: testMaxResults,
      });
      setTestResult(res);
    } catch (err) {
      setTestError(err);
      showApiError(err);
    } finally {
      setTesting(false);
    }
  };

  const renderResultCard = (item: WebSearchResultItem, index: number) => {
    const safeUrl = isSafeHttpHref(item.url) ? item.url : null;
    const safeDomainHref =
      item.domain && !/\s/.test(item.domain) ? `https://${item.domain}` : null;

    return (
      <Card
        key={`${item.url}-${index}`}
        size="small"
        style={{ width: '100%' }}
        styles={{ body: { padding: '10px 12px' } }}
      >
        <Space orientation="vertical" size={4} style={{ width: '100%' }}>
          <Space
            wrap
            size={[6, 4]}
            style={{ width: '100%', justifyContent: 'space-between' }}
          >
            {safeUrl ? (
              <Typography.Link
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                strong
              >
                {item.title || item.url}{' '}
                <LinkOutlined style={{ fontSize: 12 }} />
              </Typography.Link>
            ) : (
              <Typography.Text strong>{item.title || item.url}</Typography.Text>
            )}

            {item.domain &&
              (safeDomainHref ? (
                <a
                  href={safeDomainHref}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Tag icon={<GlobalOutlined />} color="blue">
                    {item.domain}
                  </Tag>
                </a>
              ) : (
                <Tag icon={<GlobalOutlined />} color="blue">
                  {item.domain}
                </Tag>
              ))}
          </Space>

          {item.snippet && (
            <Typography.Paragraph
              style={{ marginBottom: 4, fontSize: 13 }}
              ellipsis={{ rows: 3, expandable: true }}
            >
              {item.snippet}
            </Typography.Paragraph>
          )}

          <Space
            wrap
            size={8}
            style={{ width: '100%', justifyContent: 'space-between' }}
          >
            {safeUrl ? (
              <Tooltip title={safeUrl}>
                <Typography.Link
                  href={safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  type="secondary"
                  style={{ fontSize: 12, wordBreak: 'break-all' }}
                >
                  {safeUrl}
                </Typography.Link>
              </Tooltip>
            ) : (
              <Typography.Text
                type="secondary"
                style={{ fontSize: 12, wordBreak: 'break-all' }}
              >
                {item.url}
              </Typography.Text>
            )}
            {item.publishedAt && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {copy.resultPublishedPrefix}
                {item.publishedAt}
              </Typography.Text>
            )}
          </Space>
        </Space>
      </Card>
    );
  };

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space
        wrap
        style={{ width: '100%', justifyContent: 'space-between', alignItems: 'center' }}
      >
        <div>
          <Typography.Title level={5} style={{ margin: 0 }}>
            {copy.pageTitle}
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {copy.pageDesc}
          </Typography.Text>
        </div>
        <Space wrap>
          <Tag color={savedConfig.enabled ? 'green' : 'default'}>
            {savedConfig.enabled ? copy.statusEnabled : copy.statusDisabled}
          </Tag>
          {isDirty && <Tag color="gold">{copy.unsavedBadge}</Tag>}
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void loadConfig()}
          >
            {copy.refresh}
          </Button>
        </Space>
      </Space>

      <Alert
        type="info"
        showIcon
        icon={<SafetyCertificateOutlined />}
        title={copy.securityBannerTitle}
        description={copy.securityBannerDesc}
      />

      {loadError ? (
        <StateError error={loadError} onRetry={() => void loadConfig()} />
      ) : loading ? (
        <Card size="small">
          <Skeleton active paragraph={{ rows: 7 }} />
        </Card>
      ) : (
        <div className="sys-search-columns">
          {/* ── 左侧：配置表单与域名治理 ────────────────────────────────── */}
          <div>
            <Card size="small" title={copy.configCardTitle}>
              <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                <Space
                  style={{ width: '100%', justifyContent: 'space-between' }}
                  align="start"
                >
                  <div>
                    <Typography.Text strong>{copy.enabledLabel}</Typography.Text>
                    <div>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.enabledHint}
                      </Typography.Text>
                    </div>
                  </div>
                  <Switch
                    aria-label={copy.enabledLabel}
                    checked={draft.enabled}
                    onChange={(checked) =>
                      setDraft((d) => ({ ...d, enabled: checked }))
                    }
                  />
                </Space>

                <div>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                    {copy.providerLabel}
                  </Typography.Text>
                  <Select<WebSearchProvider>
                    aria-label={copy.providerLabel}
                    style={{ width: '100%' }}
                    value={draft.provider}
                    onChange={(v) => setDraft((d) => ({ ...d, provider: v }))}
                    options={WEB_SEARCH_PROVIDERS.map((p) => ({
                      value: p,
                      label: copy.providers[p].label,
                    }))}
                  />
                  <Typography.Text
                    type="secondary"
                    style={{ display: 'block', marginTop: 4, fontSize: 12 }}
                  >
                    {copy.providers[draft.provider].hint}
                  </Typography.Text>
                </div>

                <div>
                  <Space size={8} style={{ marginBottom: 6 }}>
                    <Typography.Text strong>{copy.endpointLabel}</Typography.Text>
                    <Tag color={providerMeta.requiresEndpointUrl ? 'orange' : 'default'}>
                      {providerMeta.requiresEndpointUrl
                        ? copy.endpointRequiredTag
                        : copy.endpointOptionalTag}
                    </Tag>
                  </Space>
                  <Input
                    allowClear
                    aria-label={copy.endpointLabel}
                    value={draft.endpointUrl}
                    placeholder={providerMeta.defaultEndpointPlaceholder}
                    maxLength={2048}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, endpointUrl: e.target.value }))
                    }
                  />
                </div>

                <div>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                    {copy.apiKeyLabel}
                  </Typography.Text>
                  <Space
                    wrap
                    size={8}
                    style={{ marginBottom: 8, width: '100%', justifyContent: 'space-between' }}
                  >
                    <Space wrap size={6}>
                      {draft.clearApiKey ? (
                        <Tag color="red">{copy.apiKeyWillClear}</Tag>
                      ) : savedConfig.hasApiKey ? (
                        <Tag icon={<KeyOutlined />} color="blue">
                          {copy.apiKeyConfigured}: {savedConfig.apiKey || '******'}
                        </Tag>
                      ) : (
                        <Tag>{copy.apiKeyNotSet}</Tag>
                      )}
                    </Space>
                    {savedConfig.hasApiKey &&
                      (draft.clearApiKey ? (
                        <Button
                          size="small"
                          type="link"
                          icon={<UndoOutlined />}
                          onClick={() =>
                            setDraft((d) => ({ ...d, clearApiKey: false }))
                          }
                        >
                          {copy.apiKeyUndoClearBtn}
                        </Button>
                      ) : (
                        <Button
                          size="small"
                          type="link"
                          danger
                          icon={<DeleteOutlined />}
                          onClick={() =>
                            setDraft((d) => ({
                              ...d,
                              newApiKey: '',
                              clearApiKey: true,
                            }))
                          }
                        >
                          {copy.apiKeyClearBtn}
                        </Button>
                      ))}
                  </Space>

                  <Input.Password
                    aria-label={copy.apiKeyLabel}
                    autoComplete="new-password"
                    maxLength={1024}
                    value={draft.newApiKey}
                    placeholder={
                      savedConfig.hasApiKey && !draft.clearApiKey
                        ? copy.apiKeyPlaceholderKeep
                        : copy.apiKeyPlaceholderNew
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraft((d) => ({
                        ...d,
                        newApiKey: val,
                        clearApiKey: val.trim().length > 0 ? false : d.clearApiKey,
                      }));
                    }}
                  />
                </div>

                <Row gutter={[12, 12]}>
                  <Col xs={24} sm={12}>
                    <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                      {copy.maxResultsLabel}
                    </Typography.Text>
                    <InputNumber
                      aria-label={copy.maxResultsLabel}
                      style={{ width: '100%' }}
                      min={1}
                      max={WEB_SEARCH_MAX_RESULTS_CAP}
                      step={1}
                      precision={0}
                      value={draft.maxResults}
                      onChange={(v) =>
                        setDraft((d) => ({
                          ...d,
                          maxResults:
                            typeof v === 'number' && Number.isFinite(v)
                              ? Math.min(WEB_SEARCH_MAX_RESULTS_CAP, Math.max(1, Math.floor(v)))
                              : d.maxResults,
                        }))
                      }
                    />
                    <Typography.Text
                      type="secondary"
                      style={{ display: 'block', marginTop: 4, fontSize: 12 }}
                    >
                      {copy.maxResultsHint}
                    </Typography.Text>
                  </Col>

                  <Col xs={24} sm={12}>
                    <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                      {copy.timeoutLabel}
                    </Typography.Text>
                    <InputNumber
                      aria-label={copy.timeoutLabel}
                      style={{ width: '100%' }}
                      min={WEB_SEARCH_MIN_TIMEOUT_MS}
                      max={WEB_SEARCH_MAX_TIMEOUT_MS}
                      step={1000}
                      precision={0}
                      value={draft.timeoutMs}
                      onChange={(v) =>
                        setDraft((d) => ({
                          ...d,
                          timeoutMs:
                            typeof v === 'number' && Number.isFinite(v)
                              ? Math.min(
                                  WEB_SEARCH_MAX_TIMEOUT_MS,
                                  Math.max(WEB_SEARCH_MIN_TIMEOUT_MS, Math.floor(v)),
                                )
                              : d.timeoutMs,
                        }))
                      }
                    />
                    <Typography.Text
                      type="secondary"
                      style={{ display: 'block', marginTop: 4, fontSize: 12 }}
                    >
                      {copy.timeoutHint(draft.timeoutMs)}
                    </Typography.Text>
                  </Col>
                </Row>

                <Divider style={{ margin: '4px 0' }} />

                <div>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
                    {copy.allowedDomainsLabel}
                  </Typography.Text>
                  <Typography.Text
                    type="secondary"
                    style={{ display: 'block', marginBottom: 8, fontSize: 12 }}
                  >
                    {copy.allowedDomainsHint}
                  </Typography.Text>
                  <DomainTagEditor
                    value={draft.allowedDomains}
                    onChange={(next) =>
                      setDraft((d) => ({ ...d, allowedDomains: next }))
                    }
                    tagColor="green"
                    placeholder={copy.allowedDomainsPlaceholder}
                    emptyText={copy.domainEmptyAllowed}
                    addLabel={copy.domainAddBtn}
                    clearLabel={copy.domainClearAllBtn}
                    limitWarning={copy.domainLimitReached}
                  />
                </div>

                <div>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
                    {copy.blockedDomainsLabel}
                  </Typography.Text>
                  <Typography.Text
                    type="secondary"
                    style={{ display: 'block', marginBottom: 8, fontSize: 12 }}
                  >
                    {copy.blockedDomainsHint}
                  </Typography.Text>
                  <DomainTagEditor
                    value={draft.blockedDomains}
                    onChange={(next) =>
                      setDraft((d) => ({ ...d, blockedDomains: next }))
                    }
                    tagColor="red"
                    placeholder={copy.blockedDomainsPlaceholder}
                    emptyText={copy.domainEmptyBlocked}
                    addLabel={copy.domainAddBtn}
                    clearLabel={copy.domainClearAllBtn}
                    limitWarning={copy.domainLimitReached}
                  />
                </div>

                <Divider style={{ margin: '4px 0' }} />

                <Space wrap>
                  <Button
                    type="primary"
                    icon={<SaveOutlined />}
                    loading={saving}
                    onClick={() => void handleSave()}
                  >
                    {copy.saveBtn}
                  </Button>
                  <Button
                    icon={<UndoOutlined />}
                    disabled={!isDirty || saving}
                    onClick={handleReset}
                  >
                    {copy.resetBtn}
                  </Button>
                </Space>
              </Space>
            </Card>
          </div>

          {/* ── 右侧：在线连通性试跑 ────────────────────────────────────── */}
          <div>
            <Card
              size="small"
              title={
                <Space size={8}>
                  <SearchOutlined />
                  <span>{copy.testCardTitle}</span>
                </Space>
              }
            >
              <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.testCardDesc}
                </Typography.Text>

                {isDirty && (
                  <Alert
                    type="warning"
                    showIcon
                    title={t('sysSettings.webSearch.testUnsavedWarning')}
                  />
                )}

                <div>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                    {copy.testQueryLabel}
                  </Typography.Text>
                  <div className="sys-search-test">
                    <Input
                      allowClear
                      aria-label={copy.testQueryLabel}
                      maxLength={WEB_SEARCH_MAX_QUERY_CHARS}
                      value={testQuery}
                      placeholder={copy.testQueryPlaceholder}
                      onChange={(e) => setTestQuery(e.target.value)}
                      onPressEnter={() => void handleRunTest()}
                    />
                    <InputNumber
                      style={{ width: '100%' }}
                      min={1}
                      max={WEB_SEARCH_MAX_RESULTS_CAP}
                      precision={0}
                      aria-label={copy.testMaxResultsLabel}
                      value={testMaxResults}
                      onChange={(v) =>
                        setTestMaxResults(
                          typeof v === 'number' && Number.isFinite(v)
                            ? Math.min(WEB_SEARCH_MAX_RESULTS_CAP, Math.max(1, Math.floor(v)))
                            : WEB_SEARCH_DEFAULT_MAX_RESULTS,
                        )
                      }
                    />
                    <Button
                      type="primary"
                      icon={<SearchOutlined />}
                      loading={testing}
                      onClick={() => void handleRunTest()}
                    >
                      {copy.testRunBtn}
                    </Button>
                  </div>
                </div>

                {testError ? (
                  <StateError error={testError} onRetry={() => void handleRunTest()} />
                ) : !testResult ? (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={copy.testEmpty}
                  />
                ) : (
                  <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                    <Space size={[6, 6]} wrap>
                      <Tag
                        icon={
                          testResult.ok ? (
                            <CheckCircleOutlined />
                          ) : (
                            <CloseCircleOutlined />
                          )
                        }
                        color={testResult.ok ? 'green' : 'error'}
                      >
                        {testResult.ok ? copy.testStatusOk : copy.testStatusDegraded}
                      </Tag>
                      <Tag icon={<ClockCircleOutlined />} color="blue">
                        {copy.testLatencyPrefix}: {testResult.latencyMs} ms
                      </Tag>
                      <Tag>{testResult.provider}</Tag>
                      <Tag>
                        {copy.testCountPrefix}: {testResult.results.length}
                        {copy.testCountSuffix}
                      </Tag>
                      {testResult.truncated && (
                        <Tag color="gold">{copy.testTruncatedTag}</Tag>
                      )}
                      {!testResult.enabled && (
                        <Tag color="default">{copy.testBypassTag}</Tag>
                      )}
                    </Space>

                    {testResult.degradedReason && (
                      <Alert
                        type={testResult.ok ? 'warning' : 'error'}
                        showIcon
                        title={copy.degradedAlertTitle}
                        description={
                          <Space orientation="vertical" size={6} style={{ width: '100%' }}>
                            <Typography.Text code style={{ wordBreak: 'break-word' }}>
                              {testResult.degradedReason}
                            </Typography.Text>
                            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                              {copy.degradedTroubleshootHint}
                            </Typography.Text>
                          </Space>
                        }
                      />
                    )}

                    {testResult.results.length > 0 ? (
                      <Space orientation="vertical" size={10} style={{ width: '100%' }}>
                        {testResult.results.map(renderResultCard)}
                      </Space>
                    ) : (
                      testResult.ok && (
                        <Empty
                          image={Empty.PRESENTED_IMAGE_SIMPLE}
                          description={copy.testZeroResults}
                        />
                      )
                    )}
                  </Space>
                )}
              </Space>
            </Card>
          </div>
        </div>
      )}
    </Space>
  );
}

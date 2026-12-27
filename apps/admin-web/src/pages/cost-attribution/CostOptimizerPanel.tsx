// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1306 > 900、CostOptimizerPanel@L455 函数体 955 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Row,
  Segmented,
  Skeleton,
  Space,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  ApiOutlined,
  ArrowRightOutlined,
  BulbOutlined,
  CheckCircleFilled,
  DollarOutlined,
  KeyOutlined,
  ReloadOutlined,
  RiseOutlined,
  RobotOutlined,
  SettingOutlined,
  SwapOutlined,
  SyncOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { getCostOptimizerRecommendations } from '../../api/costOptimizer';
import { AnimatedNumber } from '../../components/ux/AnimatedNumber';
import { selectResolvedTheme, useThemeStore } from '../../theme/store';
import { FONT_STACKS, SEMANTIC_COLORS, SEMANTIC_TEXT } from '../../theme/tokens';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { formatDateTime } from '../../utils/timeFormat';
import { formatMicroUsd } from './costAttributionFormat';

const { Text, Paragraph, Title } = Typography;

/** 可选统计回看窗口（天）。 */
export type CostOptimizerWindowDays = 7 | 30 | 90;

/** 成本优化建议分类（与后端 `COST_OPTIMIZATION_CATEGORIES` 逐字对齐）。 */
export type CostOptimizerCategory =
  | 'model_right_sizing'
  | 'prompt_cache_opportunity'
  | 'retry_waste';

/** 前端类别过滤胶囊枚举。 */
export type CostOptimizerFilterCategory = 'all' | CostOptimizerCategory;

/** 影响等级（与后端 `COST_OPTIMIZATION_IMPACTS` 逐字对齐）。 */
export type CostOptimizerImpact = 'high' | 'medium' | 'low';

/** `GET /api/cost-attribution/optimizer/recommendations` 查询参数。 */
export interface CostOptimizerRecommendationsQuery {
  days?: CostOptimizerWindowDays | number;
}

/** 单条 AI 成本智能优化建议（与后端 `CostOptimizationRecommendationDto` 对齐）。 */
export interface CostOptimizerRecommendation {
  id: string;
  category: CostOptimizerCategory | string;
  impact: CostOptimizerImpact;
  /** 优化目标标签（如 `openai/gpt-4o` 或 API Key 标识）。 */
  targetLabel?: string | null;
  /** 当前分析窗口内该目标实耗（微美元整数或 bigint 字符串）。 */
  currentSpendMicroUsd?: number | string | null;
  /** 折算 30 天预计月省金额（微美元整数或 bigint 字符串）。 */
  estimatedMonthlySavingsMicroUsd: number | string;
  /** 中文建议标题。 */
  titleZh: string;
  /** 英文建议标题。 */
  titleEn: string;
  /** 中文优化说明与行动建议。 */
  detailZh?: string;
  /** 英文优化说明与行动建议。 */
  detailEn?: string;
  /** 一键前往配置的控制台路由路径。 */
  actionRoute: string;
  /** 支撑本建议的结构化量化指标。 */
  metrics?: Record<string, number | string>;
  /** 兼容可选补充字段。 */
  actionZh?: string;
  actionEn?: string;
  targetModel?: string | null;
  suggestedModel?: string | null;
  targetKey?: string | null;
  savingsPct?: number | null;
}

/** `GET /api/cost-attribution/optimizer/recommendations` 响应契约（与后端 `CostOptimizationReportDto` 对齐）。 */
export interface CostOptimizerRecommendationsResponse {
  generatedAt: string;
  windowDays: number;
  analyzedCalls: number;
  totalSpendMicroUsd: number | string;
  estimatedMonthlySavingsMicroUsd: number | string;
  savingsPct: number;
  recommendations: CostOptimizerRecommendation[];
  degradedSections: string[];
}

export interface CostOptimizerPanelProps {
  /** 默认统计回看窗口（默认 30 天）。 */
  initialDays?: CostOptimizerWindowDays;
}

type LocalizeFn = (zhText: string, enText: string) => string;

const IMPACT_SORT_WEIGHT: Record<CostOptimizerImpact, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

const CATEGORY_ORDER: readonly CostOptimizerCategory[] = [
  'model_right_sizing',
  'prompt_cache_opportunity',
  'retry_waste',
];

function normalizeMicroUsdString(
  raw: string | number | null | undefined,
): string {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return '0';
    return String(Math.round(raw));
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^-?\d+$/.test(trimmed)) return trimmed;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return String(Math.round(parsed));
  }
  return '0';
}

function parseMicroUsdBigInt(raw: string | number | null | undefined): bigint {
  const normalized = normalizeMicroUsdString(raw);
  try {
    return BigInt(normalized);
  } catch {
    return 0n;
  }
}

function microUsdToUsdNumber(raw: string | number | null | undefined): number {
  const value = parseMicroUsdBigInt(raw);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = Number(abs / 1_000_000n);
  const frac = Number(abs % 1_000_000n) / 1_000_000;
  const result = whole + frac;
  return negative ? -result : result;
}

function formatUsdDisplay(usd: number): string {
  if (!Number.isFinite(usd)) return '$0.00';
  const negative = usd < 0;
  const abs = Math.abs(usd);
  if (abs === 0) return '$0.00';
  const sign = negative ? '-' : '';
  if (abs < 0.01) {
    return `${sign}$${abs.toFixed(4)}`;
  }
  const fixed = abs.toFixed(2);
  const [wholePart, fracPart] = fixed.split('.');
  return `${sign}$${groupDigits(Number(wholePart))}.${fracPart}`;
}

function clampPct(raw: number | null | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(100, raw));
}

function normalizeCategory(
  raw: string | null | undefined,
): CostOptimizerCategory {
  const key = (raw ?? '').trim().toLowerCase();
  if (
    key === 'model_right_sizing' ||
    key === 'right_sizing' ||
    key === 'model_downgrade' ||
    key.includes('right_siz') ||
    key.includes('downgrad')
  ) {
    return 'model_right_sizing';
  }
  if (
    key === 'prompt_cache_opportunity' ||
    key === 'prompt_cache' ||
    key === 'cache_opportunity' ||
    key.includes('cache')
  ) {
    return 'prompt_cache_opportunity';
  }
  if (
    key === 'retry_waste' ||
    key === 'retry_loop' ||
    key === 'retry_storm' ||
    key.includes('retry')
  ) {
    return 'retry_waste';
  }
  return 'model_right_sizing';
}

function normalizeImpact(raw: string | null | undefined): CostOptimizerImpact {
  const key = (raw ?? 'medium').toString().trim().toLowerCase();
  if (key === 'high' || key === 'critical') return 'high';
  if (key === 'low' || key === 'info') return 'low';
  return 'medium';
}

function isSafeInternalRoute(route: string | null | undefined): route is string {
  return (
    typeof route === 'string' &&
    route.startsWith('/') &&
    !route.startsWith('//') &&
    route.length > 1
  );
}

function resolveBilingual(
  zh: string | undefined,
  en: string | undefined,
  isEn: boolean,
): string {
  const primary = isEn ? en : zh;
  const fallback = isEn ? zh : en;
  return (primary?.trim() || fallback?.trim() || '').trim();
}

function readMetricNumber(
  metrics: Record<string, number | string> | undefined,
  key: string,
): number | null {
  if (!metrics || !(key in metrics)) return null;
  const raw = metrics[key];
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) ? n : null;
}

function readMetricString(
  metrics: Record<string, number | string> | undefined,
  key: string,
): string | null {
  if (!metrics || !(key in metrics)) return null;
  const raw = metrics[key];
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  return null;
}

function categoryLabel(
  category: CostOptimizerCategory,
  L: LocalizeFn,
): string {
  switch (category) {
    case 'model_right_sizing':
      return L('模型降级 Right-Sizing', 'Model Right-Sizing');
    case 'prompt_cache_opportunity':
      return L('Prompt Cache 机会', 'Prompt Cache');
    case 'retry_waste':
      return L('重试浪费', 'Retry Waste');
  }
}

function categoryIcon(category: CostOptimizerCategory): ReactNode {
  switch (category) {
    case 'model_right_sizing':
      return <SwapOutlined />;
    case 'prompt_cache_opportunity':
      return <ThunderboltOutlined />;
    case 'retry_waste':
      return <SyncOutlined />;
  }
}

function categoryTagColor(category: CostOptimizerCategory): string {
  switch (category) {
    case 'model_right_sizing':
      return 'geekblue';
    case 'prompt_cache_opportunity':
      return 'cyan';
    case 'retry_waste':
      return 'volcano';
  }
}

function impactLabel(impact: CostOptimizerImpact, L: LocalizeFn): string {
  switch (impact) {
    case 'high':
      return L('高影响', 'High Impact');
    case 'medium':
      return L('中影响', 'Medium Impact');
    case 'low':
      return L('低影响', 'Low Impact');
  }
}

function impactTagColor(impact: CostOptimizerImpact): string {
  switch (impact) {
    case 'high':
      return 'error';
    case 'medium':
      return 'warning';
    case 'low':
      return 'processing';
  }
}

function impactAccentColor(impact: CostOptimizerImpact): string {
  switch (impact) {
    case 'high':
      return SEMANTIC_COLORS.error;
    case 'medium':
      return SEMANTIC_COLORS.warning;
    case 'low':
      return SEMANTIC_COLORS.info;
  }
}

function degradedSectionLabel(section: string, L: LocalizeFn): string {
  const key = section.trim().toLowerCase();
  if (key === 'model_prices' || key.includes('price')) {
    return L('模型价目表', 'Model Price Catalog');
  }
  if (key === 'llm_gateway_call_logs' || key.includes('gateway')) {
    return L('LLM 网关调用日志', 'LLM Gateway Call Logs');
  }
  if (key === 'ai_usage_ledger' || key.includes('ledger')) {
    return L('内部 AI 用量台账', 'Internal AI Usage Ledger');
  }
  if (key.includes('cache')) {
    return L('Prompt Cache 分析', 'Prompt Cache Analysis');
  }
  if (key.includes('retry')) {
    return L('重试浪费分析', 'Retry Waste Analysis');
  }
  return section;
}

function buildMetricHighlights(
  rec: CostOptimizerRecommendation,
  category: CostOptimizerCategory,
  L: LocalizeFn,
): string[] {
  const chips: string[] = [];
  const m = rec.metrics;

  const currentSpend = parseMicroUsdBigInt(rec.currentSpendMicroUsd);
  if (currentSpend > 0n) {
    chips.push(
      L(
        `窗口实耗 ${formatUsdDisplay(microUsdToUsdNumber(rec.currentSpendMicroUsd))}`,
        `Window spend ${formatUsdDisplay(microUsdToUsdNumber(rec.currentSpendMicroUsd))}`,
      ),
    );
  }

  if (category === 'model_right_sizing') {
    const eligibleCalls = readMetricNumber(m, 'eligibleCalls');
    const shortOutputPct = readMetricNumber(m, 'shortOutputPct');
    const unitSavingsPct = readMetricNumber(m, 'unitSavingsPct');
    if (eligibleCalls != null) {
      chips.push(
        L(
          `可降级短输出 ${groupDigits(eligibleCalls)} 次${shortOutputPct != null ? ` (${shortOutputPct.toFixed(0)}%)` : ''}`,
          `${groupDigits(eligibleCalls)} short-output calls${shortOutputPct != null ? ` (${shortOutputPct.toFixed(0)}%)` : ''}`,
        ),
      );
    }
    if (unitSavingsPct != null && unitSavingsPct > 0) {
      chips.push(
        L(
          `单次预计降本 ~${unitSavingsPct.toFixed(0)}%`,
          `~${unitSavingsPct.toFixed(0)}% lower unit cost`,
        ),
      );
    }
  } else if (category === 'prompt_cache_opportunity') {
    const largePromptCalls = readMetricNumber(m, 'largePromptCalls');
    const cacheHitPct = readMetricNumber(m, 'cacheHitPct');
    const targetCacheHitPct = readMetricNumber(m, 'targetCacheHitPct');
    if (largePromptCalls != null) {
      chips.push(
        L(
          `大上下文调用 ${groupDigits(largePromptCalls)} 次`,
          `${groupDigits(largePromptCalls)} large-prompt calls`,
        ),
      );
    }
    if (cacheHitPct != null) {
      chips.push(
        targetCacheHitPct != null
          ? L(
              `缓存命中 ${cacheHitPct.toFixed(1)}% → 目标 ${targetCacheHitPct.toFixed(0)}%`,
              `Cache hit ${cacheHitPct.toFixed(1)}% → target ${targetCacheHitPct.toFixed(0)}%`,
            )
          : L(
              `当前缓存命中 ${cacheHitPct.toFixed(1)}%`,
              `Current cache hit ${cacheHitPct.toFixed(1)}%`,
            ),
      );
    }
  } else if (category === 'retry_waste') {
    const problematicRatePct = readMetricNumber(m, 'problematicRatePct');
    const extraAttempts = readMetricNumber(m, 'extraAttempts');
    const failedCalls = readMetricNumber(m, 'failedCalls');
    if (problematicRatePct != null) {
      chips.push(
        L(
          `异常占比 ${problematicRatePct.toFixed(1)}%`,
          `${problematicRatePct.toFixed(1)}% affected`,
        ),
      );
    }
    if (extraAttempts != null && extraAttempts > 0) {
      chips.push(
        L(
          `额外重试 ${groupDigits(extraAttempts)} 次`,
          `${groupDigits(extraAttempts)} extra retries`,
        ),
      );
    } else if (failedCalls != null && failedCalls > 0) {
      chips.push(
        L(
          `失败调用 ${groupDigits(failedCalls)} 次`,
          `${groupDigits(failedCalls)} failed calls`,
        ),
      );
    }
  }

  return chips;
}

/**
 * 企业 AI 成本智能优化顾问面板（对接 `GET /api/cost-attribution/optimizer/recommendations`）。
 *
 * - 顶部窗口切换（7 天 / 30 天 / 90 天）+ 3 张 `AnimatedNumber` KPI 卡；
 * - 类别过滤胶囊（全部 / 模型降级 Right-Sizing / Prompt Cache 机会 / 重试浪费）；
 * - 每张建议卡呈现影响等级徽标、目标模型/Key、高亮绿标月省金额、中英文行动建议与一键直达配置；
 * - 完整覆盖加载骨架、零浪费健康态、部分降级温和提示与错误重试。
 */
export function CostOptimizerPanel({
  initialDays = 30,
}: CostOptimizerPanelProps) {
  const { i18n } = useTranslation();
  const navigate = useNavigate();
  const { token } = theme.useToken();
  const resolvedTheme = useThemeStore(selectResolvedTheme);
  const isDark = resolvedTheme === 'dark';

  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');

  const L = useCallback<LocalizeFn>(
    (zhText, enText) => (isEn ? enText : zhText),
    [isEn],
  );

  const [windowDays, setWindowDays] =
    useState<CostOptimizerWindowDays>(initialDays);
  const [selectedCategory, setSelectedCategory] =
    useState<CostOptimizerFilterCategory>('all');
  const [data, setData] =
    useState<CostOptimizerRecommendationsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    getCostOptimizerRecommendations({ days: windowDays }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setData({
          ...res,
          recommendations: Array.isArray(res?.recommendations)
            ? res.recommendations
            : [],
          degradedSections: Array.isArray(res?.degradedSections)
            ? res.degradedSections
            : [],
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(getErrMsg(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [windowDays, reloadNonce]);

  const handleRetry = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const handleWindowChange = useCallback((next: CostOptimizerWindowDays) => {
    setWindowDays(next);
  }, []);

  const recommendations = useMemo(
    () => data?.recommendations ?? [],
    [data?.recommendations],
  );

  const degradedSections = useMemo(
    () => data?.degradedSections ?? [],
    [data?.degradedSections],
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<CostOptimizerFilterCategory, number> = {
      all: recommendations.length,
      model_right_sizing: 0,
      prompt_cache_opportunity: 0,
      retry_waste: 0,
    };
    for (const rec of recommendations) {
      const cat = normalizeCategory(rec.category);
      counts[cat] += 1;
    }
    return counts;
  }, [recommendations]);

  const filteredRecommendations = useMemo(() => {
    const list =
      selectedCategory === 'all'
        ? [...recommendations]
        : recommendations.filter(
            (rec) => normalizeCategory(rec.category) === selectedCategory,
          );

    list.sort((a, b) => {
      const impactDiff =
        IMPACT_SORT_WEIGHT[normalizeImpact(b.impact)] -
        IMPACT_SORT_WEIGHT[normalizeImpact(a.impact)];
      if (impactDiff !== 0) return impactDiff;
      const savingsA = parseMicroUsdBigInt(a.estimatedMonthlySavingsMicroUsd);
      const savingsB = parseMicroUsdBigInt(b.estimatedMonthlySavingsMicroUsd);
      if (savingsB > savingsA) return 1;
      if (savingsB < savingsA) return -1;
      return a.id.localeCompare(b.id);
    });

    return list;
  }, [recommendations, selectedCategory]);

  const filteredSavingsUsd = useMemo(() => {
    let total = 0n;
    for (const rec of filteredRecommendations) {
      total += parseMicroUsdBigInt(rec.estimatedMonthlySavingsMicroUsd);
    }
    return microUsdToUsdNumber(total.toString());
  }, [filteredRecommendations]);

  const totalSpendUsd = useMemo(
    () => microUsdToUsdNumber(data?.totalSpendMicroUsd),
    [data?.totalSpendMicroUsd],
  );

  const estimatedMonthlySavingsUsd = useMemo(
    () => microUsdToUsdNumber(data?.estimatedMonthlySavingsMicroUsd),
    [data?.estimatedMonthlySavingsMicroUsd],
  );

  const savingsPct = useMemo(
    () => clampPct(data?.savingsPct),
    [data?.savingsPct],
  );

  const analyzedCalls = data?.analyzedCalls ?? 0;
  const effectiveWindowDays = data?.windowDays || windowDays;
  const avgDailyCalls =
    effectiveWindowDays > 0
      ? Math.round(analyzedCalls / effectiveWindowDays)
      : 0;

  const successTextColor = isDark
    ? SEMANTIC_TEXT.success.dark
    : SEMANTIC_TEXT.success.light;
  const successSoftBg = isDark
    ? 'rgba(74, 222, 128, 0.12)'
    : 'rgba(21, 128, 61, 0.07)';
  const successSoftBorder = isDark
    ? 'rgba(74, 222, 128, 0.32)'
    : 'rgba(21, 128, 61, 0.24)';

  const filterPillOptions: Array<{
    key: CostOptimizerFilterCategory;
    label: string;
    icon?: ReactNode;
    count: number;
  }> = useMemo(
    () => [
      {
        key: 'all',
        label: L('全部', 'All'),
        count: categoryCounts.all,
      },
      ...CATEGORY_ORDER.map((cat) => ({
        key: cat,
        label: categoryLabel(cat, L),
        icon: categoryIcon(cat),
        count: categoryCounts[cat],
      })),
    ],
    [categoryCounts, L],
  );

  const renderSkeleton = () => (
    <div data-testid="optimizer-loading-skeleton">
      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        {[0, 1, 2].map((idx) => (
          <Col xs={24} md={8} key={idx}>
            <Card size="small" style={{ height: '100%' }}>
              <Skeleton active title={{ width: '48%' }} paragraph={{ rows: 2 }} />
            </Card>
          </Col>
        ))}
      </Row>
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        {[0, 1, 2].map((idx) => (
          <Card size="small" key={idx}>
            <Skeleton active title={{ width: '36%' }} paragraph={{ rows: 2 }} />
          </Card>
        ))}
      </Space>
    </div>
  );

  const renderErrorState = () => (
    <Card
      size="small"
      data-testid="optimizer-error-state"
      style={{ borderColor: token.colorErrorBorder }}
    >
      <Alert
        type="error"
        showIcon
        icon={<WarningOutlined />}
        title={L(
          '无法加载 AI 成本智能优化建议',
          'Failed to load AI cost optimization recommendations',
        )}
        description={
          <Space orientation="vertical" size={8} style={{ width: '100%' }}>
            <Text type="secondary">
              {error ||
                L(
                  '服务暂时不可用，请稍后重试。',
                  'The optimization service is temporarily unavailable. Please try again.',
                )}
            </Text>
            <div>
              <Button
                type="primary"
                size="small"
                icon={<ReloadOutlined />}
                onClick={handleRetry}
                data-testid="optimizer-error-retry"
              >
                {L('重新加载', 'Retry')}
              </Button>
            </div>
          </Space>
        }
      />
    </Card>
  );

  const renderHealthyState = () => (
    <Card
      size="small"
      data-testid="optimizer-healthy-state"
      style={{
        background: successSoftBg,
        borderColor: successSoftBorder,
        textAlign: 'center',
        padding: '20px 16px',
      }}
    >
      <Space
        orientation="vertical"
        size={10}
        align="center"
        style={{ width: '100%' }}
      >
        <CheckCircleFilled
          style={{ fontSize: 36, color: successTextColor }}
          aria-hidden="true"
        />
        <Title level={5} style={{ margin: 0, color: token.colorText }}>
          {analyzedCalls > 0
            ? L(
                '成本结构健康，暂未发现明显浪费',
                'Healthy Cost Profile — No Significant Waste Detected',
              )
            : L(
                '当前窗口暂无可优化的浪费项',
                'No Optimization Opportunities in This Window',
              )}
        </Title>
        <Paragraph
          type="secondary"
          style={{ margin: 0, maxWidth: 560, fontSize: token.fontSizeSM }}
        >
          {analyzedCalls > 0
            ? L(
                `近 ${effectiveWindowDays} 天已分析 ${groupDigits(analyzedCalls)} 次模型调用，模型规格匹配度、Prompt Cache 命中与重试率均处于健康区间。`,
                `Analyzed ${groupDigits(analyzedCalls)} calls over the last ${effectiveWindowDays} days. Model sizing, Prompt Cache reuse, and retry rates all look healthy.`,
              )
            : L(
                `近 ${effectiveWindowDays} 天内尚未采集到足够的可计价调用样本，建议切换更长时间窗口继续观察。`,
                `Not enough priced call volume in the last ${effectiveWindowDays} days. Try switching to a wider window to uncover optimization trends.`,
              )}
        </Paragraph>
        <Space wrap size={8} style={{ marginTop: 4 }}>
          {windowDays !== 90 ? (
            <Button
              size="small"
              onClick={() => handleWindowChange(90)}
              data-testid="optimizer-healthy-expand-window"
            >
              {L('查看近 90 天窗口', 'Inspect Last 90d')}
            </Button>
          ) : null}
          <Button
            size="small"
            icon={<ReloadOutlined />}
            onClick={handleRetry}
            loading={loading}
          >
            {L('重新扫描', 'Re-scan')}
          </Button>
        </Space>
      </Space>
    </Card>
  );

  const renderRecommendationCard = (rec: CostOptimizerRecommendation) => {
    const category = normalizeCategory(rec.category);
    const impact = normalizeImpact(rec.impact);
    const titleText =
      resolveBilingual(rec.titleZh, rec.titleEn, isEn) ||
      categoryLabel(category, L);
    const primaryGuidance =
      resolveBilingual(rec.actionZh, rec.actionEn, isEn) ||
      resolveBilingual(rec.detailZh, rec.detailEn, isEn);
    const secondaryDetail =
      rec.actionZh || rec.actionEn
        ? resolveBilingual(rec.detailZh, rec.detailEn, isEn)
        : '';
    const savingsUsd = microUsdToUsdNumber(rec.estimatedMonthlySavingsMicroUsd);
    const exactSavingsText = formatMicroUsd(
      normalizeMicroUsdString(rec.estimatedMonthlySavingsMicroUsd),
    );
    const targetPrimary = rec.targetLabel?.trim() || rec.targetModel?.trim() || null;
    const recommendedModel =
      rec.suggestedModel?.trim() ||
      readMetricString(rec.metrics, 'recommendedModel');
    const targetKey = rec.targetKey?.trim() || null;
    const metricChips = buildMetricHighlights(rec, category, L);
    const itemSavingsPct =
      typeof rec.savingsPct === 'number' && Number.isFinite(rec.savingsPct)
        ? rec.savingsPct
        : readMetricNumber(rec.metrics, 'unitSavingsPct');
    const canNavigate = isSafeInternalRoute(rec.actionRoute);

    return (
      <Card
        key={rec.id}
        size="small"
        data-testid={`optimizer-rec-card-${rec.id}`}
        style={{
          borderLeft: `3px solid ${impactAccentColor(impact)}`,
          transition:
            'border-color 180ms ease, box-shadow 180ms ease, background-color 180ms ease',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 12,
            marginBottom: 10,
          }}
        >
          <Space wrap size={[6, 6]} align="center">
            <Tag
              color={impactTagColor(impact)}
              data-testid={`optimizer-impact-badge-${rec.id}`}
              style={{ marginInlineEnd: 0, fontWeight: 600 }}
            >
              {impactLabel(impact, L)}
            </Tag>
            <Tag
              color={categoryTagColor(category)}
              icon={categoryIcon(category)}
              style={{ marginInlineEnd: 0 }}
            >
              {categoryLabel(category, L)}
            </Tag>
            {targetPrimary ? (
              <Tag
                data-testid={`optimizer-target-badge-${rec.id}`}
                icon={<RobotOutlined />}
                style={{
                  marginInlineEnd: 0,
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 12,
                }}
              >
                {recommendedModel
                  ? `${targetPrimary} → ${recommendedModel}`
                  : targetPrimary}
              </Tag>
            ) : null}
            {targetKey ? (
              <Tag
                data-testid={`optimizer-target-key-${rec.id}`}
                icon={<KeyOutlined />}
                style={{
                  marginInlineEnd: 0,
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 12,
                }}
              >
                {targetKey}
              </Tag>
            ) : null}
          </Space>

          <Tooltip
            title={L(
              `精确月省估算：${exactSavingsText}`,
              `Exact monthly savings estimate: ${exactSavingsText}`,
            )}
          >
            <span
              data-testid={`optimizer-savings-badge-${rec.id}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '3px 10px',
                borderRadius: 999,
                background: successSoftBg,
                border: `1px solid ${successSoftBorder}`,
                color: successTextColor,
                fontWeight: 600,
                fontSize: 13,
                fontVariantNumeric: 'tabular-nums',
                whiteSpace: 'nowrap',
              }}
            >
              <RiseOutlined aria-hidden="true" />
              <span>
                {L(
                  `预计月省 ${formatUsdDisplay(savingsUsd)}`,
                  `Est. save ${formatUsdDisplay(savingsUsd)}/mo`,
                )}
              </span>
              {itemSavingsPct != null && itemSavingsPct > 0 ? (
                <span style={{ opacity: 0.85, fontSize: 12 }}>
                  ({`-${clampPct(itemSavingsPct).toFixed(0)}%`})
                </span>
              ) : null}
            </span>
          </Tooltip>
        </div>

        <div style={{ marginBottom: 10 }}>
          <Text
            strong
            style={{
              display: 'block',
              fontSize: 15,
              lineHeight: 1.45,
              marginBottom: primaryGuidance ? 6 : 0,
            }}
          >
            {titleText}
          </Text>

          {primaryGuidance ? (
            <div
              style={{
                padding: '8px 12px',
                borderRadius: token.borderRadius,
                background: token.colorFillAlter,
                border: `1px solid ${token.colorBorderSecondary}`,
                fontSize: token.fontSizeSM,
                lineHeight: 1.55,
              }}
            >
              <Text
                strong
                style={{ marginInlineEnd: 6, color: token.colorPrimary }}
              >
                {L('行动建议', 'Action')}:
              </Text>
              <Text>{primaryGuidance}</Text>
            </div>
          ) : null}

          {secondaryDetail && secondaryDetail !== primaryGuidance ? (
            <Paragraph
              type="secondary"
              style={{
                margin: '6px 0 0',
                fontSize: token.fontSizeSM,
                lineHeight: 1.5,
              }}
            >
              {secondaryDetail}
            </Paragraph>
          ) : null}
        </div>

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            paddingTop: 8,
            borderTop: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <Space wrap size={[12, 4]}>
            {metricChips.map((chip, idx) => (
              <Text
                key={idx}
                type="secondary"
                style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}
              >
                {chip}
              </Text>
            ))}
          </Space>

          <Button
            type="primary"
            size="small"
            icon={<SettingOutlined />}
            disabled={!canNavigate}
            onClick={() => {
              if (canNavigate) {
                navigate(rec.actionRoute);
              }
            }}
            data-testid={`optimizer-configure-btn-${rec.id}`}
          >
            {L('一键前往配置', 'Configure')}
            <ArrowRightOutlined style={{ marginInlineStart: 4, fontSize: 11 }} />
          </Button>
        </div>
      </Card>
    );
  };

  return (
    <div data-testid="cost-optimizer-panel">
      {/* 顶部栏：标题 + 时间窗口切换（7d / 30d / 90d）+ 刷新 */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          marginBottom: 16,
        }}
      >
        <Space orientation="vertical" size={2}>
          <Space size={8} align="center">
            <BulbOutlined
              style={{ color: token.colorPrimary, fontSize: 18 }}
              aria-hidden="true"
            />
            <Title level={5} style={{ margin: 0 }}>
              {L('AI 成本智能优化顾问', 'AI Cost Optimization Advisor')}
            </Title>
          </Space>
          <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            {data?.generatedAt
              ? L(
                  `自动扫描模型选型、Prompt Cache 命中与异常重试浪费 · 生成于 ${formatDateTime(data.generatedAt)}`,
                  `Scans model right-sizing, Prompt Cache reuse, and retry waste · Updated ${formatDateTime(data.generatedAt)}`,
                )
              : L(
                  '自动扫描模型选型、Prompt Cache 命中与异常重试浪费，量化月均节省空间',
                  'Automatically scans model sizing, Prompt Cache hits, and retry waste to quantify monthly savings',
                )}
          </Text>
        </Space>

        <Space wrap size={8}>
          <Segmented<CostOptimizerWindowDays>
            data-testid="optimizer-window-segmented"
            value={windowDays}
            onChange={handleWindowChange}
            options={[
              { value: 7, label: L('7 天', '7 Days') },
              { value: 30, label: L('30 天', '30 Days') },
              { value: 90, label: L('90 天', '90 Days') },
            ]}
          />
          <Button
            icon={<ReloadOutlined />}
            onClick={handleRetry}
            loading={loading}
            data-testid="optimizer-refresh-btn"
          >
            {L('刷新分析', 'Refresh')}
          </Button>
        </Space>
      </div>

      {/* 刷新失败但保留旧数据时的非阻塞错误提示 */}
      {error && data ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          title={L('刷新优化建议失败', 'Failed to refresh recommendations')}
          description={error}
          action={
            <Button
              size="small"
              onClick={handleRetry}
              data-testid="optimizer-error-retry"
            >
              {L('重试', 'Retry')}
            </Button>
          }
        />
      ) : null}

      {/* 部分分析维度降级时的温和提示 */}
      {degradedSections.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          data-testid="optimizer-degraded-alert"
          style={{ marginBottom: 16 }}
          title={L(
            '部分数据源分片已自动降级跳过',
            'Some data sources degraded gracefully',
          )}
          description={L(
            `已跳过分片: ${degradedSections.map((s) => degradedSectionLabel(s, L)).join(' · ')}`,
            `Skipped sections: ${degradedSections.map((s) => degradedSectionLabel(s, L)).join(' · ')}`,
          )}
        />
      ) : null}

      {/* 初次加载骨架 / 初次错误态 / 正常内容 */}
      {loading && !data ? (
        renderSkeleton()
      ) : error && !data ? (
        renderErrorState()
      ) : (
        <>
          {/* 3 张醒目 KPI 卡（AnimatedNumber 平滑数字动效） */}
          <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
            <Col xs={24} md={8}>
              <Card
                size="small"
                style={{ height: '100%' }}
                data-testid="optimizer-kpi-card-spend"
              >
                <Space
                  orientation="vertical"
                  size={6}
                  style={{ width: '100%' }}
                >
                  <Space size={6} align="center">
                    <DollarOutlined
                      style={{ color: token.colorTextSecondary }}
                      aria-hidden="true"
                    />
                    <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                      {L('统计期总花费 (USD)', 'Period Total Spend (USD)')}
                    </Text>
                  </Space>
                  <Tooltip
                    title={L(
                      `精确花费：${formatMicroUsd(normalizeMicroUsdString(data?.totalSpendMicroUsd))}`,
                      `Exact spend: ${formatMicroUsd(normalizeMicroUsdString(data?.totalSpendMicroUsd))}`,
                    )}
                  >
                    <div
                      style={{
                        fontSize: 28,
                        fontWeight: 700,
                        lineHeight: 1.2,
                        color: token.colorText,
                      }}
                    >
                      <AnimatedNumber
                        value={totalSpendUsd}
                        formatter={formatUsdDisplay}
                        testId="optimizer-kpi-total-spend"
                      />
                    </div>
                  </Tooltip>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {L(
                      `近 ${effectiveWindowDays} 天已计价网关与 AI 台账消耗`,
                      `Priced spend across the last ${effectiveWindowDays} days`,
                    )}
                  </Text>
                </Space>
              </Card>
            </Col>

            <Col xs={24} md={8}>
              <Card
                size="small"
                data-testid="optimizer-kpi-card-savings"
                style={{
                  height: '100%',
                  background:
                    estimatedMonthlySavingsUsd > 0
                      ? successSoftBg
                      : token.colorBgContainer,
                  borderColor:
                    estimatedMonthlySavingsUsd > 0
                      ? successSoftBorder
                      : token.colorBorderSecondary,
                }}
              >
                <Space
                  orientation="vertical"
                  size={6}
                  style={{ width: '100%' }}
                >
                  <Space size={6} align="center">
                    <RiseOutlined
                      style={{ color: successTextColor }}
                      aria-hidden="true"
                    />
                    <Text
                      style={{
                        fontSize: token.fontSizeSM,
                        fontWeight: 500,
                        color:
                          estimatedMonthlySavingsUsd > 0
                            ? successTextColor
                            : token.colorTextSecondary,
                      }}
                    >
                      {L(
                        '预计月均节省空间 (USD)',
                        'Est. Monthly Savings (USD)',
                      )}
                    </Text>
                  </Space>
                  <Space wrap size={8} align="baseline">
                    <Tooltip
                      title={L(
                        `精确月均节省估算：${formatMicroUsd(normalizeMicroUsdString(data?.estimatedMonthlySavingsMicroUsd))}`,
                        `Exact monthly savings: ${formatMicroUsd(normalizeMicroUsdString(data?.estimatedMonthlySavingsMicroUsd))}`,
                      )}
                    >
                      <div
                        style={{
                          fontSize: 28,
                          fontWeight: 700,
                          lineHeight: 1.2,
                          color: successTextColor,
                        }}
                      >
                        <AnimatedNumber
                          value={estimatedMonthlySavingsUsd}
                          formatter={formatUsdDisplay}
                          testId="optimizer-kpi-monthly-savings"
                        />
                      </div>
                    </Tooltip>
                    <Tag
                      color={savingsPct > 0 ? 'success' : 'default'}
                      data-testid="optimizer-kpi-savings-pct"
                      style={{
                        marginInlineEnd: 0,
                        fontWeight: 600,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {L(
                        `节省 ${savingsPct.toFixed(1)}%`,
                        `${savingsPct.toFixed(1)}% savings`,
                      )}
                    </Tag>
                  </Space>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {recommendations.length > 0
                      ? L(
                          `来自 ${recommendations.length} 条可立即落地的优化建议`,
                          `From ${recommendations.length} actionable recommendations`,
                        )
                      : L(
                          '当前调用模式已充分优化，暂无额外节省空间',
                          'Current usage pattern is well-optimized',
                        )}
                  </Text>
                </Space>
              </Card>
            </Col>

            <Col xs={24} md={8}>
              <Card
                size="small"
                style={{ height: '100%' }}
                data-testid="optimizer-kpi-card-calls"
              >
                <Space
                  orientation="vertical"
                  size={6}
                  style={{ width: '100%' }}
                >
                  <Space size={6} align="center">
                    <ApiOutlined
                      style={{ color: token.colorPrimary }}
                      aria-hidden="true"
                    />
                    <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                      {L('已分析调用数', 'Analyzed Calls')}
                    </Text>
                  </Space>
                  <div
                    style={{
                      fontSize: 28,
                      fontWeight: 700,
                      lineHeight: 1.2,
                      color: token.colorText,
                    }}
                  >
                    <AnimatedNumber
                      value={analyzedCalls}
                      precision={0}
                      formatter={(v) => groupDigits(Math.round(v))}
                      testId="optimizer-kpi-analyzed-calls"
                    />
                  </div>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {L(
                      `日均约 ${groupDigits(avgDailyCalls)} 次 · 覆盖 ${recommendations.length} 项建议`,
                      `~${groupDigits(avgDailyCalls)} calls/day · ${recommendations.length} insights`,
                    )}
                  </Text>
                </Space>
              </Card>
            </Col>
          </Row>

          {/* 类别过滤胶囊 */}
          <div
            data-testid="optimizer-category-filters"
            role="group"
            aria-label={L('按优化类别筛选', 'Filter recommendations by category')}
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 10,
              marginBottom: 16,
            }}
          >
            <Space wrap size={8}>
              {filterPillOptions.map((pill) => {
                const active = selectedCategory === pill.key;
                return (
                  <button
                    key={pill.key}
                    type="button"
                    aria-pressed={active}
                    data-testid={`optimizer-filter-${pill.key}`}
                    onClick={() => setSelectedCategory(pill.key)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 12px',
                      borderRadius: 999,
                      cursor: 'pointer',
                      fontSize: 13,
                      fontWeight: active ? 600 : 400,
                      lineHeight: 1.4,
                      background: active
                        ? token.colorPrimaryBg
                        : token.colorBgContainer,
                      color: active ? token.colorPrimary : token.colorText,
                      border: `1px solid ${active ? token.colorPrimary : token.colorBorder}`,
                      transition:
                        'background-color 150ms ease, border-color 150ms ease, color 150ms ease',
                    }}
                  >
                    {pill.icon ? (
                      <span aria-hidden="true">{pill.icon}</span>
                    ) : null}
                    <span>{pill.label}</span>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        minWidth: 18,
                        height: 18,
                        padding: '0 5px',
                        borderRadius: 999,
                        fontSize: 11,
                        fontVariantNumeric: 'tabular-nums',
                        background: active
                          ? token.colorPrimary
                          : token.colorFillSecondary,
                        color: active
                          ? token.colorTextLightSolid
                          : token.colorTextSecondary,
                      }}
                    >
                      {pill.count}
                    </span>
                  </button>
                );
              })}
            </Space>

            {selectedCategory !== 'all' && filteredRecommendations.length > 0 ? (
              <Text
                style={{
                  fontSize: 12,
                  color: successTextColor,
                  fontWeight: 500,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {L(
                  `当前类别预计月省 ${formatUsdDisplay(filteredSavingsUsd)}`,
                  `Category savings: ${formatUsdDisplay(filteredSavingsUsd)}/mo`,
                )}
              </Text>
            ) : null}
          </div>

          {/* 建议卡片列表 / 零浪费健康态 / 筛选为空态 */}
          {recommendations.length === 0 ? (
            renderHealthyState()
          ) : filteredRecommendations.length === 0 ? (
            <Card
              size="small"
              data-testid="optimizer-filter-empty"
              style={{ textAlign: 'center', padding: '16px 12px' }}
            >
              <Space orientation="vertical" size={8} align="center">
                <Text type="secondary">
                  {L(
                    '当前优化类别下暂无省钱建议。',
                    'No recommendations found in this category.',
                  )}
                </Text>
                <Button
                  size="small"
                  onClick={() => setSelectedCategory('all')}
                  data-testid="optimizer-filter-reset"
                >
                  {L('查看全部建议', 'Show All Recommendations')}
                </Button>
              </Space>
            </Card>
          ) : (
            <Space
              orientation="vertical"
              size={12}
              style={{ width: '100%' }}
              data-testid="optimizer-recommendations-list"
            >
              {filteredRecommendations.map(renderRecommendationCard)}
            </Space>
          )}
        </>
      )}
    </div>
  );
}

export default CostOptimizerPanel;

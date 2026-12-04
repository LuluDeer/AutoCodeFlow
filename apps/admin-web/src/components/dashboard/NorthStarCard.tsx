/**
 * R328 前端切片② —— 北极星双口径看板。
 *
 * ## PM 裁决（docs/plan/north-star-business-confirmed.md §8，R324）
 *
 * 严格值（口径 D · business_confirmed）与近似值（口径 A · business_results_proxy）
 * **并列展示、不混用、不互相替代**：
 *   - 严格值：本周被业务确认执行数（confirmed_events）为主指标，活跃实例数
 *     （active_install_weeks）为辅；`严格值` pill + 醒目色。
 *   - 近似值：有产物/有证据的执行数（executions）为参考值；`参考 · 近似值`
 *     pill + 弱化色，并在两个口径的 hint Tooltip 中说明来源差异。
 *
 * `warnings` 是「不混用」护栏（尤其「⚠️ 有产物/有证据 ≠ 被业务确认，代理值勿当
 * 严格值」），**逐字原文渲染、无条件常驻**：数据为空、周序列为空、空态时都必须
 * 出现，不因任何理由隐藏；视觉上收进脚注 `<details>`（标题常显、原文展开可得），
 * 英文界面下警告仍显示后端原文（中文），由 warning 键的标题说明来源。
 *
 * 全局口径：本卡不接收 projectId、请求不带项目维度，切项目数值不变；卡片自带
 * 「全局口径」pill（刻意**不复用** Dashboard 的 `scope-badge-global` testid——
 * baseline `dashboard-scope-grouping.test.tsx` 断言该徽章恰好 4 枚）。
 *
 * v5 重绘（2026-11）：移除自带 antd Card 外壳 → 纯内容块（页面骨架负责
 * `.cx-card cx-col-12`）；布局压成「meta 行 + 4 指标一行 + 脚注」的紧凑横条，
 * 值统一 20px 等宽，升主判据的 reasons 与 warnings 收进 `<details>`。
 */
import { Button, Tooltip, Typography } from 'antd';
import {
  GlobalOutlined, InfoCircleOutlined, StarFilled, WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { NorthStarReport } from '../../api/metrics';
import { useNorthStarReport } from '../../api/queries';
import { getErrMsg } from '../../utils/error';
// UI-10：i18n 模块副作用完成初始化；树内用 useTranslation 读 key。
import '../../i18n';

const { Text } = Typography;

/**
 * 后端升主原因类别码（与 admin-api `NORTH_STAR_PROMOTION_REASON_CODES` 对齐）。
 * UX-F1：着色 / 本地化按稳定 code 判定，不再在人话文案里匹配英文子串。
 */
const REASON_CODE = {
  SAMPLE_WEEKS_SHORT: 'SAMPLE_WEEKS_SHORT',
  ACTIVE_INSTALL_WEEKS_SHORT: 'ACTIVE_INSTALL_WEEKS_SHORT',
  OPS_PREREQ_COVERAGE: 'OPS_PREREQ_COVERAGE',
} as const;

type PromotionEligibility = NonNullable<NorthStarReport['promotionEligibility']>;

/** code → 本地化文案；未登记的码回落后端原文 text（不裸渲染码值）。 */
function reasonLabel(
  pe: PromotionEligibility,
  detail: { code: string; text: string },
  t: ReturnType<typeof useTranslation>['t'],
): string {
  switch (detail.code) {
    case REASON_CODE.SAMPLE_WEEKS_SHORT:
      return t('dashboard.northStar.promotion.reason.SAMPLE_WEEKS_SHORT', {
        weeks: pe.weeks,
        minWeeks: pe.thresholds?.minWeeks,
      });
    case REASON_CODE.ACTIVE_INSTALL_WEEKS_SHORT:
      return t('dashboard.northStar.promotion.reason.ACTIVE_INSTALL_WEEKS_SHORT', {
        installs: pe.activeInstallWeeks,
        minActiveInstallWeeks: pe.thresholds?.minActiveInstallWeeks,
      });
    case REASON_CODE.OPS_PREREQ_COVERAGE:
      return t('dashboard.northStar.promotion.reason.OPS_PREREQ_COVERAGE');
    default:
      return detail.text;
  }
}

/** 单条原因的视图模型：本地化文案 + 着色口径。 */
interface PromotionReasonView {
  label: string;
  tone: 'warning' | 'secondary';
  /** 结构化原因的稳定码，供 gate_off 未采集态筛掉依赖严格值的阈值原因。 */
  code?: string;
}

/**
 * 结构化 reasons 视图模型。优先消费后端 `reasonDetails`（code + text）；
 * 旧后端未下发该字段时回落 legacy `reasons` 人话数组（普通弱化色、原文直出）。
 */
function buildPromotionReasons(
  pe: PromotionEligibility,
  t: ReturnType<typeof useTranslation>['t'],
): PromotionReasonView[] {
  const details = pe.reasonDetails ?? [];
  if (details.length > 0) {
    return details.map((detail) => ({
      code: detail.code,
      label: reasonLabel(pe, detail, t),
      tone: detail.code === REASON_CODE.OPS_PREREQ_COVERAGE ? 'warning' : 'secondary',
    }));
  }
  return (pe.reasons ?? []).map((text) => ({ label: text, tone: 'secondary' as const }));
}

/** 后端 as_of 是 ISO 字符串；按界面语言本地化，非法值回退原文（不吞信息）。 */
function formatAsOf(value: string | undefined, locale: string): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

/** 从报告里取数：所有字段缺失一律按 0 计（空态展示 0，不报错、不显示 '-'）。 */
function readTotals(report: NorthStarReport | undefined) {
  return {
    confirmed: report?.business_confirmed?.totals?.confirmed_events ?? 0,
    installs: report?.business_confirmed?.totals?.active_install_weeks ?? 0,
    proxy: report?.business_results_proxy?.totals?.executions ?? 0,
    warnings: report?.warnings ?? [],
  };
}

/** 加载态：三行骨架，与正常态同一高度锚（防跳动）。 */
function LoadingBlock() {
  return (
    <div data-testid="north-star-loading" className="dash5-ns-loading" aria-busy="true">
      <span className="cx-skeleton" />
      <span className="cx-skeleton" />
      <span className="cx-skeleton" />
    </div>
  );
}

export default function NorthStarCard() {
  const { t, i18n } = useTranslation();
  const { data, isPending, isError, error, refetch } = useNorthStarReport();
  const totals = readTotals(data);
  const locale = i18n.resolvedLanguage?.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
  const cardLabel = t('dashboard.northStar.title');

  // 加载骨架：周级指标首屏只占一卡高度，骨架行数与正常态对齐防跳动。
  if (isPending) {
    return (
      <div data-testid="north-star-card" className="dash5-ns" aria-label={cardLabel}>
        <LoadingBlock />
      </div>
    );
  }

  // 读取失败：友好提示 + 重试（仿 StateError 语义，但独立 testid 不污染页内错误块断言）。
  if (isError) {
    return (
      <div data-testid="north-star-card" className="dash5-ns" aria-label={cardLabel}>
        <div data-testid="north-star-read-failed" className="dash5-ns-error">
          <span className="dash5-ns-error-msg">{t('dashboard.northStar.readFailed')}</span>
          <Button size="small" data-testid="north-star-retry" onClick={() => void refetch()}>
            {t('dashboard.refresh')}
          </Button>
          {error ? (
            <span className="dash5-ns-error-detail">
              {getErrMsg(error, t('dashboard.northStar.readFailed'))}
            </span>
          ) : null}
        </div>
      </div>
    );
  }

  const isEmpty = totals.confirmed === 0 && totals.installs === 0 && totals.proxy === 0;

  // 唯一「未采集」信号：ttfv 双闸任一未开 ⇒ gate_off ⇒ funnel_events 未授权零落库，
  // 因此严格值 0 是「没采到」而非真零。no_data/ok/字段缺席一律不反向推断。
  const strictUncollected = data?.ttfv?.dataStatus === 'gate_off';

  const promotionReasons = data?.promotionEligibility
    ? buildPromotionReasons(data.promotionEligibility, t)
    : [];
  // 升主判据的周数/活跃数同样来自 strict 周序列；gate_off 且两数为 0 时不能
  // 继续画「0 周 / 0 活跃」，只保留不依赖 strict 的运营前置提示 + 一条诚实说明。
  const promotionStrictUncollected =
    strictUncollected &&
    data?.promotionEligibility?.weeks === 0 &&
    data?.promotionEligibility?.activeInstallWeeks === 0;
  const visiblePromotionReasons = promotionStrictUncollected
    ? [
        { label: t('dashboard.northStar.promotion.uncollectedReason'), tone: 'secondary' as const },
        ...promotionReasons.filter((reason) => reason.code === REASON_CODE.OPS_PREREQ_COVERAGE),
      ]
    : promotionReasons;

  return (
    <div data-testid="north-star-card" className="dash5-ns" aria-label={cardLabel}>
      {/* meta 行：标题 + 全局口径 + 按周口径截止时间 + 角色可见性 */}
      <div className="dash5-ns-meta">
        <span className="dash5-ns-title">
          <StarFilled className="dash5-ns-title-icon" aria-hidden />
          {cardLabel}
        </span>
        {/* 全局口径标识：普通 pill，不复用 scope-badge-global（baseline 恰好 4 枚） */}
        <span className="cx-pill cx-pill--accent" data-testid="north-star-global-tag">
          <GlobalOutlined aria-hidden />
          {t('projectCtx.globalScope')}
        </span>
        <span className="dash5-ns-asof">
          {t('dashboard.northStar.asOf', { value: formatAsOf(data?.as_of, locale) })}
        </span>
        <span className="dash5-ns-note">{t('console.dash.northStarNote')}</span>
      </div>

      <div className="dash5-ns-grid">
        {/* 主指标：严格值（口径 D）—— pill 标注 + 醒目色，绝不混入近似值 */}
        <div data-testid="north-star-strict" className="dash5-ns-group dash5-ns-strict">
          <div className="dash5-ns-group-head">
            <span className="cx-pill cx-pill--success" data-testid="north-star-strict-tag">
              {t('dashboard.northStar.strict')}
            </span>
            <Tooltip title={t('dashboard.northStar.strictHint')}>
              <InfoCircleOutlined className="dash5-ns-hint" aria-label={t('dashboard.northStar.strictHint')} />
            </Tooltip>
          </div>
          {strictUncollected ? (
            <div className="dash5-ns-metric dash5-ns-metric--wide">
              <span className="dash5-ns-label">
                {t('dashboard.northStar.activeInstalls')} · {t('dashboard.northStar.confirmedExecutions')}
              </span>
              <Tooltip title={t('dashboard.northStar.strictUncollectedHint')}>
                <span className="dash5-ns-value dash5-ns-value--warn" data-testid="north-star-strict-uncollected">
                  {t('dashboard.northStar.strictUncollected')}
                </span>
              </Tooltip>
            </div>
          ) : (
            <div className="dash5-ns-metrics">
              <div className="dash5-ns-metric">
                <span className="dash5-ns-label">{t('dashboard.northStar.activeInstalls')}</span>
                <span className="dash5-ns-value" data-testid="north-star-installs">{totals.installs}</span>
              </div>
              <div className="dash5-ns-metric">
                <span className="dash5-ns-label">{t('dashboard.northStar.confirmedExecutions')}</span>
                <span className="dash5-ns-value" data-testid="north-star-confirmed">{totals.confirmed}</span>
              </div>
            </div>
          )}
        </div>

        {/* 参考值：近似值（口径 A）—— 弱化色 + 参考 pill，独立区域不与主指标并排相加 */}
        <div data-testid="north-star-proxy" className="dash5-ns-group dash5-ns-proxy">
          <div className="dash5-ns-group-head">
            <span className="cx-pill" data-testid="north-star-proxy-tag">{t('dashboard.northStar.proxy')}</span>
            <Tooltip title={t('dashboard.northStar.proxyHint')}>
              <InfoCircleOutlined className="dash5-ns-hint" aria-label={t('dashboard.northStar.proxyHint')} />
            </Tooltip>
          </div>
          <div className="dash5-ns-metric">
            <span className="dash5-ns-label">{t('dashboard.northStar.proxyExecutions')}</span>
            <span className="dash5-ns-value" data-testid="north-star-proxy-executions">{totals.proxy}</span>
          </div>
        </div>

        {/* R448/R449 升主判据：只判数值阈值，运营前置 coverage=full 脚本不验证（reasons 原文如实显示） */}
        {data?.promotionEligibility ? (
          <div data-testid="north-star-promotion" className="dash5-ns-group">
            <div className="dash5-ns-group-head">
              <span className="dash5-ns-label">{t('dashboard.northStar.promotion.title')}</span>
              <span
                className={`cx-pill ${data.promotionEligibility.eligible ? 'cx-pill--success' : 'cx-pill--warning'}`}
                data-testid="north-star-promotion-tag"
              >
                {data.promotionEligibility.eligible
                  ? t('dashboard.northStar.promotion.eligible')
                  : t('dashboard.northStar.promotion.notEligible')}
              </span>
            </div>
            <details className="dash5-ns-guard">
              <summary data-testid="north-star-promotion-detail">
                {promotionStrictUncollected
                  ? t('dashboard.northStar.promotion.uncollectedDetail')
                  : t('dashboard.northStar.promotion.detail', {
                      weeks: data.promotionEligibility.weeks,
                      installs: data.promotionEligibility.activeInstallWeeks,
                    })}
              </summary>
              <div className="dash5-ns-reasons" data-testid="north-star-promotion-reasons">
                {visiblePromotionReasons.map((reason, idx) => (
                  <Text
                    key={idx}
                    type={reason.tone}
                    className="dash5-ns-reason"
                  >
                    {reason.label}
                  </Text>
                ))}
                <Text type="secondary" className="dash5-ns-reason">
                  {t('dashboard.northStar.promotion.note')}
                </Text>
              </div>
            </details>
          </div>
        ) : null}
      </div>

      {isEmpty && (
        <span className="dash5-empty-note" data-testid="north-star-empty">
          {strictUncollected ? t('dashboard.northStar.emptyUncollected') : t('dashboard.northStar.empty')}
        </span>
      )}

      {/* 护栏常驻：空数据 / 空周序列 / 空态都不影响 warnings 渲染 */}
      <div className="dash5-ns-footer">
        <details className="dash5-ns-guard">
          <summary>
            <WarningOutlined aria-hidden /> {t('dashboard.northStar.warning')}
          </summary>
          <div data-testid="north-star-warnings" className="dash5-ns-warnings">
            {totals.warnings.map((warning, index) => (
              <p
                key={`${index}-${warning}`}
                className="dash5-ns-warning"
                data-testid="north-star-warning"
              >
                {warning}
              </p>
            ))}
          </div>
        </details>
      </div>
    </div>
  );
}

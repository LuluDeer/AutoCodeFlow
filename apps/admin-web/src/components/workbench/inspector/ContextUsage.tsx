/**
 * R31 上下文用量：只把 provider 的 total（及可选 context window）画成进度条。
 *
 * 后端 usage 的真实形状是 { total, window, input?, output?, cache?, reasoning? }，
 * 其中 total/input 是最近一条 assistant step 的 tokensIn，window 无真实来源恒为 null。
 * 三种状态，绝不伪造百分比：
 *  - total 与 window 均为有限值且 window > 0：进度条 + 百分比 + 明细；
 *  - total 有限但 window 缺失/为 0：不画进度条，只显示「最近一次模型输入 N tokens ·
 *    窗口未知」+ 明细；该 N 本身就是 input，若明细里的 input 与它同值则不再重复列；
 *  - total 缺失/为 null/<=0 或 usage 为 null：显示「用量未知」+ title 说明。
 *
 * R33（AUDIT-UI §3）：后端 tokensIn 是 `int default 0` 且负数/NaN 归一 0，
 * 0 无法区分「真用了 0 个 token」与「从未上报」——不再把 0 当成事实显示成
 * 「已用 0 tokens」，统一走 missing/「用量未知」。
 * 缓存/输入/输出/推理只作为文本明细，绝不伪造条形份额或百分比。
 */
import { useTranslation } from 'react-i18next';
import './ContextUsage.css';
import type { WorkbenchSessionDetail } from '../../../pages/workbench/types-public';

type ContextUsageLevel = 'ok' | 'warning' | 'critical';
type ContextUsageDetailKey = 'cache' | 'input' | 'output' | 'reasoning';

interface ContextUsageDetail {
  key: ContextUsageDetailKey;
  value: string;
}

type ContextUsageView =
  | {
      state: 'meter';
      percent: number;
      level: ContextUsageLevel;
      details: ContextUsageDetail[];
    }
  | {
      state: 'used-only';
      total: number;
      details: ContextUsageDetail[];
    };

const DETAIL_KEYS: ContextUsageDetailKey[] = ['cache', 'input', 'output', 'reasoning'];

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function detailText(value: unknown): string {
  return finite(value) === null ? '—' : String(value);
}

/** 确定性千分位（不依赖运行环境的 locale/ICU）；大数可读且可断言。 */
function formatTokenCount(tokens: number): string {
  const [whole, fraction] = String(tokens).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction === undefined ? grouped : `${grouped}.${fraction}`;
}

function resolveContextUsage(detail: WorkbenchSessionDetail): ContextUsageView | null {
  const raw = detail.usage;
  if (!raw) return null;
  const total = finite(raw.total);
  // R33：0 不是「用量为 0」而是「未上报」（见文件头注释）；负值已被 finite 归一。
  if (total === null || total <= 0) return null;
  const window = finite(raw.window);
  if (window === null || window === 0) {
    // 窗口未知：只报「最近一次模型输入 N tokens」，不画进度条、不把 null 当 0 算百分比。
    // total 与 input 在后端同源（都是最近一步 tokensIn）；同值时明细里不再重复一行。
    const details: ContextUsageDetail[] = DETAIL_KEYS
      .filter((key) => !(key === 'input' && finite(raw.input) === total))
      .map((key) => ({ key, value: detailText(raw[key]) }));
    return { state: 'used-only', total, details };
  }
  const details: ContextUsageDetail[] = DETAIL_KEYS.map((key) => ({ key, value: detailText(raw[key]) }));
  // progressbar 的 aria-valuemax=100：越界值按边界钳制，但不把缺值伪造为 0。
  const percent = Math.max(0, Math.min(100, Math.round((total / window) * 100)));
  return {
    state: 'meter',
    percent,
    level: percent >= 85 ? 'critical' : percent >= 65 ? 'warning' : 'ok',
    details,
  };
}

export function ContextUsageCard({ detail }: { detail: WorkbenchSessionDetail }) {
  const { t } = useTranslation();
  const usage = resolveContextUsage(detail);
  // 逐键字面量 t()：i18n 静态扫描需要可枚举的 key。
  const detailLabels: Record<ContextUsageDetailKey, string> = {
    cache: t('workbench.contextUsage.cache'),
    input: t('workbench.contextUsage.input'),
    output: t('workbench.contextUsage.output'),
    reasoning: t('workbench.contextUsage.reasoning'),
  };
  return (
    <section className="cxwb-context-usage" data-testid="workbench-context-usage">
      <h3 className="cxwb-section-title">{t('workbench.contextUsage.title')}</h3>
      {usage === null ? (
        <span
          className="cxwb-context-usage-missing"
          data-testid="workbench-context-usage-missing"
          title={t('workbench.contextUsage.missingTitle')}
        >
          {t('workbench.contextUsage.missing')}
        </span>
      ) : (
        <>
          {usage.state === 'meter' ? (
            <div className="cxwb-context-usage-meter">
              <div
                className={`cxwb-context-usage-bar is-${usage.level}`}
                role="progressbar"
                aria-label={t('workbench.contextUsage.aria')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={usage.percent}
                data-testid="workbench-context-usage-bar"
              >
                {/* 可见填充只有一条，宽度=百分比；aria-hidden 避免被读屏当成第二个进度量。 */}
                <div
                  className={`cxwb-context-usage-fill is-${usage.level}`}
                  style={{ width: `${usage.percent}%` }}
                  aria-hidden="true"
                />
              </div>
              <span className="cxwb-context-usage-value">{usage.percent}%</span>
            </div>
          ) : (
            <span className="cxwb-context-usage-used-only" data-testid="workbench-context-usage-total">
              {t('workbench.contextUsage.usedOnly', { tokens: formatTokenCount(usage.total) })}
            </span>
          )}
          <div className="cxwb-context-usage-details">
            {usage.details.map((item) => (
              <span key={item.key} className="cxwb-context-usage-detail">
                {detailLabels[item.key]} {item.value}
              </span>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

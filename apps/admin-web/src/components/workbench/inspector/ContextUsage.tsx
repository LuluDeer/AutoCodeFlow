/**
 * R8 上下文用量条：只把 provider total / context window 画成一条 progressbar。
 *
 * 当前 admin-web 的 WorkbenchSessionDetail 契约**没有**用量字段；这里按可选旁路
 * 读取 `detail.usage`（不新增 API/type 文件），缺值显示「—」+ title 说明，
 * 缓存/输入/输出/推理只作为文本明细，绝不伪造条形份额或百分比。
 */
import './ContextUsage.css';
import type { WorkbenchSessionDetail } from '../../../pages/workbench/types-public';

interface ContextUsage {
  total?: unknown;
  window?: unknown;
  cache?: unknown;
  input?: unknown;
  output?: unknown;
  reasoning?: unknown;
}

interface ContextUsageView {
  percent: number;
  level: 'ok' | 'warning' | 'critical';
  details: Array<{ label: string; value: string }>;
}

const DETAIL_KEYS: Array<keyof ContextUsage> = ['cache', 'input', 'output', 'reasoning'];

const CONTEXT_USAGE_MISSING_TITLE =
  'Context usage unavailable: provider total and context window are not present in session detail.';

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function detailText(value: unknown): string {
  return finite(value) === null ? '—' : String(value);
}

function resolveContextUsage(detail: WorkbenchSessionDetail): ContextUsageView | null {
  const raw = (detail as WorkbenchSessionDetail & { usage?: ContextUsage }).usage;
  if (!raw) return null;
  const total = finite(raw.total);
  const window = finite(raw.window);
  if (total === null || window === null || window === 0) return null;
  // progressbar 的 aria-valuemax=100：越界值按边界钳制，但不把缺值伪造为 0。
  const percent = Math.max(0, Math.min(100, Math.round((total / window) * 100)));
  return {
    percent,
    level: percent >= 85 ? 'critical' : percent >= 65 ? 'warning' : 'ok',
    details: DETAIL_KEYS.map((key) => ({ label: key, value: detailText(raw[key]) })),
  };
}

export function ContextUsageCard({ detail }: { detail: WorkbenchSessionDetail }) {
  const usage = resolveContextUsage(detail);
  return (
    <section className="cxwb-context-usage" data-testid="workbench-context-usage">
      <h3 className="cxwb-section-title">Context usage</h3>
      {usage ? (
        <>
          <div className="cxwb-context-usage-meter">
            <div
              className={`cxwb-context-usage-bar is-${usage.level}`}
              role="progressbar"
              aria-label="Context usage"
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
          <div className="cxwb-context-usage-details">
            {usage.details.map((item) => (
              <span key={item.label} className="cxwb-context-usage-detail">
                {item.label} {item.value}
              </span>
            ))}
          </div>
        </>
      ) : (
        <span className="cxwb-context-usage-missing" data-testid="workbench-context-usage-missing" title={CONTEXT_USAGE_MISSING_TITLE}>
          —
        </span>
      )}
    </section>
  );
}

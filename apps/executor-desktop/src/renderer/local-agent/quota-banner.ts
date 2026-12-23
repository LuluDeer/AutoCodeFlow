/**
 * D22 上下文配额提示条：只用真实 usageTotal / contextWindow 派生视图。
 *
 * 不读取配置、不新增 IPC、不臆造预算/轮次/成本；未知或非法数据一律不显示。
 * tone 只在 visible=true 时有 UI 意义；不可见时统一回退到 'warning' 哨兵。
 */
export interface QuotaBannerInput {
  usageTotal: number | null | undefined;
  contextWindow: number | null | undefined;
}

export interface QuotaBannerView {
  visible: boolean;
  tone: 'warning' | 'danger';
  ratio: number;
  used: number;
  limit: number;
}

const WARNING_RATIO = 0.8;
const DANGER_RATIO = 0.95;

/** 阈值边界：>=0.8 为 warning，>=0.95 为 danger（danger 优先），其余不显示。 */
export function quotaBannerOf(input: QuotaBannerInput): QuotaBannerView {
  const used = input?.usageTotal;
  const limit = input?.contextWindow;
  if (
    typeof used !== 'number' || !Number.isFinite(used) || used < 0
    || typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0
  ) {
    return { visible: false, tone: 'warning', ratio: 0, used: 0, limit: 0 };
  }
  const ratio = used / limit;
  const visible = ratio >= WARNING_RATIO;
  const tone: 'warning' | 'danger' = ratio >= DANGER_RATIO ? 'danger' : 'warning';
  return { visible, tone, ratio, used, limit };
}

/** 紧凑 token 数：>=1000 折成 k（16.4k / 20k），不足原样；非有限数返回 '—'。 */
export function compactQuotaTokens(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value < 1000) return String(value);
  const k = value / 1000;
  return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')}k`;
}

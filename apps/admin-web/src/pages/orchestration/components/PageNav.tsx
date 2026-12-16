import { useT } from '../view';

interface PageNavProps {
  label: string;
  page: number;
  pageSize: number;
  total: number;
  /** 游标模式以服务端续页信号为准，不能从变化中的总数推算。 */
  hasNext?: boolean;
  maxPage?: number;
  busy: boolean;
  onChange: (page: number) => void;
}

/** 图列表和升级待办独立翻页，读屏时用所属列表名称区分两个导航区。 */
export default function PageNav({
  label, page, pageSize, total, hasNext, maxPage = 10_000, busy, onChange,
}: PageNavProps) {
  const t = useT();
  const pages = Math.min(maxPage, Math.ceil(total / pageSize));
  const canAdvance = hasNext ?? page < pages;
  if (page <= 1 && !canAdvance) return null;

  return (
    <nav className="acf-orch-pagination" aria-label={label} aria-busy={busy}>
      <button
        type="button"
        className="acf-btn"
        data-testid="orch-page-prev"
        disabled={busy || page <= 1}
        onClick={() => onChange(page - 1)}
      >
        {t('orch.page.prev')}
      </button>
      <span role="status" data-testid="orch-page-status">
        {hasNext === undefined ? t('orch.page.status', { page, pages }) : t('orch.page.current', { page })}
      </span>
      <button
        type="button"
        className="acf-btn"
        data-testid="orch-page-next"
        disabled={busy || !canAdvance}
        onClick={() => onChange(page + 1)}
      >
        {t('orch.page.next')}
      </button>
    </nav>
  );
}

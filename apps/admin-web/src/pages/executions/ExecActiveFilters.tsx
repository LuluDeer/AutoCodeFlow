import { Tag } from 'antd';
import { useTranslation } from 'react-i18next';
import { runtimeLabel } from '../../utils/runtime-label';
import { triggerLabel } from '../../utils/trigger-label';

/** 次级筛选收起时回显已生效的运行时 / 触发方式 / 执行器条件；展开时由筛选面板本身呈现。 */
export default function ExecActiveFilters({
  open, runtimeFilter, triggerTypeFilter, executorFilter,
}: {
  open: boolean;
  runtimeFilter: string | undefined;
  triggerTypeFilter: string | undefined;
  executorFilter: string;
}) {
  const { t } = useTranslation();
  if (open) return null;
  if (!runtimeFilter && !triggerTypeFilter && !executorFilter) return null;
  return (
    <div className="exec-active-filters">
      {runtimeFilter && <Tag>{runtimeLabel(runtimeFilter, t)}</Tag>}
      {triggerTypeFilter && <Tag>{triggerLabel(triggerTypeFilter, t)}</Tag>}
      {executorFilter && <Tag>{t('execs.executorPlaceholder')}: {executorFilter}</Tag>}
    </div>
  );
}
import { Tag } from 'antd';
import { useTranslation } from 'react-i18next';

/**
 * 部署页页头的「运行中」计数徽标（task-42）。
 *
 * ## 为什么只报「本页」而不是全量
 *
 * `GET /app-deployments` 的 `data` 只有当前页（pageSize=20），`deployments` 不是全量。
 * 后端确实有全量聚合 `GET /app-deployments/stats`（每应用一行 running/total/failed），
 * 但它**不经过 Round5 的 executor 读过滤**：`findAll` 给非管理员按绑定设备过滤，
 * `findStats` 不接收用户、永远是全应用口径。若在这里直接采信它，非管理员会看到
 * 比自己表格里更多的「运行中」——那是另一种数字撒谎；而且它没有 scheduled/stopped
 * 拆分，无法与同页升级弹窗的覆盖预览同口径。故这里沿用仓库既有的「不撒谎」口径
 * （见 ExecutionsPage 的 `execs.failureBuckets.title`「当前页 … 的分布」），
 * 把运行数标成「本页」，并把分母换成列表接口返回的服务端 `total`（与分页器同源）。
 */
export default function DeploymentCountBadge({
  running,
  total,
}: {
  /** 当前页已加载行中 status==='running' 的数量（只代表本页） */
  running: number;
  /** 列表接口返回的服务端 total（同一筛选/可见范围下的全部行数） */
  total: number;
}) {
  const { t } = useTranslation();
  return (
    <Tag color="blue" data-testid="deployment-count-badge">
      {t('appDeploy.metric.runningTotal', { running, total })}
    </Tag>
  );
}

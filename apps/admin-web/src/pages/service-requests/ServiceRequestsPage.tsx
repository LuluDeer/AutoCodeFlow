/**
 * W7-8 服务台申请单页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取 `/api/service-requests` 数据并处理错误。
 * 路由 `/service-requests` 由 lead 收口时注册。
 */
import { useTranslation } from "react-i18next";

import PageHeader from "../../components/PageHeader";
import { PageCanvas } from "../../components/ui/page-kit";
import ServiceRequestsPanel from "./ServiceRequestsPanel";

export default function ServiceRequestsPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="service-requests-page">
      <PageHeader
        title={t("serviceRequests.title")}
        description={t("serviceRequests.description")}
      />
      <ServiceRequestsPanel />
    </PageCanvas>
  );
}

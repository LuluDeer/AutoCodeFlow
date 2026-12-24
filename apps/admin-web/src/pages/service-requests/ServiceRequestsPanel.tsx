/**
 * W7-8 服务台申请单面板：Tab 切分「我的申请 / 待处理（ADMIN）/ 模板（ADMIN）」。
 *
 * 只做 Tab 挂载与管理员可见性收敛；数据拉取、状态过滤与错误处理在各 Tab 内。
 * 管理员写面（模板 CRUD、审批 / 驳回 / 开始 / 完成）由后端 @Roles / service
 * 收口，页内隐藏只是体验层对齐。
 */
import { useState } from "react";
import { Tabs } from "antd";
import { useTranslation } from "react-i18next";

import { isAdminUser, useAuthStore } from "../../store/auth";
import RequestsTab from "./RequestsTab";
import TemplatesTab from "./TemplatesTab";

export default function ServiceRequestsPanel() {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const isAdmin = isAdminUser(user);
  const [active, setActive] = useState("mine");

  const items = [
    {
      key: "mine",
      label: t("serviceRequests.tab.mine"),
      children: <RequestsTab scope="mine" />,
    },
    ...(isAdmin
      ? [
          {
            key: "pending",
            label: t("serviceRequests.tab.pending"),
            children: <RequestsTab scope="all" />,
          },
          {
            key: "templates",
            label: t("serviceRequests.tab.templates"),
            children: <TemplatesTab />,
          },
        ]
      : []),
  ];

  return <Tabs activeKey={active} onChange={setActive} items={items} />;
}

/**
 * W7-8 申请列表 Tab：我的申请（scope=mine）与待处理（scope=all，ADMIN）。
 *
 * 视角与状态过滤下推给后端（GET /service-requests?scope=&status=&page=&pageSize=），
 * 前端不做本地二次过滤。详情与动作在 RequestDetailDrawer 内完成，列表只负责
 * 展示与刷新；模板列表仅用于把详情里的 formData key 映射成字段 label（模板被删
 * 时回落原始 key）。
 */
import { useCallback, useEffect, useState } from "react";
import { Button, Select, Space, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { PlusOutlined, ReloadOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";

import StateError from "../../components/StateError";
import { formatDateTime } from "../../utils/timeFormat";
import { isAdminUser, useAuthStore } from "../../store/auth";
import {
  listServiceRequests,
  listServiceRequestTemplates,
} from "../../api/serviceRequests";
import {
  SERVICE_REQUEST_STATUSES,
  STATUS_COLORS,
  STATUS_LABEL_KEYS,
} from "./labels";
import RequestCreateDrawer from "./RequestCreateDrawer";
import RequestDetailDrawer from "./RequestDetailDrawer";
import type {
  ServiceRequest,
  ServiceRequestScope,
  ServiceRequestStatus,
  ServiceRequestTemplate,
} from "./types";

const { Text } = Typography;

type LoadState = "loading" | "ready" | "error";
type StatusFilter = ServiceRequestStatus | "all";

interface RequestsTabProps {
  scope: ServiceRequestScope;
}

export default function RequestsTab({ scope }: RequestsTabProps) {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const isAdmin = isAdminUser(user);
  const currentUserId = user ? String(user.id) : null;

  const [rows, setRows] = useState<ServiceRequest[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [state, setState] = useState<LoadState>("loading");
  const [error, setError] = useState<unknown>(null);
  const [templates, setTemplates] = useState<ServiceRequestTemplate[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setState("loading");
      setError(null);
      try {
        const data = await listServiceRequests(
          {
            scope,
            status: status === "all" ? undefined : status,
            page,
            pageSize,
          },
          signal,
        );
        if (signal?.aborted) return;
        setRows(data.items);
        setTotal(data.total);
        setState("ready");
      } catch (err) {
        if (signal?.aborted) return;
        setError(err);
        setState("error");
      }
    },
    [scope, status, page, pageSize],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const loadTemplates = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const data = await listServiceRequestTemplates(
          { includeDisabled: isAdmin },
          signal,
        );
        if (signal?.aborted) return;
        setTemplates(data.items);
      } catch {
        // 模板仅用于详情字段 label 映射；拉取失败不阻断申请列表。
        if (!signal?.aborted) setTemplates([]);
      }
    },
    [isAdmin],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadTemplates(controller.signal);
    return () => controller.abort();
  }, [loadTemplates]);

  const columns: ColumnsType<ServiceRequest> = [
    {
      title: t("serviceRequests.list.col.title"),
      dataIndex: "title",
      ellipsis: true,
    },
    {
      title: t("serviceRequests.list.col.template"),
      dataIndex: "templateName",
      width: 180,
      ellipsis: true,
    },
    {
      title: t("serviceRequests.list.col.status"),
      dataIndex: "status",
      width: 120,
      render: (value: ServiceRequestStatus) => (
        <Tag color={STATUS_COLORS[value]}>{t(STATUS_LABEL_KEYS[value])}</Tag>
      ),
    },
    {
      title: t("serviceRequests.list.col.requester"),
      dataIndex: "requesterUserId",
      width: 130,
    },
    {
      title: t("serviceRequests.list.col.createdAt"),
      dataIndex: "createdAt",
      width: 180,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t("serviceRequests.list.col.actions"),
      key: "actions",
      width: 110,
      render: (_: unknown, row: ServiceRequest) => (
        <Button size="small" onClick={() => setDetailId(row.id)}>
          {t("serviceRequests.action.view")}
        </Button>
      ),
    },
  ];

  if (state === "error") {
    return <StateError error={error} onRetry={() => void load()} />;
  }

  return (
    <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
      <Space
        orientation="horizontal"
        size="middle"
        wrap
        style={{ width: "100%", justifyContent: "space-between" }}
      >
        <Space orientation="horizontal" size="middle" wrap>
          {scope === "all" ? (
            <Select<StatusFilter>
              value={status}
              onChange={(value) => {
                setStatus(value);
                setPage(1);
              }}
              style={{ width: 180 }}
              aria-label={t("serviceRequests.filter.status")}
              options={[
                { value: "all", label: t("serviceRequests.status.all") },
                ...SERVICE_REQUEST_STATUSES.map((value) => ({
                  value: value as StatusFilter,
                  label: t(STATUS_LABEL_KEYS[value]),
                })),
              ]}
            />
          ) : null}
          <Button
            icon={<ReloadOutlined />}
            onClick={() => void load()}
            loading={state === "loading"}
          >
            {t("serviceRequests.action.refresh")}
          </Button>
        </Space>
        {scope === "mine" ? (
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => setCreateOpen(true)}
          >
            {t("serviceRequests.action.create")}
          </Button>
        ) : null}
      </Space>

      <Table<ServiceRequest>
        rowKey="id"
        size="middle"
        columns={columns}
        dataSource={rows}
        loading={state === "loading"}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: false,
          hideOnSinglePage: true,
          onChange: (nextPage) => setPage(nextPage),
        }}
        locale={{
          emptyText: (
            <Text type="secondary">{t("serviceRequests.list.empty")}</Text>
          ),
        }}
      />

      <RequestCreateDrawer
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setPage(1);
          void load();
        }}
      />
      <RequestDetailDrawer
        requestId={detailId}
        isAdmin={isAdmin}
        currentUserId={currentUserId}
        templates={templates}
        onClose={() => setDetailId(null)}
        onChanged={() => void load()}
      />
    </Space>
  );
}

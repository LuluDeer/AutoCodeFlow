/**
 * W7-8「模板」Tab：模板表格 + 新建 / 编辑抽屉 + 删除确认（ADMIN）。
 *
 * 写面由后端 @Roles(ADMIN) 收口；页内隐藏按钮只是体验层对齐。模板删除直接
 * 生效，既有申请保留提交时的模板名与表单数据快照。
 */
import { useCallback, useEffect, useState } from "react";
import { Button, Modal, Space, Table, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { PlusOutlined, ReloadOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";

import StateError from "../../components/StateError";
import { message } from "../../utils/toast";
import { showApiError } from "../../utils/error";
import { formatDateTime } from "../../utils/timeFormat";
import {
  deleteServiceRequestTemplate,
  listServiceRequestTemplates,
} from "../../api/serviceRequests";
import TemplateEditorDrawer from "./TemplateEditorDrawer";
import type { ServiceRequestTemplate } from "./types";

type LoadState = "loading" | "ready" | "error";

export default function TemplatesTab() {
  const { t } = useTranslation();
  const [rows, setRows] = useState<ServiceRequestTemplate[]>([]);
  const [state, setState] = useState<LoadState>("loading");
  const [error, setError] = useState<unknown>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<ServiceRequestTemplate | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setState("loading");
    setError(null);
    try {
      const data = await listServiceRequestTemplates(
        { includeDisabled: true },
        signal,
      );
      if (signal?.aborted) return;
      setRows(data.items);
      setState("ready");
    } catch (err) {
      if (signal?.aborted) return;
      setError(err);
      setState("error");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setEditorOpen(true);
  };

  const openEdit = (row: ServiceRequestTemplate) => {
    setEditing(row);
    setEditorOpen(true);
  };

  const confirmDelete = (row: ServiceRequestTemplate) => {
    Modal.confirm({
      title: t("serviceRequests.templates.removeConfirmTitle"),
      content: t("serviceRequests.templates.removeConfirm", { name: row.name }),
      okButtonProps: { danger: true },
      okText: t("serviceRequests.action.remove"),
      cancelText: t("serviceRequests.action.cancel"),
      onOk: async () => {
        try {
          await deleteServiceRequestTemplate(row.id);
          message.success(t("serviceRequests.templates.removed"));
          void load();
        } catch (err) {
          showApiError(err);
        }
      },
    });
  };

  const columns: ColumnsType<ServiceRequestTemplate> = [
    {
      title: t("serviceRequests.templates.col.name"),
      dataIndex: "name",
      ellipsis: true,
    },
    {
      title: t("serviceRequests.templates.col.category"),
      dataIndex: "category",
      width: 130,
      render: (value: string | null) =>
        value || t("serviceRequests.value.unset"),
    },
    {
      title: t("serviceRequests.templates.col.fields"),
      dataIndex: "fields",
      width: 90,
      render: (fields: ServiceRequestTemplate["fields"]) => fields.length,
    },
    {
      title: t("serviceRequests.templates.col.slaHours"),
      dataIndex: "slaHours",
      width: 120,
      render: (value: number | null) =>
        value === null
          ? t("serviceRequests.value.unset")
          : t("serviceRequests.templates.slaHoursValue", { hours: value }),
    },
    {
      title: t("serviceRequests.templates.col.enabled"),
      dataIndex: "enabled",
      width: 100,
      render: (enabled: boolean) => (
        <Tag color={enabled ? "success" : "default"}>
          {enabled
            ? t("serviceRequests.enabled.yes")
            : t("serviceRequests.enabled.no")}
        </Tag>
      ),
    },
    {
      title: t("serviceRequests.templates.col.updatedAt"),
      dataIndex: "updatedAt",
      width: 180,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t("serviceRequests.templates.col.actions"),
      key: "actions",
      width: 150,
      render: (_: unknown, row: ServiceRequestTemplate) => (
        <Space size="small">
          <Button size="small" onClick={() => openEdit(row)}>
            {t("serviceRequests.action.edit")}
          </Button>
          <Button size="small" danger onClick={() => confirmDelete(row)}>
            {t("serviceRequests.action.remove")}
          </Button>
        </Space>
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
        style={{ width: "100%", justifyContent: "flex-end" }}
      >
        <Button
          icon={<ReloadOutlined />}
          onClick={() => void load()}
          loading={state === "loading"}
        >
          {t("serviceRequests.action.refresh")}
        </Button>
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
          {t("serviceRequests.templates.create")}
        </Button>
      </Space>
      <Table<ServiceRequestTemplate>
        rowKey="id"
        size="middle"
        columns={columns}
        dataSource={rows}
        loading={state === "loading"}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        locale={{ emptyText: t("serviceRequests.templates.empty") }}
      />
      <TemplateEditorDrawer
        open={editorOpen}
        initial={editing}
        onClose={() => setEditorOpen(false)}
        onSaved={() => {
          setEditorOpen(false);
          void load();
        }}
      />
    </Space>
  );
}
